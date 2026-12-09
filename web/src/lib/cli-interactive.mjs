// cli-interactive.mjs — how each non-Claude CLI starts an INTERACTIVE session
// that begins with an opening prompt and then stays open for the user.
//
// Claude Code gets its handoffs through the claude-cli:// deep link
// (claude-code-handoff.mjs), which types the prompt in and waits for Enter. The
// other CLIs have no such link, so for them the local web server writes the full
// prompt to a file and opens a terminal running the CLI with a short opening
// prompt that points at that file. This module only answers "which argv starts
// <cli> interactively with this first message?". The headless forms in clis.ts
// (`-p`, `exec`, `run`) are the wrong shape here: they answer once and exit.
//
// Pure on purpose: no file, process or OS call. The argv is handed to spawn()
// WITHOUT a shell, so the opening prompt is one argv element, never quoted or
// escaped here.
//
// Every entry below was confirmed from the CLI's own --help on this machine or
// from its official docs/source (see `source`). A CLI is listed only when an
// interactive-with-initial-prompt form was confirmed.
//
// The prompt file lives in the OS temp folder, outside the project folder the
// CLI starts in, and the user's data folder can too (CAREER_OPS_ROOT, the
// .career-ops-data marker). A CLI whose file tools refuse paths outside their workspace
// gets `readDir`: the flag that adds one more directory to it. It is listed only
// when the CLI really restricts reads AND the flag is in its own docs or --help.
// The others read outside the folder already:
//   codex     the sandbox limits writes and commands; its --add-dir grants write
//             access, which reading a prompt file does not need.
//   opencode  "The default policy allows external_directory"
//             (https://opencode.ai/docs/permissions/); it has no such flag.
//   pi, omp   no path permission layer.
//   grok      no such flag in cli.rs (only --sandbox profiles).
//   hermes    no read restriction or flag documented.
//
// Omitted:
//   claude — uses the claude-cli:// deep link instead (claude-code-handoff.mjs).
//   Every other id in clis.ts KNOWN has an entry. If a new id lands there, it
//   stays unsupported (interactiveArgs → null) until its form is confirmed.

/**
 * @typedef {{
 *   argv: (opening: string) => string[],
 *   readDir?: (dir: string) => string[] | null,
 *   session?: readonly string[],
 *   source: string,
 * }} InteractiveSpec
 * argv: args that start the CLI with `opening` as its first message.
 * readDir: args that also let the CLI read files in `dir`, or null when the
 *   flag cannot express that dir.
 * session: args that start the CLI interactively with no message; [] if absent.
 */

/** @type {Readonly<Record<string, Readonly<InteractiveSpec>>>} */
export const INTERACTIVE = freezeSpecs({
  // `codex [PROMPT]`: "Optional text instruction to start the session. Omit to
  // launch the TUI without a pre-filled message."
  codex: {
    argv: (opening) => [opening],
    source: "https://learn.chatgpt.com/docs/developer-commands?surface=cli (redirect of https://developers.openai.com/codex/cli/reference)",
  },
  // `-i, --prompt-interactive`: "Execute prompt and continue in interactive mode".
  // Installed shim on this machine is broken (missing bundle), so from the docs.
  // `--include-directories`: "Additional directories to include in the workspace
  // (comma-separated or multiple flags)"; read_file refuses a path outside the
  // workspace. The value is split at commas, so a dir holding one cannot be passed.
  gemini: {
    argv: (opening) => ["--prompt-interactive", opening],
    readDir: (dir) => (dir.includes(",") ? null : ["--include-directories", dir]),
    source: "https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/cli-reference.md",
  },
  // Default TUI command's `--prompt`: home.tsx fills the composer with it and
  // auto-submits once the model is ready ("auto-submitting --prompt; it runs once").
  opencode: {
    argv: (opening) => ["--prompt", opening],
    source: "https://github.com/anomalyco/opencode/blob/dev/packages/cli/src/commands/commands.ts + packages/tui/src/routes/home.tsx",
  },
  // `pi [options] [--] [@files...] [messages...]`; `message` = "Provide an initial
  // prompt"; with terminal stdin/stdout Pi opens the TUI. `--` keeps the message
  // from ever being read as an option.
  pi: {
    argv: (opening) => ["--", opening],
    source: "https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/cli.md",
  },
  // `-i PROMPT, --interactive=PROMPT`: "Start an interactive session and
  // automatically execute this prompt."
  // `--add-dir=DIRECTORY`: "Add a directory to the allowed-paths list. Useful when
  // the agent needs to read/write outside the current working directory." Written
  // in that documented `=` form, as one argv element.
  copilot: {
    argv: (opening) => ["-i", opening],
    readDir: (dir) => [`--add-dir=${dir}`],
    source: "https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference ; --add-dir: https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference",
  },
  // Gemini CLI fork: same `--prompt-interactive` (-i) option, validated against
  // -p in packages/cli/src/config/config.ts. Same `--include-directories`, which
  // config.ts coerces with dir.split(','), so a dir holding a comma cannot be passed.
  qwen: {
    argv: (opening) => ["--prompt-interactive", opening],
    readDir: (dir) => (dir.includes(",") ? null : ["--include-directories", dir]),
    source: "https://github.com/QwenLM/qwen-code/blob/main/packages/cli/src/config/config.ts",
  },
  // `--prompt-interactive`: "Run an initial prompt interactively and continue the session".
  // `--add-dir`: "Add a directory to the workspace (repeatable)".
  antigravity: {
    argv: (opening) => ["--prompt-interactive", opening],
    readDir: (dir) => ["--add-dir", dir],
    source: "help:agy 1.5.6",
  },
  // Positional PROMPT: "Initial prompt for the interactive session, e.g.
  // `grok \"fix the bug\"`". Not in the docs.x.ai reference page; from the source.
  grok: {
    argv: (opening) => [opening],
    source: "https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/src/app/cli.rs",
  },
  // `chat -q`: "Seed the session with a prompt" — on a real TTY it is submitted
  // as the first turn and the session stays open (unless --oneshot / -Q).
  // With no message it is `hermes chat` ("Interactive or one-shot chat with the
  // agent"), the same documented subcommand, rather than bare `hermes`.
  hermes: {
    argv: (opening) => ["chat", "-q", opening],
    session: ["chat"],
    source: "https://hermes-agent.nousresearch.com/docs/reference/cli-commands",
  },
  // `omp` runs the TUI; positional messages become the initial message
  // (main.ts runInteractiveMode). `--` ends option parsing (args.ts).
  omp: {
    argv: (opening) => ["--", opening],
    source: "https://github.com/can1357/oh-my-pi/blob/main/packages/coding-agent/src/cli/args.ts + src/main.ts",
  },
});

/**
 * Freezes the table, each spec and its session args, so no importer can swap an
 * argv builder or edit a session form.
 * @template {Record<string, object>} T
 * @param {T} table
 * @returns {Readonly<T>}
 */
function freezeSpecs(table) {
  for (const spec of Object.values(table)) {
    if ("session" in spec) Object.freeze(spec.session);
    Object.freeze(spec);
  }
  return Object.freeze(table);
}

/** One line, as spawn() and a .cmd shim need it (see interactiveArgs). */
const hasBreakOrNul = (s) => /[\0\r\n]/.test(s);

/**
 * Args (after the binary) that start `cliId` interactively with `opening` as
 * its first message, or null when that is not possible: unknown id, claude
 * (deep link instead), or an empty opening. An opening that starts with "-" is
 * refused too, since several forms pass it positionally or as a flag value
 * where it would be read as an option. So is one holding NUL, CR or LF: the
 * opening is a single line, spawn() throws on NUL, and no line break can reach
 * a CLI installed as a Windows .cmd shim safely (CVE-2024-27980).
 *
 * `readDirs` are directories the CLI must be able to read (the prompt file's
 * folder, and the data folder when it is outside the project folder). For a CLI with a `readDir` flag they go before the opening; the other
 * CLIs read them already, so they get nothing extra. A dir that is empty, starts
 * with "-", holds NUL, CR or LF, or that the CLI's flag cannot express makes the
 * whole result null, rather than starting a session that cannot open its own
 * prompt file.
 * @param {string} cliId
 * @param {string} opening
 * @param {{ readDirs?: string[] }} [options]
 * @returns {string[] | null}
 */
export function interactiveArgs(cliId, opening, { readDirs = [] } = {}) {
  if (!supportsInteractiveHandoff(cliId)) return null;
  if (typeof opening !== "string" || !opening.trim()) return null;
  if (opening.trimStart().startsWith("-")) return null;
  if (hasBreakOrNul(opening)) return null;
  const spec = INTERACTIVE[cliId];
  const dirArgs = readDirArgs(spec, readDirs);
  if (!dirArgs) return null;
  return [...dirArgs, ...spec.argv(opening)];
}

/**
 * Args (after the binary) that start `cliId` interactively with no opening
 * message, or null for an id interactiveArgs does not support. `readDirs` work
 * as in interactiveArgs: a plain session still needs the data folder when it
 * lives outside the project folder.
 * @param {string} cliId
 * @param {{ readDirs?: string[] }} [options]
 * @returns {string[] | null}
 */
export function sessionArgs(cliId, { readDirs = [] } = {}) {
  if (!supportsInteractiveHandoff(cliId)) return null;
  const spec = INTERACTIVE[cliId];
  const dirArgs = readDirArgs(spec, readDirs);
  if (!dirArgs) return null;
  return [...dirArgs, ...(spec.session ?? [])];
}

/**
 * The flags that let `spec`'s CLI read each of `readDirs`, or null when one of
 * them is unsafe as an argv element or the CLI's flag cannot express it.
 * @param {Readonly<InteractiveSpec>} spec
 * @param {unknown} readDirs
 * @returns {string[] | null}
 */
function readDirArgs(spec, readDirs) {
  if (!Array.isArray(readDirs)) return null;
  /** @type {string[]} */
  const dirArgs = [];
  for (const dir of readDirs) {
    if (typeof dir !== "string" || !dir.trim() || dir.trimStart().startsWith("-")) return null;
    if (hasBreakOrNul(dir)) return null;
    if (!spec.readDir) continue;
    const args = spec.readDir(dir);
    if (!args) return null;
    dirArgs.push(...args);
  }
  return dirArgs;
}

/**
 * Whether `cliId` has a confirmed interactive-with-opening-prompt form.
 * @param {string} cliId
 * @returns {boolean}
 */
export function supportsInteractiveHandoff(cliId) {
  return typeof cliId === "string" && Object.hasOwn(INTERACTIVE, cliId);
}
