#!/usr/bin/env bash
# Stage the new personal facade; no live data, token creation, tunnel/profile or app change.
set -euo pipefail
set +x
umask 022
BASE=/mnt/HC_Volume_107316890/sport-mcp-pilot
VOLUME=/mnt/HC_Volume_107316890
ACCOUNT=sport-mcp-pilot
REV="${1:-}"
DEST=$BASE/personal-candidate
if [[ "${2:-}" == --versioned && $# == 2 ]]; then
 DEST=$BASE/personal-candidate-$REV
elif [[ $# != 1 ]]; then
 echo 'SPORT_MCP_PERSONAL_STAGE=HOLD invalid arguments' >&2; exit 1
fi
hold(){ echo "SPORT_MCP_PERSONAL_STAGE=HOLD $*" >&2; exit 1; }
[[ "$(id -u)" == 0 ]] || hold "requires root"
mountpoint -q "$VOLUME" && [[ "$(findmnt -n -o UUID --target "$VOLUME")" == 939e700e-f42f-4cbc-bc22-910628be0c62 ]] || hold "volume"
[[ "$REV" =~ ^[0-9a-f]{40}$ && ! -e "$DEST" && ! -L "$DEST" ]] || hold "exact revision and unused candidate directory"
[[ "$(stat -c %u "$BASE")" == 0 && "$(stat -c %u "$BASE/runtime")" == 0 && -x "$BASE/runtime/node/bin/node" ]] || hold "accepted runtime"
[[ "$(id -nG "$ACCOUNT")" == "$ACCOUNT" ]] || hold "unexpected supplemental groups"
git init -q "$DEST"
git -C "$DEST" remote add origin https://github.com/GithubLarsKomo/sport-athlete-management-app.git
git -C "$DEST" fetch --no-tags --depth=1 origin "$REV"
git -C "$DEST" checkout -q --detach FETCH_HEAD
[[ "$(git -C "$DEST" rev-parse HEAD)" == "$REV" ]] || hold "source"
chown -R "$ACCOUNT:$ACCOUNT" "$DEST"
as_user(){ runuser -u "$ACCOUNT" -- env -i HOME="$BASE/home" XDG_CONFIG_HOME="$BASE/home/config" XDG_CACHE_HOME="$BASE/home/cache" XDG_STATE_HOME="$BASE/home/state" PATH="$BASE/runtime/node/bin:/usr/bin:/bin" "$@"; }
as_user bash -s -- "$DEST" <<'STAGE'
set -euo pipefail
umask 022
cd "$1"
npm ci --ignore-scripts --no-audit --no-fund
cd mcp
npm ci --ignore-scripts --no-audit --no-fund
bash -n launch-personal-stdio.sh
npm test
npm audit --omit=dev --audit-level=low
STAGE
chown -R root:root "$DEST"
chmod 0755 "$DEST"
if as_user test -w "$DEST/mcp/personal-stdio.mjs"; then hold "source writable"; fi
as_user bash -s -- "$DEST/mcp" <<'RETEST'
set -euo pipefail
cd "$1"
node --test test/personal-postgres.test.mjs test/stdio-pilot.test.mjs
RETEST
echo "SPORT_MCP_PERSONAL_STAGE_SOURCE=$REV"
echo "SPORT_MCP_PERSONAL_STAGE=PASS_SYNTHETIC_ONLY"
echo "Existing service/profile and live app unchanged; two CI-only database tests are intentionally skipped."
