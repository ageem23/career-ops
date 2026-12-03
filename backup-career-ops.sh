#!/usr/bin/env bash
# Nightly backup of career-ops: code plus all user data (cv.md, config/,
# data/, reports/, jds/, output/, interview-prep/, portals.yml, .env,
# .career-ops-web/ web-UI chats and CV Studio edits, ...).
# Skips folders that are rebuildable or not needed for a restore.
#
# Archives go to a sibling folder, one level up from the checkout:
#   <parent>/career-ops-backup/career-ops-full-YYYY-MM-DD_HHMM.tar.gz
# (backup-career-ops-data.sh writes career-ops-data-*.tar.gz to the same folder)
#
# Uses tar + gzip, which ship with Linux, macOS and Windows 10+, so there is
# nothing to install. On Windows the built-in bsdtar (System32\tar.exe) is
# preferred over Git Bash's GNU tar: it was ~30% faster on this repo.
# Override the binary with TAR=/path/to/tar, the retention with KEEP=N.
#
# Restore:      tar -xzf career-ops-full-YYYY-MM-DD_HHMM.tar.gz   (recreates career-ops/)
# Run by hand:  bash backup-career-ops.sh
# Windows task: "C:\Program Files\Git\bin\bash.exe" "C:/Users/magee/repos/career-ops/backup-career-ops.sh"
#               (career-ops-backup task, daily 23:30 — before the midnight
#               hibernate in nightly-hibernate.cmd)
# cron:         30 23 * * * bash /path/to/career-ops/backup-career-ops.sh

set -u

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PARENT="$(dirname "$SRC_DIR")"
NAME="$(basename "$SRC_DIR")"
DEST_NAME="${NAME}-backup"
DEST="$PARENT/$DEST_NAME"
KEEP="${KEEP:-14}"
LABEL="${NAME}-full"

# Pick tar: explicit override, then Windows' bsdtar under Git Bash, then PATH.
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
# Relative to $PARENT. Never pass an absolute Windows path: GNU tar reads
# "C:" as a remote host name.
ARCHIVE_REL="$DEST_NAME/${LABEL}-${STAMP}.tar.gz"
ARCHIVE="$PARENT/$ARCHIVE_REL"

log() { printf '%s  full  %s\n' "$(date +%Y-%m-%dT%H:%M:%S)" "$*" >> "$LOG"; }

# --exclude matches a path component at any depth in both GNU tar and bsdtar;
# a pattern containing "/" matches that path from the archive root.
excludes=(
  --exclude=.git              # git history (any depth; .github is kept)
  --exclude=node_modules      # npm packages, rebuilt by npm install
  --exclude=test              # any folder named test
  "--exclude=$NAME/tests"     # top-level tests folder only
  "--exclude=$NAME/web"       # top-level web app only
)

start=$(date +%s)
output="$(cd "$PARENT" && "$TAR_BIN" -czf "$ARCHIVE_REL" "${excludes[@]}" "$NAME" 2>&1)"
code=$?

# tar exit 1 is a warning (e.g. "file changed as we read it" while the
# dashboard or a scan is writing). Accept it only if the archive reads back.
if [ "$code" -le 1 ] && [ -f "$ARCHIVE" ] \
   && (cd "$PARENT" && "$TAR_BIN" -tzf "$ARCHIVE_REL" >/dev/null 2>&1); then
  secs=$(( $(date +%s) - start ))
  size_kb=$(du -k "$ARCHIVE" | cut -f1)
  log "OK (exit $code)  $ARCHIVE  $(( size_kb / 1024 )) MB  ${secs}s"
  [ "$code" -eq 1 ] && printf '%s\n' "$output" >> "$LOG"
  # Keep the newest $KEEP full archives (names sort by timestamp).
  ls -1 "$DEST"/"$LABEL"-[0-9]*.tar.gz 2>/dev/null | sort -r | tail -n +$(( KEEP + 1 )) |
    while IFS= read -r old; do rm -f "$old"; done
  exit 0
else
  secs=$(( $(date +%s) - start ))
  log "FAILED (exit $code)  ${secs}s"
  printf '%s\n' "$output" >> "$LOG"
  rm -f "$ARCHIVE"
  exit $(( code > 1 ? code : 2 ))
fi
