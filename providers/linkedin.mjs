// LinkedIn authenticated job-search provider.
//
// LinkedIn job search requires login. This provider drives a Playwright
// persistent browser context (saved at ~/.career-ops-auth/linkedin/profile)
// so the session survives between runs.
//
// Each tracked_companies entry with `provider: linkedin` represents ONE
// keyword search. The provider runs the search, walks pages of results,
// extracts each card's title/company/JD text, writes a JD file under jds/,
// and returns metadata where the URL uses the `local:` prefix (per the
// scan.md convention for non-public URLs).
//
// Usage in portals.yml:
//
//   tracked_companies:
//     - name: "LinkedIn — AI Engineering Manager"
//       provider: linkedin
//       enabled: true
//       search: "AI Engineering Manager"
//       date_posted: "Week"           # "24" | "Week" | "Month" | omit
//       experience_level: ["Director"] # optional array
//       max_results: 25                # cap per search
//
// Login behavior:
//   - First interactive run of `node scan.mjs` triggers the login flow inline:
//     a visible browser opens, the user logs in, presses Enter, the session
//     is saved at ~/.career-ops-auth/linkedin/profile/, and the scan continues.
//   - Concurrent LinkedIn entries share a single in-flight login (no race).
//   - In non-interactive contexts (cron, CI, /loop, /schedule), a missing
//     session is a hard failure with a hint to run `--login linkedin` from
//     a terminal first.
//   - `node scan.mjs --login linkedin` is still available as a power-user
//     shortcut: re-warm the session before a long unattended run, or verify
//     auth without kicking off any scans.

import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, existsSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
import { createInterface } from 'readline';
import { createHash } from 'crypto';
import { sleep } from './_http.mjs';

// ── Config ──────────────────────────────────────────────────────────

const PROFILE_DIR = join(homedir(), '.career-ops-auth', 'linkedin', 'profile');
const JDS_DIR = 'jds';
const FEED_URL = 'https://www.linkedin.com/feed/';
const LOGIN_URL = 'https://www.linkedin.com/login';

// /feed is a heavy authenticated page. 30s was too tight whenever the browser
// launched cold behind a long-running earlier step (e.g. the semantic title
// check over ~2,000 titles), producing `page.goto: Timeout 30000ms exceeded`
// on a session that was perfectly valid — see the ensureSession() note below.
const FEED_TIMEOUT_MS = 90_000;

const SELECTORS = {
  // Card listing — `div[data-job-id]` is the canonical wrapper LinkedIn uses
  // for each job card on the search page. The previous "Dismiss button →
  // ancestor div[role='button']" XPath stopped matching when LinkedIn dropped
  // the per-card Dismiss control from the default search list.
  //
  // Around 2026-11-03 /jobs/search/ started redirecting to a redesigned
  // /jobs/search-results/ page: hashed class names, no data-job-id, no h1.
  // Cards there are `div[role=button][componentkey="job-card-component-ref-<id>"]`
  // (an inner div repeats the componentkey, hence the role filter). Both
  // layouts are matched in case LinkedIn is still A/B-testing the redesign.
  listingCard: 'div[data-job-id], div[role="button"][componentkey^="job-card-component-ref-"]',
  cardComponentKeyPrefix: 'job-card-component-ref-',
  cardJobsViewLink: 'a[href*="/jobs/view/"]',

  // Detail panel selectors. Primary uses dedicated CSS classes shipped with
  // the unified top-card; fallback handles older variants and the bare h1
  // case if LinkedIn renames the wrapper class again.
  panelTitle: '.job-details-jobs-unified-top-card__job-title h1, h1.t-24, h1',
  panelCompany: '.job-details-jobs-unified-top-card__company-name a, .job-details-jobs-unified-top-card__company-name',
  panelApply: 'a[aria-label*="Apply"]:not([aria-label*="Easy"]):not([aria-label*="continue"])',
  panelJdContent: '#job-details, .jobs-description__container, .jobs-box__html-content, [componentkey^="JobDetails_AboutTheJob_"]',
  // Redesigned layout: the panel title is the page's only /jobs/view/ link
  // (cards no longer link there).
  panelTitleRedesign: 'a[href*="/jobs/view/"]',
  panelMoreButton: '.jobs-description__footer-button button, button.jobs-description__footer-button',

  // Logged-in probe. Anchored on the nav href, not its aria-label: LinkedIn
  // renamed that item "My Network" -> "Network" around 2026-09-17, which made
  // every session read as expired (scans died for days on a valid login).
  // The href is stable and locale-independent; the aria-label variants stay as
  // fallbacks in case the nav markup changes again.
  loggedIn: 'a[href*="/mynetwork"], a[aria-label*="My Network"], a[aria-label^="Network"]',
};

// Redesigned layout: sections keyed by job id confirm the panel switched to
// the clicked card. Kept outside SELECTORS, which is passed whole into
// page.evaluate and must stay serializable.
//
// Until 2026-11-29 the JD section itself was keyed
// (`JobDetails_AboutTheJob_<id>`). From the 2026-11-30 scan on, LinkedIn gives
// it a random per-render UUID componentkey instead, so that selector matched
// nothing and every card was dropped as "No JD text" after the full wait. The
// neighbouring "About the company" section is still keyed by job id, so it is
// what now proves the panel belongs to this card; the JD is then located by
// its "About the job" <h2> (see readJdText below). The old key stays accepted
// in case LinkedIn is still A/B-testing.
const panelAboutForJob = id => `[componentkey="JobDetails_AboutTheJob_${id}"]`;
const panelKeyedForJob = id =>
  `${panelAboutForJob(id)}, [componentkey="JobDetails_AboutTheCompany_${id}"]`;
// How long to wait for the JD section's skeleton to fill with text. Only slow
// cards pay it; a loaded card resolves on the first poll.
const JD_TEXT_TIMEOUT_MS = 20_000;
// When the panel for this card has loaded but no JD section can be found at
// all, stop waiting after this long: a layout change should cost a few
// seconds per card, not the whole JD_TEXT_TIMEOUT_MS (the 2026-11-30 run spent
// ~25 extra minutes waiting on 230 cards that could never fill).
const JD_MISSING_TIMEOUT_MS = 5_000;

// Runs in the page. Returns the JD text for `id` ('' while it is still a
// skeleton or cannot be found). Self-contained so it can be serialized into
// page.evaluate / waitForFunction.
//   1. Old keyed section `JobDetails_AboutTheJob_<id>`.
//   2. Redesign (2026-11-30+): the <h2> reading "About the job", whose nearest
//      ancestor carrying a componentkey wraps the heading and the description.
//      Only trusted once the job-keyed "About the company" section is present,
//      so a stale panel never hands back another posting's description.
//   3. Classic-layout selectors (div[data-job-id] cards), passed in.
function readJdText({ id, classicSel }) {
  const clean = el => (el?.innerText || '').trim().replace(/^About the job\s*/, '').trim();
  if (id) {
    const keyed = document.querySelector(`[componentkey="JobDetails_AboutTheJob_${id}"]`);
    if (keyed) return clean(keyed);
    if (document.querySelector(`[componentkey="JobDetails_AboutTheCompany_${id}"]`)) {
      const heading = [...document.querySelectorAll('h2')]
        .find(h => /^\s*About the job\s*$/i.test(h.textContent || ''));
      const section = heading?.parentElement?.closest('[componentkey]');
      if (section) return clean(section);
    }
  }
  return classicSel ? clean(document.querySelector(classicSel)) : '';
}

// Runs in the page. True once a JD section for `id` exists, filled or still a
// skeleton — lets the caller tell "still loading" from "layout changed".
function hasJdSection({ id }) {
  if (document.querySelector(`[componentkey="JobDetails_AboutTheJob_${id}"]`)) return true;
  return [...document.querySelectorAll('h2')]
    .some(h => /^\s*About the job\s*$/i.test(h.textContent || ''));
}

// Builds a page expression calling one of the self-contained helpers above.
// A string expression (not a closure) because the helper must be shipped to
// the page whole; Playwright evaluates it the same way it does functions.
const inPage = (fn, arg) => `(${fn})(${JSON.stringify(arg)})`;

const NOISE_LABELS = new Set([
  'more', 'show more', 'see more',
  'less', 'show less', 'see less',
  'retry premium',
]);
const MIN_TITLE_LENGTH = 4;
const DEFAULT_DELAY_PAGES = [3000, 8000];
const DEFAULT_DELAY_SEARCHES = [5000, 15000];
const PAGE_SIZE = 25;
const DEFAULT_MAX_PAGES = 4;

// ── Browser singleton ───────────────────────────────────────────────
//
// Persistent contexts can't switch headless mid-life — `headless` is set at
// launch time. So we close-and-relaunch when transitioning between login
// (visible) and scanning (headless). The profile dir on disk persists across
// relaunches; only the live context closes.

let contextPromise = null;

async function getContext({ headless = true } = {}) {
  if (contextPromise) return contextPromise;
  mkdirSync(PROFILE_DIR, { recursive: true });
  contextPromise = (async () => {
    const ctx = await chromium.launchPersistentContext(PROFILE_DIR, {
      headless,
      viewport: { width: 1280, height: 900 },
      args: [
        '--disable-blink-features=AutomationControlled',
        '--no-first-run',
        '--no-default-browser-check',
      ],
    });
    await ctx.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    });
    return ctx;
  })();
  contextPromise.catch(() => { contextPromise = null; });
  return contextPromise;
}

async function closeContext() {
  if (!contextPromise) return;
  const p = contextPromise;
  contextPromise = null;
  try { await (await p).close(); } catch {}
}

// ── Session gate ────────────────────────────────────────────────────
//
// ensureSession() is called by fetch() before any scan work. If the persisted
// session is valid, returns immediately. If not, behavior depends on whether
// stdout is a TTY:
//   - TTY: launches the visible-browser login flow inline
//   - non-TTY (cron, /loop, CI): throws fast with a hint to run --login
//
// A singleton loginInProgress promise serializes parallel fetches: the first
// one detects the missing session and triggers login; the rest await the
// same promise and proceed once it resolves.

let loginInProgress = null;
let sessionCheck = null;

// Concurrent LinkedIn entries all call ensureSession() before scanning. Each
// used to open its own page and load /feed, so five configured searches meant
// five simultaneous authenticated feed loads against one persistent context.
// That routinely blew the navigation budget and failed *every* search with
// `page.goto: Timeout` while the saved session was still valid — the whole
// executive-level search channel going dark on an intermittent race.
//
// Verify once and share the result; a failure clears the singleton so the next
// caller (or the next run) retries rather than caching a transient timeout.
async function ensureSession() {
  if (!sessionCheck) {
    sessionCheck = verifySession()
      .catch(err => { sessionCheck = null; throw err; });
  }
  return sessionCheck;
}

async function verifySession() {
  // Fast path — current persistent context already has a live session.
  let ctx = await getContext({ headless: true });
  let page = await ctx.newPage();
  try {
    if (await checkSession(page)) return;
  } finally {
    await page.close();
  }

  // Session missing or expired.
  if (!process.stdin.isTTY) {
    throw new Error(
      'LinkedIn: not logged in (or session expired). ' +
      'This is a non-interactive run, so I cannot prompt for login. ' +
      'Run `node scan.mjs --login linkedin` from a terminal first.'
    );
  }

  if (!loginInProgress) {
    loginInProgress = doInteractiveLogin()
      .finally(() => { loginInProgress = null; });
  }
  await loginInProgress;
}

async function doInteractiveLogin() {
  // Close the headless context so we can relaunch as headed (visible).
  await closeContext();

  mkdirSync(PROFILE_DIR, { recursive: true });
  const headedCtx = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    viewport: { width: 1280, height: 900 },
    args: [
      '--disable-blink-features=AutomationControlled',
      '--no-first-run',
      '--no-default-browser-check',
    ],
  });
  await headedCtx.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });

  try {
    const page = await headedCtx.newPage();
    await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    console.log('\n╔══════════════════════════════════════════════════╗');
    console.log('║  Log in to LinkedIn in the browser window.       ║');
    console.log('║  Press ENTER here once you are logged in...      ║');
    console.log('╚══════════════════════════════════════════════════╝\n');
    await waitForEnter('');
    if (!await checkSession(page)) {
      throw new Error('LinkedIn: still not logged in after prompt — re-run --login linkedin to retry');
    }
    log('Session saved');
  } finally {
    await headedCtx.close();
  }

  // Profile is persisted on disk. Subsequent getContext() will lazy-launch
  // a fresh headless context using the saved cookies.
}

// ── Session ─────────────────────────────────────────────────────────

async function isLoggedIn(page) {
  const url = page.url();
  if (url.includes('/login') || url.includes('/uas/') || url.includes('/checkpoint/')) {
    return false;
  }
  return Boolean(await page.$(SELECTORS.loggedIn));
}

async function checkSession(page) {
  await page.goto(FEED_URL, { waitUntil: 'domcontentloaded', timeout: FEED_TIMEOUT_MS });
  await sleep(3000);
  return isLoggedIn(page);
}

// ── Helpers ─────────────────────────────────────────────────────────

const randomDelay = ([min, max]) => Math.floor(Math.random() * (max - min) + min);

// Defensive — if a user supplies a scalar/string for delay_pages or
// delay_searches and the standalone validator (test-linkedin-config.mjs)
// was skipped, randomDelay() would throw a destructuring TypeError mid-scan.
// Fall back to the default tuple instead so bad config degrades safely.
function normalizeDelayTuple(value, fallback) {
  if (
    Array.isArray(value) &&
    value.length === 2 &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    value[0] >= 0 &&
    value[0] <= value[1]
  ) return value;
  return fallback;
}

function log(msg) { console.log(`[linkedin] ${msg}`); }
function warn(msg) { console.warn(`[linkedin] ⚠ ${msg}`); }

function slugify(text) {
  const slug = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  if (slug) return slug;
  // Non-Latin titles (Japanese, Arabic, Cyrillic, etc.) strip to empty here.
  // Fall back to a stable short hash of the input so each unique title still
  // gets its own jds/<slug>.md file instead of every posting colliding on
  // jds/.md.
  const hash = createHash('sha1').update(String(text || '')).digest('hex').slice(0, 10);
  return `jd-${hash}`;
}

function yamlEscape(str) {
  const s = String(str ?? '').replace(/\n/g, ' ').trim();
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function unwrapRedirect(href) {
  const trimmed = (href || '').trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    // Validate the OUTER scheme first — a direct `javascript:`, `file:`, or
    // `data:` URL must never end up in JD frontmatter even when it doesn't
    // go through the redirect-unwrap path.
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (!u.hostname.includes('linkedin.com')) return u.toString();
    if (!u.pathname.includes('/safety/go')) return u.toString();
    const nested = u.searchParams.get('url');
    if (!nested) return u.toString();
    const decoded = decodeURIComponent(nested);
    const decodedUrl = new URL(decoded);
    // Validate the INNER scheme too — LinkedIn's redirect wrapper is what
    // attackers would target to smuggle non-web schemes into our pipeline.
    if (decodedUrl.protocol !== 'http:' && decodedUrl.protocol !== 'https:') {
      return '';
    }
    return decodedUrl.toString();
  } catch {
    // Unparseable URL — drop it rather than return the raw input, which
    // could be a `javascript:alert(1)` masquerading as text.
    return '';
  }
}

// ── Search URL construction ─────────────────────────────────────────

// LinkedIn's `f_TPR` parameter is the real time-posted filter — `r86400`
// (past 24h), `r604800` (past week), `r2592000` (past month). The previous
// implementation appended "posted in the past week" into the keyword string,
// which made every search a literal-keyword match against descriptive text
// and returned ~0 results. Path also corrected: `/jobs/search-results/`
// renders a blank shell on direct navigation; `/jobs/search/` is the real
// keyword-search entry point.
const DATE_POSTED_TPR = { '24': 'r86400', '2': 'r172800', 'Week': 'r604800', 'Month': 'r2592000' };

// f_WT filter codes for LinkedIn's Work Mode toggles.
const WORK_MODE_F_WT = { 'On-site': '1', 'Remote': '2', 'Hybrid': '3' };

function buildSearchUrl(entry) {
  const levels = Array.isArray(entry.experience_level) ? entry.experience_level : [];
  // experience_level is still concatenated as a keyword prefix rather than
  // mapped to LinkedIn's f_E filter codes. The keyword form broadens the
  // match (no semantic filter) but is not a real "Director-only" filter.
  // Keeping current behavior here to limit blast radius; a follow-up could
  // map ["Director"] → f_E=5, etc.
  const levelPrefix = levels.length ? `${levels.join(' or ')} ` : '';
  const keywords = `${levelPrefix}${entry.search}`;

  const params = new URLSearchParams({ keywords });
  if (DATE_POSTED_TPR[entry.date_posted]) {
    params.set('f_TPR', DATE_POSTED_TPR[entry.date_posted]);
  }
  if (entry.location) {
    params.set('location', entry.location);
  }
  if (entry.geo_id) {
    params.set('geoId', String(entry.geo_id));
  }
  if (entry.distance !== undefined && entry.distance !== null) {
    params.set('distance', String(entry.distance));
  }
  if (Array.isArray(entry.work_mode) && entry.work_mode.length) {
    const codes = entry.work_mode
      .map(mode => WORK_MODE_F_WT[mode])
      .filter(Boolean);
    if (codes.length) params.set('f_WT', codes.join(','));
  }
  return `https://www.linkedin.com/jobs/search/?${params}`;
}

// ── Page interaction primitives ─────────────────────────────────────

// The results list is its own scrollable pane, not the window, and LinkedIn
// only mounts the first ~7 of a page's 25 cards until that pane scrolls.
// Scrolling the window (the old behavior) left every search capped at 7 cards.
// The pane's class names are obfuscated and churn, so find it structurally:
// the nearest scrollable ancestor of a card. Scroll it in steps until the card
// count stops growing, then return to the top so card clicks start clean.
async function scrollToLoadResults(page) {
  let lastCount = -1;
  let stable = 0;
  for (let i = 0; i < 20 && stable < 2; i++) {
    await page.evaluate(sel => {
      let el = document.querySelector(sel)?.parentElement;
      while (el && el !== document.body) {
        const cs = getComputedStyle(el);
        if (/(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight) {
          el.scrollBy(0, 600);
          return;
        }
        el = el.parentElement;
      }
      window.scrollBy(0, 600);
    }, SELECTORS.listingCard);
    await sleep(randomDelay([500, 1000]));
    const count = await getCardCount(page);
    stable = count === lastCount ? stable + 1 : 0;
    lastCount = count;
  }
  await page.evaluate(sel => {
    let el = document.querySelector(sel)?.parentElement;
    while (el && el !== document.body) {
      if (el.scrollTop > 0) el.scrollTop = 0;
      el = el.parentElement;
    }
    window.scrollTo(0, 0);
  }, SELECTORS.listingCard);
  await sleep(1000);
}

async function getCardCount(page) {
  return page.evaluate(sel => document.querySelectorAll(sel).length, SELECTORS.listingCard);
}

async function getCardJobIds(page) {
  return page.evaluate(({ sel, prefix }) => [...document.querySelectorAll(sel)].map(c =>
    c.getAttribute('data-job-id') || (c.getAttribute('componentkey') || '').replace(prefix, '') || null
  ), { sel: SELECTORS.listingCard, prefix: SELECTORS.cardComponentKeyPrefix });
}

async function clickCard(page, index, jobId) {
  return page.evaluate(({ sel, link, idx, id, prefix }) => {
    // Locate the card by job id when known: the list can re-render while the
    // searches run, and an index taken earlier can then point at a different
    // card than the id the panel wait is keyed on.
    const byId = id
      ? document.querySelector(`div[data-job-id="${id}"], div[role="button"][componentkey="${prefix}${id}"]`)
      : null;
    const card = byId || document.querySelectorAll(sel)[idx];
    if (!card) return false;
    // Prefer the inner /jobs/view/ link — clicking the bare wrapper sometimes
    // hits a non-clickable parent on certain LinkedIn variants. The link click
    // still loads the right-pane detail without navigating.
    const a = card.querySelector(link);
    (a || card).click();
    return true;
  }, {
    sel: SELECTORS.listingCard, link: SELECTORS.cardJobsViewLink, idx: index,
    id: jobId || null, prefix: SELECTORS.cardComponentKeyPrefix,
  });
}

async function extractDetailFromPanel(page, jobId) {
  // Wait for the right-pane to populate before reading. LinkedIn sometimes
  // renders the panel shell before the company name DOM mounts (sponsored
  // placements especially), which produced empty-company entries in scans.
  // The redesigned layout has no panelCompany element, so also accept its
  // job-keyed sections — otherwise every card would burn the full timeout.
  const ready = jobId ? `${SELECTORS.panelCompany}, ${panelKeyedForJob(jobId)}` : SELECTORS.panelCompany;
  await page.waitForSelector(ready, { state: 'visible', timeout: 5000 }).catch(() => {});

  // Redesigned layout: the JD section mounts first as a grey skeleton (empty
  // placeholder bars, no text) and fills in later. The wait above passes on
  // the skeleton, so with five searches loading at once ~15-30% of cards were
  // read while still empty and dropped as "No JD text" (reproduced
  // 2026-11-12: 16/125 empty at read time, 15 of them full 10s later). Wait
  // for the section to hold text. The classic layout (div[data-job-id] cards)
  // is read directly, so it is not waited on.
  //
  // Two phases: after JD_MISSING_TIMEOUT_MS, keep waiting only if a JD
  // section exists at all (a skeleton still filling). If none does, the
  // layout no longer matches readJdText and the remaining wait cannot help.
  const isClassic = 'document.querySelector("div[data-job-id]")';
  const jdArg = { id: jobId || null, classicSel: null };
  const hasText = `!!${isClassic} || ${inPage(readJdText, jdArg)}.length > 0`;
  if (jobId) {
    const filled = await page.waitForFunction(hasText, undefined,
      { timeout: JD_MISSING_TIMEOUT_MS, polling: 250 }).then(() => true, () => false);
    if (!filled && await page.evaluate(inPage(hasJdSection, { id: jobId }))) {
      await page.waitForFunction(hasText, undefined,
        { timeout: JD_TEXT_TIMEOUT_MS - JD_MISSING_TIMEOUT_MS, polling: 250 }).catch(() => {});
    }
  }

  // Expand description if collapsed (best-effort; some panels render fully
  // expanded already, in which case the button isn't present).
  await page.evaluate(sel => {
    const btn = document.querySelector(sel);
    if (btn && typeof btn.click === 'function') btn.click();
  }, SELECTORS.panelMoreButton);
  await sleep(500);

  // Prefer the section tied to the clicked job, so a stale panel can never
  // hand back another posting's description under this job's id.
  const jdText = await page.evaluate(inPage(readJdText, { id: jobId || null, classicSel: SELECTORS.panelJdContent }));

  const detail = await page.evaluate(({ sel, noiseLabels, minLen }) => {
    // Redesigned layout: document.title is "<title> | <company> | LinkedIn"
    // and tracks the selected card — the company's only plain-text source.
    const docParts = document.title.split(' | ');
    const fromDocTitle = docParts.length >= 3 && docParts[docParts.length - 1].trim() === 'LinkedIn'
      ? { title: docParts.slice(0, -2).join(' | ').trim(), company: docParts[docParts.length - 2].trim() }
      : { title: '', company: '' };

    // Not folded into the panelTitle list: querySelector returns the first
    // match in document order, and the old layout's card links precede its h1.
    const titleEl = document.querySelector(sel.panelTitle) || document.querySelector(sel.panelTitleRedesign);
    let title = titleEl?.textContent?.trim() || fromDocTitle.title;
    if (noiseLabels.includes(title.toLowerCase()) || title.length < minLen) {
      title = '';
    }

    const companyEl = document.querySelector(sel.panelCompany);
    const company = companyEl?.textContent?.trim() || fromDocTitle.company;

    const applyEl = document.querySelector(sel.panelApply);
    const applicationUrl = applyEl?.href?.trim() ?? '';

    return { title, company, applicationUrl, url: window.location.href };
  }, {
    sel: SELECTORS, noiseLabels: [...NOISE_LABELS], minLen: MIN_TITLE_LENGTH,
  });
  return { ...detail, jdText };
}


// ── JD file writer ──────────────────────────────────────────────────

function saveJd(detail) {
  mkdirSync(JDS_DIR, { recursive: true });
  const slug = slugify(`${detail.company}-${detail.title}`);
  // Two different LinkedIn postings can share the same company+title (e.g.
  // multiple openings of "Engineering Manager" at the same company, or two
  // teams hiring for the same role). Hash the posting URL to give each one
  // a distinct file — falls back to the application URL or the slug itself
  // when no URL is available, so behavior remains deterministic.
  const unique = createHash('sha1')
    .update(detail.url || detail.applicationUrl || `${detail.company}-${detail.title}`)
    .digest('hex')
    .slice(0, 10);
  const filename = `${slug}-${unique}.md`;
  const filepath = join(JDS_DIR, filename);

  // Don't overwrite if the same posting was already saved (multiple keyword
  // searches may surface the same role; first save wins, scan-history dedups
  // subsequent hits). The per-posting hash ensures distinct postings don't
  // collide on the slug.
  if (existsSync(filepath)) return `${JDS_DIR}/${filename}`;

  const today = new Date().toISOString().slice(0, 10);
  const content = `---
title: ${yamlEscape(detail.title)}
company: ${yamlEscape(detail.company)}
url: ${yamlEscape(detail.url)}
application_url: ${yamlEscape(detail.applicationUrl || '')}
scraped: "${today}"
source: linkedin
---

# ${detail.title} — ${detail.company}

${detail.jdText}
`;
  writeFileSync(filepath, content, 'utf-8');
  return `${JDS_DIR}/${filename}`;
}

// ── Search execution ────────────────────────────────────────────────

// Job IDs already opened during this process. The configured searches overlap
// heavily (the same Director role surfaces under CTO, Director and VP
// keywords), so skipping a card another search already opened saves a
// click-and-wait per duplicate. Searches run concurrently; whichever claims an
// ID first reports it.
const seenJobIds = new Set();

async function runSearch(page, entry) {
  const max = entry.max_results || DEFAULT_MAX_PAGES * PAGE_SIZE;
  const maxPages = entry.max_pages || DEFAULT_MAX_PAGES;
  const delayPages = normalizeDelayTuple(entry.delay_pages, DEFAULT_DELAY_PAGES);
  const url = buildSearchUrl(entry);

  log(`Search: ${entry.search}`);

  const accepted = [];
  const seenInSearch = new Set();

  // Paginate by URL (`start` offset) rather than clicking "Page N" buttons:
  // those only render at the bottom of the scrolled list pane, so the old
  // button-click pagination never found them and every search stopped at page 1.
  for (let pageNum = 1; pageNum <= maxPages && accepted.length < max; pageNum++) {
    const start = (pageNum - 1) * PAGE_SIZE;
    const pageUrl = start ? `${url}&start=${start}` : url;
    log(`Page ${pageNum}`);
    // With five searches loading concurrently, a later page sometimes reports
    // zero cards because the list hasn't mounted yet, which ended 4 of 5
    // searches at page 2 on the first paginated run even though every search
    // had 99-100+ results. Wait for a card explicitly and retry the page once
    // before treating an empty list as the real end of results.
    let jobIds = [];
    for (let attempt = 1; attempt <= 2 && jobIds.length === 0; attempt++) {
      await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await sleep(randomDelay(delayPages));
      await page.waitForSelector(SELECTORS.listingCard, { timeout: 15000 }).catch(() => {});
      await scrollToLoadResults(page);
      jobIds = await getCardJobIds(page);
      if (jobIds.length === 0 && attempt === 1) warn(`  Page ${pageNum} empty, retrying once`);
    }

    const cardCount = jobIds.length;
    log(`Found ${cardCount} cards`);
    // Past the last page LinkedIn renders an empty list (or repeats the final
    // page), so stop once a page brings nothing new.
    if (cardCount === 0 || jobIds.every(id => seenInSearch.has(id))) break;

    for (let i = 0; i < cardCount; i++) {
      if (accepted.length >= max) break;

      const jobId = jobIds[i];
      if (jobId) {
        if (seenInSearch.has(jobId)) continue;
        seenInSearch.add(jobId);
        if (seenJobIds.has(jobId)) continue;
        seenJobIds.add(jobId);
      }

      if (!await clickCard(page, i, jobId)) {
        warn(`  ✗ Could not click card ${i}`);
        continue;
      }
      await sleep(randomDelay(delayPages));

      const detail = await extractDetailFromPanel(page, jobId);
      if (!detail.title) {
        warn(`  ✗ No title on card ${i}`);
        continue;
      }
      if (!detail.company) {
        warn(`  ✗ No company on card ${i}: ${detail.title}`);
        continue;
      }
      detail.applicationUrl = unwrapRedirect(detail.applicationUrl);
      // The redesigned search URL carries per-visit tracking tokens (eBP,
      // refId, trackingId), which would change saveJd's hash every scan and
      // put a throwaway link in report headers. The job id is the stable part.
      if (jobId) detail.url = `https://www.linkedin.com/jobs/view/${jobId}/`;

      if (!detail.jdText) {
        warn(`  ✗ No JD text: ${detail.title}`);
        continue;
      }

      // Persist JD file and return metadata pointing at it
      const jdFile = saveJd(detail);
      accepted.push({
        title: detail.title,
        url: `local:${jdFile}`,
        company: detail.company || '',
        location: '',
        // Stash original LinkedIn URL for downstream tooling that can use it
        _linkedin_url: detail.url,
        _application_url: detail.applicationUrl,
      });
      log(`  ✓ ${detail.title} — ${detail.company}`);
    }
  }

  return accepted;
}

// ── Login flow ──────────────────────────────────────────────────────

function waitForEnter(promptText) {
  return new Promise(resolve => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.question(promptText, () => { rl.close(); resolve(); });
  });
}

// `--login linkedin` entrypoint. Mostly a power-user shortcut now — fetch()
// will trigger the same flow inline when running interactively. Useful for
// re-warming the session before a long unattended run, or for verifying
// auth without kicking off any scans.
async function login() {
  // Fail fast in non-interactive sessions (CI, cron, headless agents). The
  // login flow requires a human to enter credentials at the browser prompt,
  // so attempting it without a TTY would just hang on stdin until killed.
  if (!process.stdin.isTTY) {
    warn('LinkedIn: --login requires an interactive terminal. Run it locally in a TTY session.');
    return false;
  }
  if (loginInProgress) {
    await loginInProgress;
    return true;
  }
  try {
    loginInProgress = doInteractiveLogin()
      .finally(() => { loginInProgress = null; });
    await loginInProgress;
    return true;
  } catch (err) {
    warn(err.message);
    return false;
  }
}

// ── Provider exports ────────────────────────────────────────────────

export default {
  id: 'linkedin',

  // The user's `search` keyword IS the positive filter — LinkedIn's server
  // already returned only matching results. Re-applying the global
  // title_filter.positive on top would double-filter and silently drop
  // legitimate matches whose titles don't contain the literal keyword
  // (e.g. searching "Director of Engineering" returns "Director, Engineering"
  // — same role, different punctuation, blocked by literal substring match).
  // The negative list still applies — those are hard rejects regardless of
  // how the result was sourced.
  bypassPositiveFilter: true,

  detect() { return null; },

  async fetch(entry, _ctx) {
    if (!entry.search) {
      throw new Error(`linkedin: entry ${entry.name} missing 'search' (the keyword query)`);
    }

    // Block until we have a valid session — this triggers the inline login
    // flow on TTY runs, or fails fast on cron/CI runs. Concurrent LinkedIn
    // fetches share a single in-flight login via the loginInProgress promise.
    await ensureSession();

    const ctx = await getContext({ headless: true });
    const page = await ctx.newPage();
    try {
      return await runSearch(page, entry);
    } finally {
      await page.close();
    }
  },

  async login() {
    try {
      return await login();
    } finally {
      await closeContext();
    }
  },

  async cleanup() {
    await closeContext();
  },
};
