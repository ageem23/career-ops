// cli-handoff-client.mjs — browser-side rules for "hand this task to an
// interactive session" buttons.
//
// Claude Code (or no CLI chosen on the Config page) keeps the claude-cli://
// deep links from claude-code-handoff.mjs. Every other CLI with a confirmed
// interactive form goes through POST /api/cli-handoff instead: the local server
// writes the prompt to a file and opens a terminal running that CLI. This module
// decides which path a saved Config picks and turns the route's reply into one
// sentence for the page.
//
// Client-safe on purpose: clis.ts imports node:fs/os/path, so the ids and
// display names are copied here.
// tests/lib/cli-handoff-client.test.mjs keeps this list in step with clis.ts
// KNOWN and with INTERACTIVE in cli-interactive.mjs.

/** Display names of the CLIs the terminal handoff supports, from clis.ts KNOWN. */
export const HANDOFF_CLIS = Object.freeze({
  codex: "Codex",
  gemini: "Gemini CLI",
  opencode: "OpenCode",
  pi: "Pi",
  copilot: "GitHub Copilot CLI",
  qwen: "Qwen CLI",
  antigravity: "Antigravity CLI",
  grok: "Grok Build CLI",
  hermes: "Hermes Agent",
  omp: "Oh My Pi",
});

/**
 * Known ways a CLI's interactive start differs from the others, said once in
 * the menu so the user is not surprised.
 */
const CAVEATS = Object.freeze({
  codex: "Codex may type the opening line and wait for you to press Enter.",
  hermes: "Hermes before v0.21 answers once and exits.",
});

/** @typedef {{ kind: "claude" } | { kind: "cli", id: string, name: string }} HandoffTarget */

/** @type {HandoffTarget} */
export const CLAUDE_TARGET = Object.freeze({ kind: "claude" });

/**
 * Which handoff a saved Config picks. Anything other than an engine-mode CLI
 * this path supports keeps the Claude Code links, so a missing, unreadable or
 * new config never changes what Claude users get.
 *
 * A config with no `mode` counts as engine mode: the Config page defaults to
 * it, and runs read `cliId` without looking at `mode` either.
 * @param {unknown} config  the parsed career-ops:config value
 * @returns {HandoffTarget}
 */
export function handoffTarget(config) {
  if (!config || typeof config !== "object") return CLAUDE_TARGET;
  const { mode, cliId } = /** @type {{ mode?: unknown, cliId?: unknown }} */ (config);
  if (mode !== undefined && mode !== "cli") return CLAUDE_TARGET;
  if (typeof cliId !== "string" || !Object.hasOwn(HANDOFF_CLIS, cliId)) return CLAUDE_TARGET;
  return { kind: "cli", id: cliId, name: HANDOFF_CLIS[/** @type {keyof typeof HANDOFF_CLIS} */ (cliId)] };
}

/**
 * handoffTarget over the raw localStorage string.
 * @param {string | null | undefined} raw
 * @returns {HandoffTarget}
 */
export function handoffTargetFromRaw(raw) {
  if (!raw) return CLAUDE_TARGET;
  try {
    return handoffTarget(JSON.parse(raw));
  } catch {
    return CLAUDE_TARGET;
  }
}

/**
 * The menu's footer line for the terminal handoff.
 * @param {{ id: string, name: string }} cli
 */
export function handoffNote(cli) {
  const base = `Opens ${cli.name} in a new terminal. The full prompt is saved to a file and ${cli.name} is asked to read it.`;
  const caveat = Object.hasOwn(CAVEATS, cli.id) ? CAVEATS[/** @type {keyof typeof CAVEATS} */ (cli.id)] : "";
  return caveat ? `${base} ${caveat}` : base;
}

/**
 * The POST body. An empty prompt is left out: the route then opens the CLI
 * with no opening message.
 * @param {{ cliId: string, prompt?: string, label?: string }} args
 */
export function handoffRequestBody({ cliId, prompt = "", label = "" }) {
  /** @type {{ cliId: string, prompt?: string, label?: string }} */
  const body = { cliId };
  if (prompt) body.prompt = prompt;
  if (prompt && label) body.label = label;
  return body;
}

/** @typedef {{ ok: boolean, text: string }} HandoffOutcome */

/**
 * One sentence for the page from the route's status and JSON body.
 * @param {string} name  the CLI's display name, for the fallbacks
 * @param {number} status
 * @param {unknown} body
 * @returns {HandoffOutcome}
 */
export function handoffOutcome(name, status, body) {
  const b = body && typeof body === "object" ? /** @type {Record<string, unknown>} */ (body) : {};
  if (status >= 200 && status < 300 && b.ok === true) {
    const cli = typeof b.cli === "string" && b.cli ? b.cli : name;
    const where = typeof b.terminal === "string" && b.terminal ? ` in ${b.terminal}` : "";
    return { ok: true, text: `Opened ${cli}${where}.` };
  }
  const error = typeof b.error === "string" ? b.error.trim() : "";
  return { ok: false, text: error || `Could not open ${name} (the server answered ${status}).` };
}

/**
 * POSTs one handoff and reports the outcome. Never throws: a network failure
 * is an outcome too. `fetchImpl` is passed in so tests run without a server.
 * @param {typeof fetch} fetchImpl
 * @param {{ cliId: string, name: string, prompt?: string, label?: string }} args
 * @returns {Promise<HandoffOutcome>}
 */
export async function postHandoff(fetchImpl, { cliId, name, prompt = "", label = "" }) {
  let res;
  try {
    res = await fetchImpl("/api/cli-handoff", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(handoffRequestBody({ cliId, prompt, label })),
    });
  } catch {
    return { ok: false, text: `Could not reach the career-ops server to open ${name}.` };
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return handoffOutcome(name, res.status, body);
}
