/**
 * network-ties.mjs — what filed deep research says about your network
 * (personal Network extension). Pure, no I/O.
 *
 * Your contacts never go into a research prompt. Instead, once research is
 * filed, two local checks run against it:
 *   1. the companies the review says are tied to this one (parent,
 *      acquisitions, former names…) are looked up in your network by
 *      network.mjs, like the company itself is;
 *   2. the research text is scanned for the names of your connections
 *      (everyone but the people you skipped).
 */

/** @typedef {import("./network-view.mjs").NetworkPerson} NetworkPerson */
/** @typedef {{ name: string, relation: string }} RelatedCompany */
/** @typedef {{ key: string, name: string, linkedin: string, closeness: string, now: string }} NamedContact */

const fold = (s) => String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();

const SUFFIX = /\b(incorporated|inc|llc|ltd|limited|corp|corporation|co|company|gmbh|plc|group|holdings)\b/g;
const companyKey = (s) => fold(s).replace(/[^a-z0-9 ]+/g, " ").replace(SUFFIX, " ").replace(/\s+/g, " ").trim();

/**
 * The related companies worth a lookup: named, deduplicated, and not just
 * another spelling of the company itself (the Outreach card covers that one).
 * @param {string} company
 * @param {RelatedCompany[] | undefined} related
 * @returns {RelatedCompany[]}
 */
export function relatedToCheck(company, related) {
  const self = companyKey(company);
  const seen = new Set(self ? [self] : []);
  const out = [];
  for (const r of related ?? []) {
    const k = companyKey(r?.name);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push({ name: String(r.name).trim(), relation: String(r.relation ?? "").trim() });
  }
  return out;
}

/**
 * "First Last" as it would appear in prose: LinkedIn display names carry
 * credentials, pronouns, maiden names and emoji ("Kylie Hoza, PMP®",
 * "Rachel (Holden) Cotter", "🔆Kim Groshek"). "" when there is no usable
 * first and last name (a bare "Katie S." would match too much).
 * @param {Pick<NetworkPerson, "name" | "first_name" | "last_name">} p
 */
export function proseName(p) {
  const clean = (s) =>
    fold(s)
      .replace(/\(.*?\)/g, " ")
      .replace(/,.*$/, "")
      .replace(/[^a-z' -]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  let first = clean(p.first_name);
  let last = clean(p.last_name);
  if (!first || !last) {
    const parts = clean(p.name).split(" ");
    if (parts.length < 2) return "";
    first = parts[0];
    last = parts[parts.length - 1];
  }
  first = first.split(" ")[0];
  last = last.split(" ").pop() ?? "";
  if (first.length < 2 || last.length < 2) return "";
  return `${first} ${last}`;
}

/**
 * Connections you haven't skipped whose name appears in the text, closest first. A
 * name match is a lead to check, not proof it is the same person.
 * @param {string} text
 * @param {NetworkPerson[]} people
 * @returns {NamedContact[]}
 */
export function contactsNamedIn(text, people) {
  // Possessives ("Ravi Patel's team") still match; O'Driscoll keeps its apostrophe.
  const hay = ` ${fold(text).replace(/’/g, "'").replace(/'s\b/g, "").replace(/[^a-z']+/g, " ")} `;
  if (!hay.trim()) return [];
  /** @type {NamedContact[]} */
  const out = [];
  for (const p of people) {
    if (p.closeness === "skip") continue;
    const n = proseName(p);
    if (!n || !hay.includes(` ${n.replace(/-/g, " ")} `)) continue;
    out.push({ key: p.key, name: p.name, linkedin: p.linkedin, closeness: p.closeness, now: [p.position, p.company].filter(Boolean).join(" at ") });
  }
  const rank = (c) => ({ close: 0, know: 1, contact: 2 })[c] ?? 3;
  return out.sort((a, b) => rank(a.closeness) - rank(b.closeness) || a.name.localeCompare(b.name));
}
