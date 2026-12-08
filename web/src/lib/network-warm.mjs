/**
 * network-warm.mjs — people you know at a company, for the application page's
 * Outreach card and the contacto prompt (Network page, personal extension).
 *
 * The data is `node network.mjs lookup --company X --json`: only people you
 * marked close or know-them, and only employer rows you confirmed. Someone who
 * works there now can refer you; someone who worked there before can introduce
 * you to the people they still know there.
 *
 * Your notes about a person stay on this machine: they are shown in the card,
 * never written into the prompt. Pure (no I/O).
 */

/**
 * @typedef {{ key: string, name: string, linkedin: string, closeness: string, notes: string, last_contacted: string,
 *             company: string, title: string, start: string, end: string, source: string, match: string }} WarmHit
 * @typedef {{ company: string, current: WarmHit[], past: WarmHit[] }} WarmLeads
 */

/** @param {WarmLeads | null | undefined} leads */
export function hasWarmLeads(leads) {
  return Boolean(leads && (leads.current.length || leads.past.length));
}

/** "2014–2018", "2016–now", "" @param {Pick<WarmHit, "start" | "end">} h @param {boolean} current */
export function hitYears(h, current) {
  if (!h.start && !h.end) return "";
  return `${h.start || "?"}–${h.end || (current ? "now" : "?")}`;
}

/** @param {WarmHit} h @param {boolean} current */
function personLine(h, current) {
  const role = [h.title, hitYears(h, current)].filter(Boolean).join(", ");
  const tie = h.closeness === "close" ? "close contact" : "I know them";
  const at = h.match === "exact" ? "" : ` (listed as "${h.company}")`;
  return `- ${h.name}${role ? ` — ${role}` : ""}${at} (${tie}) — ${h.linkedin || "no profile link on file; find them on LinkedIn"}`;
}

/**
 * The prompt section naming the people you already know at the company and
 * how Claude should use each one. "" when there is nobody.
 * @param {WarmLeads | null | undefined} leads
 * @param {string} company as the application names it
 */
export function warmLeadsSection(leads, company) {
  if (!leads || !hasWarmLeads(leads)) return "";
  const out = [
    `### 0. People I already know at ${company}`,
    "",
    "These are my own LinkedIn connections, from my records, not research leads. They are already connected to me, so each gets a LinkedIn message (not a connection request): keep it under 500 characters. They come before any cold target in your sequencing recommendation.",
    "",
  ];
  if (leads.current.length) {
    out.push("**Work there now:**", ...leads.current.map((h) => personLine(h, true)), "");
  }
  if (leads.past.length) {
    out.push("**Worked there before:**", ...leads.past.map((h) => personLine(h, false)), "");
  }
  out.push("How to use them:");
  if (leads.current.length) {
    out.push(
      "- Someone who works there now: check on LinkedIn that they are still there. If they are, draft a direct referral ask: one line acknowledging we know each other, one line on why this role fits me, then ask plainly whether they would refer me or pass my CV to the hiring manager. If they are on the hiring team themselves, say so in your sequencing recommendation. This overrides the Peer rule about never asking for a referral: the relationship already exists.",
    );
  }
  if (leads.past.length) {
    out.push(
      "- Someone who worked there before: don't ask them for a referral, since they have left. Draft a short message asking whether they still know anyone on the team, the hiring manager or the recruiter, and whether they would introduce me. When one of your section 1 targets overlapped with them there, name that person in the message.",
    );
  }
  out.push(
    "- Put `[how we know each other]` where the message needs our shared history. Never invent how we met or what we worked on.",
    "- Their names come from my LinkedIn export: use them exactly as written above, and still write the section 2 lock-in line for each.",
    '- In section 5, add one task line for each, with the contact type "Referral" for someone who works there now and "Intro" for someone who worked there before.',
  );
  return out.join("\n");
}

/**
 * The contacto prompt with the section added before its "### 1." heading, so
 * Claude reads it before identifying targets. Unchanged when there is nobody
 * or no prompt; appended at the end if the template has no "### 1." heading.
 * @param {string} prompt from contactoPromptFor
 * @param {WarmLeads | null | undefined} leads
 * @param {string} company
 */
export function addWarmLeads(prompt, leads, company) {
  const section = warmLeadsSection(leads, company);
  if (!prompt || !section) return prompt;
  const lines = prompt.split("\n");
  const at = lines.findIndex((l) => /^###\s+1\./.test(l.trim()));
  if (at === -1) return `${prompt}\n\n---\n\n${section}`;
  return [...lines.slice(0, at), section, "", ...lines.slice(at)].join("\n");
}

/**
 * @typedef {{ name: string, closeness: string }} WarmName
 * @typedef {{ current: WarmName[], past: WarmName[] }} WarmSummary one company, from `network.mjs companies`
 * @typedef {Record<string, WarmSummary>} WarmCompanies keyed by the company name exactly as the list sent it
 */

/** "Works there: Kim Ng (close). Worked there: Jane Doe." @param {WarmSummary} s */
export function warmTitle(s) {
  const names = (list) => list.map((p) => (p.closeness === "close" ? `${p.name} (close)` : p.name)).join(", ");
  return [s.current.length ? `Works there: ${names(s.current)}.` : "", s.past.length ? `Worked there: ${names(s.past)}.` : ""]
    .filter(Boolean)
    .join(" ");
}

/** The badge's short label: "2 there now", "1 there before", "1 now · 2 before". @param {WarmSummary} s */
export function warmLabel(s) {
  if (s.current.length && s.past.length) return `${s.current.length} now · ${s.past.length} before`;
  return s.current.length ? `${s.current.length} there now` : `${s.past.length} there before`;
}
