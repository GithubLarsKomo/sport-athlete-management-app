#!/usr/bin/env bash
# The existing tunnel profile is switched to this launcher only at MCP.5.
set -euo pipefail
set +x
HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ $# == 3 && "$1" == /* && -x "$1" && "$2" == /* && "$3" == /* ]] || exit 1
exec env -i PATH=/usr/bin:/bin SPORT_MCP_PERSONAL_FACADE=true \
 SPORT_MCP_PERSONAL_SOCKET="$2" SPORT_MCP_PERSONAL_TOKEN_FILE="$3" \
 "$1" "$HERE/personal-stdio.mjs"
