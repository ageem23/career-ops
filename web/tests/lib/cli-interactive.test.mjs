import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { INTERACTIVE, interactiveArgs, sessionArgs, supportsInteractiveHandoff } from "../../src/lib/cli-interactive.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const OPENING = 'Read the file C:\\Users\\me\\career-ops\\.career-ops-web\\handoffs\\x "quoted" & | > %PATH% $HOME.md and follow the instructions in it.';

/** Ids from clis.ts KNOWN, read as text (the module is TypeScript). */
function knownIds() {
  const src = fs.readFileSync(path.join(here, "../../src/lib/clis.ts"), "utf8");
  const block = src.slice(src.indexOf("export const KNOWN"), src.indexOf("];", src.indexOf("export const KNOWN")));
  return [...block.matchAll(/\{\s*id:\s*"([^"]+)"/g)].map((m) => m[1]);
}

test("every entry puts the opening prompt in argv exactly once, as one unquoted element", () => {
  assert.ok(Object.keys(INTERACTIVE).length > 0);
  for (const [id, spec] of Object.entries(INTERACTIVE)) {
    const argv = interactiveArgs(id, OPENING);
    assert.ok(Array.isArray(argv), id);
    assert.equal(argv.filter((a) => a === OPENING).length, 1, `${id}: opening appears once`);
    assert.equal(argv.filter((a) => a.includes("Read the file")).length, 1, `${id}: not split or duplicated`);
    assert.ok(argv.every((a) => typeof a === "string" && a.length > 0), id);
    assert.deepEqual(argv, spec.argv(OPENING), id);
    assert.ok(typeof spec.source === "string" && spec.source.length > 0, `${id}: has a source`);
  }
});

test("no entry uses a headless or auto-approve flag", () => {
  const banned = ["-p", "--print", "--single", "exec", "run", "--oneshot", "-Q", "--yolo", "--always-approve", "--dangerously-skip-permissions", "--full-auto", "-y"];
  for (const id of Object.keys(INTERACTIVE)) {
    const argv = interactiveArgs(id, OPENING);
    for (const flag of banned) assert.ok(!argv.includes(flag), `${id} uses ${flag}`);
  }
});

test("keys are clis.ts ids and claude is not among them", () => {
  const ids = knownIds();
  assert.ok(ids.includes("claude") && ids.length >= 10, "parsed clis.ts KNOWN");
  for (const id of Object.keys(INTERACTIVE)) assert.ok(ids.includes(id), `${id} is a clis.ts id`);
  assert.equal(supportsInteractiveHandoff("claude"), false);
  assert.equal(interactiveArgs("claude", OPENING), null);
});

test("unknown ids and empty openings give null", () => {
  for (const id of ["nope", "", "toString", "__proto__", "hasOwnProperty"]) {
    assert.equal(supportsInteractiveHandoff(id), false, id);
    assert.equal(interactiveArgs(id, OPENING), null, id);
  }
  assert.equal(supportsInteractiveHandoff(undefined), false);
  for (const id of Object.keys(INTERACTIVE)) {
    assert.equal(supportsInteractiveHandoff(id), true, id);
    for (const bad of ["", "   ", "\n", undefined, null, 42]) assert.equal(interactiveArgs(id, bad), null, `${id}: ${String(bad)}`);
  }
});

test("an opening that looks like an option is refused", () => {
  for (const id of Object.keys(INTERACTIVE)) {
    assert.equal(interactiveArgs(id, "--help"), null, id);
    assert.equal(interactiveArgs(id, "  -p hi"), null, id);
  }
});

test("an opening holding NUL or a line break is refused", () => {
  for (const id of Object.keys(INTERACTIVE)) {
    for (const bad of ["Read a\nb", "Read a\r\nb", "Read a\rb", "Read a\u0000b"]) {
      assert.equal(interactiveArgs(id, bad), null, `${id}: ${JSON.stringify(bad)}`);
    }
  }
});

test("each CLI's argv is pinned to its confirmed form", () => {
  const O = OPENING;
  const expected = {
    codex: [O],
    gemini: ["--prompt-interactive", O],
    opencode: ["--prompt", O],
    pi: ["--", O],
    copilot: ["-i", O],
    qwen: ["--prompt-interactive", O],
    antigravity: ["--prompt-interactive", O],
    grok: [O],
    hermes: ["chat", "-q", O],
    omp: ["--", O],
  };
  assert.deepEqual(Object.keys(INTERACTIVE).sort(), Object.keys(expected).sort());
  for (const [id, argv] of Object.entries(expected)) assert.deepEqual(interactiveArgs(id, O), argv, id);
});

test("the table and its specs cannot be changed by an importer", () => {
  assert.ok(Object.isFrozen(INTERACTIVE));
  for (const [id, spec] of Object.entries(INTERACTIVE)) assert.ok(Object.isFrozen(spec), id);
});

test("antigravity uses the agy --prompt-interactive form", () => {
  assert.deepEqual(interactiveArgs("antigravity", OPENING), ["--prompt-interactive", OPENING]);
  assert.match(INTERACTIVE.antigravity.source, /^help:agy /);
});

const DIR = "C:\\Users\\me\\AppData\\Local\\Temp\\career-ops-handoffs";

test("readDirs add the confirmed 'also allow this folder' flag before the opening", () => {
  const O = OPENING;
  const expected = {
    gemini: ["--include-directories", DIR, "--prompt-interactive", O],
    qwen: ["--include-directories", DIR, "--prompt-interactive", O],
    antigravity: ["--add-dir", DIR, "--prompt-interactive", O],
    copilot: [`--add-dir=${DIR}`, "-i", O],
  };
  for (const id of Object.keys(INTERACTIVE)) {
    const argv = interactiveArgs(id, O, { readDirs: [DIR] });
    // A CLI without a readDir flag reads outside its folder already: argv unchanged.
    assert.deepEqual(argv, expected[id] ?? interactiveArgs(id, O), id);
    assert.equal(argv.filter((a) => a === O).length, 1, `${id}: opening appears once`);
  }
  assert.deepEqual(
    Object.keys(INTERACTIVE).filter((id) => INTERACTIVE[id].readDir).sort(),
    Object.keys(expected).sort(),
  );
});

test("several readDirs repeat the flag; none or an empty list changes nothing", () => {
  const other = "/tmp/other dir";
  assert.deepEqual(interactiveArgs("gemini", OPENING, { readDirs: [DIR, other] }), [
    "--include-directories", DIR, "--include-directories", other, "--prompt-interactive", OPENING,
  ]);
  for (const id of Object.keys(INTERACTIVE)) {
    assert.deepEqual(interactiveArgs(id, OPENING, { readDirs: [] }), interactiveArgs(id, OPENING), id);
    assert.deepEqual(interactiveArgs(id, OPENING, {}), interactiveArgs(id, OPENING), id);
  }
});

test("a readDir that is empty, option-like or holds NUL/CR/LF is refused for every CLI", () => {
  for (const id of Object.keys(INTERACTIVE)) {
    for (const bad of ["", "   ", "-x", "  --help", "/tmp/a\nb", "/tmp/a\rb", "/tmp/a\u0000b", undefined, 7]) {
      assert.equal(interactiveArgs(id, OPENING, { readDirs: [/** @type {any} */ (bad)] }), null, `${id}: ${JSON.stringify(bad)}`);
    }
    assert.equal(interactiveArgs(id, OPENING, { readDirs: /** @type {any} */ ("/tmp") }), null, `${id}: not an array`);
  }
});

test("a readDir holding a comma is refused where the flag splits at commas", () => {
  const comma = "/tmp/Smith, J/career-ops-handoffs";
  assert.equal(interactiveArgs("gemini", OPENING, { readDirs: [comma] }), null);
  assert.equal(interactiveArgs("qwen", OPENING, { readDirs: [comma] }), null);
  assert.deepEqual(interactiveArgs("antigravity", OPENING, { readDirs: [comma] }), ["--add-dir", comma, "--prompt-interactive", OPENING]);
  assert.deepEqual(interactiveArgs("copilot", OPENING, { readDirs: [comma] }), [`--add-dir=${comma}`, "-i", OPENING]);
});

test("sessionArgs start each CLI with no message; hermes uses its chat subcommand", () => {
  for (const id of Object.keys(INTERACTIVE)) {
    const expected = id === "hermes" ? ["chat"] : [];
    assert.deepEqual(sessionArgs(id), expected, id);
  }
  for (const id of ["claude", "nope", "", "__proto__", undefined]) assert.equal(sessionArgs(/** @type {any} */ (id)), null, String(id));
  const a = sessionArgs("hermes");
  a.push("--yolo");
  assert.deepEqual(sessionArgs("hermes"), ["chat"], "a returned array is a copy");
  assert.ok(Object.isFrozen(INTERACTIVE.hermes.session));
});

test("sessionArgs take readDirs the same way interactiveArgs does", () => {
  for (const id of Object.keys(INTERACTIVE)) {
    const withDir = interactiveArgs(id, OPENING, { readDirs: [DIR] });
    const flags = withDir.slice(0, withDir.length - interactiveArgs(id, OPENING).length);
    assert.deepEqual(sessionArgs(id, { readDirs: [DIR] }), [...flags, ...sessionArgs(id)], id);
    assert.deepEqual(sessionArgs(id, { readDirs: [] }), sessionArgs(id), id);
    for (const bad of ["", "-x", "/tmp/a\nb", undefined]) {
      assert.equal(sessionArgs(id, { readDirs: [/** @type {any} */ (bad)] }), null, `${id}: ${JSON.stringify(bad)}`);
    }
  }
  const comma = "/tmp/Smith, J/career-ops-data";
  assert.equal(sessionArgs("gemini", { readDirs: [comma] }), null);
  assert.equal(sessionArgs("qwen", { readDirs: [comma] }), null);
  assert.deepEqual(sessionArgs("codex", { readDirs: [comma] }), []);
});

test("neither the readDir nor the session forms use a headless or auto-approve flag", () => {
  const banned = ["-p", "--print", "--single", "exec", "run", "--oneshot", "-Q", "--yolo", "--always-approve", "--dangerously-skip-permissions", "--full-auto", "-y", "--allow-all-paths", "--allow-all"];
  for (const id of Object.keys(INTERACTIVE)) {
    for (const argv of [interactiveArgs(id, OPENING, { readDirs: [DIR] }), sessionArgs(id)]) {
      for (const flag of banned) assert.ok(!argv.includes(flag), `${id} uses ${flag}`);
    }
  }
});
