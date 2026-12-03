import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLAUDE_TARGET,
  HANDOFF_CLIS,
  handoffNote,
  handoffOutcome,
  handoffRequestBody,
  handoffTarget,
  handoffTargetFromRaw,
  postHandoff,
} from "../../src/lib/cli-handoff-client.mjs";
import { INTERACTIVE } from "../../src/lib/cli-interactive.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

/** id -> name from clis.ts KNOWN, read as text (the module imports node-only code). */
function knownNames() {
  const src = fs.readFileSync(path.join(here, "../../src/lib/clis.ts"), "utf8");
  const start = src.indexOf("export const KNOWN");
  const block = src.slice(start, src.indexOf("];", start));
  return Object.fromEntries([...block.matchAll(/\{\s*id:\s*"([^"]+)",\s*name:\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]));
}

test("the client map matches clis.ts KNOWN, minus claude", () => {
  const known = knownNames();
  assert.ok(Object.keys(known).length > 5, "parsed KNOWN");
  const expected = Object.fromEntries(Object.entries(known).filter(([id]) => id !== "claude"));
  assert.deepEqual({ ...HANDOFF_CLIS }, expected);
});

test("the client map lists exactly the CLIs with an interactive form", () => {
  assert.deepEqual(Object.keys(HANDOFF_CLIS).sort(), Object.keys(INTERACTIVE).filter((id) => id !== "claude").sort());
});

test("Claude, no CLI, another mode or an unknown CLI keep the Claude links", () => {
  for (const config of [
    null,
    undefined,
    "codex",
    {},
    { mode: "cli" },
    { mode: "cli", cliId: "" },
    { mode: "cli", cliId: "claude" },
    { mode: "cli", cliId: "someday-cli" },
    { mode: "cli", cliId: "toString" },
    { mode: "cli", cliId: 7 },
    { mode: "key", cliId: "codex" },
    { mode: "manual", cliId: "codex" },
  ]) {
    assert.deepEqual(handoffTarget(config), CLAUDE_TARGET, JSON.stringify(config));
  }
});

test("a supported CLI in engine mode takes the terminal handoff", () => {
  assert.deepEqual(handoffTarget({ mode: "cli", cliId: "codex" }), { kind: "cli", id: "codex", name: "Codex" });
  assert.deepEqual(handoffTarget({ mode: "cli", cliId: "omp", logos: true }), { kind: "cli", id: "omp", name: "Oh My Pi" });
  // persistCliId and the Config page both default mode to "cli".
  assert.deepEqual(handoffTarget({ cliId: "gemini" }), { kind: "cli", id: "gemini", name: "Gemini CLI" });
});

test("the raw localStorage value parses safely", () => {
  assert.deepEqual(handoffTargetFromRaw(null), CLAUDE_TARGET);
  assert.deepEqual(handoffTargetFromRaw(""), CLAUDE_TARGET);
  assert.deepEqual(handoffTargetFromRaw("{not json"), CLAUDE_TARGET);
  assert.deepEqual(handoffTargetFromRaw("null"), CLAUDE_TARGET);
  assert.deepEqual(handoffTargetFromRaw(JSON.stringify({ mode: "cli", cliId: "pi" })), { kind: "cli", id: "pi", name: "Pi" });
});

test("the footer note names the CLI and adds the known caveats", () => {
  const plain = handoffNote({ id: "opencode", name: "OpenCode" });
  assert.equal(plain, "Opens OpenCode in a new terminal. The full prompt is saved to a file and OpenCode is asked to read it.");
  assert.match(handoffNote({ id: "codex", name: "Codex" }), /press Enter/);
  assert.match(handoffNote({ id: "hermes", name: "Hermes Agent" }), /v0\.21/);
});

test("the request body leaves out an empty prompt and its label", () => {
  assert.deepEqual(handoffRequestBody({ cliId: "codex" }), { cliId: "codex" });
  assert.deepEqual(handoffRequestBody({ cliId: "codex", prompt: "", label: "x" }), { cliId: "codex" });
  assert.deepEqual(handoffRequestBody({ cliId: "codex", prompt: "do it", label: "Ask" }), { cliId: "codex", prompt: "do it", label: "Ask" });
  assert.deepEqual(handoffRequestBody({ cliId: "codex", prompt: "do it" }), { cliId: "codex", prompt: "do it" });
});

test("a prompt over the Claude link's 5,000 characters is sent whole", () => {
  const long = "x".repeat(20000);
  assert.equal(handoffRequestBody({ cliId: "codex", prompt: long }).prompt, long);
});

test("the route's reply becomes one sentence", () => {
  assert.deepEqual(
    handoffOutcome("Codex", 200, { ok: true, cli: "Codex", terminal: "Windows Terminal", file: "C:\\x.md" }),
    { ok: true, text: "Opened Codex in Windows Terminal." },
  );
  assert.deepEqual(handoffOutcome("Codex", 200, { ok: true, cli: "", terminal: "" }), { ok: true, text: "Opened Codex." });
  assert.deepEqual(handoffOutcome("Codex", 404, { error: "Codex is not installed." }), { ok: false, text: "Codex is not installed." });
  assert.deepEqual(handoffOutcome("Codex", 500, null), { ok: false, text: "Could not open Codex (the server answered 500)." });
  // A 200 without ok:true is not a launch.
  assert.equal(handoffOutcome("Codex", 200, { error: "odd" }).ok, false);
});

test("postHandoff sends the contract body and never throws", async () => {
  /** @type {{ url: string, init: RequestInit }[]} */
  const calls = [];
  const ok = async (url, init) => {
    calls.push({ url, init });
    return { status: 200, json: async () => ({ ok: true, cli: "Codex", terminal: "Windows Terminal", file: null }) };
  };
  assert.deepEqual(await postHandoff(ok, { cliId: "codex", name: "Codex" }), { ok: true, text: "Opened Codex in Windows Terminal." });
  assert.equal(calls[0].url, "/api/cli-handoff");
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { cliId: "codex" });

  const down = async () => { throw new TypeError("Failed to fetch"); };
  assert.deepEqual(await postHandoff(down, { cliId: "codex", name: "Codex" }), { ok: false, text: "Could not reach the career-ops server to open Codex." });

  const html = async () => ({ status: 502, json: async () => { throw new SyntaxError("Unexpected token <"); } });
  assert.deepEqual(await postHandoff(html, { cliId: "codex", name: "Codex" }), { ok: false, text: "Could not open Codex (the server answered 502)." });
});
