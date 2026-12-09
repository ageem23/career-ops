#!/usr/bin/env bash
# Data-only backup of career-ops: just your User Layer, not the code.
#
# What counts as "your data" is NOT listed here. The file list comes from
# backup.mjs's own rules (backupPaths + isExcluded), built on USER_PATHS in
# update-system.mjs (the list the updater protects), so this script stays
# correct when career-ops adds new user files. That covers cv.md, config/,
# modes/_profile.md / _custom.md / _brief.md, portals.yml, data/, reports/,
# output/, jds/, interview-prep/, documents/, writing-samples/,
# .career-ops-web/ (chats, CV Studio edits), the files config/local-paths.txt
# declares as yours, and the rest of DATA_CONTRACT.md. It reads from the data
# root (CAREER_OPS_ROOT / .career-ops-data honoured).
#
# Left out, by the same rules: .env and other secrets, data/cache/, editor /
# lock / temp files, and other people's contact details (data/Connections.csv,
# data/contacts.tsv, data/reply-candidates.json, *.vcf) unless you pass
# --include-contacts.
#
# tar reads the files in place; nothing is copied first. (A copy-then-archive
# version took ~25 minutes on Windows for ~20k files, where reading them
# directly takes well under a minute.)
#
# Archives go to the same sibling folder as the full backup:
#   <parent>/career-ops-backup/career-ops-data-YYYY-MM-DD_HHMM.tar.gz
# and the newest KEEP (default 14) are kept.
#
# Entries are stored relative to the data root, so a restore goes straight
# back into it (or into an empty folder to pick files from first):
#   mkdir restore && tar -xzf career-ops-data-YYYY-MM-DD_HHMM.tar.gz -C restore
#
# Needs Node (already required by career-ops) and tar (built into Linux,
# macOS and Windows 10+). Override the tar binary with TAR=/path/to/tar.

set -u

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"   # the checkout (backup.mjs lives here)
PARENT="$(dirname "$SRC_DIR")"
NAME="$(basename "$SRC_DIR")"
DEST_NAME="${NAME}-backup"
DEST="$PARENT/$DEST_NAME"
KEEP="${KEEP:-14}"
LABEL="${NAME}-data"

INCLUDE_CONTACTS=0
for arg in "$@"; do
  case "$arg" in
    --include-contacts) INCLUDE_CONTACTS=1 ;;
    *) echo "backup-career-ops-data: unknown option $arg (only --include-contacts is supported)" >&2; exit 2 ;;
  esac
done

# Same tar choice as backup-career-ops.sh: Windows' bsdtar under Git Bash, else PATH.
if [ -n "${TAR:-}" ]; then
  TAR_BIN="$TAR"
else
  case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*)
      if [ -x /c/Windows/System32/tar.exe ]; then TAR_BIN=/c/Windows/System32/tar.exe; else TAR_BIN=tar; fi ;;
    *) TAR_BIN=tar ;;
  esac
fi

mkdir -p "$DEST"
LOG="$DEST/backup.log"
STAMP="$(date +%Y-%m-%d_%H%M)"
ARCHIVE_NAME="${LABEL}-${STAMP}.tar.gz"
ARCHIVE="$DEST/$ARCHIVE_NAME"

log() { printf '%s  data  %s\n' "$(date +%Y-%m-%dT%H:%M:%S)" "$*" >> "$LOG"; }

start=$(date +%s)
LIST="$(mktemp "${TMPDIR:-/tmp}/${LABEL}-list.XXXXXX")" || { log "FAILED  could not create a temp file"; exit 2; }
trap 'rm -f "$LIST"' EXIT

# 1. List the files with backup.mjs's rules. Prints the data root on stdout,
#    writes one path per line (relative to it, "/"-separated) to $LIST, and
#    any warnings / failures on stderr. Exit 1 = some paths could not be read.
list_err="$(cd "$SRC_DIR" && INCLUDE_CONTACTS="$INCLUDE_CONTACTS" node --input-type=module - "$LIST" 2>&1 >"$LIST.root" <<'JS'
import { lstatSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { backupPaths, isExcluded } from './backup.mjs';
import { walkTree } from './lib/walk-tree.mjs';

const root = getCareerOpsRoot();
const include = { includeContacts: process.env.INCLUDE_CONTACTS === '1' };
const warnings = [];
const failed = [];
const rel = (abs) => relative(root, abs).split(sep).join('/');
// Same as backup.mjs: never follow a symlink, or a folder reached through one, out of the data root.
const underSymlink = (entry) => {
  let cur = root;
  for (const part of entry.split('/').slice(0, -1)) {
    cur = join(cur, part);
    try { if (lstatSync(cur).isSymbolicLink()) return true; } catch { return false; }
  }
  return false;
};
const files = [];
for (const entry of backupPaths(root, warnings, failed)) {
  const abs = join(root, entry);
  let st;
  try { st = lstatSync(abs); } catch (e) {
    if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') failed.push({ path: entry, error: e.message });
    continue;
  }
  if (st.isSymbolicLink() || underSymlink(entry)) { warnings.push(`skipped ${entry}: symlink`); continue; }
  if (isExcluded(entry, include)) continue;
  if (!st.isDirectory()) { files.push(entry); continue; }
  try {
    for (const f of walkTree(abs, {
      allowNestedCheckouts: true,
      skip: (d, dir) => isExcluded(rel(join(dir, d.name)), include),
    })) files.push(rel(f));
  } catch (e) {
    failed.push({ path: entry, error: e.message });
  }
}
writeFileSync(process.argv[2], files.join('\n') + (files.length ? '\n' : ''));
for (const w of warnings) console.error(`warning: ${w}`);
for (const f of failed) console.error(`failed: ${f.path}: ${f.error}`);
console.log(root);
process.exit(failed.length ? 1 : 0);
JS
)"
list_code=$?
DATA_ROOT="$(tr -d '\r' < "$LIST.root")"; rm -f "$LIST.root"
# Node prints a Windows path; turn it into /c/... so GNU tar never sees "C:".
command -v cygpath >/dev/null 2>&1 && DATA_ROOT="$(cygpath -u "$DATA_ROOT")"
files=$(grep -c . "$LIST" 2>/dev/null || echo 0)

if [ "$list_code" -ge 2 ] || [ -z "$DATA_ROOT" ] || [ "$files" -eq 0 ]; then
  log "FAILED  listing files (node exit $list_code, $files files)"
  printf '%s\n' "$list_err" >> "$LOG"
  echo "backup-career-ops-data: could not list files to back up, see $LOG" >&2
  exit 2
fi

# 2. Archive straight from the data root.
tar_out="$(cd "$DATA_ROOT" && "$TAR_BIN" -czf "$ARCHIVE" -T "$LIST" 2>&1)"
tar_code=$?

if [ "$tar_code" -le 1 ] && [ -f "$ARCHIVE" ] \
   && (cd "$DEST" && "$TAR_BIN" -tzf "$ARCHIVE_NAME" >/dev/null 2>&1); then
  secs=$(( $(date +%s) - start ))
  size_kb=$(du -k "$ARCHIVE" | cut -f1)
  status="OK"
  [ "$list_code" -eq 1 ] && status="OK with warnings"
  log "$status  $ARCHIVE  $files files  $(( size_kb / 1024 )) MB  ${secs}s"
  [ -n "$list_err" ] && printf '%s\n' "$list_err" >> "$LOG"
  [ "$tar_code" -eq 1 ] && printf '%s\n' "$tar_out" >> "$LOG"
  # Keep the newest $KEEP data archives (names sort by timestamp).
  ls -1 "$DEST"/"$LABEL"-[0-9]*.tar.gz 2>/dev/null | sort -r | tail -n +$(( KEEP + 1 )) |
    while IFS= read -r old; do rm -f "$old"; done
  exit "$list_code"
else
  secs=$(( $(date +%s) - start ))
  log "FAILED  tar exit $tar_code  ${secs}s"
  printf '%s\n' "$tar_out" >> "$LOG"
  rm -f "$ARCHIVE"
  exit $(( tar_code > 1 ? tar_code : 2 ))
fi
