#!/usr/bin/env bash
# Explicitly isolated acceptance: never connects to an existing application database.
set +x
set -Eeuo pipefail
umask 077
live=0
if [[ $# == 1 && "$1" == --live ]]; then live=1; elif [[ $# != 0 ]]; then echo "USAGE: $0 [--live]" >&2; exit 2; fi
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
if [[ "$live" == 1 ]]; then docker network create "$net" >/dev/null; else docker network create --internal "$net" >/dev/null; fi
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
echo GARMIN_G2A2_SYNTHETIC=PASS
if [[ "$live" == 1 ]]; then
  # GNU date on the Hetzner Linux host; keep this narrow window closed in UTC.
  TODAY="$(date -u +%F)"
  FIRST="$(date -u -d "$TODAY -4 days" +%F)"
  SEED_TO="$(date -u -d "$TODAY -3 days" +%F)"
  TARGET="$(date -u -d "$TODAY -2 days" +%F)"
  ATHLETE=garmin-live-job
  printf '%s\n' "LIVE: disposable DB only; closed window $FIRST through $TARGET UTC." \
    'Proceed only if provider terms/consent are accepted and at least one FIT activity exists in this window.'
  read -rp 'Type LIVE to confirm: ' CONSENT </dev/tty
  [[ "$CONSENT" == LIVE ]]
  read -rp 'Garmin Connect activity ID from your account (one of latest 20): ' REFERENCE </dev/tty
  [[ "$REFERENCE" =~ ^[1-9][0-9]{0,19}$ ]]
  read -rsp 'Garmin Personal API key: ' KEY </dev/tty
  printf '\n' >/dev/tty
  [[ -n "$KEY" ]]
  run "$image" node --input-type=module -e '
import {loadConfig} from "./src/config.mjs";
import {createDatabase} from "./src/persistence/db.mjs";
const db=createDatabase(loadConfig());
try { await db.query("INSERT INTO athletes(id,auth_subject,display_name) VALUES (?,?,?)",["garmin-live-job","garmin-live-job","Isolated job acceptance"]); }
finally { await db.close(); }'
  manual() {
    printf '%s' "$KEY" | run -i -e GARMIN_MANUAL_IMPORT_ENABLED=true "$image" \
      node scripts/garmin-window-sync.mjs --athlete="$ATHLETE" --profile-date="$TARGET" "$@"
  }
  control() {
    run -e GARMIN_PERSONAL_ATHLETE_ID="$ATHLETE" -e GARMIN_SYNC_CONTROL_ENABLED=true "$image" \
      node scripts/garmin-sync-control.mjs --confirm="$ATHLETE" "$@"
  }
  job() {
    printf '%s' "$KEY" | run -i -e GARMIN_PERSONAL_ATHLETE_ID="$ATHLETE" -e GARMIN_SCHEDULED_SYNC_ENABLED=true "$image" \
      node scripts/garmin-recent-sync.mjs
  }
  dbcheck() {
    run "$image" node --input-type=module -e '
import {loadConfig} from "./src/config.mjs";
import {createDatabase} from "./src/persistence/db.mjs";
const db=createDatabase(loadConfig()), id="garmin-live-job";
try {
  const b=await db.query("SELECT sync_state,sync_claim,sync_hold_reason FROM garmin_personal_bindings WHERE athlete_id=?",[id]);
  const c=await db.query("SELECT cursor_value FROM activity_import_cursors WHERE athlete_id=? AND provider=? AND cursor_key=?",[id,"garmin","history_window_v1"]);
  const v=JSON.parse(c[0].cursor_value);
  if(b.length!==1||b[0].sync_state!==process.argv[1]||b[0].sync_claim!==null||b[0].sync_hold_reason!==null||v.first!==process.argv[2]||v.through!==process.argv[3])throw Error("STATE");
  const count=async table=>Number((await db.query("SELECT COUNT(*)::int AS n FROM "+table+" WHERE athlete_id=?",[id]))[0].n);
  const a=await count("activities"),s=await count("activity_sources");
  if(await count("completed_sessions")!==0||a>s)throw Error("COUNTS");
  console.log(JSON.stringify({activities:a,sources:s}));
} catch {process.exitCode=1;} finally {await db.close();}' "$@"
  }
  out="$(manual --bind --reference="$REFERENCE" --confirm="$ATHLETE")" || { printf '%s\n' "$out"; exit 1; }
  printf '%s\n' "$out"; grep -Fq '"disposition":"bound"' <<<"$out"
  out="$(manual --from="$FIRST" --to="$SEED_TO" --apply --confirm="$ATHLETE")" || { printf '%s\n' "$out"; exit 1; }
  printf '%s\n' "$out"; grep -Fq '"checkpoint_advanced":true' <<<"$out"
  dbcheck disabled "$FIRST" "$SEED_TO"
  control --action=arm --expect=disabled --checkpoint="$FIRST:$SEED_TO"
  # A manual preview must now fail before reading stdin or using the provider.
  if out="$(manual --from="$FIRST" --to="$SEED_TO")"; then echo 'GARMIN_G2A2_HOLD=MANUAL_BYPASS'; exit 1; fi
  printf '%s\n' "$out"; grep -Fq '"reason":"SYNC_MANUAL_BLOCKED"' <<<"$out"
  echo GARMIN_G2A2_MANUAL_GUARD=PASS
  out="$(job)" || { printf '%s\n' "$out"; exit 1; }
  printf '%s\n' "$out"; grep -Fq '"committed":true,"checkpoint_advanced":true' <<<"$out"
  listed="$(printf '%s\n' "$out" | sed -n 's/.*"listed":\([0-9][0-9]*\),.*/\1/p')"
  [[ "$listed" =~ ^[1-9][0-9]?$ && "$listed" -le 20 ]] || { echo GARMIN_G2A2_HOLD=NONEMPTY_WINDOW_REQUIRED; exit 2; }
  before="$(dbcheck ready "$FIRST" "$TARGET")"; printf '%s\n' "$before"
  # Second window overlaps the final two days; it may list fewer entries than the first.
  out="$(job)" || { printf '%s\n' "$out"; exit 1; }
  unset KEY REFERENCE
  printf '%s\n' "$out"; grep -Fq '"committed":true,"checkpoint_advanced":false' <<<"$out"
  listed="$(printf '%s\n' "$out" | sed -n 's/.*"listed":\([0-9][0-9]*\),.*/\1/p')"
  [[ "$listed" =~ ^[0-9]+$ ]]
  grep -Fq "\"listed\":$listed,\"created\":0,\"linked_existing\":0,\"exact_duplicate\":$listed,\"auto_merged\":0,\"review\":0" <<<"$out"
  [[ "$(dbcheck ready "$FIRST" "$TARGET")" == "$before" ]]
  echo GARMIN_G2A2_REPLAY=PASS
  control --action=disarm --expect=ready --checkpoint="$FIRST:$TARGET"
  dbcheck disabled "$FIRST" "$TARGET"
  echo GARMIN_G2A2_DISARM=PASS
fi

docker rm -fv "$pg" >/dev/null
container_created=0
docker network rm "$net" >/dev/null
network_created=0
echo GARMIN_G2A2_ISOLATED=PASS
if [[ "$live" == 1 ]]; then echo GARMIN_G2A2_LIVE=PASS; fi
