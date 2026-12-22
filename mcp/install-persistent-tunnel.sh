#!/usr/bin/env bash
# First-time conversion of the already accepted synthetic pilot to systemd.
set -euo pipefail
set +x
umask 077
BASE=/mnt/HC_Volume_107316890/sport-mcp-pilot
VOLUME=/mnt/HC_Volume_107316890
ACCOUNT=sport-mcp-pilot
UNIT=sport-journal-mcp.service
DEST=/etc/systemd/system/$UNIT
KEYDIR=$BASE/secrets
PROFILE=$BASE/home/config/tunnel-client/sport-journal-synthetic.yaml
hold(){ echo "SPORT_MCP_PERSISTENT=HOLD $*" >&2; exit 1; }
[[ "$(id -u)" == 0 ]] || hold "requires root"
mountpoint -q "$VOLUME" && [[ "$(findmnt -n -o UUID --target "$VOLUME")" == 939e700e-f42f-4cbc-bc22-910628be0c62 ]] || hold "volume"
[[ "$(stat -c %u "$BASE")" == 0 && "$(stat -c %u "$BASE/bin")" == 0 && "$(stat -c %u "$BASE/checkout")" == 0 ]] || hold "ownership"
[[ "$(id -nG "$ACCOUNT")" == "$ACCOUNT" ]] || hold "unexpected supplemental groups"
for cmd in systemctl systemd-creds systemd-analyze runuser pgrep curl; do command -v "$cmd" >/dev/null || hold "missing $cmd"; done
[[ ! -e "$DEST" && ! -L "$DEST" && ! -e "$KEYDIR" && ! -L "$KEYDIR" && "$(systemctl show -p LoadState --value "$UNIT")" == not-found ]] || hold "existing service/credentials; do not overwrite"
[[ -s "$PROFILE" && -s "$BASE/home/.sport-pilot-initialized" ]] || hold "missing accepted profile"
[[ "$(git -C "$BASE/checkout" rev-parse HEAD)" == 37ffbd77e25ceef085ac5b95c8d36642671b3ea3 ]] || hold "unexpected pilot source"
git -C "$BASE/checkout" diff --quiet HEAD -- || hold "pilot source changed"
for f in "$BASE/bin/tunnel-client" "$BASE/runtime/node/bin/node" "$BASE/checkout/mcp/launch-stdio-pilot.sh"; do [[ -f "$f" && ! -L "$f" && "$(stat -c %u "$f")" == 0 ]] || hold "unexpected file"; done
! pgrep -u "$ACCOUNT" -x tunnel-client >/dev/null || hold "stop only Sport foreground tunnel with Ctrl+C first"
echo 'SPORT_MCP_PERSISTENT_PREFLIGHT=PASS'
# Credentials are never output or sent as command arguments.
read -r -s -p 'Existing dedicated Sport runtime API key (hidden): ' KEY; printf '\n'
[[ "$KEY" == sk-* && "$KEY" != *[[:space:]]* ]] || hold "invalid key format"
install -d -m 0700 "$KEYDIR"
printf '%s' "$KEY" | systemd-creds encrypt --with-key=host --name=runtime-api-key - "$KEYDIR/runtime-api-key.cred"
unset KEY
chmod 0600 "$KEYDIR/runtime-api-key.cred"
cat > "$BASE/bin/launch-service" <<'LAUNCH'
#!/usr/bin/env bash
set -euo pipefail
set +x
BASE=/mnt/HC_Volume_107316890/sport-mcp-pilot
VOLUME=/mnt/HC_Volume_107316890
[[ "$(id -un)" == sport-mcp-pilot ]] || exit 1
mountpoint -q "$VOLUME"
[[ "$(findmnt -n -o UUID --target "$VOLUME")" == 939e700e-f42f-4cbc-bc22-910628be0c62 ]]
[[ -n "${CREDENTIALS_DIRECTORY:-}" ]]
CONTROL_PLANE_API_KEY="$(cat -- "$CREDENTIALS_DIRECTORY/runtime-api-key")"
[[ "$CONTROL_PLANE_API_KEY" == sk-* && "$CONTROL_PLANE_API_KEY" != *[[:space:]]* ]]
export CONTROL_PLANE_API_KEY
unset CREDENTIALS_DIRECTORY
rm -f -- "$HOME/state/tunnel-health.url"
exec "$BASE/bin/tunnel-client" run --profile sport-journal-synthetic --health.listen-addr 127.0.0.1:0 --health.url-file "$HOME/state/tunnel-health.url"
LAUNCH
chmod 0755 "$BASE/bin/launch-service"
cat > "$DEST" <<'SERVICE'
[Unit]
Description=Sport Journal private synthetic MCP tunnel
Wants=network-online.target
After=network-online.target mnt-HC_Volume_107316890.mount
RequiresMountsFor=/mnt/HC_Volume_107316890/sport-mcp-pilot
BindsTo=mnt-HC_Volume_107316890.mount
StartLimitIntervalSec=120
StartLimitBurst=3

[Service]
Type=exec
User=sport-mcp-pilot
Group=sport-mcp-pilot
WorkingDirectory=/mnt/HC_Volume_107316890/sport-mcp-pilot
UMask=0077
Environment=HOME=/mnt/HC_Volume_107316890/sport-mcp-pilot/home
Environment=XDG_CONFIG_HOME=/mnt/HC_Volume_107316890/sport-mcp-pilot/home/config
Environment=XDG_CACHE_HOME=/mnt/HC_Volume_107316890/sport-mcp-pilot/home/cache
Environment=XDG_STATE_HOME=/mnt/HC_Volume_107316890/sport-mcp-pilot/home/state
Environment=PATH=/usr/bin:/bin
LoadCredentialEncrypted=runtime-api-key:/mnt/HC_Volume_107316890/sport-mcp-pilot/secrets/runtime-api-key.cred
ExecStart=/bin/bash /mnt/HC_Volume_107316890/sport-mcp-pilot/bin/launch-service
Restart=always
RestartSec=10s
TimeoutStopSec=30s
KillMode=control-group
CPUQuota=75%
MemoryHigh=256M
MemoryMax=512M
MemorySwapMax=128M
TasksMax=64
LimitCORE=0
NoNewPrivileges=yes
CapabilityBoundingSet=
AmbientCapabilities=
ProtectSystem=full
ProtectHome=yes
PrivateTmp=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
LockPersonality=yes
ProtectProc=invisible
ReadOnlyPaths=/mnt/HC_Volume_107316890/sport-mcp-pilot
ReadWritePaths=/mnt/HC_Volume_107316890/sport-mcp-pilot/home
InaccessiblePaths=-/opt/github-runners -/data/coolify -/var/lib/docker -/run/docker.sock
StandardOutput=journal
StandardError=journal
LogRateLimitIntervalSec=30s
LogRateLimitBurst=100

[Install]
WantedBy=multi-user.target
SERVICE
chmod 0644 "$DEST"
bash -n "$BASE/bin/launch-service"
systemd-analyze verify "$DEST"
systemctl daemon-reload
systemctl enable --now "$UNIT"
ready(){
 local url
 for ((i=0;i<30;i++)); do
  if systemctl is-active --quiet "$UNIT" && [[ -s "$BASE/home/state/tunnel-health.url" ]]; then
   url="$(cat -- "$BASE/home/state/tunnel-health.url")"
   if [[ "$url" =~ ^http://127\.0\.0\.1:[0-9]+/?$ ]] &&
      curl --noproxy '*' -fsS --max-time 2 "${url%/}/healthz" >/dev/null &&
      curl --noproxy '*' -fsS --max-time 2 "${url%/}/readyz" >/dev/null; then return 0; fi
  fi
  sleep 2
 done
 return 1
}
if ! ready; then systemctl disable --now "$UNIT"; hold "readiness; foreground rollback remains available"; fi
[[ "$(systemctl show -p User --value "$UNIT")" == "$ACCOUNT" && "$(pgrep -u "$ACCOUNT" -xc tunnel-client)" == 1 ]] || hold "runtime identity"
systemctl is-enabled --quiet "$UNIT"
echo 'SPORT_MCP_PERSISTENT_HEALTH=PASS'
OLD="$(systemctl show -p MainPID --value "$UNIT")"
systemctl restart "$UNIT"
if ! ready; then systemctl disable --now "$UNIT"; hold "restart readiness; foreground rollback remains available"; fi
NEW="$(systemctl show -p MainPID --value "$UNIT")"
[[ "$NEW" != 0 && "$NEW" != "$OLD" && "$(pgrep -u "$ACCOUNT" -xc tunnel-client)" == 1 ]] || hold "restart PID"
echo 'SPORT_MCP_PERSISTENT_RESTART=PASS'
systemctl show "$UNIT" -p MainPID -p ActiveState -p SubState -p UnitFileState -p MemoryCurrent -p MemoryMax -p TasksCurrent -p TasksMax
echo 'SPORT_MCP_PERSISTENT=PASS_SYNTHETIC_ONLY'
