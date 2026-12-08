/**
 * network-warm.mjs — people you know at a company, for the application page's
 * Outreach card and the contacto prompt (Network page, personal extension).
 *
 * The data is `node network.mjs lookup --company X --json`: everyone you
 * have not skipped (closest first), and only employer rows you confirmed. Someone who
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

/** How each closeness level reads in the prompt (the user's own definitions). */
const TIE = {
  close: "close: I follow up with them personally",
  know: "I've met and talked with them",
  contact: "LinkedIn connection only; we haven't met",
  unreviewed: "LinkedIn connection; I haven't sorted them yet",
};
const tieOf = (c) => TIE[c] ?? TIE.unreviewed;
const tiers = (list) => new Set(list.map((h) => (h.closeness in TIE ? h.closeness : "unreviewed")));

/** @param {WarmHit} h @param {boolean} current */
function personLine(h, current) {
  const role = [h.title, hitYears(h, current)].filter(Boolean).join(", ");
  const at = h.match === "exact" ? "" : ` (listed as "${h.company}")`;
  return `- ${h.name}${role ? ` — ${role}` : ""}${at} (${tieOf(h.closeness)}) — ${h.linkedin || "no profile link on file; find them on LinkedIn"}`;
}

/**
 * The prompt section naming the people you already know at the company and
 * how Claude should use each one, by closeness. "" when there is nobody.
 * @param {WarmLeads | null | undefined} leads
 * @param {string} company as the application names it
 */
export function warmLeadsSection(leads, company) {
  if (!leads || !hasWarmLeads(leads)) return "";
  const all = [...leads.current, ...leads.past];
  const has = tiers(all);
  const out = [
    `### 0. My LinkedIn connections at ${company}`,
    "",
    "These are my own 1st-degree LinkedIn connections, from my records, not research leads, listed closest first. Each gets a LinkedIn message (not a connection request): keep it under 500 characters. They come before any cold target in your sequencing recommendation, in this order: close contacts, then people I've met, then the rest.",
    "",
  ];
  if (leads.current.length) out.push("**Work there now:**", ...leads.current.map((h) => personLine(h, true)), "");
  if (leads.past.length) out.push("**Worked there before:**", ...leads.past.map((h) => personLine(h, false)), "");

  out.push("What to ask:");
  if (leads.current.length) {
    out.push(
      "- Someone who works there now: check on LinkedIn that they are still there, then ask for a referral or for my CV to reach the hiring manager. If they are on the hiring team themselves, say so in your sequencing recommendation. For close contacts and people I've met, this overrides the Peer rule about never asking for a referral: the relationship already exists.",
    );
  }
  if (leads.past.length) {
    out.push(
      "- Someone who worked there before: don't ask them for a referral, since they have left. Ask whether they still know anyone on the team, the hiring manager or the recruiter, and whether they would introduce me. When one of your section 1 targets overlapped with them there, name that person.",
    );
  }
  out.push("", "How to write it, by how well I know them:");
  if (has.has("close")) {
    out.push("- Close: personal and warm, in my own voice. These are my first round, and I follow up with them personally if they don't reply.");
  }
  if (has.has("know")) {
    out.push(
      "- People I've met: friendly, and open by reminding them how we know each other. Not in the first round of personal follow-up: schedule them after the close contacts, with no personal follow-up until then.",
    );
  }
  if (has.has("contact") || has.has("unreviewed")) {
    out.push(
      "- LinkedIn connections I haven't met: we are connected but have no shared history, so never imply one. Short and polite: who I am, the role, and one specific reason I'm writing to them. Ask whether they'd be open to a quick chat or to pointing me to the right person; for someone who works there now, ask softly whether they'd consider referring me. No personal follow-up.",
    );
  }
  out.push(
    "- Put `[how we know each other]` where a close or met contact's message needs our shared history. Never invent how we met or what we worked on.",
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
  const tag = { close: " (close)", know: " (know them)", contact: " (contact)" };
  const names = (list) => list.map((p) => `${p.name}${tag[p.closeness] ?? " (not sorted)"}`).join(", ");
  return [s.current.length ? `Works there: ${names(s.current)}.` : "", s.past.length ? `Worked there: ${names(s.past)}.` : ""]
    .filter(Boolean)
    .join(" ");
}

/** The badge's short label: "2 there now", "1 there before", "1 now · 2 before". @param {WarmSummary} s */
export function warmLabel(s) {
  if (s.current.length && s.past.length) return `${s.current.length} now · ${s.past.length} before`;
  return s.current.length ? `${s.current.length} there now` : `${s.past.length} there before`;
}
