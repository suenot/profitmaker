#!/bin/bash
# Runs the local Profitmaker server (PROFITMAKER_MODE=local): loopback only,
# the web client from its own origin. Secrets come from state/env, never from
# this script. launchd starts it (com.suenot.profitmaker-server); it also runs
# by hand on Linux.
set -euo pipefail
H="${PROFITMAKER_HOME:-$HOME/.profitmaker}"
set -a
. "$H/state/env"
set +a
export PROFITMAKER_MODE=local PROFITMAKER_HOME="$H" STATIC_DIR="$H/app/web"
BUN="${BUN:-$(command -v bun || echo "$HOME/.bun/bin/bun")}"
cd "$H/app/packages/server"
exec "$BUN" src/index.ts
