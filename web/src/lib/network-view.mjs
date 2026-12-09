/**
 * network-view.mjs — pure helpers for the Network page (personal extension).
 *
 * The data and every rule about it (keys, merge, history state, lookup) live in
 * the root network.mjs; the page reads `network.mjs list --json` and writes
 * through /api/network, which calls the same script. This module only labels,
 * counts and filters what that script returned. No I/O.
 */

/**
 * @typedef {{
 *   id: number, key: string, company: string, title: string, start: string, end: string,
 *   current: string, source: string, source_url: string, status: string, added: string, evidence?: string
 * }} EmployerRow
 * @typedef {{
 *   key: string, name: string, linkedin: string, closeness: string, history_complete: string,
 *   company: string, position: string, connected_on: string, in_export: string, notes: string,
 *   first_seen: string, updated: string, first_name: string, last_name: string, last_contacted: string,
 *   profile_read?: string, profile_read_on?: string, profile_read_note?: string,
 *   history_state: string, history: EmployerRow[]
 * }} NetworkPerson
 */

export const CONTACT_FILTERS = [
  { value: "any", label: "Any contact" },
  { value: "never", label: "Never contacted" },
  { value: "contacted", label: "Contacted" },
];

export const SORTS = [
  { value: "name", label: "Last name", firstDir: "asc" },
  { value: "company", label: "Company", firstDir: "asc" },
  { value: "connected", label: "Connected", firstDir: "desc" },
  { value: "contacted", label: "Last contacted", firstDir: "desc" },
];

const NAME_SUFFIX = /^(?:jr|sr|ii|iii|iv|v|phd|md|mba|cpa|pmp|esq|pe|cfa|csm|psm)\.?$/i;

/**
 * Last name for sorting: the export's Last Name column when the row has it
 * (re-import fills it), else the last word of the display name with
 * credentials ("Jane Doe, PMP", "John Smith Jr.") and emoji removed.
 * @param {NetworkPerson} p
 */
export function lastNameKey(p) {
  const fromExport = String(p.last_name ?? "").split(",")[0].trim();
  if (fromExport) return fromExport.toLowerCase();
  const words = String(p.name ?? "")
    .split(",")[0]
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^\p{L}\p{M}'’.\- ]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  while (words.length > 1 && NAME_SUFFIX.test(words.at(-1) ?? "")) words.pop();
  return (words.at(-1) ?? "").toLowerCase();
}

/** @param {NetworkPerson} p @param {string} sort */
function sortValue(p, sort) {
  if (sort === "company") return (p.company || "").toLowerCase();
  if (sort === "connected") return p.connected_on || "";
  if (sort === "contacted") return p.last_contacted || "";
  return lastNameKey(p);
}

/**
 * Sorted copy. Blank values (no company, never contacted) always sort last,
 * whichever way the column points; ties fall back to last name, then name.
 * @param {NetworkPerson[]} people @param {string} sort @param {"asc" | "desc"} dir
 */
export function sortPeople(people, sort = "name", dir = "asc") {
  const sign = dir === "desc" ? -1 : 1;
  return [...people].sort((a, b) => {
    const va = sortValue(a, sort);
    const vb = sortValue(b, sort);
    if (!va !== !vb) return va ? -1 : 1;
    const primary = va.localeCompare(vb) * sign;
    return primary || lastNameKey(a).localeCompare(lastNameKey(b)) || a.name.localeCompare(b.name);
  });
}

export const CLOSENESS_OPTIONS = [
  { value: "close", label: "Close", key: "c" },
  { value: "know", label: "Know them", key: "k" },
  // A connection you keep but don't know: listed, never skipped, not a referral lead.
  { value: "contact", label: "Contact", key: "o" },
  { value: "skip", label: "Skip", key: "s" },
  { value: "unreviewed", label: "Unreviewed", key: "" },
];

export const CLOSENESS_FILTERS = [
  { value: "active", label: "All but skipped" },
  { value: "unreviewed", label: "Unreviewed" },
  { value: "close", label: "Close" },
  { value: "know", label: "Know them" },
  { value: "contact", label: "Contact" },
  { value: "skip", label: "Skip" },
];

export const HISTORY_FILTERS = [
  { value: "any", label: "Any history" },
  { value: "not-started", label: "Not started" },
  { value: "needs-review", label: "Needs review" },
  { value: "started", label: "Started" },
  { value: "complete", label: "Complete" },
  // Not a history state: the nightly profile read (network-read.mjs) failed or
  // was cut off for these people, and it never retries. Paste them by hand.
  { value: "read-failed", label: "Auto-read failed" },
];

/** The nightly read failed or was interrupted: do this one by hand. @param {NetworkPerson} p */
export const readFailed = (p) => p.profile_read === "failed" || p.profile_read === "reading";

/** @param {NetworkPerson} p @param {string} history */
function matchesHistory(p, history) {
  if (history === "any") return true;
  if (history === "read-failed") return readFailed(p);
  return p.history_state === history;
}

/** @param {string} value */
export function closenessLabel(value) {
  return CLOSENESS_OPTIONS.find((o) => o.value === value)?.label ?? "Unreviewed";
}

/** @param {string} value */
export function historyLabel(value) {
  return HISTORY_FILTERS.find((o) => o.value === value)?.label ?? value;
}

/** Badge tone for a history state. @param {string} state */
export function historyTone(state) {
  if (state === "complete") return "good";
  if (state === "needs-review") return "warn";
  if (state === "started") return "info";
  return "muted";
}

/** @param {NetworkPerson} p @param {string} closeness */
function matchesCloseness(p, closeness) {
  const c = p.closeness || "unreviewed";
  if (closeness === "active") return c !== "skip";
  return c === closeness;
}

/** @param {NetworkPerson} p @param {string} contact */
function matchesContact(p, contact) {
  if (contact === "never") return !p.last_contacted;
  if (contact === "contacted") return Boolean(p.last_contacted);
  return true;
}

/**
 * @param {NetworkPerson[]} people
 * @param {{ closeness?: string, history?: string, contact?: string, query?: string }} filters
 */
export function filterPeople(people, { closeness = "active", history = "any", contact = "any", query = "" } = {}) {
  const q = query.trim().toLowerCase();
  return people.filter((p) => {
    if (!matchesCloseness(p, closeness)) return false;
    if (!matchesHistory(p, history)) return false;
    if (!matchesContact(p, contact)) return false;
    if (!q) return true;
    const hay = [p.name, p.company, p.position, p.notes, ...p.history.filter((h) => h.status !== "rejected").map((h) => h.company)]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
}

/**
 * Counts for the filter chips. Closeness counts ignore the history filter and
 * history counts respect the closeness filter, so "Close + Not started" reads
 * straight off the chips.
 * @param {NetworkPerson[]} people
 * @param {string} closeness
 */
export function filterCounts(people, closeness = "active") {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const f of CLOSENESS_FILTERS) counts[`c:${f.value}`] = people.filter((p) => matchesCloseness(p, f.value)).length;
  const inCloseness = people.filter((p) => matchesCloseness(p, closeness));
  for (const f of HISTORY_FILTERS) {
    counts[`h:${f.value}`] = inCloseness.filter((p) => matchesHistory(p, f.value)).length;
  }
  for (const f of CONTACT_FILTERS) counts[`k:${f.value}`] = inCloseness.filter((p) => matchesContact(p, f.value)).length;
  return counts;
}

/**
 * The people triage walks through: unreviewed, in the export, most recently
 * connected first (recent connections are the ones you remember best).
 * @param {NetworkPerson[]} people
 */
export function triageQueue(people) {
  return people
    .filter((p) => (p.closeness || "unreviewed") === "unreviewed" && p.in_export === "yes")
    .sort((a, b) => (b.connected_on || "").localeCompare(a.connected_on || "") || a.name.localeCompare(b.name));
}

/** "2016–2021", "2021–now", "" @param {Pick<EmployerRow, "start" | "end" | "current">} h */
export function employerYears(h) {
  if (!h.start && !h.end) return h.current === "yes" ? "now" : "";
  return `${h.start || "?"}–${h.end || (h.current === "yes" ? "now" : "?")}`;
}

/** Employer rows the panel shows, current first; rejected ones separately. @param {EmployerRow[]} rows */
export function splitEmployers(rows) {
  const live = rows.filter((h) => h.status !== "rejected");
  return {
    live: live.sort((a, b) => (b.current === "yes" ? 1 : 0) - (a.current === "yes" ? 1 : 0) || (b.start || "").localeCompare(a.start || "") || a.id - b.id),
    rejected: rows.filter((h) => h.status === "rejected"),
  };
}

/** Same as `profileKey` in network.mjs for the one thing the page needs: a profile URL to open. @param {string} url */
export function profileHref(url) {
  const raw = String(url ?? "").trim();
  if (!raw) return "";
  const href = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const u = new URL(href);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
  } catch {
    return "";
  }
}

/**
 * Shift-click selection: the selection after clicking `target` with Shift
 * held, given the last box clicked (`anchor`) and the rows in the order shown.
 * Every row from anchor to target takes the clicked box's new state, so a
 * shift-click can select a range or clear one. With no anchor in view, only
 * the clicked row changes.
 * @param {Set<string>} selected
 * @param {string[]} keys the shown rows, in display order
 * @param {string | null} anchor
 * @param {string} target
 * @returns {Set<string>}
 */
export function selectRange(selected, keys, anchor, target) {
  const next = new Set(selected);
  const on = !selected.has(target);
  const a = anchor == null ? -1 : keys.indexOf(anchor);
  const b = keys.indexOf(target);
  const range = a === -1 || b === -1 ? [target] : keys.slice(Math.min(a, b), Math.max(a, b) + 1);
  for (const k of range) {
    if (on) next.add(k);
    else next.delete(k);
  }
  return next;
}
