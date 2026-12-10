#!/usr/bin/env bash
# Explicitly isolated acceptance: never connects to an existing application database.
set +x
set -Eeuo pipefail
umask 077
cd "$(dirname "$0")/.."
suffix="$(date +%s)-$$"
net="sam-garmin-g1b-$suffix"
pg="sam-garmin-g1b-pg-$suffix"
image="sam-garmin-g1b-local:$suffix"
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
docker network create "$net" >/dev/null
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
run -v "$PWD/tests:/app/tests:ro" "$image" node --test tests/garmin-import.integration.mjs
echo GARMIN_G1B_SYNTHETIC=PASS
run "$image" node --input-type=module -e '
import {loadConfig} from "./src/config.mjs";
import {createDatabase} from "./src/persistence/db.mjs";
const db=createDatabase(loadConfig());
try { await db.query("INSERT INTO athletes(id,auth_subject,display_name) VALUES (?,?,?)",["garmin-live-pilot","garmin-live-pilot","Isolated acceptance only"]); }
finally { await db.close(); }'
printf '%s\n' 'The following live test temporarily imports one activity into this disposable test DB only.'
printf '%s\n' 'Use an activity visible in your own Garmin Connect account, among the most recent 20.'
read -rp 'Garmin Connect activity ID (digits from the activity URL): ' REFERENCE </dev/tty
[[ "$REFERENCE" =~ ^[1-9][0-9]{0,19}$ ]]
read -rsp 'Garmin Personal API key: ' KEY </dev/tty
printf '\n' >/dev/tty
[[ -n "$KEY" ]]
count_check() {
  run "$image" node --input-type=module -e '
import {loadConfig} from "./src/config.mjs";
import {createDatabase} from "./src/persistence/db.mjs";
const db=createDatabase(loadConfig());
const expected=Number(process.argv[1]);
try {
  for(const name of ["activities","activity_sources","activity_import_cursors"]){
    const rows=await db.query("SELECT COUNT(*)::int AS n FROM "+name+" WHERE athlete_id=?",["garmin-live-pilot"]);
    if(Number(rows[0].n)!==expected)process.exitCode=1;
  }
  const audit=await db.query("SELECT COUNT(*)::int AS n FROM audit_log WHERE athlete_id=?",["garmin-live-pilot"]);
  if(Number(audit[0].n)!==expected)process.exitCode=1;
  const completed=await db.query("SELECT COUNT(*)::int AS n FROM completed_sessions WHERE athlete_id=?",["garmin-live-pilot"]);
  if(Number(completed[0].n)!==0)process.exitCode=1;
} finally { await db.close(); }' "$1"
}
run_pilot() {
  printf '%s' "$KEY" | run -i -e GARMIN_MANUAL_IMPORT_ENABLED=true "$image" \
    node scripts/garmin-import.mjs --athlete=garmin-live-pilot --activity="$REFERENCE" "$@"
}
out="$(run_pilot)" || { printf '%s\n' "$out"; exit 1; }
printf '%s\n' "$out"
grep -Fq '{"status":"PASS","mode":"preview","disposition":"created","committed":false}' <<<"$out"
count_check 0
echo GARMIN_G1B_ROLLBACK=PASS
out="$(run_pilot --apply --confirm=garmin-live-pilot)" || { printf '%s\n' "$out"; exit 1; }
printf '%s\n' "$out"
grep -Fq '{"status":"PASS","mode":"apply","disposition":"created","committed":true}' <<<"$out"
count_check 1
echo GARMIN_G1B_INSERT=PASS
out="$(run_pilot --apply --confirm=garmin-live-pilot)" || { printf '%s\n' "$out"; exit 1; }
unset KEY REFERENCE
printf '%s\n' "$out"
grep -Fq '{"status":"PASS","mode":"apply","disposition":"exact_duplicate","committed":true}' <<<"$out"
count_check 1
echo GARMIN_G1B_IDEMPOTENCE=PASS
# Confirm cleanup before reporting acceptance; trap still handles errors.
docker rm -fv "$pg" >/dev/null
container_created=0
docker network rm "$net" >/dev/null
network_created=0
echo GARMIN_G1B_ISOLATED=PASS
