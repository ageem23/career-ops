// Network page (personal extension): the Claude history-research prompt and the reader for its reply.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addNetworkCheck, buildHistoryPrompt, contactsToCheck, newResearchRows, parseHistoryReply, sameCompany } from "../../src/lib/network-research.mjs";

const row = (over) => ({
  id: 1, key: "", company: "", title: "", start: "", end: "", current: "", source: "manual", source_url: "", status: "confirmed", added: "", ...over,
});
const person = (over) => ({
  key: "", name: "", linkedin: "", closeness: "close", history_complete: "", company: "", position: "", connected_on: "", in_export: "yes",
  notes: "", first_seen: "", updated: "", first_name: "", last_name: "", last_contacted: "", history_state: "not-started", history: [], ...over,
});

const JANE = person({
  key: "li:jane-doe", name: "Jane Doe", linkedin: "https://www.linkedin.com/in/jane-doe", company: "Globex", position: "Director",
  history: [row({ company: "Globex", current: "yes", source: "export" }), row({ id: 2, company: "Initech", start: "2016", end: "2020" }), row({ id: 3, company: "Umbrella", status: "rejected" })],
});
const ALEX_A = person({ key: "li:alex-a", name: "Alex Kim" });
const ALEX_B = person({ key: "li:alex-b", name: "Alex Kim" });
const RAVI = person({ key: "name:ravi patel", name: "Ravi Patel", notes: "private note" });

test("buildHistoryPrompt lists each person with an id, what is on file and what was ruled out", () => {
  const p = buildHistoryPrompt([JANE, RAVI]);
  assert.match(p, /1\. id: li:jane-doe\n {3}Name: Jane Doe\n {3}LinkedIn shows now: Director at Globex/);
  assert.match(p, /Already on file \(skip unless you can add missing years\): Globex \(now\); Initech \(2016–2020\)/);
  assert.match(p, /ruled these out \(do not suggest again\): Umbrella/);
  assert.match(p, /2\. id: name:ravi patel\n {3}Name: Ravi Patel\n {3}LinkedIn shows now: no current job listed/);
  assert.doesNotMatch(p, /private note/, "notes stay on this machine");
  assert.match(p, /```json/);
  assert.equal(buildHistoryPrompt([]), "");
});

test("parseHistoryReply reads the JSON block, matches by id, and checks every field", () => {
  const reply = `Jane: found two.\n\n\`\`\`bash\necho not json\n\`\`\`\n\n\`\`\`json
[
  {"id": "li:jane-doe", "name": "Jane Doe", "company": " Acme  Corp ", "title": "Engineer", "start": "2012", "end": 2015, "current": false,
   "source_url": "https://example.com/bio", "confidence": "High", "evidence": "Speaker bio says she was at Acme."},
  {"id": "li:jane-doe", "name": "Jane Doe", "company": "Hooli", "start": "around 2010", "end": "", "current": "yes",
   "source_url": "javascript:alert(1)", "confidence": "medium"},
  {"id": "li:jane-doe", "company": "Vandelay", "source_url": "https://example.com/x", "confidence": "low"},
  {"id": "li:jane-doe", "company": ""}
]
\`\`\``;
  const { rows, errors, found } = parseHistoryReply(reply, [JANE, RAVI]);
  assert.equal(found, true);
  assert.equal(rows.length, 3);
  assert.deepEqual(
    { ...rows[0], person: rows[0].person.key },
    { person: "li:jane-doe", company: "Acme Corp", title: "Engineer", start: "2012", end: "2015", current: false,
      source_url: "https://example.com/bio", confidence: "high", evidence: "Speaker bio says she was at Acme.", include: true },
  );
  assert.equal(rows[1].start, "2010");
  assert.equal(rows[1].current, true);
  assert.equal(rows[1].source_url, "", "only web links survive");
  assert.equal(rows[1].include, false, "no source link: starts unticked");
  assert.equal(rows[2].include, false, "low confidence: starts unticked");
  assert.deepEqual(errors, ["Jane Doe: a row with no company was skipped"]);
});

test("parseHistoryReply falls back to an unambiguous name, and reports what it cannot place", () => {
  const reply = JSON.stringify([
    { id: "li:wrong", name: "ravi  patel", company: "Initrode", source_url: "https://example.com" },
    { id: "", name: "Alex Kim", company: "Soylent" },
    { id: "li:alex-b", name: "Alex Kim", company: "Soylent", source_url: "https://example.com" },
    { name: "Nobody Here", company: "X" },
  ]);
  const { rows, errors } = parseHistoryReply(`Here you go:\n${reply}`, [RAVI, ALEX_A, ALEX_B]);
  assert.deepEqual(rows.map((r) => [r.person.key, r.company]), [["name:ravi patel", "Initrode"], ["li:alex-b", "Soylent"]]);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /^Alex Kim: several people have that name/);
  assert.match(errors[1], /^Nobody Here: not found/);
});

test("parseHistoryReply on text with no JSON", () => {
  assert.deepEqual(parseHistoryReply("I could not find anything.", [JANE]), { rows: [], errors: [], found: false });
});

test("contactsToCheck keeps close and know-them people, close first, unfinished history before complete", () => {
  const done = person({ key: "a", name: "Amy Done", closeness: "close", history_state: "complete" });
  const open = person({ key: "b", name: "Bo Open", closeness: "close" });
  const know = person({ key: "c", name: "Cy Know", closeness: "know" });
  const skip = person({ key: "d", name: "Di Skip", closeness: "skip" });
  const unrev = person({ key: "e", name: "Ed New", closeness: "unreviewed" });
  const r = contactsToCheck([know, skip, done, unrev, open]);
  assert.deepEqual(r.people.map((p) => p.key), ["b", "a", "c"]);
  assert.equal(r.omitted, 0);
  const many = Array.from({ length: 25 }, (_, i) => person({ key: `k${i}`, name: `P ${String(i).padStart(2, "0")}`, closeness: "know" }));
  const capped = contactsToCheck(many);
  assert.equal(capped.people.length, 20);
  assert.equal(capped.omitted, 5);
});

test("addNetworkCheck appends the contacts task to a company prompt, without notes", () => {
  const out = addNetworkCheck("# Deep research\n\nResearch Initech.\n", [JANE, RAVI], "Initech");
  assert.match(out, /^# Deep research\n\nResearch Initech\.\n\n---\n\n## Extra task: where have my contacts worked\?/);
  assert.match(out, /1\. id: li:jane-doe/);
  assert.match(out, /any tie to Initech: current or former employees, including at its parent company/);
  assert.match(out, /"## My contacts" section/);
  assert.match(out, /```json\n\[/);
  assert.doesNotMatch(out, /private note/);
  assert.equal(addNetworkCheck("prompt", [], "Initech"), "prompt", "nobody to check: unchanged");
  assert.equal(addNetworkCheck("", [JANE], "Initech"), "", "no prompt: nothing to add to");
  // The reply to it reads back with the existing parser.
  const reply = `Main research…\n\n## My contacts\n\nJane worked at Initech.\n\n\`\`\`json\n[{"id":"li:jane-doe","name":"Jane Doe","company":"Hooli","source_url":"https://x.test/a","confidence":"high"}]\n\`\`\``;
  assert.equal(parseHistoryReply(reply, [JANE, RAVI]).rows[0].company, "Hooli");
});

test("sameCompany folds suffixes and punctuation, and allows a longer name at a word boundary", () => {
  assert.ok(sameCompany("Globex, Inc.", "globex"));
  assert.ok(sameCompany("Globex Health", "Globex Corp"));
  assert.ok(!sameCompany("Globexa", "Globex"));
  assert.ok(!sameCompany("", "Globex"));
});

test("newResearchRows drops employers already on file or ruled out, keeps ones that add missing years", () => {
  const reply = (rows) => parseHistoryReply(`\`\`\`json\n${JSON.stringify(rows)}\n\`\`\``, [JANE]).rows;
  const rows = reply([
    { id: "li:jane-doe", company: "Initech, Inc.", start: "2016" }, // on file with years
    { id: "li:jane-doe", company: "Umbrella" }, // ruled out
    { id: "li:jane-doe", company: "Globex", start: "2021" }, // on file without years: adds them
    { id: "li:jane-doe", company: "Hooli" }, // new
  ]);
  assert.deepEqual(newResearchRows(rows).map((r) => r.company), ["Globex", "Hooli"]);
});
