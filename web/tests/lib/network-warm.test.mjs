// Network page (personal extension): people you know at a company, in the contacto prompt.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addWarmLeads, hasWarmLeads, hitYears, warmLabel, warmLeadsSection, warmTitle } from "../../src/lib/network-warm.mjs";

const hit = (over) => ({
  key: "", name: "", linkedin: "", closeness: "close", notes: "", last_contacted: "", company: "Globex", title: "",
  start: "", end: "", source: "export", match: "exact", ...over,
});
const JANE = hit({ key: "li:jane", name: "Jane Doe", linkedin: "https://www.linkedin.com/in/jane", title: "Director", notes: "private note" });
const RAVI = hit({ key: "li:ravi", name: "Ravi Patel", closeness: "know", company: "Globex Corp", match: "strong", start: "2014", end: "2018" });

const PROMPT = "## Contacto Research: Globex — VP\n\n**Today's date:** 2026-12-08.\n\n---\n\n### 1. Identify Targets\n\nfind people\n\n### 5. Tasks";

test("warmLeadsSection: current asks for a referral, past asks for an intro, notes stay out", () => {
  const s = warmLeadsSection({ company: "Globex", current: [JANE], past: [RAVI] }, "Globex");
  assert.match(s, /^### 0\. My LinkedIn connections at Globex/);
  assert.match(s, /\*\*Work there now:\*\*\n- Jane Doe — Director \(close: I follow up with them personally\) — https:\/\/www\.linkedin\.com\/in\/jane/);
  assert.match(s, /\*\*Worked there before:\*\*\n- Ravi Patel — 2014–2018 \(listed as "Globex Corp"\) \(I've met and talked with them\) — no profile link on file/);
  assert.match(s, /ask for a referral or for my CV to reach the hiring manager/);
  assert.match(s, /- Close: personal and warm[\s\S]*- People I've met: .*Not in the first round of personal follow-up/);
  assert.doesNotMatch(s, /LinkedIn connections I haven't met/, "no advice for a level nobody here has");
  assert.match(s, /don't ask them for a referral/);
  assert.match(s, /\[how we know each other\]/);
  assert.doesNotMatch(s, /private note/, "notes are never sent");
});

test("warmLeadsSection: only the advice that applies, and nothing for nobody", () => {
  const past = warmLeadsSection({ company: "Globex", current: [], past: [RAVI] }, "Globex");
  assert.doesNotMatch(past, /Work there now|ask for a referral or for my CV/);
  assert.equal(warmLeadsSection({ company: "Globex", current: [], past: [] }, "Globex"), "");
  assert.equal(warmLeadsSection(null, "Globex"), "");
  assert.equal(hasWarmLeads(null), false);
  assert.equal(hasWarmLeads({ company: "", current: [], past: [RAVI] }), true);
});

test("addWarmLeads puts the section before section 1, and leaves the prompt alone otherwise", () => {
  const leads = { company: "Globex", current: [JANE], past: [] };
  const out = addWarmLeads(PROMPT, leads, "Globex");
  assert.ok(out.indexOf("### 0. My LinkedIn connections") < out.indexOf("### 1. Identify Targets"));
  assert.ok(out.indexOf("**Today's date:**") < out.indexOf("### 0."));
  assert.equal(addWarmLeads(PROMPT, { company: "Globex", current: [], past: [] }, "Globex"), PROMPT);
  assert.equal(addWarmLeads("", leads, "Globex"), "", "no prompt before the application goes out");
  assert.match(addWarmLeads("no sections here", leads, "Globex"), /no sections here\n\n---\n\n### 0\./);
});

test("hitYears", () => {
  assert.equal(hitYears({ start: "2016", end: "" }, true), "2016–now");
  assert.equal(hitYears({ start: "", end: "2019" }, false), "?–2019");
  assert.equal(hitYears({ start: "", end: "" }, true), "");
});

test("warmTitle and warmLabel", () => {
  const s = { current: [{ name: "Kim Ng", closeness: "close" }], past: [{ name: "Jane Doe", closeness: "know" }, { name: "Ravi", closeness: "know" }] };
  assert.equal(warmTitle(s), "Works there: Kim Ng (close). Worked there: Jane Doe (know them), Ravi (know them).");
  assert.equal(warmTitle({ current: [{ name: "Al", closeness: "contact" }, { name: "Bo", closeness: "unreviewed" }], past: [] }), "Works there: Al (contact), Bo (not sorted).");
  assert.equal(warmLabel(s), "1 now · 2 before");
  assert.equal(warmLabel({ current: [], past: s.past }), "2 there before");
  assert.equal(warmTitle({ current: s.current, past: [] }), "Works there: Kim Ng (close).");
});

test("warmLeadsSection: LinkedIn-only connections never get an implied relationship", () => {
  const al = hit({ key: "li:al", name: "Al Ng", closeness: "contact" });
  const bo = hit({ key: "li:bo", name: "Bo Li", closeness: "unreviewed" });
  const s = warmLeadsSection({ company: "Globex", current: [al, bo], past: [] }, "Globex");
  assert.match(s, /Al Ng \(LinkedIn connection only; we haven't met\)/);
  assert.match(s, /Bo Li \(LinkedIn connection; I haven't sorted them yet\)/);
  assert.match(s, /LinkedIn connections I haven't met: .*never imply one/);
  assert.doesNotMatch(s, /- Close:|- People I've met:/);
});
