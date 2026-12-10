#!/usr/bin/env bash
# Explicitly isolated acceptance: never connects to an existing application database.
set +x
set -Eeuo pipefail
umask 077
cd "$(dirname "$0")/.."
suffix="$(date +%s)-$$"
net="sam-garmin-g2a2-$suffix"
pg="sam-garmin-g2a2-pg-$suffix"
image="sam-garmin-g2a2-local:$suffix"
network_created=0
container_created=0
image_created=0
cleanup() {
  unset KEY REFERENCE
  if [[ "$container_created" == 1 ]]; then docker rm -fv "$pg" >/dev/null 2>&1 || printf 'CLEANUP_REQUIRED: %s\n' "$pg" >&2; fi
  if [[ "$network_created" == 1 ]]; then docker network rm "$net" >/dev/null 2>&1 || printf 'CLEANUP_REQUIRED: %s\n' "$net" >&2; fi
  if [[ "$image_created" == 1 ]]; then docker image rm "$image" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
pass="$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
[[ "$pass" =~ ^[0-9a-f]{48}$ ]]
dburl="postgresql://garmin_pilot:$pass@db:5432/garmin_pilot"
docker build -t "$image" .
image_created=1
docker network create --internal "$net" >/dev/null
network_created=1
docker run -d --name "$pg" --network "$net" --network-alias db --log-driver none \
  -e POSTGRES_DB=garmin_pilot -e POSTGRES_USER=garmin_pilot -e POSTGRES_PASSWORD="$pass" \
  postgres:18.6-alpine >/dev/null
container_created=1
ready=0
for i in $(seq 1 60); do
  if docker exec "$pg" pg_isready -h 127.0.0.1 -U garmin_pilot -d garmin_pilot >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
[[ "$ready" == 1 ]]
run() {
  docker run --rm --network "$net" --log-driver none --read-only --cap-drop=ALL --security-opt=no-new-privileges \
    -e NODE_ENV=development -e AUTH_MODE=dev -e DATABASE_URL="$dburl" -e DB_POOL_MAX=2 "$@"
}
run "$image" node scripts/migrate.mjs
run -v "$PWD/tests:/app/tests:ro" "$image" node --test tests/garmin-job-cli.test.mjs tests/garmin-recent-sync.test.mjs
run -v "$PWD/tests:/app/tests:ro" "$image" node --test tests/garmin-job-interlock.integration.mjs tests/garmin-recent-sync.integration.mjs
docker rm -fv "$pg" >/dev/null
container_created=0
docker network rm "$net" >/dev/null
network_created=0
echo GARMIN_G2A2_ISOLATED=PASS
