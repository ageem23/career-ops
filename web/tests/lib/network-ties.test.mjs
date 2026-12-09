// Network extension (personal): checking filed deep research against your network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { contactsNamedIn, proseName, relatedToCheck } from "../../src/lib/network-ties.mjs";

const person = (over) => ({
  key: "", name: "", linkedin: "", closeness: "close", history_complete: "", company: "", position: "", connected_on: "", in_export: "yes",
  notes: "", first_seen: "", updated: "", first_name: "", last_name: "", last_contacted: "", history_state: "not-started", history: [], ...over,
});

test("relatedToCheck drops blanks, duplicates and other spellings of the company itself", () => {
  const r = relatedToCheck("Hooli, Inc.", [
    { name: "Hooli", relation: "former name" },
    { name: "Pied Piper", relation: "acquired 2019" },
    { name: "pied piper inc", relation: "dup" },
    { name: "  ", relation: "x" },
    { name: "Hooli Holdings", relation: "parent" },
    { name: "Nucleus", relation: "" },
  ]);
  assert.deepEqual(r, [{ name: "Pied Piper", relation: "acquired 2019" }, { name: "Nucleus", relation: "" }]);
  assert.deepEqual(relatedToCheck("Hooli", undefined), []);
});

test("proseName strips credentials, maiden names, emoji and accents", () => {
  assert.equal(proseName(person({ name: "Kylie Hoza, PMP®", first_name: "Kylie", last_name: "Hoza, PMP®" })), "kylie hoza");
  assert.equal(proseName(person({ name: "Rachel (Holden) Cotter", first_name: "Rachel", last_name: "(Holden) Cotter" })), "rachel cotter");
  assert.equal(proseName(person({ name: "🔆Kim Groshek", first_name: "🔆Kim", last_name: "Groshek" })), "kim groshek");
  assert.equal(proseName(person({ name: "José Núñez" })), "jose nunez");
  assert.equal(proseName(person({ name: "Katie S.", first_name: "Katie", last_name: "S." })), "", "an initial alone matches too much");
  assert.equal(proseName(person({ name: "Madonna" })), "");
});

test("contactsNamedIn finds connections named in the research, closest first, never skipped people", () => {
  const people = [
    person({ key: "a", name: "Jane Doe", closeness: "know", position: "CTO", company: "Hooli" }),
    person({ key: "b", name: "Ravi Patel", closeness: "close" }),
    person({ key: "c", name: "Sam Lee", closeness: "unreviewed" }),
    person({ key: "f", name: "Kim Ng", closeness: "skip" }),
    person({ key: "d", name: "Al Ng", closeness: "close" }),
    person({ key: "e", name: "José Núñez", closeness: "close" }),
  ];
  const text = "Hooli's CTO, Jane Doe, joined in 2021. Ravi Patel's team owns infra. Sam Lee spoke at a conference. Kim Ng too. Royal Ngata. Jose Nunez leads sales.";
  const named = contactsNamedIn(text, people);
  assert.deepEqual(named.map((n) => n.key), ["e", "b", "a", "c"], "close, then know, then unreviewed; skipped and partial-word matches left out");
  assert.equal(named[2].now, "CTO at Hooli");
  assert.deepEqual(contactsNamedIn("", people), []);
});
