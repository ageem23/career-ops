// Tests for the server half of a non-Claude CLI handoff (POST /api/cli-handoff).
// spawn is always a fake: no terminal opens and no CLI runs. Prompt files go to
// a fresh temp directory per test.
//
// Run:  node --experimental-strip-types --test tests/lib/cli-handoff-server.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MAX_CLI_ID_CHARS, MAX_LABEL_CHARS, runCliHandoff } from "../../src/lib/cli-handoff-server.mjs";
import { MAX_PROMPT_CHARS, openingPrompt } from "../../src/lib/handoff-prompt-file.mjs";
import { INTERACTIVE } from "../../src/lib/cli-interactive.mjs";
import { quotePosix } from "../../src/lib/terminal-launch.mjs";

const NOW = new Date(2026, 10, 16, 9, 5, 3);
const NAMES = { codex: "Codex", gemini: "Gemini CLI", hermes: "Hermes Agent", antigravity: "Antigravity CLI", claude: "Claude Code" };

/** A child process that reports "spawn" (or the given error) on the next tick. */
function fakeChild({ error } = {}) {
  const child = new EventEmitter();
  child.unrefs = 0;
  child.unref = () => {
    child.unrefs++;
  };
  process.nextTick(() => (error ? child.emit("error", error) : child.emit("spawn")));
  return child;
}

function setup(t, overrides = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cli-handoff-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const codeRoot = path.join(tmp, "project folder & co");
  fs.mkdirSync(codeRoot);
  const handoffDir = path.join(tmp, "career-ops-handoffs");
  const calls = [];
  const resolved = [];
  const deps = {
    resolveCli: (id) => {
      resolved.push(id);
      return NAMES[id] ? { spec: { id, name: NAMES[id] }, binPath: path.join(tmp, "bin", `${id}.exe`) } : null;
    },
    cliName: (id) => NAMES[id],
    codeRoot,
    handoffDir,
    // linux plan: deterministic on any machine, with xterm "found" on PATH.
    platform: "linux",
    env: { PATH: "/usr/bin" },
    fs: { ...fs, accessSync: (p) => (p === "/usr/bin/xterm" ? undefined : fs.accessSync(p)) },
    spawn: (command, args, options) => {
      const child = fakeChild();
      calls.push({ command, args, options, child });
      return child;
    },
    now: NOW,
    settleMs: 1000,
    ...overrides,
  };
  return { tmp, codeRoot, handoffDir, deps, calls, resolved };
}

const files = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);

test("a normal handoff writes the prompt file and opens the CLI in the project folder", async (t) => {
  const { codeRoot, handoffDir, deps, calls } = setup(t);
  const prompt = 'Evaluate "this" job\nline two $HOME %PATH%';
  const res = await runCliHandoff({ cliId: "gemini", prompt, label: "Acme job" }, deps);

  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(Object.keys(res.body).sort(), ["cli", "file", "ok", "terminal"]);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.cli, "Gemini CLI");
  assert.equal(res.body.terminal, "xterm");
  assert.equal(path.dirname(res.body.file), handoffDir);
  assert.match(path.basename(res.body.file), /^20261116-090503-acme-job\.md$/);
  assert.ok(fs.readFileSync(res.body.file, "utf8").endsWith(prompt));
  assert.ok(!JSON.stringify(res.body).includes("Evaluate"), "the prompt is never echoed back");

  assert.equal(calls.length, 1);
  const [{ command, args, options, child }] = calls;
  assert.equal(command, "/usr/bin/xterm");
  assert.deepEqual(options, { cwd: codeRoot, detached: true, stdio: "ignore", shell: false });
  assert.ok(!("windowsHide" in options), "the terminal must be visible");
  assert.equal(child.unrefs, 1);
  // The shell line names the binary, the readDirs flag and the opening line.
  const line = args[args.length - 1];
  assert.ok(line.includes("--include-directories"), line);
  assert.ok(line.includes(handoffDir), line);
  assert.ok(line.includes("--prompt-interactive"), line);
  assert.ok(line.includes(openingPrompt(res.body.file)), line);
  assert.ok(line.startsWith(`cd '${codeRoot}' && `), line);
});

test("the argv handed to the planner carries the readDirs flag before the opening", async (t) => {
  // Read back from the linux plan's shell line, which quotes each argv element
  // in order (the win32 plan hides them in base64).
  const { handoffDir, deps, calls } = setup(t);
  const res = await runCliHandoff({ cliId: "antigravity", prompt: "do it" }, deps);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const line = calls[0].args.at(-1);
  const opening = openingPrompt(res.body.file);
  const order = ["--add-dir", handoffDir, "--prompt-interactive", opening].map((s) => line.indexOf(s));
  assert.ok(order.every((i) => i >= 0), line);
  assert.deepEqual([...order].sort((a, b) => a - b), order, "flag, dir, then the opening");
});

test("an empty or omitted prompt opens a plain session and writes no file", async (t) => {
  for (const body of [{ cliId: "hermes" }, { cliId: "hermes", prompt: "" }, { cliId: "hermes", prompt: "  \n " }]) {
    const { handoffDir, deps, calls } = setup(t);
    const res = await runCliHandoff(body, deps);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.file, null);
    assert.equal(res.body.cli, "Hermes Agent");
    assert.deepEqual(files(handoffDir), []);
    const line = calls[0].args.at(-1);
    assert.match(line, /hermes\.exe' chat; exec/, "sessionArgs: `hermes chat`, no -q");
    assert.ok(!line.includes("-q"), line);
  }
  const { deps, calls } = setup(t);
  await runCliHandoff({ cliId: "codex" }, deps);
  assert.match(calls[0].args.at(-1), /codex\.exe'?; exec/, "codex starts bare");
});

test("claude is refused: it uses the deep link", async (t) => {
  const { deps, calls, resolved } = setup(t);
  const res = await runCliHandoff({ cliId: "claude", prompt: "x" }, deps);
  assert.equal(res.status, 400);
  assert.match(res.body.error, /claude-cli:\/\//);
  assert.deepEqual([calls.length, resolved.length], [0, 0]);
});

test("an unknown or unsupported id is a 400 and nothing is looked up", async (t) => {
  for (const cliId of ["nope", "__proto__", "toString"]) {
    const { deps, calls, resolved, handoffDir } = setup(t);
    const res = await runCliHandoff({ cliId, prompt: "x" }, deps);
    assert.equal(res.status, 400, cliId);
    assert.match(res.body.error, /cannot be opened in a terminal/);
    assert.deepEqual([calls.length, resolved.length, files(handoffDir).length], [0, 0, 0]);
  }
});

test("a supported CLI that is not installed is a 404 naming it", async (t) => {
  const id = Object.keys(INTERACTIVE).find((k) => !NAMES[k]);
  const { deps, calls, handoffDir } = setup(t, { cliName: (k) => (k === id ? "Some CLI" : undefined) });
  const res = await runCliHandoff({ cliId: id, prompt: "x" }, deps);
  assert.equal(res.status, 404);
  assert.equal(res.body.error, "Some CLI is not installed on this machine.");
  assert.deepEqual([calls.length, files(handoffDir).length], [0, 0]);
});

test("bad input types and sizes are 400s with nothing written or spawned", async (t) => {
  const bads = [
    null,
    "gemini",
    42,
    ["gemini"],
    {},
    { cliId: 7 },
    { cliId: "" },
    { cliId: "   " },
    { cliId: "g".repeat(MAX_CLI_ID_CHARS + 1) },
    { cliId: "gemini", prompt: 5 },
    { cliId: "gemini", prompt: { text: "x" } },
    { cliId: "gemini", prompt: null },
    { cliId: "gemini", prompt: "x".repeat(MAX_PROMPT_CHARS + 1) },
    { cliId: "gemini", prompt: "x", label: 3 },
    { cliId: "gemini", prompt: "x", label: "l".repeat(MAX_LABEL_CHARS + 1) },
  ];
  for (const body of bads) {
    const { deps, calls, handoffDir } = setup(t);
    const res = await runCliHandoff(body, deps);
    assert.equal(res.status, 400, JSON.stringify(body)?.slice(0, 80));
    assert.equal(typeof res.body.error, "string");
    assert.deepEqual([calls.length, files(handoffDir).length], [0, 0], JSON.stringify(body)?.slice(0, 80));
  }
  const { deps } = setup(t);
  const res = await runCliHandoff({ cliId: "gemini", prompt: "x".repeat(MAX_PROMPT_CHARS + 1) }, deps);
  assert.equal(res.body.error, `The prompt is ${MAX_PROMPT_CHARS + 1} characters; the limit is ${MAX_PROMPT_CHARS}.`);
  const ok = await runCliHandoff({ cliId: "gemini", prompt: "x".repeat(MAX_PROMPT_CHARS) }, setup(t).deps);
  assert.equal(ok.status, 200, "exactly the limit is accepted");
});

test("a launch-plan error is a 500 and the prompt file just written is deleted", async (t) => {
  // No terminal emulator on PATH → the linux plan returns { error }.
  const { deps, calls, handoffDir } = setup(t, { fs: { ...fs, accessSync: () => { throw new Error("no"); } } });
  const res = await runCliHandoff({ cliId: "gemini", prompt: "secret cv" }, deps);
  assert.equal(res.status, 500);
  assert.match(res.body.error, /no terminal emulator found/);
  assert.equal(calls.length, 0);
  assert.deepEqual(files(handoffDir), []);
});

test("an unsupported platform is a 500 with the file cleaned up", async (t) => {
  const { deps, handoffDir } = setup(t, { platform: "aix" });
  const res = await runCliHandoff({ cliId: "codex", prompt: "p" }, deps);
  assert.equal(res.status, 500);
  assert.match(res.body.error, /not supported on aix/);
  assert.deepEqual(files(handoffDir), []);
});

test("spawn throwing is a 500 with the message, and the file is deleted", async (t) => {
  const { deps, handoffDir } = setup(t, {
    spawn: () => {
      throw Object.assign(new Error("spawn EACCES"), { code: "EACCES" });
    },
  });
  const res = await runCliHandoff({ cliId: "gemini", prompt: "p" }, deps);
  assert.equal(res.status, 500);
  assert.equal(res.body.error, "Could not open xterm: spawn EACCES");
  assert.deepEqual(files(handoffDir), []);
});

test("an async spawn error is a 500, the file is deleted and the child is not unref'd", async (t) => {
  let child;
  const { deps, handoffDir } = setup(t, {
    spawn: () => (child = fakeChild({ error: Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }) })),
  });
  const res = await runCliHandoff({ cliId: "gemini", prompt: "p" }, deps);
  assert.equal(res.status, 500);
  assert.match(res.body.error, /spawn ENOENT/);
  assert.deepEqual(files(handoffDir), []);
  assert.equal(child.unrefs, 0);
  // A later error has a listener, so it cannot crash the server.
  assert.doesNotThrow(() => child.emit("error", new Error("late")));
});

test("a child that reports nothing within the wait is taken as started", async (t) => {
  const silent = new EventEmitter();
  silent.unref = () => {};
  const { deps } = setup(t, { spawn: () => silent, settleMs: 20 });
  const res = await runCliHandoff({ cliId: "codex", prompt: "p" }, deps);
  assert.equal(res.status, 200);
});

test("a prune failure does not stop the handoff", async (t) => {
  const { deps } = setup(t);
  const res = await runCliHandoff({ cliId: "gemini", prompt: "p" }, {
    ...deps,
    fs: { ...deps.fs, readdirSync: () => { throw Object.assign(new Error("EPERM"), { code: "EPERM" }); } },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
});

test("a prompt-file write failure is a 500 and nothing is spawned", async (t) => {
  const { deps, calls } = setup(t);
  const res = await runCliHandoff({ cliId: "gemini", prompt: "p" }, {
    ...deps,
    fs: { ...deps.fs, writeFileSync: () => { throw Object.assign(new Error("disk full"), { code: "ENOSPC" }); } },
  });
  assert.equal(res.status, 500);
  assert.match(res.body.error, /Could not write the handoff prompt file: disk full/);
  assert.equal(calls.length, 0);
});

test("a handoff folder the CLI's flag cannot express is a 500 with the file deleted", async (t) => {
  const { tmp, deps, calls } = setup(t);
  const handoffDir = path.join(tmp, "Smith, J", "career-ops-handoffs");
  const res = await runCliHandoff({ cliId: "gemini", prompt: "p" }, { ...deps, handoffDir });
  assert.equal(res.status, 500);
  assert.match(res.body.error, /cannot be pointed at the prompt file/);
  assert.equal(calls.length, 0);
  assert.deepEqual(files(handoffDir), []);
});

test("old prompt files are pruned before a new one is written", async (t) => {
  const { handoffDir, deps } = setup(t);
  fs.mkdirSync(handoffDir, { recursive: true });
  const old = path.join(handoffDir, "old.md");
  fs.writeFileSync(old, "x");
  const d = new Date(NOW.getTime() - 10 * 24 * 60 * 60 * 1000);
  fs.utimesSync(old, d, d);
  const res = await runCliHandoff({ cliId: "gemini", prompt: "p" }, deps);
  assert.equal(res.status, 200);
  assert.equal(fs.existsSync(old), false);
});

test("a relative project folder is refused before anything is written", async (t) => {
  const { deps, calls, handoffDir } = setup(t, { codeRoot: "relative/folder" });
  const res = await runCliHandoff({ cliId: "gemini", prompt: "p" }, deps);
  assert.equal(res.status, 500);
  assert.deepEqual([calls.length, files(handoffDir).length], [0, 0]);
});

test("on Windows without Windows Terminal it opens a console through ComSpec, in the project folder", async (t) => {
  const comspec = "C:\\Windows\\system32\\cmd.exe";
  const { codeRoot, deps, calls } = setup(t, {
    platform: "win32",
    env: { ComSpec: comspec, SystemRoot: "C:\\Windows", PATH: "" },
    fs: { ...fs, accessSync: () => { throw new Error("absent"); } },
  });
  const res = await runCliHandoff({ cliId: "codex", prompt: "p" }, deps);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.terminal, "Command Prompt window");
  assert.equal(calls[0].command, comspec);
  assert.deepEqual(calls[0].args.slice(0, 4), ["/d", "/c", "start", ""]);
  assert.deepEqual(calls[0].options, { cwd: codeRoot, detached: true, stdio: "ignore", shell: false });
});

test("a data folder outside the project folder is added as a readable dir after the handoff folder", async (t) => {
  const { tmp, handoffDir, deps, calls } = setup(t);
  // A sibling whose name starts with the project folder's is still outside it.
  const dataRoot = path.join(tmp, "project folder & co-data");
  for (const [cliId, flag] of [["antigravity", "--add-dir"], ["gemini", "--include-directories"]]) {
    calls.length = 0;
    const res = await runCliHandoff({ cliId, prompt: "evaluate" }, { ...deps, dataRoot });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const line = calls[0].args.at(-1);
    const first = line.indexOf(flag);
    const second = line.indexOf(flag, first + 1);
    const order = [first, line.indexOf(handoffDir), second, line.indexOf(dataRoot), line.indexOf(openingPrompt(res.body.file))];
    assert.ok(order.every((i) => i >= 0), line);
    assert.deepEqual([...order].sort((a, b) => a - b), order, `${cliId}: handoff dir, then data dir, then the opening`);
  }
});

test("a data folder that is the project folder or inside it adds no flag", async (t) => {
  const { codeRoot, deps, calls } = setup(t);
  for (const dataRoot of [codeRoot, path.join(codeRoot, "data root")]) {
    calls.length = 0;
    const res = await runCliHandoff({ cliId: "antigravity", prompt: "evaluate" }, { ...deps, dataRoot });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const line = calls[0].args.at(-1);
    assert.equal(line.split("--add-dir").length - 1, 1, "only the handoff folder");
    if (dataRoot !== codeRoot) assert.ok(!line.includes(dataRoot), line);
  }
});

test("a plain session also gets the outside data folder; a CLI without the flag gets nothing", async (t) => {
  const { tmp, handoffDir, deps, calls } = setup(t);
  const dataRoot = path.join(tmp, "elsewhere", "career-ops-data");
  let res = await runCliHandoff({ cliId: "gemini" }, { ...deps, dataRoot });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  let line = calls[0].args.at(-1);
  assert.ok(line.includes(`--include-directories ${quotePosix(dataRoot)}`), line);
  assert.ok(!line.includes(handoffDir), "no prompt file, so no handoff folder");
  res = await runCliHandoff({ cliId: "hermes", prompt: "x" }, { ...deps, dataRoot });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  line = calls[1].args.at(-1);
  assert.ok(!line.includes(dataRoot), line);
});

test("a data folder the CLI's flag cannot express is refused before anything is written", async (t) => {
  const { tmp, deps, calls, handoffDir } = setup(t);
  const dataRoot = path.join(tmp, "Smith, J", "career-ops-data");
  for (const body of [{ cliId: "gemini", prompt: "evaluate" }, { cliId: "gemini" }]) {
    const res = await runCliHandoff(body, { ...deps, dataRoot });
    assert.equal(res.status, 500);
    assert.match(res.body.error, /^Gemini CLI cannot be given access to your data folder .*Smith, J/);
    assert.deepEqual([calls.length, files(handoffDir).length], [0, 0]);
  }
  // Codex reads outside its folder already, so the comma does not matter to it.
  const res = await runCliHandoff({ cliId: "codex", prompt: "evaluate" }, { ...deps, dataRoot });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.ok(!calls[0].args.at(-1).includes(dataRoot));
});

test("a relative data folder is refused before anything is written", async (t) => {
  const { deps, calls, handoffDir } = setup(t, { dataRoot: "relative/data" });
  const res = await runCliHandoff({ cliId: "gemini", prompt: "p" }, deps);
  assert.equal(res.status, 500);
  assert.equal(res.body.error, "The data folder could not be determined.");
  assert.deepEqual([calls.length, files(handoffDir).length], [0, 0]);
});
