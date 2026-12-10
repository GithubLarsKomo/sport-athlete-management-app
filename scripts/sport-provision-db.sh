#!/usr/bin/env bash
# Exact-host read-only preflight by default. Explicit fresh authorization required.
set +x
set -Eeuo pipefail
trap 'echo SPORT_DB_PROVISION=HOLD >&2' ERR
cd "$(dirname "$0")/.."
mode=check
if [[ $# == 2 && "$1" == --apply-fresh && "$2" == --legacy-disposition-reviewed ]]; then
  mode=apply
elif [[ $# == 2 && "$1" == --retire-legacy-role && "$2" == --legacy-disposition-reviewed ]]; then
  mode=retire
elif [[ $# != 0 ]]; then
  echo 'USAGE: sport-provision-db.sh [--apply-fresh|--retire-legacy-role --legacy-disposition-reviewed]' >&2; exit 2
fi
[[ "$EUID" == 0 ]]
docker=(docker -H unix:///var/run/docker.sock)
pg="${APP_PG_CONTAINER:-n5fixrv7eaigylckgrf8dyti}"
[[ "$pg" =~ ^[A-Za-z0-9_.-]+$ ]]
discovery="$(bash scripts/garmin-host-discovery.sh)"
printf '%s\n' "$discovery"
grep -qx 'GARMIN_G2A3_DISCOVERY=PASS' <<<"$discovery"
grep -qx 'POSTGRES_OFFSITE_TIMER=ACTIVE' <<<"$discovery"
ports="$("${docker[@]}" inspect --format '{{json .NetworkSettings.Ports}}' "$pg")"
networks="$("${docker[@]}" inspect --format '{{json .NetworkSettings.Networks}}' "$pg")"
python3 - "$ports" "$networks" <<'PY'
import json,sys
ports,networks=map(json.loads,sys.argv[1:])
assert 'coolify' in networks and networks['coolify']['IPAddress'], 'PRIVATE_NETWORK_NOT_CONFIRMED'
assert all(m.get('HostIp') in ('127.0.0.1','::1') for bindings in ports.values() for m in (bindings or [])), 'NON_LOOPBACK_PORT_BINDING'
print('SPORT_DB_NETWORK=PASS')
PY
psql_ro() {
  "${docker[@]}" exec -i "$pg" sh -ec 'PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=10000" exec psql -X -w -qAt -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d postgres' < deploy/postgres/00-fresh-preflight.psql
}
collision_review() {
  "${docker[@]}" exec -i "$pg" sh -ec 'PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=10000" exec psql -X -w -qAt -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d postgres' < deploy/postgres/00-collision-review.psql
}
backup_lock() {
  exec 9>/run/lock/hetzner-postgres-offsite.lock
  flock -n 9
  if systemctl is-active --quiet hetzner-postgres-offsite.service; then echo SPORT_DB_PROVISION=BACKUP_BUSY; exit 2; fi
}
if [[ "$mode" == retire ]]; then
  grep -qx 'GARMIN_G2A3_TARGET=LEGACY_ROLE_ONLY' <<<"$discovery"
  collision_review
  backup_lock
  "${docker[@]}" exec -i "$pg" sh -ec 'exec psql -X -w -qAt -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d postgres' < deploy/postgres/00-retire-legacy-role.psql
  # Recheck committed role state, including new sessions/dependencies.
  psql_ro
  echo SPORT_DB_PROVISION=NOT_RUN
  exit 0
fi
if grep -qx 'GARMIN_G2A3_TARGET=LEGACY_ROLE_ONLY' <<<"$discovery"; then
  collision_review
elif ! grep -qx 'GARMIN_G2A3_TARGET=NOT_PROVISIONED' <<<"$discovery"; then
  collision_review
  echo SPORT_DB_PROVISION=HOLD
  exit 2
fi
psql_ro
if [[ "$mode" == check ]]; then echo SPORT_DB_PROVISION_PREFLIGHT=PASS; exit 0; fi
backup_lock
psql_ro
"${docker[@]}" exec -i "$pg" sh -ec 'exec psql -X -w -qAt -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d postgres' < deploy/postgres/01-provision-fresh.psql
echo SPORT_DB_PROVISION=PASS
