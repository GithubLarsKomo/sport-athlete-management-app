#!/usr/bin/env bash
# Fresh independent HTTP tunnel for the qualified synthetic Authentik listener.
set -euo pipefail
set +x
umask 077
BASE=/mnt/HC_Volume_107316890/sport-mcp-pilot
D=$BASE/authentik-pilot
ACCOUNT=sport-mcp-oauth-tunnel
UNIT=sport-journal-mcp-authentik-tunnel.service
hold(){ echo "SPORT_AUTHENTIK_TUNNEL=HOLD $*" >&2; exit 1; }
[[ "$(id -u)" == 0 ]] || hold "requires root"
mountpoint -q /mnt/HC_Volume_107316890 || hold "volume"
[[ -s "$D/home/oauth.private.json" ]] || hold "provider config missing"
[[ -f "$D/home/qualification.private.json.passed" && "$(cat "$D/home/qualification.private.json.passed")" == PASS_STATIC_RESOURCE_SYNTHETIC_ONLY ]] || hold "complete real local OAuth proof first"
systemctl is-active --quiet sport-journal-mcp-authentik-http.service || hold "HTTP candidate not running"
[[ "$(stat -c %u "$BASE/bin/tunnel-client")" == 0 ]] || hold "untrusted tunnel binary"
[[ "$(systemctl show -p LoadState --value "$UNIT")" == not-found && ! -e "$D/tunnel" ]] || hold "candidate tunnel exists; inspect"
! getent passwd "$ACCOUNT" >/dev/null || hold "candidate tunnel account exists"
read -r -p 'NEW Sport Journal OAuth tunnel ID: ' TUNNEL_ID
[[ "$TUNNEL_ID" =~ ^tunnel_[A-Za-z0-9_-]+$ ]] || hold "invalid tunnel ID"
OLD=$(cat "$BASE/home/.sport-pilot-initialized")
[[ "$TUNNEL_ID" != "$OLD" ]] || hold "must not reuse existing stdio tunnel"
read -r -s -p 'Dedicated OAuth tunnel runtime API key (hidden): ' KEY
printf '\n'
[[ "$KEY" == sk-* && "$KEY" != *[[:space:]]* ]] || hold "invalid key"
ORIGIN=$(python3 - "$D/home/oauth.private.json" <<'PY'
import json,sys
from urllib.parse import urlsplit
u=urlsplit(json.load(open(sys.argv[1]))["issuer"])
assert u.scheme=="https" and u.hostname and not u.username
print(u.scheme+"://"+u.netloc)
PY
)
install -d -m 0755 "$D/tunnel"
useradd --system --user-group --home-dir "$D/tunnel/home" --no-create-home --shell /usr/sbin/nologin "$ACCOUNT"
install -d -m 0700 -o "$ACCOUNT" -g "$ACCOUNT" "$D/tunnel/home" "$D/tunnel/home/config" "$D/tunnel/home/cache" "$D/tunnel/home/state"
install -d -m 0700 "$D/tunnel/secrets"
printf '%s' "$KEY" | systemd-creds encrypt --with-key=host --name=runtime-api-key - "$D/tunnel/secrets/runtime-api-key.cred"
unset KEY
chmod 0600 "$D/tunnel/secrets/runtime-api-key.cred"
as_user(){ runuser -u "$ACCOUNT" -- env -i HOME="$D/tunnel/home" XDG_CONFIG_HOME="$D/tunnel/home/config" XDG_CACHE_HOME="$D/tunnel/home/cache" XDG_STATE_HOME="$D/tunnel/home/state" PATH=/usr/bin:/bin "$@"; }
as_user "$BASE/bin/tunnel-client" init --sample sample_mcp_with_dcr --profile sport-journal-authentik --tunnel-id "$TUNNEL_ID" --mcp-server-url http://127.0.0.1:4318/mcp
# The sample name refers to OAuth discovery support, not permission for DCR.
# Authentik has no DCR enabled; the ChatGPT client is pre-registered.
cat > "$D/tunnel/launch" <<'LAUNCH'
#!/usr/bin/env bash
set -euo pipefail
set +x
BASE=/mnt/HC_Volume_107316890/sport-mcp-pilot
[[ "$(id -un)" == sport-mcp-oauth-tunnel ]] || exit 1
[[ "$(findmnt -n -o UUID --target /mnt/HC_Volume_107316890)" == 939e700e-f42f-4cbc-bc22-910628be0c62 ]]
CONTROL_PLANE_API_KEY="$(cat "$CREDENTIALS_DIRECTORY/runtime-api-key")"
[[ "$CONTROL_PLANE_API_KEY" == sk-* ]]
export CONTROL_PLANE_API_KEY
unset CREDENTIALS_DIRECTORY
rm -f -- "$HOME/state/tunnel-health.url"
exec "$BASE/bin/tunnel-client" run --profile sport-journal-authentik --health.listen-addr 127.0.0.1:0 --health.url-file "$HOME/state/tunnel-health.url"
LAUNCH
chmod 0755 "$D/tunnel/launch"
systemd-run --unit="$UNIT" \
 --property="User=$ACCOUNT" --property="Group=$ACCOUNT" \
 --property="RequiresMountsFor=$D" \
 --property="After=sport-journal-mcp-authentik-http.service" \
 --property="Requires=sport-journal-mcp-authentik-http.service" \
 --property=NoNewPrivileges=yes --property=MemoryMax=512M --property=TasksMax=64 \
 --property=ProtectSystem=full --property=ProtectHome=yes --property=PrivateTmp=yes --property=LimitCORE=0 \
 --property="ReadOnlyPaths=$D" --property="ReadWritePaths=$D/tunnel/home" \
 --property="InaccessiblePaths=$D/home -/data/coolify -/var/lib/docker -/run/docker.sock" \
 --property="LoadCredentialEncrypted=runtime-api-key:$D/tunnel/secrets/runtime-api-key.cred" \
 --setenv=PATH=/usr/bin:/bin --setenv="HOME=$D/tunnel/home" \
 --setenv="XDG_CONFIG_HOME=$D/tunnel/home/config" \
 --setenv="XDG_CACHE_HOME=$D/tunnel/home/cache" \
 --setenv="XDG_STATE_HOME=$D/tunnel/home/state" \
 --setenv="MCP_OAUTH_TRUSTED_ORIGINS=$ORIGIN" \
 --setenv=HARPOON_ALLOW_PLAINTEXT_HTTP=true \
 /bin/bash "$D/tunnel/launch"
ready=0
for ((i=0;i<30;i++)); do
 if systemctl is-active --quiet "$UNIT" && [[ -s "$D/tunnel/home/state/tunnel-health.url" ]]; then
  url=$(cat "$D/tunnel/home/state/tunnel-health.url")
  if [[ "$url" =~ ^http://127\.0\.0\.1:[0-9]+/?$ ]] &&
     curl --noproxy '*' -fsS --max-time 2 "${url%/}/healthz" >/dev/null &&
     curl --noproxy '*' -fsS --max-time 2 "${url%/}/readyz" >/dev/null; then ready=1;break;fi
 fi
 sleep 2
done
[[ "$ready" == 1 ]] || hold "inspect this unit's sanitized readiness; do not disable OAuth discovery"
echo "SPORT_AUTHENTIK_TUNNEL=PASS_READY_SYNTHETIC_ONLY"
echo "Create a NEW OAuth ChatGPT connector on this tunnel. Do not edit the existing stdio connector."
echo "Read the generated provider client secret privately on the host if needed. Never paste secrets into chat."
