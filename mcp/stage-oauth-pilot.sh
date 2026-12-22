#!/usr/bin/env bash
# Stage a separate fixture-only HTTP candidate; existing stdio tunnel remains untouched.
set -euo pipefail
set +x
umask 022
BASE=/mnt/HC_Volume_107316890/sport-mcp-pilot
VOLUME=/mnt/HC_Volume_107316890
ACCOUNT=sport-mcp-pilot
REVISION="${1:-}"
DEST="$BASE/oauth-candidate"
hold(){ echo "SPORT_MCP_OAUTH_STAGE=HOLD $*" >&2; exit 1; }
[[ "$(id -u)" == 0 ]] || hold "requires root"
mountpoint -q "$VOLUME" && [[ "$(findmnt -n -o UUID --target "$VOLUME")" == 939e700e-f42f-4cbc-bc22-910628be0c62 ]] || hold "volume"
[[ "$REVISION" =~ ^[0-9a-f]{40}$ && ! -e "$DEST" && ! -L "$DEST" ]] || hold "exact revision and unused candidate directory required"
[[ "$(stat -c %u "$BASE")" == 0 && "$(stat -c %u "$BASE/runtime")" == 0 ]] || hold "ownership"
[[ "$(id -nG "$ACCOUNT")" == "$ACCOUNT" ]] || hold "unexpected supplemental groups"
git init -q "$DEST"
git -C "$DEST" remote add origin https://github.com/GithubLarsKomo/sport-athlete-management-app.git
git -C "$DEST" fetch --no-tags --depth=1 origin "$REVISION"
git -C "$DEST" checkout -q --detach FETCH_HEAD
[[ "$(git -C "$DEST" rev-parse HEAD)" == "$REVISION" ]] || hold "source mismatch"
chown -R "$ACCOUNT:$ACCOUNT" "$DEST"
as_pilot(){ runuser -u "$ACCOUNT" -- env -i HOME="$BASE/home" XDG_CONFIG_HOME="$BASE/home/config" XDG_CACHE_HOME="$BASE/home/cache" XDG_STATE_HOME="$BASE/home/state" PATH="$BASE/runtime/node/bin:/usr/bin:/bin" "$@"; }
as_pilot bash -s -- "$DEST" <<'STAGE'
set -euo pipefail
umask 022
cd "$1"
npm ci --ignore-scripts --no-audit --no-fund
cd mcp
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm audit --omit=dev --audit-level=low
STAGE
chown -R root:root "$DEST"
chmod 0755 "$DEST"
as_pilot bash -s -- "$DEST/mcp" <<'VERIFY'
set -euo pipefail
cd "$1"
node --test test/oauth-pilot.test.mjs
VERIFY
if as_pilot test -w "$DEST/mcp/oauth-pilot-runner.mjs"; then hold "source writable"; fi
echo "SPORT_MCP_OAUTH_STAGE=PASS_SYNTHETIC_ONLY"
echo "SPORT_MCP_OAUTH_STAGE_SOURCE=$REVISION"
# Provider credentials, login, resource binding and external HTTP tunnel are NOT_RUN.
