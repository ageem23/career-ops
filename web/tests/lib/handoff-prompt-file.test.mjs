// Tests for the prompt file a non-Claude CLI handoff is told to read. Uses the
// real file system against a fresh temp directory per test.
//
// Run:  node --test tests/lib/handoff-prompt-file.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  HANDOFF_DIR_NAME,
  MAX_PROMPT_CHARS,
  defaultHandoffDir,
  openingPrompt,
  pruneHandoffFiles,
  slugifyLabel,
  writeHandoffPromptFile,
} from "../../src/lib/handoff-prompt-file.mjs";

const NOW = new Date(2026, 10, 16, 9, 5, 3); // local 2026-11-16 09:05:03
const DAY = 24 * 60 * 60 * 1000;

/** A fresh stand-in for the OS temp folder; the handoff dir is not created yet. */
function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-prompt-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

/** The handoff folder inside a stand-in temp folder. */
const handoffDir = (root) => defaultHandoffDir(root);

test("defaultHandoffDir is career-ops-handoffs under the OS temp folder, absolute", () => {
  assert.equal(HANDOFF_DIR_NAME, "career-ops-handoffs");
  assert.equal(defaultHandoffDir(), path.join(os.tmpdir(), "career-ops-handoffs"));
  const root = path.resolve(os.tmpdir(), "x-root");
  assert.equal(defaultHandoffDir(root), path.join(root, "career-ops-handoffs"));
  assert.ok(path.isAbsolute(defaultHandoffDir(root)));
  assert.throws(() => defaultHandoffDir(""), /temp folder/);
});

test("write and prune refuse a missing or relative directory", () => {
  for (const dir of [undefined, "", "  ", "relative/handoffs", 42]) {
    assert.throws(() => writeHandoffPromptFile({ dir: /** @type {any} */ (dir), prompt: "p", now: NOW }), /directory/, String(dir));
    assert.throws(() => pruneHandoffFiles({ dir: /** @type {any} */ (dir), now: NOW }), /directory/, String(dir));
  }
});

test("the folder is created private (0700) on POSIX", { skip: process.platform === "win32" }, (t) => {
  const root = tempRoot(t);
  writeHandoffPromptFile({ dir: handoffDir(root), prompt: "cv text", now: NOW });
  assert.equal(fs.statSync(handoffDir(root)).mode & 0o777, 0o700);
});

test("an existing folder open to others is narrowed to 0700 on POSIX", { skip: process.platform === "win32" }, (t) => {
  const root = tempRoot(t);
  fs.mkdirSync(handoffDir(root));
  fs.chmodSync(handoffDir(root), 0o777);
  writeHandoffPromptFile({ dir: handoffDir(root), prompt: "cv text", now: NOW });
  assert.equal(fs.statSync(handoffDir(root)).mode & 0o777, 0o700);
});

test("a folder owned by another user is refused on POSIX", { skip: typeof process.getuid !== "function" }, (t) => {
  const root = tempRoot(t);
  const realLstat = fs.lstatSync;
  const fakeFs = {
    ...fs,
    lstatSync(p, ...rest) {
      const st = realLstat(p, ...rest);
      return p === handoffDir(root) ? Object.assign(Object.create(Object.getPrototypeOf(st)), st, { uid: process.getuid() + 1 }) : st;
    },
  };
  assert.throws(
    () => writeHandoffPromptFile({ dir: handoffDir(root), prompt: "p", now: NOW, fs: /** @type {any} */ (fakeFs) }),
    /another user/,
  );
  assert.deepEqual(fs.readdirSync(handoffDir(root)), [], "nothing written into it");
});

test("a handoff folder that is a link is refused, nothing written through it", (t) => {
  const root = tempRoot(t);
  const elsewhere = path.join(root, "elsewhere");
  fs.mkdirSync(elsewhere);
  try {
    fs.symlinkSync(elsewhere, handoffDir(root), process.platform === "win32" ? "junction" : "dir");
  } catch (err) {
    if (err.code === "EPERM" || err.code === "EACCES") {
      t.skip("directory links need extra privileges on this machine");
      return;
    }
    throw err;
  }
  assert.throws(() => writeHandoffPromptFile({ dir: handoffDir(root), prompt: "p", now: NOW }), /not a directory/);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

test("writes <YYYYMMDD-HHMMSS>-<slug>.md with a header and the prompt verbatim", (t) => {
  const root = tempRoot(t);
  const prompt = 'Line one with "quotes"\nline two\r\n  indented `code` $HOME %PATH%\n';
  const out = writeHandoffPromptFile({ dir: handoffDir(root), prompt, label: "Salary answer", now: NOW });
  assert.equal(out.name, "20261116-090503-salary-answer.md");
  assert.equal(out.path, path.join(handoffDir(root), out.name));
  assert.ok(path.isAbsolute(out.path));
  const text = fs.readFileSync(out.path, "utf8");
  const [header, blank, ...rest] = text.split("\n");
  assert.match(header, /career-ops web handoff/);
  assert.ok(header.includes(NOW.toISOString()));
  assert.equal(blank, "");
  assert.equal(rest.join("\n"), prompt);
});

test("an existing name gets -2, -3 and nothing is overwritten", (t) => {
  const root = tempRoot(t);
  const a = writeHandoffPromptFile({ dir: handoffDir(root), prompt: "first", label: "job", now: NOW });
  const b = writeHandoffPromptFile({ dir: handoffDir(root), prompt: "second", label: "job", now: NOW });
  const c = writeHandoffPromptFile({ dir: handoffDir(root), prompt: "third", label: "job", now: NOW });
  assert.deepEqual([a.name, b.name, c.name], [
    "20261116-090503-job.md",
    "20261116-090503-job-2.md",
    "20261116-090503-job-3.md",
  ]);
  assert.ok(fs.readFileSync(a.path, "utf8").endsWith("first"));
  assert.ok(fs.readFileSync(b.path, "utf8").endsWith("second"));
  assert.ok(fs.readFileSync(c.path, "utf8").endsWith("third"));
});

test("the file is private on POSIX (0600)", { skip: process.platform === "win32" }, (t) => {
  const root = tempRoot(t);
  const out = writeHandoffPromptFile({ dir: handoffDir(root), prompt: "cv text", now: NOW });
  assert.equal(fs.statSync(out.path).mode & 0o777, 0o600);
});

test("a non-EEXIST write error is thrown, not retried under another name", (t) => {
  const root = tempRoot(t);
  let writes = 0;
  const fakeFs = {
    ...fs,
    writeFileSync() {
      writes++;
      throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
    },
  };
  assert.throws(
    () => writeHandoffPromptFile({ dir: handoffDir(root), prompt: "p", now: NOW, fs: /** @type {any} */ (fakeFs) }),
    /disk full/,
  );
  assert.equal(writes, 1);
});

test("a name taken by a dangling symlink is skipped, never written through", (t) => {
  const root = tempRoot(t);
  const dir = handoffDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(root, "elsewhere.md");
  try {
    fs.symlinkSync(target, path.join(dir, "20261116-090503-job.md"), "file");
  } catch (err) {
    if (err.code === "EPERM" || err.code === "EACCES") {
      t.skip("symlinks need extra privileges on this machine");
      return;
    }
    throw err;
  }
  const out = writeHandoffPromptFile({ dir: handoffDir(root), prompt: "p", label: "job", now: NOW });
  assert.equal(out.name, "20261116-090503-job-2.md");
  assert.equal(fs.existsSync(target), false);
});

test("slug strips path separators, .., and non-ASCII, and caps at 40 chars", (t) => {
  assert.equal(slugifyLabel("../../etc/passwd"), "etc-passwd");
  assert.equal(slugifyLabel("..\\..\\Windows\\System32"), "windows-system32");
  assert.equal(slugifyLabel("Café Müller — Señor Ünïcode"), "cafe-muller-senor-unicode");
  assert.equal(slugifyLabel("日本語 求人"), "handoff");
  assert.equal(slugifyLabel("C:con<>:|?*"), "c-con");
  assert.equal(slugifyLabel(""), "handoff");
  assert.equal(slugifyLabel(undefined), "handoff");
  assert.equal(slugifyLabel(".."), "handoff");
  const long = slugifyLabel("a".repeat(39) + " bbbbbbbb");
  assert.ok(long.length <= 40);
  assert.ok(!long.endsWith("-"), "a cut at a separator leaves no trailing dash");
  assert.equal(slugifyLabel("x".repeat(100)).length, 40);

  const root = tempRoot(t);
  const out = writeHandoffPromptFile({ dir: handoffDir(root), prompt: "p", label: "../../evil/../name", now: NOW });
  assert.equal(path.dirname(out.path), handoffDir(root));
  assert.equal(out.name, "20261116-090503-evil-name.md");
});

test("refuses an empty or whitespace prompt and one over the size limit", (t) => {
  const root = tempRoot(t);
  assert.throws(() => writeHandoffPromptFile({ dir: handoffDir(root), prompt: "", now: NOW }), /empty/);
  assert.throws(() => writeHandoffPromptFile({ dir: handoffDir(root), prompt: "  \n\t", now: NOW }), /empty/);
  assert.throws(() => writeHandoffPromptFile({ dir: handoffDir(root), prompt: undefined, now: NOW }), /empty/);
  assert.equal(MAX_PROMPT_CHARS, 100000);
  assert.throws(
    () => writeHandoffPromptFile({ dir: handoffDir(root), prompt: "x".repeat(MAX_PROMPT_CHARS + 1), now: NOW }),
    /100001 characters/,
  );
  assert.equal(fs.existsSync(handoffDir(root)), false, "a refused prompt writes nothing");
  const ok = writeHandoffPromptFile({ dir: handoffDir(root), prompt: "x".repeat(MAX_PROMPT_CHARS), now: NOW });
  assert.ok(fs.readFileSync(ok.path, "utf8").endsWith("x".repeat(MAX_PROMPT_CHARS)));
});

test("openingPrompt names the file and refuses newline, quote and relative paths", () => {
  const abs = path.join(os.tmpdir(), "career-ops-handoffs", "20261116-090503-job.md");
  assert.equal(openingPrompt(abs), `Read the file ${abs} and follow the instructions in it.`);
  assert.throws(() => openingPrompt(abs + "\nrm -rf /"), /control character or double quote/);
  assert.throws(() => openingPrompt(abs + "\r"), /control character or double quote/);
  assert.throws(() => openingPrompt(abs + '" & calc'), /control character or double quote/);
  assert.throws(() => openingPrompt(abs + "\tx"), /control character or double quote/);
  assert.throws(() => openingPrompt(abs + "\0"), /control character or double quote/);
  assert.throws(() => openingPrompt(abs + "\x1b[2J"), /control character or double quote/);
  // A temp path with spaces and shell characters (from the user name) is kept as is.
  const odd = path.join(os.tmpdir(), "Jo & Co (100%)", "x.md");
  assert.equal(openingPrompt(odd), `Read the file ${odd} and follow the instructions in it.`);
  assert.throws(() => openingPrompt("career-ops-handoffs/x.md"), /absolute/);
  assert.throws(() => openingPrompt(""), /path/);
});

function setMtime(file, ms) {
  const d = new Date(ms);
  fs.utimesSync(file, d, d);
}

test("prune deletes only *.md files older than maxAgeDays; boundary and others untouched", (t) => {
  const root = tempRoot(t);
  const dir = handoffDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const now = NOW.getTime();
  const files = {
    "old.md": now - 8 * DAY,
    "edge-older.md": now - 7 * DAY - 5000,
    "edge-exact.md": now - 7 * DAY + 5000,
    "fresh.md": now - 1 * DAY,
    "old.txt": now - 30 * DAY,
    "old.md.bak": now - 30 * DAY,
    "OLD.MDX": now - 30 * DAY,
  };
  for (const [name, mtime] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), name);
    setMtime(path.join(dir, name), mtime);
  }
  const sub = path.join(dir, "folder.md");
  fs.mkdirSync(sub);
  fs.writeFileSync(path.join(sub, "inside.md"), "x");
  setMtime(path.join(sub, "inside.md"), now - 30 * DAY);
  setMtime(sub, now - 30 * DAY);

  const count = pruneHandoffFiles({ dir: handoffDir(root), now: NOW });
  assert.equal(count, 2);
  const left = fs.readdirSync(dir).sort();
  assert.deepEqual(left, ["OLD.MDX", "edge-exact.md", "folder.md", "fresh.md", "old.md.bak", "old.txt"]);
  assert.ok(fs.existsSync(path.join(sub, "inside.md")), "never descends into folders");

  assert.equal(pruneHandoffFiles({ dir: handoffDir(root), now: NOW, maxAgeDays: 0 }), 2);
  assert.throws(() => pruneHandoffFiles({ dir: handoffDir(root), now: NOW, maxAgeDays: -1 }), /maxAgeDays/);
});

test("prune never follows or removes a symlink", (t) => {
  const root = tempRoot(t);
  const dir = handoffDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(root, "outside.md");
  fs.writeFileSync(target, "keep me");
  setMtime(target, NOW.getTime() - 30 * DAY);
  const link = path.join(dir, "link.md");
  try {
    fs.symlinkSync(target, link, "file");
  } catch (err) {
    if (err.code === "EPERM" || err.code === "EACCES") {
      t.skip("symlinks need extra privileges on this machine");
      return;
    }
    throw err;
  }
  assert.equal(pruneHandoffFiles({ dir: handoffDir(root), now: NOW }), 0);
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.equal(fs.readFileSync(target, "utf8"), "keep me");
});

test("prune never follows a directory link (junction on Windows) out of the folder", (t) => {
  const root = tempRoot(t);
  const dir = handoffDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const outside = path.join(root, "outside");
  fs.mkdirSync(outside);
  const victim = path.join(outside, "victim.md");
  fs.writeFileSync(victim, "keep me");
  setMtime(victim, NOW.getTime() - 30 * DAY);
  const link = path.join(dir, "linked.md");
  try {
    fs.symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
  } catch (err) {
    if (err.code === "EPERM" || err.code === "EACCES") {
      t.skip("directory links need extra privileges on this machine");
      return;
    }
    throw err;
  }
  assert.equal(pruneHandoffFiles({ dir: handoffDir(root), now: NOW }), 0);
  assert.ok(fs.existsSync(link));
  assert.equal(fs.readFileSync(victim, "utf8"), "keep me");
});

test("prune of a missing directory is 0", (t) => {
  const root = tempRoot(t);
  assert.equal(pruneHandoffFiles({ dir: handoffDir(root), now: NOW }), 0);
});
