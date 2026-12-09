// linkedin-profile-reader.mjs — the browser half of network-read.mjs (personal extension).
//
// Opens the same signed-in LinkedIn session the job scan uses
// (providers/linkedin.mjs: the persistent profile at
// ~/.career-ops-auth/linkedin/profile, same launch options) and reads one
// Experience page at a time as plain text. It decides nothing: network-read.mjs
// classifies what it returns and writes the records.
//
// Never logs in. A missing or expired session is reported, not prompted for,
// even on a TTY: the nightly job runs where nobody can press ENTER (see the
// 2026-09-17 note in modes/_custom.md). Log in with `node scan.mjs --login linkedin`.
//
// Not under providers/: scan.mjs loads every providers/*.mjs as a job source.
//
// The persistent profile allows one browser at a time, so this must not run
// while scan.mjs is scanning LinkedIn; the nightly script runs it after.

import { chromium } from 'playwright';
import { mkdirSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';

const PROFILE_DIR = join(homedir(), '.career-ops-auth', 'linkedin', 'profile');
const FEED_URL = 'https://www.linkedin.com/feed/';
const FEED_TIMEOUT_MS = 90_000;
const PAGE_TIMEOUT_MS = 45_000;
// How long to wait for the Experience list to show a date line.
const CONTENT_TIMEOUT_MS = 25_000;
// Same logged-in probe as providers/linkedin.mjs.
const LOGGED_IN = 'a[href*="/mynetwork"], a[aria-label*="My Network"], a[aria-label^="Network"]';

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const between = (min, max) => Math.floor(min + Math.random() * (max - min));

/**
 * @returns {Promise<{
 *   checkSession: () => Promise<boolean>,
 *   read: (url: string) => Promise<{ finalUrl: string, status: number, text: string, error?: string }>,
 *   close: () => Promise<void>,
 * }>}
 */
export async function openProfileReader({ headed = false } = {}) {
  mkdirSync(PROFILE_DIR, { recursive: true });
  // Mirrors getContext() in providers/linkedin.mjs, so the job scan and the
  // profile reads look the same to LinkedIn: one browser profile, one setup.
  const ctx = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: !headed,
    viewport: { width: 1280, height: 900 },
    args: ['--disable-blink-features=AutomationControlled', '--no-first-run', '--no-default-browser-check'],
  });
  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });
  const page = await ctx.newPage();

  return {
    async checkSession() {
      await page.goto(FEED_URL, { waitUntil: 'domcontentloaded', timeout: FEED_TIMEOUT_MS });
      await pause(3000);
      const url = page.url();
      if (/\/(?:login|uas|checkpoint|authwall)\b/.test(url)) return false;
      return Boolean(await page.$(LOGGED_IN));
    },

    async read(url) {
      let status = 0;
      try {
        const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS });
        status = res?.status() ?? 0;
      } catch (err) {
        return { finalUrl: page.url(), status, text: '', error: /timeout/i.test(err.message) ? 'timed out' : err.message.split('\n')[0] };
      }
      // Wait for a date line ("2019 - Present", "Jan 2020 – Mar 2023") or a
      // not-found page; a timeout is not an error, the text is read anyway and
      // network-read.mjs decides what it was.
      await page.waitForFunction(() => {
        const t = (document.querySelector('main') ?? document.body)?.innerText ?? '';
        return /\b\d{4}\s*[-–—]\s*(?:present|\w{3,9}\.?\s+\d{4}|\d{4})/i.test(t) || /doesn.t exist|not available|page not found/i.test(t);
      }, null, { timeout: CONTENT_TIMEOUT_MS, polling: 1000 }).catch(() => {});
      // Scroll through the list the way a reader would, so lazily rendered
      // roles further down are in the text.
      for (let i = 0; i < 4; i++) {
        await page.mouse.wheel(0, between(500, 900)).catch(() => {});
        await pause(between(1200, 2800));
      }
      const text = await page.evaluate(() => (document.querySelector('main') ?? document.body)?.innerText ?? '').catch(() => '');
      return { finalUrl: page.url(), status, text };
    },

    async close() {
      try { await ctx.close(); } catch {}
    },
  };
}
