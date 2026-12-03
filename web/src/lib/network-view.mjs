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
 *   current: string, source: string, source_url: string, status: string, added: string
 * }} EmployerRow
 * @typedef {{
 *   key: string, name: string, linkedin: string, closeness: string, history_complete: string,
 *   company: string, position: string, connected_on: string, in_export: string, notes: string,
 *   first_seen: string, updated: string, history_state: string, history: EmployerRow[]
 * }} NetworkPerson
 */

export const CLOSENESS_OPTIONS = [
  { value: "close", label: "Close", key: "c" },
  { value: "know", label: "Know them", key: "k" },
  { value: "skip", label: "Skip", key: "s" },
  { value: "unreviewed", label: "Unreviewed", key: "" },
];

export const CLOSENESS_FILTERS = [
  { value: "active", label: "All but skipped" },
  { value: "unreviewed", label: "Unreviewed" },
  { value: "close", label: "Close" },
  { value: "know", label: "Know them" },
  { value: "skip", label: "Skip" },
];

export const HISTORY_FILTERS = [
  { value: "any", label: "Any history" },
  { value: "not-started", label: "Not started" },
  { value: "needs-review", label: "Needs review" },
  { value: "started", label: "Started" },
  { value: "complete", label: "Complete" },
];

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

/**
 * @param {NetworkPerson[]} people
 * @param {{ closeness?: string, history?: string, query?: string }} filters
 */
export function filterPeople(people, { closeness = "active", history = "any", query = "" } = {}) {
  const q = query.trim().toLowerCase();
  return people.filter((p) => {
    if (!matchesCloseness(p, closeness)) return false;
    if (history !== "any" && p.history_state !== history) return false;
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
    counts[`h:${f.value}`] = f.value === "any" ? inCloseness.length : inCloseness.filter((p) => p.history_state === f.value).length;
  }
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

/** "2016–2021", "2021–now", "" @param {EmployerRow} h */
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
