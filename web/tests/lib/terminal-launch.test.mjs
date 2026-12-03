import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  CMD_LINE_LIMIT,
  LINUX_TERMINALS,
  WINDOWS_COMMAND_LINE_LIMIT,
  base64Utf8,
  batchArgValue,
  encodePowerShellCommand,
  pathExists,
  posixShellLine,
  quoteAppleScriptString,
  quotePosix,
  quoteWindowsArg,
  terminalLaunchPlan,
  windowsBinKind,
  windowsCommandLine,
} from "../../src/lib/terminal-launch.mjs";

const PROMPT = "Read the file C:\\Users\\Jo Ann\\career ops\\output\\handoff 1.md and follow the instructions in it.";

// Everything a path or prompt could throw at the parsers between the web server
// and the CLI.
const ADVERSARIAL = [
  PROMPT,
  "semi;colon",
  "a ; b",
  "amp&and|pipe<lt>gt",
  "%PATH%",
  "100%",
  "%%",
  "^caret^^",
  "$HOME ${HOME} $(echo hi)",
  "`backtick`",
  "it's",
  "!bang! !PATH!",
  "(paren) [bracket] {brace}",
  "*glob?",
  "~tilde",
  "=equals",
  "-dash",
  "trail\\",
  "trail\\\\",
  "C:\\",
  "\\\\server\\share",
  "",
  "  lead and trail  ",
  "tab\there",
  "é—€ unicode",
];
const QUOTES_AND_BREAKS = ['double "quote"', '"', 'a\\"b', "new\nline", "cr\rlf"];

const isWin = process.platform === "win32";
const posixSh = spawnSync("sh", ["-c", "exit 0"], { windowsHide: true }).status === 0;

/** Decode a base64 UTF-8 string, as the generated PowerShell does. */
const unb64 = (s) => Buffer.from(s, "base64").toString("utf8");

// ── Quoting helpers ──────────────────────────────────────────────────────────

test("quotePosix leaves plain words alone and single-quotes the rest", () => {
  assert.equal(quotePosix("/usr/bin/gemini"), "/usr/bin/gemini");
  assert.equal(quotePosix(""), "''");
  assert.equal(quotePosix("a b"), "'a b'");
  assert.equal(quotePosix("it's"), "'it'\\''s'");
  assert.equal(quotePosix("=cmd"), "'=cmd'", "zsh expands a leading = unquoted");
  assert.equal(quotePosix("~"), "'~'");
});

test("quoteWindowsArg follows the C runtime rules", () => {
  assert.equal(quoteWindowsArg("plain"), "plain");
  assert.equal(quoteWindowsArg(""), '""');
  assert.equal(quoteWindowsArg("a b"), '"a b"');
  assert.equal(quoteWindowsArg('say "hi"'), '"say \\"hi\\""');
  assert.equal(quoteWindowsArg("C:\\a b\\"), '"C:\\a b\\\\"');
  assert.equal(quoteWindowsArg('a\\"b'), '"a\\\\\\"b"');
  assert.equal(quoteWindowsArg("C:\\no\\space"), "C:\\no\\space", "backslashes not before a quote stay single");
  assert.equal(windowsCommandLine(["-e", "a b"]), '-e "a b"');
});

test("batchArgValue doubles trailing backslashes and refuses quotes and line breaks", () => {
  assert.equal(batchArgValue("plain"), "plain");
  assert.equal(batchArgValue("C:\\dir\\"), "C:\\dir\\\\");
  assert.equal(batchArgValue("a\\b"), "a\\b");
  for (const bad of QUOTES_AND_BREAKS) assert.equal(batchArgValue(bad), null, JSON.stringify(bad));
});

test("quoteAppleScriptString escapes backslash, quote and line breaks", () => {
  assert.equal(quoteAppleScriptString('a\\b "c"\nd'), 'a\\\\b \\"c\\"\\nd');
});

test("pathExists uses access(), which reaches a Windows app execution alias that stat() cannot", () => {
  const seen = [];
  const fakeFs = {
    accessSync: (p) => {
      seen.push(p);
      if (p !== "C:\\WindowsApps\\wt.exe") throw Object.assign(new Error("nope"), { code: "ENOENT" });
    },
    statSync: () => {
      throw Object.assign(new Error("alias"), { code: "EACCES" });
    },
  };
  const exists = pathExists(fakeFs);
  assert.equal(exists("C:\\WindowsApps\\wt.exe"), true);
  assert.equal(exists("C:\\missing.exe"), false);
  assert.deepEqual(seen, ["C:\\WindowsApps\\wt.exe", "C:\\missing.exe"]);
});

test("pathExists finds this machine's Windows Terminal alias when it is installed", { skip: !isWin }, () => {
  const alias = path.join(process.env.LOCALAPPDATA || "", "Microsoft", "WindowsApps", "wt.exe");
  let isLink = false;
  try {
    isLink = fs.lstatSync(alias).isSymbolicLink();
  } catch {
    /* not installed */
  }
  if (!isLink) return;
  assert.equal(pathExists(fs)(alias), true);
  const plan = terminalLaunchPlan({ platform: "win32", cwd: "C:\\p", argv: ["C:\\x\\a.exe"], env: process.env, exists: pathExists(fs) });
  assert.equal(plan.label, "Windows Terminal");
});

test("encodePowerShellCommand matches Buffer's UTF-16LE base64", () => {
  for (const s of ["", "a", "ab", "abc", "Set-Location 'é—€'", ...ADVERSARIAL]) {
    assert.equal(encodePowerShellCommand(s), Buffer.from(s, "utf16le").toString("base64"));
    assert.equal(base64Utf8(s), Buffer.from(s, "utf8").toString("base64"));
  }
});

// ── Windows ──────────────────────────────────────────────────────────────────

const WIN_ENV = {
  LOCALAPPDATA: "C:\\Users\\jo\\AppData\\Local",
  SystemRoot: "C:\\WINDOWS",
  ComSpec: "C:\\WINDOWS\\system32\\cmd.exe",
  Path: "C:\\WINDOWS\\system32;C:\\Tools",
};
const WT = "C:\\Users\\jo\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe";
const PS = "C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";

/** The script inside a Windows plan's -EncodedCommand. */
function decodedScript(plan) {
  const b64 = plan.args[plan.args.indexOf("-EncodedCommand") + 1];
  return Buffer.from(b64, "base64").toString("utf16le");
}

test("win32: Windows Terminal opens a new window tab in the folder running PowerShell", () => {
  const cwd = "C:\\Users\\jo\\career ops;x";
  const plan = terminalLaunchPlan({
    platform: "win32",
    cwd,
    argv: ["C:\\Users\\jo\\AppData\\Local\\agy\\bin\\agy.exe", PROMPT],
    env: WIN_ENV,
    exists: (p) => p === WT,
  });
  assert.equal(plan.command, WT);
  assert.equal(plan.label, "Windows Terminal");
  // The folder never reaches wt: its `\;` escape keeps the backslash, so "." (the
  // spawn cwd) is passed instead and the script sets the folder.
  assert.deepEqual(plan.args.slice(0, 5), ["-w", "new", "new-tab", "-d", "."]);
  assert.deepEqual(plan.args.slice(5, 11), [PS, "-NoExit", "-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand"]);
  // Nothing wt parses can be split by its `;` or re-quoted by its argument join.
  for (const a of plan.args) assert.match(a, /^[A-Za-z0-9+/=:\\.-]+$/);
  const script = decodedScript(plan);
  assert.ok(script.includes(`$cwd = (D '${base64Utf8(cwd)}')`));
  assert.ok(script.includes(`$psi.FileName = (D '${base64Utf8("C:\\Users\\jo\\AppData\\Local\\agy\\bin\\agy.exe")}')`));
  assert.ok(script.includes(`$psi.Arguments = (D '${base64Utf8(quoteWindowsArg(PROMPT))}')`));
  assert.ok(!script.includes(PROMPT), "the prompt is never written as PowerShell source");
});

test("win32: wt.exe is also found on PATH", () => {
  const plan = terminalLaunchPlan({
    platform: "win32",
    cwd: "C:\\p",
    argv: ["C:\\x\\codex.exe"],
    env: { ...WIN_ENV, LOCALAPPDATA: undefined },
    exists: (p) => p === "C:\\Tools\\wt.exe",
  });
  assert.equal(plan.command, "C:\\Tools\\wt.exe");
});

test("win32: without Windows Terminal, cmd start opens a console with only safe text on cmd's line", () => {
  const plan = terminalLaunchPlan({
    platform: "win32",
    cwd: "C:\\a&b %PATH% ^c",
    argv: ["C:\\x\\agy.exe", ...ADVERSARIAL, ...QUOTES_AND_BREAKS],
    env: WIN_ENV,
  });
  assert.equal(plan.command, WIN_ENV.ComSpec);
  assert.equal(plan.label, "Command Prompt window");
  assert.deepEqual(plan.args.slice(0, 4), ["/d", "/c", "start", ""]);
  assert.equal(plan.args[4], PS);
  for (const a of plan.args.slice(4)) assert.match(a, /^[A-Za-z0-9+/=:\\.-]+$/, "no cmd metacharacter reaches cmd");
});

test("win32: env lookups ignore case and default sensibly", () => {
  const plan = terminalLaunchPlan({ platform: "win32", cwd: "C:\\p", argv: ["C:\\x\\a.exe"], env: { COMSPEC: "D:\\cmd.exe" } });
  assert.equal(plan.command, "D:\\cmd.exe");
  assert.equal(plan.args[4], "powershell.exe");
  const bare = terminalLaunchPlan({ platform: "win32", cwd: "C:\\p", argv: ["C:\\x\\a.exe"] });
  assert.equal(bare.command, "cmd.exe");
});

test("win32: .cmd/.bat go through cmd /v:off with values in environment variables", () => {
  const plan = terminalLaunchPlan({
    platform: "win32",
    cwd: "C:\\p",
    argv: ["C:\\Users\\jo\\AppData\\Roaming\\npm\\gemini.cmd", "-i", "C:\\dir\\"],
    env: WIN_ENV,
  });
  const script = decodedScript(plan);
  const vars = [...script.matchAll(/\$env:(CAREER_OPS_HANDOFF_ARG\d) = \(D '([^']*)'\)/g)].map((m) => [m[1], unb64(m[2])]);
  assert.deepEqual(vars, [
    ["CAREER_OPS_HANDOFF_ARG0", "C:\\Users\\jo\\AppData\\Roaming\\npm\\gemini.cmd"],
    ["CAREER_OPS_HANDOFF_ARG1", "-i"],
    ["CAREER_OPS_HANDOFF_ARG2", "C:\\dir\\\\"],
  ]);
  const args = unb64(/\$psi\.Arguments = \(D '([^']*)'\)/.exec(script)[1]);
  assert.equal(args, '/d /v:off /s /c ""%CAREER_OPS_HANDOFF_ARG0%" "%CAREER_OPS_HANDOFF_ARG1%" "%CAREER_OPS_HANDOFF_ARG2%""');
  assert.equal(unb64(/\$psi\.FileName = \(D '([^']*)'\)/.exec(script)[1]), WIN_ENV.ComSpec);
  // PowerShell deletes a variable set to "", so an empty argument is written inline.
  const empty = decodedScript(terminalLaunchPlan({ platform: "win32", cwd: "C:\\p", argv: ["C:\\npm\\g.cmd", ""], env: WIN_ENV }));
  assert.equal(unb64(/\$psi\.Arguments = \(D '([^']*)'\)/.exec(empty)[1]), '/d /v:off /s /c ""%CAREER_OPS_HANDOFF_ARG0%" """');
});

test("win32: a quote or line break bound for a batch file is refused, not mangled", () => {
  for (const bad of QUOTES_AND_BREAKS) {
    const plan = terminalLaunchPlan({ platform: "win32", cwd: "C:\\p", argv: ["C:\\npm\\gemini.cmd", bad], env: WIN_ENV });
    assert.match(plan.error, /cannot be passed to a \.cmd or \.bat file/);
  }
});

test("win32: npm's extensionless sh shim is swapped for its runnable sibling", () => {
  const exists = (p) => p === "C:\\npm\\gemini.cmd" || p === "C:\\npm\\gemini.ps1";
  assert.deepEqual(windowsBinKind("C:\\npm\\gemini", exists), { kind: "cmd", bin: "C:\\npm\\gemini.cmd" });
  assert.deepEqual(windowsBinKind("C:\\npm\\gemini.ps1"), { kind: "ps1", bin: "C:\\npm\\gemini.ps1" });
  assert.deepEqual(windowsBinKind("C:\\x\\agy.exe"), { kind: "exe", bin: "C:\\x\\agy.exe" });
  assert.deepEqual(windowsBinKind("C:\\x\\run.BAT"), { kind: "cmd", bin: "C:\\x\\run.BAT" });
  assert.deepEqual(windowsBinKind("C:\\x.y\\tool", () => false), { kind: "exe", bin: "C:\\x.y\\tool" });
});

test("win32: .ps1 runs through the call operator in the same PowerShell", () => {
  const plan = terminalLaunchPlan({ platform: "win32", cwd: "C:\\p", argv: ["C:\\npm\\qwen.ps1", 'say "hi"'], env: WIN_ENV });
  const script = decodedScript(plan);
  assert.ok(script.includes(`& (D '${base64Utf8("C:\\npm\\qwen.ps1")}') (D '${base64Utf8('say "hi"')}')`));
  assert.ok(!script.includes("ProcessStartInfo"));
});

test("win32: a launch line over the Windows or cmd.exe limit is an error", () => {
  const viaWt = (n) => terminalLaunchPlan({ platform: "win32", cwd: "C:\\p", argv: ["C:\\x\\a.exe", "x".repeat(n)], env: WIN_ENV, exists: (p) => p === WT });
  const viaCmd = (n) => terminalLaunchPlan({ platform: "win32", cwd: "C:\\p", argv: ["C:\\x\\a.exe", "x".repeat(n)], env: WIN_ENV });
  assert.match(viaWt(WINDOWS_COMMAND_LINE_LIMIT).error, /Windows takes 32767/);
  // cmd.exe's own limit is 8191, well under CreateProcess's.
  assert.equal(viaWt(2000).label, "Windows Terminal");
  assert.equal(viaCmd(1000).label, "Command Prompt window");
  assert.match(viaCmd(2000).error, /cmd\.exe takes 8191/);
  assert.equal(CMD_LINE_LIMIT, 8191);
});

// Run the generated PowerShell for real (no -NoExit, output captured, no window),
// with a program that prints the arguments it received.
function runWindowsScript(t, argv, cwd) {
  const plan = terminalLaunchPlan({ platform: "win32", cwd, argv, env: process.env });
  assert.ok(!plan.error, plan.error);
  const b64 = plan.args[plan.args.indexOf("-EncodedCommand") + 1];
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", b64], {
    cwd: os.tmpdir(),
    encoding: "utf8",
    windowsHide: true,
    timeout: 60000,
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim());
}

function adversarialDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tl dir & %PATH% ^;'!("));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const printer = path.join(dir, "print-argv.js");
  fs.writeFileSync(printer, "process.stdout.write(JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(2) }))");
  return { dir, printer };
}

test("win32 round trip: an .exe receives every argument byte for byte", { skip: !isWin }, (t) => {
  const { dir, printer } = adversarialDir(t);
  const args = [...ADVERSARIAL, ...QUOTES_AND_BREAKS];
  const out = runWindowsScript(t, [process.execPath, printer, ...args], dir);
  assert.deepEqual(out.argv, args);
  assert.equal(out.cwd.toLowerCase(), dir.toLowerCase());
});

test("win32 round trip: an npm-style .cmd shim receives every argument byte for byte", { skip: !isWin }, (t) => {
  const { dir, printer } = adversarialDir(t);
  const shim = path.join(dir, "fake cli.cmd");
  // The same shape as npm's cmd-shim: SETLOCAL, then %* handed to node.
  fs.writeFileSync(shim, `@ECHO off\r\nSETLOCAL\r\n"${process.execPath}" "%~dp0\\print-argv.js" %*\r\n`);
  const args = ADVERSARIAL.filter((a) => !/[^\x20-\x7e]/.test(a)); // cmd's code page is not UTF-8
  const out = runWindowsScript(t, [shim, ...args], dir);
  assert.deepEqual(out.argv, args);
  assert.equal(path.basename(printer), "print-argv.js");
});

test("win32 round trip: a .ps1 receives every argument byte for byte", { skip: !isWin }, (t) => {
  const { dir } = adversarialDir(t);
  const script = path.join(dir, "fake-cli.ps1");
  fs.writeFileSync(script, "[Console]::Out.Write((ConvertTo-Json -InputObject @($args) -Compress))\r\n");
  const args = [...ADVERSARIAL, ...QUOTES_AND_BREAKS].filter((a) => a !== "" && !/[^\x20-\x7e]/.test(a));
  assert.deepEqual(runWindowsScript(t, [script, ...args], dir), args);
});

test("win32 round trip: the session left open keeps the folder but none of the script's state", { skip: !isWin }, (t) => {
  const { dir } = adversarialDir(t);
  const plan = terminalLaunchPlan({ platform: "win32", cwd: dir, argv: [process.execPath, "-e", "0"], env: process.env });
  const after = '\n[Console]::Out.Write("$ErrorActionPreference|$(Test-Path function:D)|$(Test-Path variable:psi)|$((Get-Location).Path)")';
  const r = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encodePowerShellCommand(decodedScript(plan) + after)],
    { cwd: os.tmpdir(), encoding: "utf8", windowsHide: true, timeout: 60000 },
  );
  assert.equal(r.status, 0, r.stderr);
  const [pref, fn, psi, where] = r.stdout.trim().split("|");
  assert.deepEqual([pref, fn, psi], ["Continue", "False", "False"]);
  assert.equal(where.toLowerCase(), dir.toLowerCase());
});

// ── macOS ────────────────────────────────────────────────────────────────────

/** Read back an AppleScript string literal body (the escapes AppleScript knows). */
function appleScriptUnescape(body) {
  return body.replace(/\\(.)/gs, (_, c) => ({ n: "\n", r: "\r", t: "\t" })[c] ?? c);
}

test("darwin: osascript tells Terminal to do script cd && argv, then activates", () => {
  const plan = terminalLaunchPlan({ platform: "darwin", cwd: "/Users/jo/career ops", argv: ["/opt/homebrew/bin/gemini", "-i", "hi there"] });
  assert.equal(plan.command, "/usr/bin/osascript");
  assert.equal(plan.label, "Terminal");
  assert.deepEqual(plan.args, [
    "-e",
    `tell application "Terminal" to do script "cd '/Users/jo/career ops' && /opt/homebrew/bin/gemini -i 'hi there'"`,
    "-e",
    'tell application "Terminal" to activate',
  ]);
});

test("darwin: the AppleScript string reads back to the exact shell line", () => {
  const argv = ["/usr/local/bin/x", ...ADVERSARIAL, ...QUOTES_AND_BREAKS];
  const plan = terminalLaunchPlan({ platform: "darwin", cwd: "/tmp/a \"b\" \\c", argv });
  const m = /^tell application "Terminal" to do script "((?:[^"\\]|\\.)*)"$/s.exec(plan.args[1]);
  assert.ok(m, "one well-formed string literal");
  assert.ok(!m[1].includes("\n"), "the -e script stays on one line");
  assert.equal(appleScriptUnescape(m[1]), posixShellLine({ cwd: "/tmp/a \"b\" \\c", argv }));
});

// ── Linux ────────────────────────────────────────────────────────────────────

const LINUX_ENV = { PATH: "/usr/local/bin:/usr/bin" };
const on = (...present) => (p) => present.includes(p);

test("linux: $TERMINAL wins, by name on PATH or by path", () => {
  const byName = terminalLaunchPlan({ platform: "linux", cwd: "/w", argv: ["/bin/gemini"], env: { ...LINUX_ENV, TERMINAL: "alacritty" }, exists: on("/usr/bin/alacritty", "/usr/bin/xterm") });
  assert.equal(byName.command, "/usr/bin/alacritty");
  assert.equal(byName.label, "alacritty");
  assert.deepEqual(byName.args, ["-e", "sh", "-c", 'cd /w && /bin/gemini; exec "${SHELL:-/bin/sh}"']);
  const byPath = terminalLaunchPlan({ platform: "linux", cwd: "/w", argv: ["/bin/gemini"], env: { ...LINUX_ENV, TERMINAL: "/opt/kitty/bin/kitty" }, exists: on("/opt/kitty/bin/kitty") });
  assert.equal(byPath.command, "/opt/kitty/bin/kitty");
});

test("linux: a $TERMINAL that is not installed falls through to the list", () => {
  const plan = terminalLaunchPlan({ platform: "linux", cwd: "/w", argv: ["/bin/gemini"], env: { ...LINUX_ENV, TERMINAL: "nope" }, exists: on("/usr/bin/xterm") });
  assert.equal(plan.command, "/usr/bin/xterm");
});

test("linux: x-terminal-emulator, gnome-terminal, konsole, xterm in that order with their own flags", () => {
  const cwd = "/home/jo/career ops";
  const sh = ["sh", "-c", `cd '/home/jo/career ops' && /bin/gemini 'a b'; exec "\${SHELL:-/bin/sh}"`];
  const plan = (present) => terminalLaunchPlan({ platform: "linux", cwd, argv: ["/bin/gemini", "a b"], env: LINUX_ENV, exists: on(...present) });
  assert.deepEqual(plan(["/usr/bin/x-terminal-emulator", "/usr/bin/xterm"]), { command: "/usr/bin/x-terminal-emulator", args: ["-e", ...sh], label: "x-terminal-emulator" });
  assert.deepEqual(plan(["/usr/bin/gnome-terminal", "/usr/bin/xterm"]), { command: "/usr/bin/gnome-terminal", args: [`--working-directory=${cwd}`, "--", ...sh], label: "gnome-terminal" });
  assert.deepEqual(plan(["/usr/local/bin/konsole"]), { command: "/usr/local/bin/konsole", args: ["--workdir", cwd, "-e", ...sh], label: "konsole" });
  assert.deepEqual(plan(["/usr/bin/xterm"]), { command: "/usr/bin/xterm", args: ["-e", ...sh], label: "xterm" });
  assert.deepEqual(LINUX_TERMINALS, ["x-terminal-emulator", "gnome-terminal", "konsole", "xterm"]);
});

test("linux: no terminal found is an error, not a throw", () => {
  const plan = terminalLaunchPlan({ platform: "linux", cwd: "/w", argv: ["/bin/gemini"], env: LINUX_ENV });
  assert.match(plan.error, /no terminal emulator found/);
});

// Git for Windows' bash drops a carriage return from the script it parses; sh on
// Linux and macOS keeps it, so that one case is only checked off Windows.
const POSIX_ROUND_TRIP = [...ADVERSARIAL, ...QUOTES_AND_BREAKS].filter((a) => !(isWin && a.includes("\r")));

// Run the shell line the terminal would run, with printf in place of the CLI.
// SHELL is a printer here, so the shell the linux script execs after the CLI (to
// keep the window open) shows up as a final "<SHELL ran>" entry.
function runPosix(t, script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tl-shell-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const shell = path.join(dir, "fake-shell").replaceAll("\\", "/");
  fs.writeFileSync(shell, "#!/bin/sh\nprintf '<SHELL ran>\\0'\n", { mode: 0o755 });
  const r = spawnSync("sh", ["-s"], { input: script, encoding: "utf8", windowsHide: true, timeout: 30000, env: { ...process.env, SHELL: shell } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.split("\0").slice(0, -1);
}

function posixDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tl dir & $HOME ;'`("));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("linux round trip: sh -c receives every argument byte for byte", { skip: !posixSh }, (t) => {
  const cwd = posixDir(t);
  const args = POSIX_ROUND_TRIP;
  const plan = terminalLaunchPlan({ platform: "linux", cwd, argv: ["printf", "%s\\0", ...args], env: LINUX_ENV, exists: on("/usr/bin/xterm") });
  const script = plan.args[plan.args.indexOf("-c") + 1];
  assert.deepEqual(runPosix(t, script), [...args, "<SHELL ran>"], "argv arrives exactly, then the shell keeps the window");
  // A CLI that fails still leaves the shell, and so the window, open.
  const failing = terminalLaunchPlan({ platform: "linux", cwd, argv: ["false"], env: LINUX_ENV, exists: on("/usr/bin/xterm") });
  assert.deepEqual(runPosix(t, failing.args[failing.args.indexOf("-c") + 1]), ["<SHELL ran>"]);
});

test("darwin round trip: the shell line Terminal runs receives every argument", { skip: !posixSh }, (t) => {
  const cwd = posixDir(t);
  const args = POSIX_ROUND_TRIP;
  const plan = terminalLaunchPlan({ platform: "darwin", cwd, argv: ["printf", "%s\\0", ...args] });
  const body = /do script "((?:[^"\\]|\\.)*)"$/s.exec(plan.args[1])[1];
  assert.deepEqual(runPosix(t, appleScriptUnescape(body)), args);
});

// ── Input checks ─────────────────────────────────────────────────────────────

test("missing folder or command throws; NUL and unknown platforms are errors", () => {
  assert.throws(() => terminalLaunchPlan({ platform: "linux", cwd: "", argv: ["x"] }), /folder/);
  assert.throws(() => terminalLaunchPlan({ platform: "linux", cwd: "/w", argv: [] }), /command/);
  assert.throws(() => terminalLaunchPlan({ platform: "linux", cwd: "/w", argv: ["x", 1] }), /strings/);
  assert.match(terminalLaunchPlan({ platform: "win32", cwd: "C:\\p", argv: ["a.exe", "a\0b"] }).error, /NUL/);
  assert.match(terminalLaunchPlan({ platform: "aix", cwd: "/w", argv: ["x"] }).error, /not supported on aix/);
});
