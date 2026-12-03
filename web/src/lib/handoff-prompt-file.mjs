// handoff-prompt-file.mjs — the prompt file a non-Claude CLI is told to read.
//
// Claude Code handoffs carry the prompt inside a claude-cli:// deep link
// (claude-code-handoff.mjs). The other CLIs have no such link, so the web server
// opens a terminal running the CLI instead, and the prompt has to reach it some
// other way. Passing a long prompt with quotes and line breaks through Windows
// Terminal, cmd or a shell argument is fragile, so the full prompt is written to
// a markdown file and the CLI is started with one short line that names the file
// (openingPrompt). That line is the only text that goes through the terminal
// launch, which is why it refuses a newline or double quote.
//
// Files live in the OS temp folder (defaultHandoffDir), not in the project or
// the data root. A prompt can quote CV or tracker content, so it must never sit
// where git could pick it up; and Gemini CLI and Qwen Code skip git-ignored
// files, so a git-ignored folder inside the project would hide it from them. The
// temp folder is outside every repo, and the CLIs that confine reads to their
// workspace are told about it (cli-interactive.mjs readDir). Because /tmp is
// shared on Linux, the folder is created 0700 and refused unless it is a real
// directory this user owns, and each file is 0600. Files are only useful while
// the session is starting, so pruneHandoffFiles clears old ones.
//
// The directory, file system and clock are passed in, so web/tests/lib/
// handoff-prompt-file.test.mjs can drive every rule against a temp directory.

import nodeFs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Folder name under the OS temp folder. */
export const HANDOFF_DIR_NAME = "career-ops-handoffs";

/** The longest prompt, in characters, a handoff file will hold. */
export const MAX_PROMPT_CHARS = 100000;

/** Longest label slug in a file name. */
const SLUG_MAX = 40;

/** Give up finding a free name after this many -N suffixes. */
const MAX_SUFFIX = 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * @param {string} [tmp]  the OS temp folder
 * @returns {string} absolute directory the handoff files are written to
 */
export function defaultHandoffDir(tmp = os.tmpdir()) {
  if (typeof tmp !== "string" || !tmp.trim()) throw new Error("defaultHandoffDir needs the temp folder");
  return path.resolve(tmp, HANDOFF_DIR_NAME);
}

/** @param {unknown} dir */
function checkDir(dir) {
  if (typeof dir !== "string" || !dir.trim()) throw new Error("handoff prompt file: no directory given");
  if (!path.isAbsolute(dir)) throw new Error("handoff prompt file: the directory must be absolute");
  return dir;
}

/**
 * Create `dir` 0700 if missing, then make sure it is a real directory (not a
 * link someone planted) and, on POSIX, that this user owns it and nobody else
 * can enter it. A folder another user made in a shared /tmp is refused rather
 * than written into, since its owner could swap a prompt file before the CLI
 * reads it.
 * @param {string} dir
 * @param {typeof import("node:fs")} fs
 */
function ensurePrivateDir(dir, fs) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir);
  if (!st.isDirectory()) throw new Error(`Handoff folder ${dir} is not a directory`);
  if (typeof process.getuid !== "function") return; // Windows: %TEMP% is per user
  if (st.uid !== process.getuid()) throw new Error(`Handoff folder ${dir} belongs to another user`);
  // mkdir's mode is masked by the umask and leaves an existing folder alone.
  if ((st.mode & 0o077) !== 0) fs.chmodSync(dir, 0o700);
}

/**
 * A file-name-safe slug: ASCII letters and digits joined by single dashes, so a
 * label can never carry a path separator, `..`, or characters Windows refuses.
 * @param {string | undefined} label
 * @returns {string}
 */
export function slugifyLabel(label) {
  const slug = String(label ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX)
    .replace(/-+$/, "");
  return slug || "handoff";
}

/** @param {number} n */
const pad = (n) => String(n).padStart(2, "0");

/**
 * Local-time YYYYMMDD-HHMMSS, so the names sort by creation and read in the
 * user's own clock.
 * @param {Date} d
 */
function stamp(d) {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** @param {Date | number | undefined} now */
function toDate(now) {
  const d = now === undefined ? new Date() : new Date(now);
  if (Number.isNaN(d.getTime())) throw new Error("handoff prompt file: invalid time");
  return d;
}

/**
 * Write the prompt to a new file in `dir`. Never overwrites: an existing name
 * gets -2, -3, … and the file is created with the exclusive flag, so two
 * handoffs in the same second cannot clobber each other.
 *
 * @param {{
 *   dir: string,
 *   prompt: string,
 *   label?: string,
 *   now?: Date | number,
 *   fs?: typeof import("node:fs"),
 * }} args  dir: absolute, usually defaultHandoffDir()
 * @returns {{ path: string, name: string }}
 */
export function writeHandoffPromptFile({ dir, prompt, label, now, fs = nodeFs }) {
  if (typeof prompt !== "string" || !prompt.trim()) {
    throw new Error("Handoff prompt is empty");
  }
  if (prompt.length > MAX_PROMPT_CHARS) {
    throw new Error(`Handoff prompt is ${prompt.length} characters; the limit is ${MAX_PROMPT_CHARS}`);
  }
  const created = toDate(now);
  checkDir(dir);
  ensurePrivateDir(dir, fs);

  const content = `<!-- career-ops web handoff, created ${created.toISOString()} -->\n\n${prompt}`;
  const base = `${stamp(created)}-${slugifyLabel(label)}`;
  for (let n = 1; n <= MAX_SUFFIX; n++) {
    const name = n === 1 ? `${base}.md` : `${base}-${n}.md`;
    const file = path.join(dir, name);
    try {
      // 0o600: the prompt can quote CV and tracker content; ignored on Windows.
      fs.writeFileSync(file, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
      return { path: file, name };
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code !== "EEXIST") throw err;
    }
  }
  throw new Error(`No free handoff file name for ${base}.md`);
}

/**
 * The one line typed into the CLI. It travels through the terminal launch, so a
 * newline (would submit early or split the command), any other control character
 * (tab, NUL, escape sequences) or a double quote (would end a quoted argument) is
 * refused rather than escaped.
 *
 * The rest of the path is the temp folder and is passed through as is, so the
 * launcher must still pass this line as one argv element and never through a
 * shell: a user name in the temp path may legally contain `&`, `%`, `!`, `^`,
 * `$` or `;`, and Windows Terminal (wt.exe) splits its own command line at an
 * unescaped `;`.
 * @param {string} absPath
 * @returns {string}
 */
export function openingPrompt(absPath) {
  if (typeof absPath !== "string" || !absPath) {
    throw new Error("openingPrompt needs the prompt file path");
  }
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f"]/.test(absPath)) {
    throw new Error("Handoff prompt file path contains a newline, control character or double quote");
  }
  if (!path.isAbsolute(absPath)) {
    throw new Error("Handoff prompt file path must be absolute");
  }
  return `Read the file ${absPath} and follow the instructions in it.`;
}

/**
 * Delete handoff files older than maxAgeDays. Only regular *.md files directly in
 * `dir` are candidates: symlinks, folders and other files are left alone, and
 * nothing is followed out of the directory. A missing directory is 0.
 *
 * @param {{
 *   dir: string,
 *   now?: Date | number,
 *   fs?: typeof import("node:fs"),
 *   maxAgeDays?: number,
 * }} args
 * @returns {number} files deleted
 */
export function pruneHandoffFiles({ dir, now, fs = nodeFs, maxAgeDays = 7 }) {
  if (!Number.isFinite(maxAgeDays) || maxAgeDays < 0) {
    throw new Error("pruneHandoffFiles: maxAgeDays must be a non-negative number");
  }
  const cutoff = toDate(now).getTime() - maxAgeDays * DAY_MS;
  checkDir(dir);
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === "ENOENT") return 0;
    throw err;
  }
  let deleted = 0;
  for (const entry of entries) {
    // Dirent types come from lstat semantics: a symlink is never isFile().
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const file = path.join(dir, entry.name);
    let st;
    try {
      st = fs.lstatSync(file);
    } catch {
      continue;
    }
    if (!st.isFile() || st.mtimeMs >= cutoff) continue;
    try {
      fs.unlinkSync(file);
      deleted++;
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code !== "ENOENT") throw err;
    }
  }
  return deleted;
}
