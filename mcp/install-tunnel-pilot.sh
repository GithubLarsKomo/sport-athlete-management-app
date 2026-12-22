#!/usr/bin/env bash
# First-time isolated synthetic tunnel pilot; does not touch existing services.
set -euo pipefail
set +x
umask 077
BASE=/mnt/HC_Volume_107316890/sport-mcp-pilot
VOLUME=/mnt/HC_Volume_107316890
ACCOUNT=sport-mcp-pilot
TUNNEL_SOURCE=/mnt/HC_Volume_107316890/artcraft-studio/bin/tunnel-client
NODE_VERSION=v22.24.0
REPO=https://github.com/GithubLarsKomo/sport-athlete-management-app.git
REVISION="${1:-}"
hold(){ echo "SPORT_MCP_PILOT=HOLD $*" >&2; exit 1; }
[[ "$(id -u)" == 0 ]] || hold "requires root"
[[ "$REVISION" =~ ^[0-9a-f]{40}$ ]] || hold "exact reviewed commit required"
mountpoint -q "$VOLUME" || hold "volume not mounted"
[[ "$(findmnt -n -o UUID --target "$VOLUME")" == 939e700e-f42f-4cbc-bc22-910628be0c62 ]] || hold "unexpected volume"
[[ ! -e "$BASE" && ! -L "$BASE" ]] || hold "pilot path exists; inspect it rather than overwrite"
! getent passwd "$ACCOUNT" >/dev/null || hold "pilot account exists; inspect it rather than overwrite"
[[ -f "$TUNNEL_SOURCE" && ! -L "$TUNNEL_SOURCE" && -x "$TUNNEL_SOURCE" ]] || hold "verified ArtCraft tunnel binary unavailable"
[[ "$(stat -c '%u' "$TUNNEL_SOURCE")" == 0 ]] || hold "unexpected tunnel binary owner"
for cmd in git curl tar sha256sum runuser useradd install findmnt; do command -v "$cmd" >/dev/null || hold "missing $cmd"; done
case "$(uname -m)" in x86_64) arch=x64;; aarch64) arch=arm64;; *) hold "unsupported architecture";; esac
install -d -m 0755 "$BASE"
useradd --system --user-group --home-dir "$BASE/home" --no-create-home --shell /usr/sbin/nologin "$ACCOUNT"
install -d -m 0700 -o "$ACCOUNT" -g "$ACCOUNT" "$BASE/home" "$BASE/home/config" "$BASE/home/cache" "$BASE/home/state"
install -d -m 0755 "$BASE/bin" "$BASE/runtime"
install -m 0755 "$TUNNEL_SOURCE" "$BASE/bin/tunnel-client"
cmp -s "$TUNNEL_SOURCE" "$BASE/bin/tunnel-client" || hold "tunnel binary copy mismatch"
# Public source; do not copy any existing application checkout, .env, or credentials.
# Runtime/source are public files and must remain readable after root ownership is restored.
umask 022
git init -q "$BASE/checkout"
git -C "$BASE/checkout" remote add origin "$REPO"
git -C "$BASE/checkout" fetch --no-tags --depth=1 origin "$REVISION"
git -C "$BASE/checkout" checkout -q --detach FETCH_HEAD
[[ "$(git -C "$BASE/checkout" rev-parse HEAD)" == "$REVISION" ]] || hold "source mismatch"
echo "SPORT_MCP_PILOT_SOURCE=$REVISION"
# Install isolated Node runtime from the official release; verify published checksum.
# Download/extract as the unprivileged account, not as root.
chown "$ACCOUNT:$ACCOUNT" "$BASE/runtime"
as_pilot(){ runuser -u "$ACCOUNT" -- env -i HOME="$BASE/home" XDG_CONFIG_HOME="$BASE/home/config" XDG_CACHE_HOME="$BASE/home/cache" XDG_STATE_HOME="$BASE/home/state" PATH="$BASE/runtime/node/bin:/usr/bin:/bin" "$@"; }
as_pilot bash -s -- "$BASE/runtime" "$NODE_VERSION" "$arch" <<'NODE_SETUP'
set -euo pipefail
umask 022
cd "$1"
version="$2"
file="node-$version-linux-$3.tar.xz"
url="https://nodejs.org/dist/$version"
curl --fail --silent --show-error --location --proto '=https' -o "$file" "$url/$file"
curl --fail --silent --show-error --location --proto '=https' -o SHASUMS256.txt "$url/SHASUMS256.txt"
awk -v file="$file" '$2==file {print}' SHASUMS256.txt > expected.sha256
[[ "$(wc -l < expected.sha256)" == 1 ]]
sha256sum -c expected.sha256
mkdir node
tar -xJf "$file" --strip-components=1 -C node
rm -- "$file"
[[ "$(node/bin/node --version)" == "$version" ]]
NODE_SETUP
chown -R root:root "$BASE/runtime"
chown -R "$ACCOUNT:$ACCOUNT" "$BASE/checkout"
as_pilot bash -s -- "$BASE/checkout" <<'INSTALL_TEST'
set -euo pipefail
umask 022
cd "$1"
npm ci --ignore-scripts --no-audit --no-fund
cd mcp
npm ci --ignore-scripts --no-audit --no-fund
npm test
INSTALL_TEST
chown -R root:root "$BASE/checkout"
# The pilot source, binary and Node runtime are no longer writable by the runtime user.
chmod 0755 "$BASE" "$BASE/checkout" "$BASE/runtime"
as_pilot test -r "$BASE/checkout/mcp/stdio-pilot.mjs"
as_pilot "$BASE/runtime/node/bin/node" --version
as_pilot bash -s -- "$BASE/checkout/mcp" <<'FINAL_READBACK'
set -euo pipefail
cd "$1"
node --test test/stdio-pilot.test.mjs
FINAL_READBACK
if as_pilot test -w "$BASE/checkout/mcp/stdio-pilot.mjs"; then hold "source writable"; fi
cat > "$BASE/bin/start-pilot" <<'START'
#!/usr/bin/env bash
set -euo pipefail
set +x
umask 077
BASE=/mnt/HC_Volume_107316890/sport-mcp-pilot
[[ "$(id -un)" == sport-mcp-pilot ]] || { echo "Run as sport-mcp-pilot"; exit 1; }
mountpoint -q /mnt/HC_Volume_107316890 || exit 1
export HOME="$BASE/home" XDG_CONFIG_HOME="$BASE/home/config" XDG_CACHE_HOME="$BASE/home/cache" XDG_STATE_HOME="$BASE/home/state"
export PATH="$BASE/runtime/node/bin:/usr/bin:/bin"
read -r -p 'Dedicated Sport tunnel ID: ' TUNNEL_ID
[[ "$TUNNEL_ID" =~ ^tunnel_[A-Za-z0-9_-]+$ ]] || { echo "Invalid tunnel ID"; exit 1; }
read -r -s -p 'Dedicated runtime API key (hidden): ' CONTROL_PLANE_API_KEY; printf '\n'
[[ -n "$CONTROL_PLANE_API_KEY" ]] || exit 1
export CONTROL_PLANE_API_KEY
profile=sport-journal-synthetic
# Reuse only this pilot's dedicated profile after the first successful initialization.
if [[ ! -f "$HOME/.sport-pilot-initialized" ]]; then
 "$BASE/bin/tunnel-client" init --sample sample_mcp_stdio_local --profile "$profile" --tunnel-id "$TUNNEL_ID" --mcp-command "bash $BASE/checkout/mcp/launch-stdio-pilot.sh $BASE/runtime/node/bin/node"
 printf '%s\n' "$TUNNEL_ID" > "$HOME/.sport-pilot-initialized"
fi
[[ "$(cat "$HOME/.sport-pilot-initialized")" == "$TUNNEL_ID" ]] || { echo 'Pilot profile belongs to a different tunnel'; exit 1; }
"$BASE/bin/tunnel-client" doctor --profile "$profile" --health.listen-addr 127.0.0.1:0 --explain
echo 'SPORT_MCP_PILOT_DOCTOR=PASS'
exec "$BASE/bin/tunnel-client" run --profile "$profile" --health.listen-addr 127.0.0.1:0 --health.url-file "$HOME/state/tunnel-health.url"
START
chmod 0755 "$BASE/bin/start-pilot"
echo 'SPORT_MCP_PILOT_INSTALL=PASS_SYNTHETIC_ONLY'
echo 'Run: runuser -u sport-mcp-pilot -- env -i PATH=/usr/bin:/bin TERM=xterm /mnt/HC_Volume_107316890/sport-mcp-pilot/bin/start-pilot'
