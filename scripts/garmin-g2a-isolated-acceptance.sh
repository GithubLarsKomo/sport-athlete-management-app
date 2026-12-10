#!/usr/bin/env bash
# Explicitly isolated acceptance: never connects to an existing application database.
set +x
set -Eeuo pipefail
umask 077
cd "$(dirname "$0")/.."
suffix="$(date +%s)-$$"
net="sam-garmin-g2a-$suffix"
pg="sam-garmin-g2a-pg-$suffix"
image="sam-garmin-g2a-local:$suffix"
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
run -v "$PWD/tests:/app/tests:ro" "$image" node --test tests/garmin-import.integration.mjs tests/garmin-window-sync.integration.mjs tests/garmin-scheduled-sync.integration.mjs
run -v "$PWD/tests:/app/tests:ro" "$image" node --test tests/garmin-window-client.test.mjs tests/garmin-scheduled-sync.test.mjs
echo GARMIN_G2A_SYNTHETIC=PASS
run "$image" node --input-type=module -e '
import {loadConfig} from "./src/config.mjs";
import {createDatabase} from "./src/persistence/db.mjs";
const db=createDatabase(loadConfig());
try { await db.query("INSERT INTO athletes(id,auth_subject,display_name) VALUES (?,?,?)",["garmin-live-pilot","garmin-live-pilot","Isolated acceptance only"]); }
finally { await db.close(); }'
printf '%s\n' 'Live test: scheduled closed-day worker, disposable database only.'
printf '%s\n' 'Choose a recent reference activity ID from your own account, and a daily profile date with data.'
START="$(date -u -d '2 days ago' +%F)"
read -rp 'Profile date (YYYY-MM-DD): ' PROFILE </dev/tty
read -rp 'Garmin Connect activity ID from your account (one of latest 20): ' REFERENCE </dev/tty
[[ "$PROFILE" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ && "$REFERENCE" =~ ^[1-9][0-9]{0,19}$ ]]
read -rsp 'Garmin Personal API key: ' KEY </dev/tty
printf '\n' >/dev/tty
[[ -n "$KEY" ]]
out="$(printf '%s' "$KEY" | run -i -e GARMIN_MANUAL_IMPORT_ENABLED=true "$image" node scripts/garmin-window-sync.mjs --athlete=garmin-live-pilot --profile-date="$PROFILE" --bind --reference="$REFERENCE" --confirm=garmin-live-pilot)" || { printf '%s\n' "$out"; exit 1; }
printf '%s\n' "$out"
grep -Fq '{"status":"PASS","mode":"bind","disposition":"bound"}' <<<"$out"
echo GARMIN_G2A_BINDING=PASS
envs=(-e GARMIN_SYNC_ATHLETE_ID=garmin-live-pilot -e GARMIN_SYNC_START_DATE="$START" -e GARMIN_SYNC_PROFILE_DATE="$PROFILE" -e GARMIN_SYNC_WINDOW_DAYS=1)
out="$(run -e GARMIN_SYNC_ENABLED=false "$image" node scripts/garmin-scheduled-sync.mjs)"
printf '%s\n' "$out"
grep -Fq '"reason":"DISABLED"' <<<"$out"
echo GARMIN_G2A_DISABLED=PASS
out="$(run "${envs[@]}" "$image" node scripts/garmin-scheduled-sync.mjs --plan)"
printf '%s\n' "$out"
grep -Fq '"phase":"catch_up"' <<<"$out"
echo GARMIN_G2A_PLAN=PASS
run_live() {
  printf '%s\n' "$KEY" | run -i "${envs[@]}" -e GARMIN_SYNC_ENABLED=true "$image" sh -c 'IFS= read -r GARMIN_PERSONAL_API_KEY; export GARMIN_PERSONAL_API_KEY; exec node scripts/garmin-scheduled-sync.mjs'
}
out="$(run_live)" || { printf '%s\n' "$out"; exit 1; }
printf '%s\n' "$out"
grep -Fq '"checkpoint_advanced":true' <<<"$out"
grep -Fq '"phase":"catch_up"' <<<"$out"
listed="$(printf '%s\n' "$out" | sed -n 's/.*"listed":\([0-9][0-9]*\),.*/\1/p')"
[[ "$listed" =~ ^[1-9][0-9]?$ && "$listed" -le 20 ]] || { echo 'GARMIN_G2A_HOLD=NONEMPTY_DAY_REQUIRED'; exit 2; }
count_check() {
  run "$image" node --input-type=module -e '
import {loadConfig} from "./src/config.mjs";
import {createDatabase} from "./src/persistence/db.mjs";
const db=createDatabase(loadConfig());
const expected=Number(process.argv[1]),day=process.argv[2],id="garmin-live-pilot";
try{
  const c=async name=>Number((await db.query("SELECT COUNT(*)::int AS n FROM "+name+" WHERE athlete_id=?", [id]))[0].n);
  if(await c("activity_sources")!==expected||await c("garmin_personal_bindings")!==1||await c("completed_sessions")!==0||await c("audit_log")!==expected+1)throw Error("COUNTS");
  const rows=await db.query("SELECT cursor_value FROM activity_import_cursors WHERE athlete_id=? AND provider=? AND cursor_key=?", [id,"garmin","history_window_v1"]);
  if(rows.length!==1)throw Error("CURSOR");
  const v=JSON.parse(rows[0].cursor_value);if(v.first!==day||v.through!==day)throw Error("CURSOR_BOUNDS");
  console.log("DB_COUNTS=PASS");
}catch{process.exitCode=1;}finally{await db.close();}' "$listed" "$START"
}
count_check
echo GARMIN_G2A_CATCHUP=PASS
out="$(run_live)" || { printf '%s\n' "$out"; exit 1; }
unset KEY REFERENCE
printf '%s\n' "$out"
grep -Fq "\"listed\":$listed," <<<"$out"
grep -Fq "\"exact_duplicate\":$listed," <<<"$out"
grep -Fq '"checkpoint_advanced":false' <<<"$out"
grep -Fq '"phase":"reconcile"' <<<"$out"
count_check
echo GARMIN_G2A_REPLAY=PASS
docker rm -fv "$pg" >/dev/null
container_created=0
docker network rm "$net" >/dev/null
network_created=0
echo GARMIN_G2A_ISOLATED=PASS
