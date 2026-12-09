// cli-handoff-server.mjs — the server half of "hand this task to <CLI>" for every
// CLI except Claude Code: POST /api/cli-handoff.
//
// Claude Code handoffs are claude-cli:// deep links built in the browser
// (claude-code-handoff.mjs) and never reach this module. For the other CLIs the
// server writes the prompt to a private temp file (handoff-prompt-file.mjs),
// plans a visible terminal in the project folder (terminal-launch.mjs) running
// the CLI interactively with one opening line that names the file
// (cli-interactive.mjs), and starts it. A CLI whose file tools stay inside its
// workspace is also given the data folder when that lives outside the project
// folder, or it could not read cv.md or the tracker. The client sends only the
// CLI id, the prompt and a label: the folders and the binary are decided here,
// so a request can never pick what runs or where.
//
// Every dependency (CLI lookup, folders, platform, env, fs, spawn, clock) is
// passed in, so web/tests/lib/cli-handoff-server.test.mjs drives each branch
// with a fake spawn and never opens a window. The prompt text is never logged
// or echoed back: it can quote the user's CV.

import path from "node:path";
import { interactiveArgs, sessionArgs, supportsInteractiveHandoff } from "./cli-interactive.mjs";
import { MAX_PROMPT_CHARS, openingPrompt, pruneHandoffFiles, writeHandoffPromptFile } from "./handoff-prompt-file.mjs";
import { pathExists, terminalLaunchPlan } from "./terminal-launch.mjs";

/** Longest CLI id accepted; the real ones are a few letters. */
export const MAX_CLI_ID_CHARS = 64;

/** Longest label accepted. It only names the file, cut to a 40-char slug. */
export const MAX_LABEL_CHARS = 200;

/** How long to wait for the terminal process to report it started or failed. */
const SETTLE_MS = 3000;

/**
 * @typedef {{
 *   on: (event: string, listener: (...args: any[]) => void) => unknown,
 *   once: (event: string, listener: (...args: any[]) => void) => unknown,
 *   unref: () => void,
 * }} ChildLike
 *
 * @typedef {{
 *   resolveCli: (id: string) => { spec: { id: string, name: string }, binPath: string } | null,
 *   cliName?: (id: string) => string | undefined,
 *   codeRoot: string,
 *   dataRoot?: string,
 *   handoffDir: string,
 *   platform: string,
 *   env: Record<string, string | undefined>,
 *   fs: typeof import("node:fs"),
 *   spawn: (command: string, args: string[], options: object) => ChildLike,
 *   now?: Date | number,
 *   settleMs?: number,
 * }} HandoffDeps
 *
 * @typedef {{ status: number, body: { ok: true, cli: string, terminal: string, file: string | null } | { error: string } }} HandoffResult
 */

/** @param {number} status @param {string} error @returns {HandoffResult} */
const fail = (status, error) => ({ status, body: { error } });

/** @param {unknown} err */
const messageOf = (err) => (err instanceof Error ? err.message : String(err));

/**
 * Whether `dir` is `root` or inside it. Both are absolute; path.relative folds
 * case on Windows.
 * @param {string} dir
 * @param {string} root
 */
function isWithin(dir, root) {
  const rel = path.relative(root, dir);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * Wait until the child reports "spawn" or "error". A launch that says neither
 * within `ms` is taken as started: the terminal may simply be slow to answer.
 * @param {ChildLike} child
 * @param {number} ms
 * @returns {Promise<Error | null>}
 */
function settle(child, ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    child.once("spawn", () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.once("error", (err) => {
      clearTimeout(timer);
      resolve(err instanceof Error ? err : new Error(String(err)));
    });
  });
}

/**
 * Open a terminal running `cliId` interactively in the project folder, first
 * writing `prompt` (when given) to a temp file the CLI is told to read.
 *
 * @param {unknown} request  the parsed JSON body: { cliId, prompt?, label? }
 * @param {HandoffDeps} deps
 * @returns {Promise<HandoffResult>}
 */
export async function runCliHandoff(request, deps) {
  if (request === null || typeof request !== "object" || Array.isArray(request)) {
    return fail(400, "The handoff request must be a JSON object.");
  }
  const { cliId, prompt = "", label } = /** @type {Record<string, unknown>} */ (request);
  if (typeof cliId !== "string" || !cliId.trim() || cliId.length > MAX_CLI_ID_CHARS) {
    return fail(400, "Choose the CLI to hand this task to.");
  }
  if (typeof prompt !== "string") return fail(400, "The prompt must be text.");
  if (prompt.length > MAX_PROMPT_CHARS) {
    return fail(400, `The prompt is ${prompt.length} characters; the limit is ${MAX_PROMPT_CHARS}.`);
  }
  if (label !== undefined && (typeof label !== "string" || label.length > MAX_LABEL_CHARS)) {
    return fail(400, `The label must be text of at most ${MAX_LABEL_CHARS} characters.`);
  }
  if (cliId === "claude") {
    return fail(400, "Claude Code handoffs open through the claude-cli:// link, not through the server.");
  }
  const name = deps.cliName?.(cliId) ?? cliId;
  if (!supportsInteractiveHandoff(cliId)) {
    return fail(400, `${name} cannot be opened in a terminal from career-ops.`);
  }
  const resolved = deps.resolveCli(cliId);
  if (!resolved) return fail(404, `${name} is not installed on this machine.`);
  const cliLabel = resolved.spec.name || name;

  const { codeRoot, handoffDir, fs } = deps;
  if (typeof codeRoot !== "string" || !path.isAbsolute(codeRoot)) {
    return fail(500, "The project folder could not be determined.");
  }
  const { dataRoot } = deps;
  if (dataRoot !== undefined && (typeof dataRoot !== "string" || !path.isAbsolute(dataRoot))) {
    return fail(500, "The data folder could not be determined.");
  }
  // The CLI starts in codeRoot, so a data folder inside it is already readable.
  const dataDirs = dataRoot && !isWithin(dataRoot, codeRoot) ? [dataRoot] : [];
  // Refused rather than dropped: a session that cannot read cv.md or the tracker
  // fails partway through, after the user has switched to it, with nothing on
  // the page to say why. Checked before the prompt file is written.
  if (dataDirs.length && !sessionArgs(cliId, { readDirs: dataDirs })) {
    return fail(
      500,
      `${cliLabel} cannot be given access to your data folder ${dataRoot}, which is outside the project folder; a comma in the path is the usual cause. Choose another CLI, or move the data folder.`,
    );
  }

  /** @type {string | null} */
  let file = null;
  const removeFile = () => {
    if (!file) return;
    try {
      fs.unlinkSync(file);
    } catch {
      // Already gone, or locked; prune clears it within a week either way.
    }
  };

  /** @type {string[] | null} */
  let args;
  if (prompt.trim()) {
    try {
      pruneHandoffFiles({ dir: handoffDir, now: deps.now, fs });
    } catch {
      // Old files left behind are harmless; the handoff itself matters more.
    }
    try {
      file = writeHandoffPromptFile({ dir: handoffDir, prompt, label, now: deps.now, fs }).path;
    } catch (err) {
      return fail(500, `Could not write the handoff prompt file: ${messageOf(err)}`);
    }
    try {
      args = interactiveArgs(cliId, openingPrompt(file), { readDirs: [handoffDir, ...dataDirs] });
    } catch (err) {
      removeFile();
      return fail(500, `Could not start ${cliLabel} with the prompt file: ${messageOf(err)}`);
    }
    if (!args) {
      removeFile();
      return fail(500, `${cliLabel} cannot be pointed at the prompt file in ${handoffDir}.`);
    }
  } else {
    args = sessionArgs(cliId, { readDirs: dataDirs });
    if (!args) return fail(400, `${cliLabel} cannot be opened in a terminal from career-ops.`);
  }

  let plan;
  try {
    plan = terminalLaunchPlan({
      platform: deps.platform,
      cwd: codeRoot,
      argv: [resolved.binPath, ...args],
      env: deps.env,
      exists: pathExists(fs),
    });
  } catch (err) {
    removeFile();
    return fail(500, `Could not open a terminal: ${messageOf(err)}`);
  }
  if ("error" in plan) {
    removeFile();
    return fail(500, `Could not open a terminal: ${plan.error}.`);
  }

  // A bare call, so the windowsHide census in web-child-windows-hide.test.mjs
  // sees this launch and checks it against its VISIBLE_ON_PURPOSE entry.
  const { spawn } = deps;
  let child;
  try {
    // No windowsHide: the whole point is a window the user sees and types into,
    // and windowsHide can hide the console the cmd fallback opens. detached
    // gives the terminal a console of its own instead of the server's, which is
    // what windowsHide guards against elsewhere (#3809).
    child = spawn(plan.command, plan.args, { cwd: codeRoot, detached: true, stdio: "ignore", shell: false });
  } catch (err) {
    removeFile();
    return fail(500, `Could not open ${plan.label}: ${messageOf(err)}`);
  }
  // A late "error" with no listener would throw in the server process.
  child.on("error", () => {});
  const error = await settle(child, deps.settleMs ?? SETTLE_MS);
  if (error) {
    removeFile();
    return fail(500, `Could not open ${plan.label}: ${error.message}`);
  }
  child.unref();
  return { status: 200, body: { ok: true, cli: cliLabel, terminal: plan.label, file } };
}
