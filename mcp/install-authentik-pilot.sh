#!/usr/bin/env bash
# Fresh Authentik-specific synthetic candidate; preserve prior stdio and OAuth stages.
set -euo pipefail
set +x
umask 077
BASE=/mnt/HC_Volume_107316890/sport-mcp-pilot
VOLUME=/mnt/HC_Volume_107316890
DEST=$BASE/authentik-pilot
ACCOUNT=sport-mcp-oauth
REV="${1:-}"
hold(){ echo "SPORT_AUTHENTIK_INSTALL=HOLD $*" >&2; exit 1; }
[[ "$(id -u)" == 0 ]] || hold "requires root"
[[ "$REV" =~ ^[0-9a-f]{40}$ ]] || hold "pinned source required"
mountpoint -q "$VOLUME" && [[ "$(findmnt -n -o UUID --target "$VOLUME")" == 939e700e-f42f-4cbc-bc22-910628be0c62 ]] || hold "volume"
[[ ! -e "$DEST" && ! -L "$DEST" ]] || hold "candidate exists; do not overwrite"
! getent passwd "$ACCOUNT" >/dev/null || hold "candidate account exists"
for cmd in docker python3 git runuser systemd-run systemctl curl ss; do command -v "$cmd" >/dev/null || hold "missing $cmd"; done
[[ -x "$BASE/runtime/node/bin/node" && -x "$BASE/bin/tunnel-client" ]] || hold "accepted runtime unavailable"
[[ "$(stat -c %u "$BASE/runtime")" == 0 && "$(stat -c %u "$BASE/bin/tunnel-client")" == 0 ]] || hold "runtime ownership"
[[ -z "$(ss -H -ltn 'sport = :4318')" ]] || hold "4318 occupied"
echo "=== AUTHENTIK SERVER SELECTION (names and image tags only) ==="
docker ps --format '{{.Names}} {{.Image}}' | grep -i authentik || hold "no matching container"
read -r -p 'Authentik SERVER container name: ' CONTAINER
[[ "$CONTAINER" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]] || hold "invalid container name"
IMAGE=$(docker inspect -f '{{.Config.Image}}' "$CONTAINER")
[[ "$IMAGE" == ghcr.io/goauthentik/server:2026.8.7 || "$IMAGE" == docker.io/goauthentik/server:2026.8.7 ]] || hold "source contract reviewed for exact 2026.8.7; detected $IMAGE"
read -r -p 'Authentik HTTPS origin (without /application path): ' AUTH_ORIGIN
read -r -p 'Canonical MCP resource HTTPS URI ending /mcp (identifier only): ' RESOURCE
read -r -p 'Existing Authentik owner username: ' OWNER
read -r -p 'Exact ChatGPT redirect URI if already shown (Enter for local test only): ' CALLBACK
read -r -p 'Existing signing certificate name [authentik Self-signed Certificate]: ' CERT
CERT="${CERT:-authentik Self-signed Certificate}"
[[ -n "$OWNER" ]] || hold "owner required"
python3 - "$AUTH_ORIGIN" "$RESOURCE" "$CALLBACK" <<'VALIDATE'
import sys,re
from urllib.parse import urlsplit
a,r,c=sys.argv[1:]
for value in (a,r):
 u=urlsplit(value)
 assert u.scheme=="https" and u.hostname and not (u.username or u.password or u.query or u.fragment)
assert urlsplit(a).path in ("","/") and urlsplit(r).path=="/mcp"
assert not c or re.fullmatch(r"https://chatgpt\.com/(?:connector_platform_oauth_redirect|connector/oauth/[A-Za-z0-9_-]+)",c)
VALIDATE
AUTH_ORIGIN="${AUTH_ORIGIN%/}"
echo "Creating ONLY the new synthetic OAuth provider/application, scope mappings and existing-owner binding."
read -r -p 'Confirm creation (type CREATE): ' ANSWER
[[ "$ANSWER" == CREATE ]] || hold "not confirmed"
install -d -m 0755 "$DEST"
useradd --system --user-group --home-dir "$DEST/home" --no-create-home --shell /usr/sbin/nologin "$ACCOUNT"
install -d -m 0700 -o "$ACCOUNT" -g "$ACCOUNT" "$DEST/home" "$DEST/home/config" "$DEST/home/cache" "$DEST/home/state"
umask 022
git init -q "$DEST/source"
git -C "$DEST/source" remote add origin https://github.com/GithubLarsKomo/sport-athlete-management-app.git
git -C "$DEST/source" fetch --no-tags --depth=1 origin "$REV"
git -C "$DEST/source" checkout -q --detach FETCH_HEAD
[[ "$(git -C "$DEST/source" rev-parse HEAD)" == "$REV" ]] || hold "source mismatch"
chown -R "$ACCOUNT:$ACCOUNT" "$DEST/source"
as_user(){ runuser -u "$ACCOUNT" -- env -i HOME="$DEST/home" XDG_CONFIG_HOME="$DEST/home/config" XDG_CACHE_HOME="$DEST/home/cache" XDG_STATE_HOME="$DEST/home/state" PATH="$BASE/runtime/node/bin:/usr/bin:/bin" "$@"; }
as_user bash -s -- "$DEST/source" <<'STAGE'
set -euo pipefail
umask 022
cd "$1"
npm ci --ignore-scripts --no-audit --no-fund
cd mcp
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm audit --omit=dev --audit-level=low
STAGE
chown -R root:root "$DEST/source"
chmod 0755 "$DEST/source"
as_user bash -s -- "$DEST/source/mcp" <<'RETEST'
set -euo pipefail
cd "$1"
node --test test/oauth-pilot.test.mjs
RETEST
echo "SPORT_AUTHENTIK_SOURCE=PASS $REV"
umask 077
# The management-shell stdout contains a new secret. Never display or tee it.
OUT=$(mktemp "$DEST/provision-private.XXXXXX")
trap 'rm -f -- "$OUT"' EXIT
if ! docker exec -i \
 -e SPORT_AUTH_ORIGIN="$AUTH_ORIGIN" \
 -e SPORT_RESOURCE="$RESOURCE" \
 -e SPORT_OWNER_USERNAME="$OWNER" \
 -e SPORT_CHATGPT_CALLBACK="$CALLBACK" \
 -e SPORT_SIGNING_CERT="$CERT" \
 "$CONTAINER" ak shell < "$DEST/source/mcp/authentik-provision-2026.8.py" > "$OUT" 2>&1; then
 grep -E '^SPORT_AUTHENTIK_PROVISION=HOLD [A-Za-z]+$' "$OUT" || true
 hold "provider creation failed; private output withheld"
fi
python3 - "$OUT" "$DEST/home/oauth.private.json" "$AUTH_ORIGIN" "$RESOURCE" <<'EXTRACT'
import sys,json,os
src,dst,origin,resource=sys.argv[1:]
with open(src) as f:
 lines=[line.removeprefix("SPORT_CONFIG_JSON=").strip() for line in f if line.startswith("SPORT_CONFIG_JSON=")]
assert len(lines)==1, "provider output missing or ambiguous"
cfg=json.loads(lines[0])
assert cfg["mode"]=="synthetic" and cfg["binding"]=="authentik-static-resource"
assert cfg["clientId"]==cfg["resource"]==resource and cfg["issuer"]==origin+"/application/o/sport-journal-mcp-oauth-synthetic/"
assert cfg["clientSecret"] and cfg["ownerSubject"]
fd=os.open(dst,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
with os.fdopen(fd,"w") as f: json.dump(cfg,f,separators=(",",":"))
EXTRACT
rm -f -- "$OUT"
trap - EXIT
chown "$ACCOUNT:$ACCOUNT" "$DEST/home/oauth.private.json"
chmod 0600 "$DEST/home/oauth.private.json"
echo 'SPORT_AUTHENTIK_PROVIDER_CREATED=PASS'
# Transient unit for this independent pilot. Existing persistent stdio service remains untouched.
systemd-run --unit=sport-journal-mcp-authentik-http \
 --property="User=$ACCOUNT" --property="Group=$ACCOUNT" \
 --property="RequiresMountsFor=$DEST" --property=NoNewPrivileges=yes \
 --property=MemoryMax=512M --property=TasksMax=64 --property=Restart=on-failure \
 --property=ProtectSystem=full --property=ProtectHome=yes \
 --property=PrivateTmp=yes --property=LimitCORE=0 \
 --property="ReadOnlyPaths=$DEST" \
 --property="InaccessiblePaths=-/data/coolify -/var/lib/docker -/run/docker.sock" \
 --setenv=PATH=/usr/bin:/bin --setenv=SPORT_MCP_OAUTH_PILOT=true \
 --setenv="SPORT_MCP_OAUTH_CONFIG_FILE=$DEST/home/oauth.private.json" \
 "$BASE/runtime/node/bin/node" "$DEST/source/mcp/oauth-pilot-runner.mjs"
ready=0
for ((i=0;i<20;i++)); do
 if curl --noproxy '*' -fsS --max-time 2 http://127.0.0.1:4318/.well-known/oauth-protected-resource/mcp > /dev/null; then ready=1;break;fi
 sleep 1
done
[[ "$ready" == 1 ]] || hold "HTTP listener not ready"
cat > "$DEST/start-local-proof" <<'PROOF'
#!/usr/bin/env bash
set -euo pipefail
set +x
B=/mnt/HC_Volume_107316890/sport-mcp-pilot
D=$B/authentik-pilot
as_user(){ runuser -u sport-mcp-oauth -- env -i HOME="$D/home" PATH=/usr/bin:/bin "$@"; }
as_user "$B/runtime/node/bin/node" "$D/source/mcp/authentik-live-probe.mjs" begin "$D/home/oauth.private.json" "$D/home/qualification.private.json"
read -r -s -p 'Paste complete localhost callback URL here (hidden), not into chat: ' CALLBACK
printf '\n'
printf '%s' "$CALLBACK" | as_user "$B/runtime/node/bin/node" "$D/source/mcp/authentik-live-probe.mjs" exchange "$D/home/oauth.private.json" "$D/home/qualification.private.json"
unset CALLBACK
PROOF
chmod 0755 "$DEST/start-local-proof"
echo 'SPORT_AUTHENTIK_INSTALL=PASS_SYNTHETIC_LISTENER_ONLY'
echo "Run $DEST/start-local-proof to complete actual browser login, 12 calls and token revocation."
