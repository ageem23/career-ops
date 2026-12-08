/**
 * network-research.mjs — the employer-history research prompt for Claude and
 * the reader for its reply (Network page, personal extension).
 *
 * Same shape as the contacto flow: the page copies a prompt, you run it in
 * Claude with Research on, and paste the reply back. The reply's JSON block is
 * read here into proposed employer rows; nothing in it is run, and nothing is
 * saved until you pick rows and press Add. network.mjs `history-add` stores
 * them as proposed web-search rows, so they still wait for your Confirm.
 *
 * The reply is untrusted text: only the fields below are read from it, each
 * checked and trimmed, and a source link must be http(s). Pure (no I/O).
 */

/** Research is slow and gets sloppy over long lists; keep each prompt short. */
export const MAX_RESEARCH_PEOPLE = 10;

const CONFIDENCE = ["high", "medium", "low"];
const MAX_EVIDENCE = 400;

/** @typedef {import("./network-view.mjs").NetworkPerson} NetworkPerson */

/** "Globex (2016–2021)" @param {{ company: string, start: string, end: string, current: string }} h */
function employerLine(h) {
  const years = h.start || h.end ? `${h.start || "?"}–${h.end || (h.current === "yes" ? "now" : "?")}` : h.current === "yes" ? "now" : "";
  return years ? `${h.company} (${years})` : h.company;
}

/**
 * The numbered people list both prompts use. Each person carries an id (their
 * network key) that Claude echoes in its JSON, so the reply maps back to the
 * right row even when two people share a name. Notes are never included.
 * @param {NetworkPerson[]} people
 */
function peopleList(people) {
  return people
    .map((p, i) => {
      const now = [p.position, p.company].filter(Boolean).join(" at ") || "no current job listed";
      const onFile = p.history.filter((h) => h.status !== "rejected").map(employerLine);
      const ruledOut = p.history.filter((h) => h.status === "rejected").map(employerLine);
      return [
        `${i + 1}. id: ${p.key}`,
        `   Name: ${p.name}`,
        `   LinkedIn shows now: ${now}`,
        p.linkedin ? `   LinkedIn profile: ${p.linkedin}` : "",
        onFile.length ? `   Already on file (skip unless you can add missing years): ${onFile.join("; ")}` : "",
        ruledOut.length ? `   I ruled these out (do not suggest again): ${ruledOut.join("; ")}` : "",
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n\n");
}

const RESEARCH_RULES = `- Use public sources: company team and about pages, press releases and news, conference and podcast speaker bios, personal sites and blogs, GitHub, published papers or patents, and search-result snippets of their public LinkedIn profile. Don't sign in to anything.
- Make sure it's the same person. A name alone is not enough: match on the current job above, their field, or their location. If you can't tell, leave the employer out, or mark it low confidence and say why.
- Only list an employer you found a source for. Never fill a gap with a guess about a typical career path.
- Skip employers already on file or ruled out, unless you found start or end years that are missing for one on file.
- Years only (YYYY). Leave start or end empty when the source doesn't say.`;

const JSON_FORMAT = `\`\`\`json
[
  {
    "id": "the id from the list above",
    "name": "the person's name",
    "company": "Employer name",
    "title": "Their title there, or empty",
    "start": "YYYY or empty",
    "end": "YYYY or empty",
    "current": false,
    "source_url": "https://… the page that says so",
    "confidence": "high, medium or low",
    "evidence": "One sentence: what the source says."
  }
]
\`\`\``;

/**
 * The prompt for a handful of people.
 * @param {NetworkPerson[]} people
 * @returns {string} "" when the list is empty
 */
export function buildHistoryPrompt(people) {
  if (!people.length) return "";
  return `I'm mapping where people in my professional network have worked, so I can see who could refer me or introduce me at a company. For each person below, find their past employers from public sources, then give me the list in the exact format at the end.

## People

${peopleList(people)}

## How to research

${RESEARCH_RULES}

## Reply format

First, a short note per person: what you found and anything you're unsure of. People you found nothing for belong in the notes only.

Then one \`\`\`json code block holding a single array, one object per employer:

${JSON_FORMAT}`;
}

/** How many contacts ride along on a deep research or contacto prompt. */
export const MAX_CHECK_PEOPLE = 20;

/**
 * The contacts to check on a company prompt: people you marked close or
 * know-them, close first, then the ones whose history isn't marked complete.
 * @param {NetworkPerson[]} people
 * @returns {{ people: NetworkPerson[], omitted: number }}
 */
export function contactsToCheck(people) {
  const rank = (p) => (p.closeness === "close" ? 0 : 2) + (p.history_state === "complete" ? 1 : 0);
  const mine = people.filter((p) => p.closeness === "close" || p.closeness === "know").sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  return { people: mine.slice(0, MAX_CHECK_PEOPLE), omitted: Math.max(0, mine.length - MAX_CHECK_PEOPLE) };
}

/**
 * The "where have my contacts worked" section appended to a deep research or
 * contacto prompt: Claude researches each contact's employer history while it
 * researches the company, and calls out any tie to it. The reply's JSON reads
 * back through parseHistoryReply.
 * @param {NetworkPerson[]} people from contactsToCheck
 * @param {string} company
 */
export function networkCheckSection(people, company) {
  if (!people.length) return "";
  const at = company.trim() || "this company";
  return `## Extra task: where have my contacts worked?

While you research ${at}, also look up the employer history of the people below. They are my LinkedIn connections, people I know well. I want to know who could refer me or introduce me, here and at other companies.

${peopleList(people)}

How to research them:

${RESEARCH_RULES}
- Look hardest for any tie to ${at}: current or former employees, including at its parent company, subsidiaries, companies it acquired, or under a former name. Say which in the evidence.
- This is a side task. Keep it out of the main write-up above, except for one line naming anyone tied to ${at}.

At the very end of your reply, add a "## My contacts" section: a short note per person (what you found, anything you're unsure of), then one \`\`\`json code block holding a single array, one object per employer found:

${JSON_FORMAT}

If you found nothing for anyone, write an empty array: \`[]\`.`;
}

/**
 * Append the contacts section to a prompt (separated by a rule). The prompt
 * comes back unchanged when it is empty or there is nobody to check.
 * @param {string} prompt
 * @param {NetworkPerson[]} people
 * @param {string} company
 */
export function addNetworkCheck(prompt, people, company) {
  const section = prompt ? networkCheckSection(people, company) : "";
  return section ? `${prompt.trimEnd()}\n\n---\n\n${section}\n` : prompt;
}

const SUFFIX = /\b(incorporated|inc|llc|ltd|limited|corp|corporation|co|company|gmbh|plc|group|holdings)\b/g;
const companyKey = (s) => fold(s).replace(/[^a-z0-9 ]+/g, " ").replace(SUFFIX, " ").replace(/\s+/g, " ").trim();

/**
 * Loose same-employer check for flagging reply rows: "Globex, Inc." and
 * "Globex" match, as does a longer name that starts with the shorter one at a
 * word boundary ("Globex Health"). Display only; network.mjs does the real matching.
 */
export function sameCompany(a, b) {
  const x = companyKey(a);
  const y = companyKey(b);
  if (!x || !y) return false;
  const [s, l] = x.length <= y.length ? [x, y] : [y, x];
  return s === l || l.startsWith(`${s} `);
}

/**
 * Reply rows that would add something: the employer isn't already on file
 * (or ruled out) for that person. Rows that only fill in years still count
 * when the row on file has no years.
 * @param {ResearchRow[]} rows
 */
export function newResearchRows(rows) {
  return rows.filter((r) => {
    const known = r.person.history.filter((h) => sameCompany(h.company, r.company));
    if (!known.length) return true;
    if (known.some((h) => h.status === "rejected")) return false;
    return known.every((h) => !h.start && !h.end) && Boolean(r.start || r.end);
  });
}

/** Every ```json (or bare ```) block whose body parses as an array, else the outermost […] in the text. */
function jsonArrays(text) {
  const out = [];
  const fence = /```[a-zA-Z]*[ \t]*\n([\s\S]*?)```/g;
  for (let m; (m = fence.exec(text)); ) {
    try {
      const v = JSON.parse(m[1]);
      if (Array.isArray(v)) out.push(v);
    } catch {
      // not JSON; the notes can hold other code blocks
    }
  }
  if (out.length) return out;
  const a = text.indexOf("[");
  const b = text.lastIndexOf("]");
  if (a !== -1 && b > a) {
    try {
      const v = JSON.parse(text.slice(a, b + 1));
      if (Array.isArray(v)) out.push(v);
    } catch {
      // nothing usable
    }
  }
  return out;
}

const str = (v, max = 200) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const year = (v) => {
  const s = typeof v === "number" ? String(v) : str(v, 20);
  const m = s.match(/\b(19|20)\d{2}\b/);
  return m ? m[0] : "";
};
const webUrl = (v) => {
  const s = str(v, 2000);
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
  } catch {
    return "";
  }
};
const fold = (s) => String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * @typedef {{ person: NetworkPerson, company: string, title: string, start: string, end: string, current: boolean,
 *             source_url: string, confidence: string, evidence: string, include: boolean }} ResearchRow
 */

/**
 * The employer rows in Claude's reply, matched to people by id, else by an
 * unambiguous name. Rows that match nobody, or have no company, come back as
 * errors. Low-confidence rows and rows without a source link start unticked.
 * @param {string} text Claude's whole reply, or just its JSON block
 * @param {NetworkPerson[]} people everyone on the page
 * @returns {{ rows: ResearchRow[], errors: string[], found: boolean }}
 */
export function parseHistoryReply(text, people) {
  const arrays = jsonArrays(String(text ?? ""));
  /** @type {ResearchRow[]} */
  const rows = [];
  const errors = [];
  const byKey = new Map(people.map((p) => [p.key, p]));
  /** @type {Map<string, NetworkPerson[]>} */
  const byName = new Map();
  for (const p of people) {
    const k = fold(p.name);
    byName.set(k, [...(byName.get(k) ?? []), p]);
  }
  for (const item of arrays.flat()) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const o = /** @type {Record<string, unknown>} */ (item);
    const id = str(o.id, 300);
    const name = str(o.name);
    let person = byKey.get(id);
    if (!person) {
      const same = byName.get(fold(name)) ?? [];
      if (same.length === 1) person = same[0];
      else {
        errors.push(`${name || id || "A row"}: ${same.length > 1 ? "several people have that name and the id did not match" : "not found in your network"}`);
        continue;
      }
    }
    const company = str(o.company);
    if (!company) {
      errors.push(`${person.name}: a row with no company was skipped`);
      continue;
    }
    const current = o.current === true || o.current === "true" || o.current === "yes";
    const confidence = CONFIDENCE.includes(str(o.confidence).toLowerCase()) ? str(o.confidence).toLowerCase() : "";
    const source_url = webUrl(o.source_url ?? o.source);
    rows.push({
      person,
      company,
      title: str(o.title),
      start: year(o.start),
      end: current ? "" : year(o.end),
      current,
      source_url,
      confidence,
      evidence: str(o.evidence, MAX_EVIDENCE),
      include: Boolean(source_url) && confidence !== "low",
    });
  }
  return { rows, errors, found: arrays.length > 0 };
}
