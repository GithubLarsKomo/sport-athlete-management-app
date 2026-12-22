#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
# Do not inherit the tunnel runtime key or any application credentials.
NODE="$(command -v node)"
exec env -i PATH=/usr/local/bin:/usr/bin:/bin SPORT_MCP_TUNNEL_PILOT=true "$NODE" "$HERE/stdio-pilot.mjs"
