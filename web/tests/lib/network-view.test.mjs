// Network page helpers (personal extension): filters, chip counts, triage order.
import assert from "node:assert/strict";
import { test } from "node:test";
import { employerYears, filterCounts, filterPeople, profileHref, splitEmployers, triageQueue } from "../../src/lib/network-view.mjs";

const row = (over) => ({
  id: 1, key: "", company: "", title: "", start: "", end: "", current: "", source: "manual", source_url: "", status: "confirmed", added: "", ...over,
});
const person = (over) => ({
  key: over.name.toLowerCase(), name: "", linkedin: "", closeness: "unreviewed", history_complete: "", company: "", position: "",
  connected_on: "", in_export: "yes", notes: "", first_seen: "", updated: "", history_state: "not-started", history: [], ...over,
});

const PEOPLE = [
  person({ name: "Jane", closeness: "close", history_state: "started", history: [row({ company: "Globex" }), row({ id: 2, company: "Initech", status: "rejected" })] }),
  person({ name: "Ravi", closeness: "close", company: "Datavant" }),
  person({ name: "Kim", closeness: "know", history_state: "needs-review" }),
  person({ name: "Sam", closeness: "skip" }),
  person({ name: "Ann", connected_on: "2024-01-01" }),
  person({ name: "Bo", connected_on: "2025-06-01" }),
  person({ name: "Gone", in_export: "" }),
];

test("filterPeople: closeness, history and a query that sees past employers but not rejected ones", () => {
  assert.deepEqual(filterPeople(PEOPLE, { closeness: "close" }).map((p) => p.name), ["Jane", "Ravi"]);
  assert.deepEqual(filterPeople(PEOPLE, { closeness: "close", history: "not-started" }).map((p) => p.name), ["Ravi"]);
  assert.equal(filterPeople(PEOPLE, {}).some((p) => p.name === "Sam"), false, "the default view hides skipped people");
  assert.deepEqual(filterPeople(PEOPLE, { closeness: "active", query: "globex" }).map((p) => p.name), ["Jane"]);
  assert.deepEqual(filterPeople(PEOPLE, { closeness: "active", query: "initech" }), []);
});

test("filterCounts: closeness chips count everyone, history chips count inside the closeness filter", () => {
  const c = filterCounts(PEOPLE, "close");
  assert.equal(c["c:close"], 2);
  assert.equal(c["c:skip"], 1);
  assert.equal(c["c:active"], 6);
  assert.equal(c["h:any"], 2);
  assert.equal(c["h:not-started"], 1);
  assert.equal(c["h:needs-review"], 0);
});

test("triageQueue: unreviewed people still in the export, newest connection first", () => {
  assert.deepEqual(triageQueue(PEOPLE).map((p) => p.name), ["Bo", "Ann"]);
});

test("employer helpers", () => {
  assert.equal(employerYears(row({ start: "2016", end: "2021" })), "2016–2021");
  assert.equal(employerYears(row({ start: "2021", current: "yes" })), "2021–now");
  assert.equal(employerYears(row({})), "");
  const { live, rejected } = splitEmployers([row({ company: "Old", start: "2010" }), row({ id: 2, company: "Now", current: "yes" }), row({ id: 3, status: "rejected" })]);
  assert.deepEqual(live.map((h) => h.company), ["Now", "Old"]);
  assert.equal(rejected.length, 1);
});

test("profileHref only returns web links", () => {
  assert.equal(profileHref("www.linkedin.com/in/jane"), "https://www.linkedin.com/in/jane");
  assert.equal(profileHref("javascript:alert(1)"), "");
  assert.equal(profileHref("https://example.com/bio"), "https://example.com/bio");
  assert.equal(profileHref(""), "");
});
