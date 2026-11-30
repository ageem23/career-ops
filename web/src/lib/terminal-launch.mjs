// terminal-launch.mjs — how to open a visible terminal window in a folder running one
// command, on each OS, for the CLI handoffs that are not Claude Code.
//
// Claude Code has a deep link (claude-code-handoff.mjs) that opens its own terminal.
// The other CLIs have none, so the local web server opens the window itself. This
// module only plans that launch: it turns { platform, cwd, argv } into a single
// { command, args } that child_process.spawn(command, args, { cwd, detached: true,
// stdio: "ignore", shell: false }) can run. Pass the folder as spawn's cwd: the
// Windows Terminal plan opens in "." and the console fallback inherits it. Do not
// set windowsHide, which can hide the console the fallback opens. Nothing here
// spawns, reads a file or looks at process.env; the caller injects env and exists()
// (build it with pathExists(fs), not fs.existsSync; see there), so every branch is
// asserted on any platform by web/tests/lib/terminal-launch.test.mjs.
//
// The hard part is quoting, because the argument (an opening prompt naming a path
// that may hold spaces, %, &, ^ or ;) crosses several parsers on its way:
//
// win32  The prompt never appears on a command line that cmd.exe or Windows
//        Terminal parses. The window runs `powershell.exe -NoExit -EncodedCommand
//        <base64>`, whose arguments hold only [A-Za-z0-9+/=-], so wt's `;` command
//        separator, its argument re-joining and cmd's ^ % & " rules have nothing to
//        bite on. wt gets `-d .`, never the folder itself: wt splits its arguments
//        at an unescaped `;`, and its `\;` escape keeps the backslash in the value
//        (_commandDelimiterRegex in microsoft/terminal AppCommandlineArgs.cpp), so
//        a folder holding `;` cannot be written there correctly. wt resolves "."
//        against the cwd wt.exe started in (Utils::EvaluateStartingDirectory).
//        Inside that script every value is itself base64 and decoded at
//        run time, so PowerShell quoting is never involved either. The script then
//        starts the CLI with an exact command line:
//          .exe          Process.Start with arguments quoted by the MSVC rules that
//                        CommandLineToArgvW and every C runtime parse.
//          .cmd / .bat   cmd.exe /d /v:off /s /c ""%VAR0%" "%VAR1%"": the values
//                        reach cmd through environment variables, which cmd expands
//                        once and never rescans, so % ^ & ! in them stay literal.
//                        A double quote or a line break cannot be passed to a batch
//                        file safely by any means (CVE-2024-27980), so such an
//                        argument is refused.
//          .ps1          the call operator inside the same PowerShell, so the
//                        strings never become a command line at all.
//        Windows Terminal (wt.exe) is preferred; without it, `cmd.exe /d /c start ""
//        powershell.exe ...` opens a classic console, within cmd's own 8191-character
//        line limit. The folder is set by the script (Set-Location -LiteralPath),
//        so it never crosses cmd either.
// darwin osascript tells Terminal.app to `do script "cd <q> && <q argv>"`: POSIX
//        single quoting for the shell, then AppleScript string escaping on top.
// linux  $TERMINAL, x-terminal-emulator, gnome-terminal, konsole or xterm, found
//        on PATH, running `sh -c 'cd <q> && <q argv>; exec "${SHELL:-/bin/sh}"'` as
//        one argument. The shell afterwards keeps the window open, as -NoExit does
//        on Windows and Terminal.app does on macOS, so a CLI that fails at once
//        leaves its error on screen instead of the window closing.

/** Windows' CreateProcess command line limit is 32,767 UTF-16 units. */
export const WINDOWS_COMMAND_LINE_LIMIT = 32767;

/** cmd.exe refuses a line over 8,191 characters ("The command line is too long."). */
export const CMD_LINE_LIMIT = 8191;

/** Linux terminal emulators tried, in order, after $TERMINAL. */
export const LINUX_TERMINALS = Object.freeze(["x-terminal-emulator", "gnome-terminal", "konsole", "xterm"]);

/** Environment variables the Windows batch path passes its values through. */
const BATCH_VAR = "CAREER_OPS_HANDOFF_ARG";

// ── Quoting helpers ────────────────────────────────────────────────────────────

/**
 * Quote one argument for a POSIX shell (sh, bash, zsh, dash): single quotes, with
 * an embedded single quote written as '\''. Inside single quotes nothing is special,
 * newlines included, so the result reads back byte for byte.
 * @param {string} arg
 */
export function quotePosix(arg) {
  const s = String(arg);
  if (s !== "" && /^[A-Za-z0-9_@%+:,./-]+$/.test(s)) return s;
  return `'${s.replaceAll("'", `'\\''`)}'`;
}

/**
 * Quote one argument by the rules CommandLineToArgvW and the Microsoft C runtime
 * use to split a command line (the rules libuv applies to spawn arguments): wrap in
 * double quotes when it holds whitespace or a quote, escape an embedded quote as \",
 * and double the backslashes that end up in front of a quote.
 * @param {string} arg
 */
export function quoteWindowsArg(arg) {
  const s = String(arg);
  if (s !== "" && !/[\s"]/.test(s)) return s;
  let out = '"';
  let backslashes = 0;
  for (const ch of s) {
    if (ch === "\\") {
      backslashes++;
    } else if (ch === '"') {
      out += "\\".repeat(backslashes * 2 + 1) + '"';
      backslashes = 0;
    } else {
      out += "\\".repeat(backslashes) + ch;
      backslashes = 0;
    }
  }
  return out + "\\".repeat(backslashes * 2) + '"';
}

/** A whole MSVC-style command line tail from an argument list. */
export function windowsCommandLine(args) {
  return args.map(quoteWindowsArg).join(" ");
}

/**
 * The value a batch-file argument must hold so that, once cmd has wrapped it in
 * double quotes and the batch has handed it on with %*, a C-runtime program reads
 * it back unchanged: trailing backslashes are doubled so they cannot escape the
 * closing quote. Returns null for a value no batch file can receive intact.
 * @param {string} arg
 */
export function batchArgValue(arg) {
  const s = String(arg);
  if (/["\r\n\0]/.test(s)) return null;
  const trailing = /\\*$/.exec(s)[0].length;
  return s + "\\".repeat(trailing);
}

/**
 * Escape a string for the inside of an AppleScript string literal: backslash and
 * double quote are escaped, and line breaks and tabs are written as escapes so the
 * -e script stays on one line.
 * @param {string} s
 */
export function quoteAppleScriptString(s) {
  return String(s)
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\t", "\\t");
}

/**
 * Encode a PowerShell script for -EncodedCommand (base64 of UTF-16LE). Pure: no
 * Buffer, so it runs anywhere.
 * @param {string} script
 */
export function encodePowerShellCommand(script) {
  const bytes = [];
  for (let i = 0; i < script.length; i++) {
    const unit = script.charCodeAt(i);
    bytes.push(unit & 0xff, unit >> 8);
  }
  return base64(bytes);
}

/** Base64 of a string's UTF-8 bytes. */
export function base64Utf8(s) {
  return base64(Array.from(new TextEncoder().encode(String(s))));
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function base64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b = 0, c = 0] = [bytes[i], bytes[i + 1], bytes[i + 2]];
    const n = (a << 16) | (b << 8) | c;
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    out += i + 1 < bytes.length ? B64[(n >> 6) & 63] : "=";
    out += i + 2 < bytes.length ? B64[n & 63] : "=";
  }
  return out;
}

/**
 * The exists() to pass to terminalLaunchPlan: true when fs.accessSync reaches the
 * path. Not fs.existsSync: Windows Terminal's wt.exe is an app execution alias in
 * %LOCALAPPDATA%\Microsoft\WindowsApps, stat() on that alias fails with EACCES, so
 * existsSync reports it missing and the plan would never pick Windows Terminal.
 * access() succeeds on it (the same check clis.ts findBin makes).
 * @param {{ accessSync: (p: string) => void }} fs  node:fs, injected
 * @returns {(p: string) => boolean}
 */
export function pathExists(fs) {
  return (p) => {
    try {
      fs.accessSync(p);
      return true;
    } catch {
      return false;
    }
  };
}

// ── Environment lookups (case-insensitive, as Windows names them) ─────────────

function envGet(env, name) {
  if (env[name] !== undefined && env[name] !== "") return env[name];
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === lower && v !== undefined && v !== "") return v;
  }
  return undefined;
}

function pathDirs(env, delimiter) {
  return (envGet(env, "PATH") || "").split(delimiter).filter(Boolean);
}

function joinPosix(dir, name) {
  return dir.endsWith("/") ? dir + name : `${dir}/${name}`;
}

function joinWin(dir, name) {
  return /[\\/]$/.test(dir) ? dir + name : `${dir}\\${name}`;
}

/** First "<dir>/<name>" that exists, over PATH; a name holding a slash is checked as is. */
function findOnPath(name, env, exists) {
  if (name.includes("/")) return exists(name) ? name : null;
  for (const dir of pathDirs(env, ":")) {
    const p = joinPosix(dir, name);
    if (exists(p)) return p;
  }
  return null;
}

// ── Windows ───────────────────────────────────────────────────────────────────

/**
 * How the CLI binary is started on Windows: "exe", "cmd" (also .bat), or "ps1".
 * findBin returns an extensionless file first when one exists, which on Windows is
 * usually npm's sh shim and cannot be started; its .exe / .cmd / .ps1 sibling is
 * used instead.
 * @returns {{ kind: "exe" | "cmd" | "ps1", bin: string }}
 */
export function windowsBinKind(bin, exists = () => false) {
  const ext = /\.([A-Za-z0-9]+)$/.exec(bin.replace(/^.*[\\/]/, ""))?.[1]?.toLowerCase();
  if (ext === "cmd" || ext === "bat") return { kind: "cmd", bin };
  if (ext === "ps1") return { kind: "ps1", bin };
  if (ext === "exe" || ext === "com") return { kind: "exe", bin };
  for (const [suffix, kind] of [[".exe", "exe"], [".cmd", "cmd"], [".bat", "cmd"], [".ps1", "ps1"]]) {
    if (exists(bin + suffix)) return { kind, bin: bin + suffix };
  }
  return { kind: "exe", bin };
}

/**
 * The PowerShell script the new window runs: go to the folder, then start the CLI
 * with its exact arguments. Every value is embedded as base64 and decoded at run
 * time, so no character of cwd or argv needs PowerShell quoting.
 *
 * @param {{ cwd: string, argv: string[], kind: "exe" | "cmd" | "ps1", comspec: string }} args
 * @returns {{ script: string } | { error: string }}
 */
export function windowsScript({ cwd, argv, kind, comspec }) {
  const lit = (s) => `(D '${base64Utf8(s)}')`;
  const lines = [
    "$ErrorActionPreference = 'Stop'",
    "function D([string]$s) { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($s)) }",
    `$cwd = ${lit(cwd)}`,
    "Set-Location -LiteralPath $cwd",
    "[Environment]::CurrentDirectory = $cwd",
  ];
  const [bin, ...rest] = argv;
  // One script block, so $ErrorActionPreference, D and the variables do not stay
  // behind in the session the user keeps typing into (-NoExit); the location does.
  const scriptOf = (body) => ({ script: ["& {", ...body, "}"].join("\n") });
  if (kind === "ps1") {
    lines.push(`& ${[bin, ...rest].map(lit).join(" ")}`);
    return scriptOf(lines);
  }
  let file;
  let commandLine;
  if (kind === "cmd") {
    const values = [bin, ...rest].map(batchArgValue);
    const bad = values.indexOf(null);
    if (bad !== -1) {
      return { error: `argument ${bad} holds a double quote or a line break, which cannot be passed to a .cmd or .bat file safely` };
    }
    values[0] = bin; // the program path is not read by a C runtime; leave it as is
    // An empty value is written as "" directly: PowerShell deletes a variable set
    // to "", and cmd leaves the reference to a missing one unexpanded.
    values.forEach((v, i) => v !== "" && lines.push(`$env:${BATCH_VAR}${i} = ${lit(v)}`));
    file = comspec;
    commandLine = `/d /v:off /s /c "${values.map((v, i) => (v === "" ? '""' : `"%${BATCH_VAR}${i}%"`)).join(" ")}"`;
  } else {
    file = bin;
    commandLine = windowsCommandLine(rest);
  }
  lines.push(
    "$psi = New-Object System.Diagnostics.ProcessStartInfo",
    `$psi.FileName = ${lit(file)}`,
    `$psi.Arguments = ${lit(commandLine)}`,
    "$psi.WorkingDirectory = $cwd",
    "$psi.UseShellExecute = $false",
    "$p = [System.Diagnostics.Process]::Start($psi)",
    "$p.WaitForExit()",
  );
  return scriptOf(lines);
}

function windowsPlan({ cwd, argv, env, exists }) {
  const { kind, bin } = windowsBinKind(argv[0], exists);
  const comspec = envGet(env, "ComSpec") || "cmd.exe";
  const built = windowsScript({ cwd, argv: [bin, ...argv.slice(1)], kind, comspec });
  if ("error" in built) return built;
  const encoded = encodePowerShellCommand(built.script);
  const systemRoot = envGet(env, "SystemRoot");
  const powershell = systemRoot
    ? joinWin(systemRoot, "System32\\WindowsPowerShell\\v1.0\\powershell.exe")
    : "powershell.exe";
  const psArgs = [powershell, "-NoExit", "-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded];

  const localAppData = envGet(env, "LOCALAPPDATA");
  const wtCandidates = [
    ...(localAppData ? [joinWin(localAppData, "Microsoft\\WindowsApps\\wt.exe")] : []),
    ...pathDirs(env, ";").map((d) => joinWin(d, "wt.exe")),
  ];
  const wt = wtCandidates.find((p) => exists(p));
  const plan = wt
    ? {
        // "." is the cwd spawn starts wt.exe in; the script sets the folder again.
        command: wt,
        args: ["-w", "new", "new-tab", "-d", ".", ...psArgs],
        label: "Windows Terminal",
      }
    : {
        // `start` opens a new console. Only fixed, quote-free text crosses cmd here:
        // the folder is inherited from spawn's cwd and set again by the script.
        command: comspec,
        args: ["/d", "/c", "start", "", ...psArgs],
        label: "Command Prompt window",
      };
  const length = windowsCommandLine([plan.command, ...plan.args]).length;
  const limit = wt ? WINDOWS_COMMAND_LINE_LIMIT : CMD_LINE_LIMIT;
  if (length > limit) {
    return { error: `the launch command is ${length} characters; ${wt ? "Windows" : "cmd.exe"} takes ${limit}` };
  }
  return plan;
}

// ── macOS ─────────────────────────────────────────────────────────────────────

/** The shell line typed into the new window: cd to the folder, then run argv. */
export function posixShellLine({ cwd, argv }) {
  return `cd ${quotePosix(cwd)} && ${argv.map(quotePosix).join(" ")}`;
}

function darwinPlan({ cwd, argv }) {
  const line = quoteAppleScriptString(posixShellLine({ cwd, argv }));
  return {
    command: "/usr/bin/osascript",
    args: ["-e", `tell application "Terminal" to do script "${line}"`, "-e", 'tell application "Terminal" to activate'],
    label: "Terminal",
  };
}

// ── Linux ─────────────────────────────────────────────────────────────────────

function linuxPlan({ cwd, argv, env, exists }) {
  // No exec on the CLI: the shell after it keeps the window open once it exits.
  const script = `cd ${quotePosix(cwd)} && ${argv.map(quotePosix).join(" ")}; exec "\${SHELL:-/bin/sh}"`;
  const shell = ["sh", "-c", script];
  const custom = envGet(env, "TERMINAL");
  if (custom) {
    const found = findOnPath(custom, env, exists);
    if (found) return { command: found, args: ["-e", ...shell], label: custom.replace(/^.*\//, "") };
  }
  for (const name of LINUX_TERMINALS) {
    const found = findOnPath(name, env, exists);
    if (!found) continue;
    if (name === "gnome-terminal") {
      return { command: found, args: [`--working-directory=${cwd}`, "--", ...shell], label: name };
    }
    if (name === "konsole") return { command: found, args: ["--workdir", cwd, "-e", ...shell], label: name };
    return { command: found, args: ["-e", ...shell], label: name };
  }
  return {
    error: `no terminal emulator found: set TERMINAL, or install one of ${LINUX_TERMINALS.join(", ")}`,
  };
}

// ── Entry point ───────────────────────────────────────────────────────────────

/**
 * Plan opening a new, visible terminal window in `cwd` that runs `argv`.
 *
 * @param {{
 *   platform: string,
 *   cwd: string,
 *   argv: string[],
 *   env?: Record<string, string | undefined>,
 *   exists?: (p: string) => boolean,
 * }} args  argv[0] is the absolute path of the CLI binary (clis.ts findBin).
 *   exists should be pathExists(fs). Spawn the plan with { cwd } (see the header).
 * @returns {{ command: string, args: string[], label: string } | { error: string }}
 */
export function terminalLaunchPlan({ platform, cwd, argv, env = {}, exists = () => false }) {
  if (!cwd || typeof cwd !== "string") throw new Error("terminalLaunchPlan needs the folder to open in");
  if (!Array.isArray(argv) || argv.length === 0 || !argv[0]) {
    throw new Error("terminalLaunchPlan needs the command to run");
  }
  if (argv.some((a) => typeof a !== "string")) throw new Error("terminalLaunchPlan argv must be strings");
  if ([cwd, ...argv].some((a) => a.includes("\0"))) return { error: "an argument holds a NUL character" };
  if (platform === "win32") return windowsPlan({ cwd, argv, env, exists });
  if (platform === "darwin") return darwinPlan({ cwd, argv });
  if (platform === "linux" || platform === "freebsd" || platform === "openbsd") {
    return linuxPlan({ cwd, argv, env, exists });
  }
  return { error: `opening a terminal is not supported on ${platform}` };
}
