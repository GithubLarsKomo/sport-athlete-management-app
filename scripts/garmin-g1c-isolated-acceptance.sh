#!/usr/bin/env bash
# Explicitly isolated acceptance: never connects to an existing application database.
set +x
set -Eeuo pipefail
umask 077
cd "$(dirname "$0")/.."
suffix="$(date +%s)-$$"
net="sam-garmin-g1c-$suffix"
pg="sam-garmin-g1c-pg-$suffix"
image="sam-garmin-g1c-local:$suffix"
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
run -v "$PWD/tests:/app/tests:ro" "$image" node --test tests/garmin-import.integration.mjs tests/garmin-window-sync.integration.mjs
run -v "$PWD/tests:/app/tests:ro" "$image" node --test tests/garmin-window-client.test.mjs
echo GARMIN_G1C_SYNTHETIC=PASS
run "$image" node --input-type=module -e '
import {loadConfig} from "./src/config.mjs";
import {createDatabase} from "./src/persistence/db.mjs";
const db=createDatabase(loadConfig());
try { await db.query("INSERT INTO athletes(id,auth_subject,display_name) VALUES (?,?,?)",["garmin-live-pilot","garmin-live-pilot","Isolated acceptance only"]); }
finally { await db.close(); }'
printf '%s\n' 'Live test: one closed window, only inside this disposable test DB.'
printf '%s\n' 'Choose 1–7 days ending at least two days ago (UTC), with at least one Garmin FIT activity.'
printf '%s\n' 'For account verification, select a date with Garmin daily summary data.'
read -rp 'Window from (YYYY-MM-DD): ' FROM </dev/tty
read -rp 'Window to (YYYY-MM-DD): ' TO </dev/tty
read -rp 'Profile date (YYYY-MM-DD, e.g. window end): ' PROFILE </dev/tty
read -rp 'Garmin Connect activity ID from your account (one of latest 20): ' REFERENCE </dev/tty
[[ "$FROM" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ && "$TO" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ && "$PROFILE" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ && "$REFERENCE" =~ ^[1-9][0-9]{0,19}$ ]]
read -rsp 'Garmin Personal API key: ' KEY </dev/tty
printf '\n' >/dev/tty
[[ -n "$KEY" ]]
run_live() {
  printf '%s' "$KEY" | run -i -e GARMIN_MANUAL_IMPORT_ENABLED=true "$image" \
    node scripts/garmin-window-sync.mjs --athlete=garmin-live-pilot --profile-date="$PROFILE" "$@"
}
out="$(run_live --bind --reference="$REFERENCE" --confirm=garmin-live-pilot)" || { printf '%s\n' "$out"; exit 1; }
printf '%s\n' "$out"
grep -Fq '{"status":"PASS","mode":"bind","disposition":"bound"}' <<<"$out"
echo GARMIN_G1C_BINDING=PASS
count_check() {
  run "$image" node --input-type=module -e '
import {loadConfig} from "./src/config.mjs";
import {createDatabase} from "./src/persistence/db.mjs";
const db=createDatabase(loadConfig());
const expected=Number(process.argv[1]), from=process.argv[2], to=process.argv[3];
try {
  const count=async(table)=>Number((await db.query("SELECT COUNT(*)::int AS n FROM "+table+" WHERE athlete_id=?",["garmin-live-pilot"]))[0].n);
  if(await count("garmin_personal_bindings")!==1||await count("completed_sessions")!==0||
     await count("activity_sources")!==expected||await count("audit_log")!==expected+1)throw Error("COUNT");
  const activities=await count("activities");
  if((expected===0&&activities!==0)||(expected>0&&(activities<1||activities>expected)))throw Error("ACTIVITIES");
  const cursors=await db.query("SELECT cursor_value FROM activity_import_cursors WHERE athlete_id=? AND provider=? AND cursor_key=?",["garmin-live-pilot","garmin","history_window_v1"]);
  if(cursors.length!==(expected===0?0:1))throw Error("CURSOR");
  if(expected>0){const v=JSON.parse(cursors[0].cursor_value);if(v.first!==from||v.through!==to)throw Error("CURSOR_BOUNDS");}
  console.log("DB_COUNTS=PASS");
} catch {process.exitCode=1;} finally {await db.close();}' "$1" "$FROM" "$TO"
}
out="$(run_live --from="$FROM" --to="$TO")" || { printf '%s\n' "$out"; exit 1; }
printf '%s\n' "$out"
grep -Fq '"mode":"preview"' <<<"$out"
grep -Fq '"committed":false' <<<"$out"
listed="$(printf '%s\n' "$out" | sed -n 's/.*"listed":\([0-9][0-9]*\),.*/\1/p')"
[[ "$listed" =~ ^[1-9][0-9]?$ && "$listed" -le 20 ]] || { echo 'GARMIN_G1C_HOLD=NONEMPTY_WINDOW_REQUIRED'; exit 2; }
count_check 0
echo GARMIN_G1C_ROLLBACK=PASS
out="$(run_live --from="$FROM" --to="$TO" --apply --confirm=garmin-live-pilot)" || { printf '%s\n' "$out"; exit 1; }
printf '%s\n' "$out"
grep -Fq '"committed":true,"checkpoint_advanced":true' <<<"$out"
grep -Fq "\"listed\":$listed," <<<"$out"
count_check "$listed"
echo GARMIN_G1C_CHECKPOINT=PASS
out="$(run_live --from="$FROM" --to="$TO" --apply --confirm=garmin-live-pilot)" || { printf '%s\n' "$out"; exit 1; }
unset KEY REFERENCE
printf '%s\n' "$out"
grep -Fq "\"listed\":$listed," <<<"$out"
grep -Fq "\"exact_duplicate\":$listed," <<<"$out"
grep -Fq '"committed":true,"checkpoint_advanced":false' <<<"$out"
count_check "$listed"
echo GARMIN_G1C_REPLAY=PASS
docker rm -fv "$pg" >/dev/null
container_created=0
docker network rm "$net" >/dev/null
network_created=0
echo GARMIN_G1C_ISOLATED=PASS
