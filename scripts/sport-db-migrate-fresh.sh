#!/usr/bin/env bash
# First migration of the exact fresh Sport target. No credentials; no login enabled.
set +x
set -Eeuo pipefail
trap 'echo SPORT_DB_MIGRATION=HOLD >&2' ERR
cd "$(dirname "$0")/.."
[[ "$EUID" == 0 && $# == 1 && "$1" == --apply-fresh-schema ]]
[[ -z "$(git status --porcelain --untracked-files=all)" ]]
rev="$(git rev-parse HEAD)"
docker=(docker -H unix:///var/run/docker.sock)
pg="${APP_PG_CONTAINER:-n5fixrv7eaigylckgrf8dyti}"
[[ "$pg" =~ ^[A-Za-z0-9_.-]+$ ]]
discovery="$(bash scripts/garmin-host-discovery.sh)"
printf '%s\n' "$discovery"
for marker in SPORT_CONTAINER_CANDIDATES=0 PG18_PRIMARY=PASS SPORT_ATHLETE_DB=PRESENT SPORT_JOURNAL_LEGACY_DB=ABSENT SPORT_ATHLETE_ROLE=PRESENT SPORT_ATHLETE_MIGRATOR_ROLE=PRESENT SPORT_JOURNAL_APP_ROLE=PRESENT SPORT_JOURNAL_MIGRATOR_ROLE=ABSENT POSTGRES_OFFSITE_TIMER=ACTIVE GARMIN_G2A3_DISCOVERY=PASS; do
  grep -qx "$marker" <<<"$discovery"
done
umask 077
work="$(mktemp -d /root/sport-schema.XXXXXX)"
tag="sport-schema-local:${rev:0:12}-$$"
cleanup() {
  rm -f "$work/rendered.psql" "$work/apply.psql"
  rmdir "$work" || true
  "${docker[@]}" image rm "$tag" >/dev/null 2>&1 || true
}
trap cleanup EXIT
"${docker[@]}" build --label "org.opencontainers.image.revision=$rev" -t "$tag" .
image="$("${docker[@]}" image inspect --format '{{.Id}}' "$tag")"
"${docker[@]}" run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges --log-driver none "$image" node scripts/render-fresh-migration.mjs > "$work/rendered.psql"
[[ -s "$work/rendered.psql" ]]
cat deploy/postgres/04-fresh-schema-guard.psql "$work/rendered.psql" deploy/postgres/02-runtime-grants.psql deploy/postgres/03-verify-runtime.psql > "$work/apply.psql"
exec 9>/run/lock/hetzner-postgres-offsite.lock
flock -n 9
if systemctl is-active --quiet hetzner-postgres-offsite.service; then echo SPORT_DB_MIGRATION=BACKUP_BUSY; exit 2; fi
# One transaction: ON_ERROR_STOP + -1 + -f -. All roles remain NOLOGIN.
"${docker[@]}" exec -i "$pg" sh -ec 'exec psql -X -w -qAt -v ON_ERROR_STOP=1 -v sam_fresh_atomic=true -1 -f - -U "${POSTGRES_USER:-postgres}" -d sport_athlete' < "$work/apply.psql"
echo SPORT_DB_MIGRATION=PASS
