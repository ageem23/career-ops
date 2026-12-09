// The morning brief the 04:00 nightly job writes (morning-brief.mjs at the repo
// root → {DATA_ROOT}/data/nightly-briefs/{YYYY-MM-DD}.json). Pure helpers, so the
// route stays a thin fs wrapper and the choices below are testable.

const BRIEF_FILE = /^(\d{4}-\d{2}-\d{2})\.json$/;

/** The newest brief file name, or null. Names sort by date because they are ISO dates. */
export function latestBriefFile(names) {
  const briefs = names.filter((n) => BRIEF_FILE.test(n)).sort();
  return briefs.length ? briefs[briefs.length - 1] : null;
}

/** Local calendar date (YYYY-MM-DD) of a Date. */
export function localDate(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Whether the brief is this morning's. A brief from an earlier day means the
 * 04:00 job did not write one today (machine asleep, job failed), and the card
 * says so rather than presenting an old night as last night.
 */
export function briefFreshness(briefDate, now = new Date()) {
  const today = localDate(now);
  if (briefDate === today) return { current: true, daysOld: 0 };
  const [y, m, d] = String(briefDate).split("-").map(Number);
  const then = new Date(y, m - 1, d);
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const daysOld = Number.isFinite(then.getTime()) ? Math.round((midnight - then) / 86_400_000) : null;
  return { current: false, daysOld };
}

/**
 * What the card needs. Drops the full health-check list (thousands of lines on
 * a long-lived tracker, kept in the file only to diff the next morning against)
 * and refuses a file that is not a brief.
 */
export const MAX_NEW_WARNINGS = 20;

const VERDICTS = new Set(["false_alarm", "resolved", "needs_you", "unclear"]);
const MAX_FIRST_PASS = 12;

/**
 * The nightly first pass (morning-brief.mjs parseFirstPass): one verdict per
 * investigated issue. Model-written text, so it is re-checked here and shown as
 * text only. Items the candidate should act on come first.
 */
export function slimFirstPass(raw) {
  if (!Array.isArray(raw)) return null;
  const str = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
  const rank = { needs_you: 0, unclear: 1, resolved: 2, false_alarm: 3 };
  return raw
    .filter((e) => e && Number.isInteger(e.item) && VERDICTS.has(e.verdict))
    .slice(0, MAX_FIRST_PASS)
    .map((e) => ({
      item: e.item,
      verdict: e.verdict,
      title: str(e.title, 160),
      evidence: str(e.evidence, 900),
      fix: str(e.fix, 900),
      issueText: str(e.issue?.text, 600),
      level: e.issue?.level === "error" ? "error" : "warn",
      // The flagged issues this verdict answers, so the card lists the rest
      // (beyond the nightly investigation cap) separately.
      coveredTexts: (Array.isArray(e.coveredTexts) ? e.coveredTexts : [e.issue?.text]).filter((t) => typeof t === "string"),
    }))
    .sort((a, b) => rank[a.verdict] - rank[b.verdict] || a.item - b.item);
}

/** Whether a first-pass verdict still needs the candidate. */
export function isOpenVerdict(verdict) {
  return verdict === "needs_you" || verdict === "unclear";
}

export function slimBrief(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.date !== "string" || !Array.isArray(raw.runs)) return null;
  const { health = {}, ...rest } = raw;
  // A mass event (a moved reports/ folder) can make thousands of warnings new
  // at once. The card shows the count and a few examples, never the whole list.
  const newWarnings = Array.isArray(health.newWarnings) ? health.newWarnings : [];
  return {
    ...rest,
    issues: Array.isArray(raw.issues) ? raw.issues : [],
    topPicks: Array.isArray(raw.topPicks) ? raw.topPicks : [],
    nextBest: Array.isArray(raw.nextBest) ? raw.nextBest : [],
    notCompleted: Array.isArray(raw.notCompleted) ? raw.notCompleted : [],
    firstPass: slimFirstPass(raw.firstPass),
    health: {
      ran: Boolean(health.ran),
      baseline: Boolean(health.baseline),
      newWarnings: newWarnings.slice(0, MAX_NEW_WARNINGS),
      newWarningCount: newWarnings.length,
      recurringCount: Number(health.recurringCount) || 0,
    },
  };
}
