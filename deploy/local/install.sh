#!/bin/bash
# Installs or updates the local Profitmaker terminal on this Mac: the server
# and the web client on 127.0.0.1 only, the owner's data in PROFITMAKER_HOME
# (default ~/.profitmaker). Safe to run again after a release. No sudo.
# Secrets are generated once (profitmaker setup) and never printed.
#
#   bash deploy/local/install.sh [--dry-run] [--no-launchd] [--port N]
#   PROFITMAKER_HOME=/path bash deploy/local/install.sh
set -euo pipefail

usage() {
  sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'
}

DRY=0
LAUNCHD=1
PORT="${PORT:-8770}"
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --no-launchd) LAUNCHD=0 ;;
    --port) PORT="$2"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
H="${PROFITMAKER_HOME:-$HOME/.profitmaker}"
run() {
  if [ "$DRY" = 1 ]; then echo "would run: $*"; else "$@"; fi
}

# 1. Bun
command -v bun >/dev/null 2>&1 || { echo "Bun is required: https://bun.sh" >&2; exit 1; }
echo "Bun $(bun --version), repo $REPO, home $H, port $PORT"

# 2-3. Dependencies and the web client, built for its own origin (no VITE_SERVER_URL).
run bash -c "cd '$REPO' && bun install --frozen-lockfile"
run bash -c "cd '$REPO/packages/web' && VITE_SERVER_URL= bun run build"

# 4. A pinned copy of the committed checkout (git archive HEAD): editing the repo never changes
# the running service, and untracked local files (.env, notes, build output) never go into it.
[ -z "$(git -C "$REPO" status --porcelain --untracked-files=no)" ] || echo "note: uncommitted changes are not installed; the copy is HEAD $(git -C "$REPO" rev-parse --short HEAD)"
run mkdir -p "$H/app.new"
run bash -c "rm -rf '$H/app.new' && mkdir -p '$H/app.new' && git -C '$REPO' archive --format=tar HEAD | tar -x -C '$H/app.new'"
run bash -c "cd '$H/app.new' && bun install --frozen-lockfile --production"
run cp -R "$REPO/packages/web/dist" "$H/app.new/web"
run bash -c "rm -rf '$H/app' && mv '$H/app.new' '$H/app'"

# 5. The home tree and its secrets (generated once, never printed).
run bun "$H/app/packages/cli/src/bin.ts" setup --home "$H" --port "$PORT"

# 6. The launchd agent (macOS); elsewhere run deploy/local/run-server.sh yourself.
if [ "$LAUNCHD" = 1 ] && [ "$(uname)" = Darwin ]; then
  run bun "$H/app/packages/cli/src/bin.ts" up --home "$H"
else
  echo "launchd skipped: start it with PROFITMAKER_HOME=$H bash $H/app/deploy/local/run-server.sh"
fi

# 7. Where it is.
echo "Terminal: http://127.0.0.1:$PORT  (check: bun $H/app/packages/cli/src/bin.ts doctor --home $H)"
printf 'To trade, open it as its owner: bun %q open --home %q\n' "$H/app/packages/cli/src/bin.ts" "$H"
