// Network page helpers (personal extension): filters, chip counts, triage order.
import assert from "node:assert/strict";
import { test } from "node:test";
import { employerYears, filterCounts, filterPeople, lastNameKey, profileHref, selectRange, sortPeople, splitEmployers, triageQueue } from "../../src/lib/network-view.mjs";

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
  person({ name: "Lee", closeness: "contact" }),
  person({ name: "Ann", connected_on: "2024-01-01" }),
  person({ name: "Bo", connected_on: "2025-06-01" }),
  person({ name: "Gone", in_export: "" }),
];

test("filterPeople: closeness, history and a query that sees past employers but not rejected ones", () => {
  assert.deepEqual(filterPeople(PEOPLE, { closeness: "close" }).map((p) => p.name), ["Jane", "Ravi"]);
  assert.deepEqual(filterPeople(PEOPLE, { closeness: "close", history: "not-started" }).map((p) => p.name), ["Ravi"]);
  assert.equal(filterPeople(PEOPLE, {}).some((p) => p.name === "Sam"), false, "the default view hides skipped people");
  assert.deepEqual(filterPeople(PEOPLE, {}).filter((p) => p.closeness === "contact").map((p) => p.name), ["Lee"], "contacts stay in the default view");
  assert.deepEqual(filterPeople(PEOPLE, { closeness: "active", query: "globex" }).map((p) => p.name), ["Jane"]);
  assert.deepEqual(filterPeople(PEOPLE, { closeness: "active", query: "initech" }), []);
});

test("filterCounts: closeness chips count everyone, history chips count inside the closeness filter", () => {
  const c = filterCounts(PEOPLE, "close");
  assert.equal(c["c:close"], 2);
  assert.equal(c["c:skip"], 1);
  assert.equal(c["c:active"], 7, "a contact is not skipped");
  assert.equal(c["c:contact"], 1);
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

test("lastNameKey: export column first, else the display name without credentials", () => {
  assert.equal(lastNameKey(person({ name: "Jane Doe", last_name: "Doe-Smith" })), "doe-smith");
  assert.equal(lastNameKey(person({ name: "Jane Doe, PMP" })), "doe");
  assert.equal(lastNameKey(person({ name: "John Smith Jr." })), "smith");
  assert.equal(lastNameKey(person({ name: "Ana Ruiz 🚀 (she/her)" })), "ruiz");
  assert.equal(lastNameKey(person({ name: "Cher" })), "cher");
});

test("sortPeople: last name by default; blanks last whichever way a column points", () => {
  const ppl = [
    person({ name: "Zoe Adams", company: "Zeta", connected_on: "2020-01-01", last_contacted: "" }),
    person({ name: "Amy Young", company: "", connected_on: "2024-05-01", last_contacted: "2026-11-01" }),
    person({ name: "Bob Brown", company: "Acme", connected_on: "", last_contacted: "2026-01-15" }),
  ];
  const names = (list) => list.map((p) => p.name);
  assert.deepEqual(names(sortPeople(ppl)), ["Zoe Adams", "Bob Brown", "Amy Young"]);
  assert.deepEqual(names(sortPeople(ppl, "company", "asc")), ["Bob Brown", "Zoe Adams", "Amy Young"]);
  assert.deepEqual(names(sortPeople(ppl, "company", "desc")), ["Zoe Adams", "Bob Brown", "Amy Young"]);
  assert.deepEqual(names(sortPeople(ppl, "connected", "desc")), ["Amy Young", "Zoe Adams", "Bob Brown"]);
  assert.deepEqual(names(sortPeople(ppl, "contacted", "desc")), ["Amy Young", "Bob Brown", "Zoe Adams"]);
  assert.deepEqual(names(sortPeople(ppl, "contacted", "asc")), ["Bob Brown", "Amy Young", "Zoe Adams"]);
});

test("contact filter and its chip counts", () => {
  const ppl = [person({ name: "A", closeness: "close", last_contacted: "2026-11-01" }), person({ name: "B", closeness: "close" }), person({ name: "C", closeness: "skip" })];
  assert.deepEqual(filterPeople(ppl, { contact: "never" }).map((p) => p.name), ["B"]);
  assert.deepEqual(filterPeople(ppl, { contact: "contacted" }).map((p) => p.name), ["A"]);
  const c = filterCounts(ppl, "close");
  assert.equal(c["k:never"], 1);
  assert.equal(c["k:contacted"], 1);
  assert.equal(c["k:any"], 2);
});

test("selectRange selects or clears every shown row between the anchor and the shift-clicked row", () => {
  const keys = ["a", "b", "c", "d", "e"];
  const sorted = (s) => [...s].sort();
  assert.deepEqual(sorted(selectRange(new Set(["b"]), keys, "b", "d")), ["b", "c", "d"], "downward");
  assert.deepEqual(sorted(selectRange(new Set(["d"]), keys, "d", "a")), ["a", "b", "c", "d"], "upward");
  assert.deepEqual(sorted(selectRange(new Set(["a", "b", "c", "d", "x"]), keys, "a", "c")), ["d", "x"], "target already on: range cleared");
  assert.deepEqual(sorted(selectRange(new Set(["a", "b", "c", "d"]), keys, "b", "c").add("_")), ["_", "a", "d"]);
  assert.deepEqual(sorted(selectRange(new Set(["e"]), keys, "gone", "b")), ["b", "e"], "anchor not shown: only the clicked row");
  assert.deepEqual(sorted(selectRange(new Set(), keys, null, "c")), ["c"], "no anchor yet");
});

test("the Auto-read failed filter lists failed and interrupted nightly reads", () => {
  const base = { key: "", name: "", linkedin: "", closeness: "close", history_state: "not-started", history: [], company: "", position: "", notes: "" };
  const people = [
    { ...base, key: "a", name: "A", profile_read: "failed" },
    { ...base, key: "b", name: "B", profile_read: "reading" },
    { ...base, key: "c", name: "C", profile_read: "ok" },
    { ...base, key: "d", name: "D" },
  ];
  assert.deepEqual(filterPeople(people, { history: "read-failed" }).map((p) => p.key), ["a", "b"]);
  assert.equal(filterCounts(people)["h:read-failed"], 2);
  assert.equal(filterCounts(people)["h:not-started"], 4, "a read mark does not change the history state");
});
