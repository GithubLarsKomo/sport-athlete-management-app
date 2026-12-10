#!/usr/bin/env bash
# Read-only probe of explicitly selected live application container. No Docker
# inspect output, env dump, Garmin key or production mutation.
set +x
set -Eeuo pipefail
cd "$(dirname "$0")/.."
[[ $# == 1 && "$1" =~ ^[A-Za-z0-9_.-]+$ ]] || { echo 'USAGE: garmin-target-preflight.sh APP_CONTAINER' >&2; exit 2; }
container="$1"
manifest="$(python3 - <<'PY'
import hashlib,json,pathlib
files=sorted(pathlib.Path("migrations/postgresql").glob("[0-9]*.sql"))
print(json.dumps([{"name":p.name,"sha":hashlib.sha256(p.read_bytes().replace(b"\r\n",b"\n")).hexdigest()} for p in files],separators=(",",":")))
PY
)"
docker exec -i -w /app "$container" node --input-type=module - "$manifest" < scripts/garmin-release-preflight.mjs
