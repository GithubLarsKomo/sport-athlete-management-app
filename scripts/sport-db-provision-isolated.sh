#!/usr/bin/env bash
# Synthetic role/DB provisioning test. Never targets an existing DB/network.
set +x
set -Eeuo pipefail
cd "$(dirname "$0")/.."
image="${1:-sport-athlete-management-app:ci}"
suffix="$(date +%s)-$$"
pg="sam-provision-pg-$suffix"; net="sam-provision-net-$suffix"
network_created=0; container_created=0
cleanup() {
  if [[ "$container_created" == 1 ]]; then docker rm -fv "$pg" >/dev/null 2>&1 || true; fi
  if [[ "$network_created" == 1 ]]; then docker network rm "$net" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT
docker network create --internal "$net" >/dev/null; network_created=1
docker run -d --name "$pg" --network "$net" --network-alias db --log-driver none \
  -e POSTGRES_PASSWORD=synthetic-dba-test-only postgres:18.6-alpine >/dev/null
container_created=1
ready=0
for i in $(seq 1 60); do
  if docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres -d postgres >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
[[ "$ready" == 1 ]]
sql() { docker exec -i "$pg" psql -X -qAt -U postgres -v ON_ERROR_STOP=1 "$@"; }
sql -d postgres -c 'CREATE DATABASE sibling_fixture'
if sql -d postgres < deploy/postgres/01-provision-fresh.psql; then exit 1; fi
[[ "$(sql -d postgres -c "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'sport_athlete%'")" == 0 ]]
[[ "$(sql -d postgres -c "SELECT count(*) FROM pg_database WHERE datname='sport_athlete'")" == 0 ]]
sql -d postgres -c 'REVOKE CONNECT ON DATABASE sibling_fixture FROM PUBLIC'
# Simulate leftover legacy role without either Sport database. Review must find
# it, report shared dependencies, and preserve the original fail-closed guard.
sql -d postgres -c 'CREATE ROLE sport_journal_app LOGIN'
sql -d postgres -c 'GRANT CONNECT ON DATABASE sibling_fixture TO sport_journal_app'
review="$(sql -d postgres < deploy/postgres/00-collision-review.psql)"
printf '%s\n' "$review"
grep -Eq '^SPORT_ROLE=sport_journal_app present=yes login=true privileged=false memberships=0 dependencies=[1-9][0-9]* owned=0 sessions=0 sibling_connect=1$' <<<"$review"
grep -Fq 'SPORT_ROLE=sport_journal_migrator present=no' <<<"$review"
grep -qx 'SPORT_DB_COLLISION_REVIEW=PASS' <<<"$review"
if sql -d postgres < deploy/postgres/00-fresh-preflight.psql; then exit 1; fi
if sql -d postgres < deploy/postgres/01-provision-fresh.psql; then exit 1; fi
[[ "$(sql -d postgres -c "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'sport_athlete%'")" == 0 ]]
[[ "$(sql -d postgres -c "SELECT has_database_privilege('sport_journal_app','sibling_fixture','CONNECT')")" == t ]]
# Role with grant cannot be retired; original login state remains unchanged.
if sql -d postgres < deploy/postgres/00-retire-legacy-role.psql; then exit 1; fi
[[ "$(sql -d postgres -c "SELECT rolcanlogin FROM pg_roles WHERE rolname='sport_journal_app'")" == t ]]
# Synthetic fixture only: remove grant and ensure role is kept rather than dropped.
sql -d postgres -c 'REVOKE CONNECT ON DATABASE sibling_fixture FROM sport_journal_app'
if sql -d postgres < deploy/postgres/00-fresh-preflight.psql; then exit 1; fi
sql -d postgres < deploy/postgres/00-retire-legacy-role.psql
[[ "$(sql -d postgres -c "SELECT rolcanlogin FROM pg_roles WHERE rolname='sport_journal_app'")" == f ]]
# A detached disabled role may remain; any later dependency blocks fresh.
sql -d postgres -c 'GRANT CONNECT ON DATABASE sibling_fixture TO sport_journal_app'
if sql -d postgres < deploy/postgres/00-fresh-preflight.psql; then exit 1; fi
if sql -d postgres < deploy/postgres/01-provision-fresh.psql; then exit 1; fi
sql -d postgres -c 'REVOKE CONNECT ON DATABASE sibling_fixture FROM sport_journal_app'
sql -d postgres < deploy/postgres/00-fresh-preflight.psql
sql -d postgres < deploy/postgres/01-provision-fresh.psql
[[ "$(sql -d postgres -c "SELECT rolcanlogin FROM pg_roles WHERE rolname='sport_journal_app'")" == f ]]
if sql -d postgres < deploy/postgres/01-provision-fresh.psql; then exit 1; fi
# Fresh migration via exactly the same offline renderer and atomic SQL.
rendered="$(docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges --log-driver none "$image" node scripts/render-fresh-migration.mjs)"
atomic() { sql -d sport_athlete -v sam_fresh_atomic=true -1 -f -; }
stream() {
  cat deploy/postgres/04-fresh-schema-guard.psql
  printf '%s\n' "$rendered"
  cat deploy/postgres/02-runtime-grants.psql deploy/postgres/03-verify-runtime.psql
}
# Deliberate late failure must roll back DDL, ledger and grants.
if { stream; echo 'SELECT 1/0;'; } | atomic; then exit 1; fi
[[ "$(sql -d sport_athlete -c "SELECT count(*) FROM pg_tables WHERE schemaname='public'")" == 0 ]]
stream | atomic
[[ "$(sql -d postgres -c "SELECT count(*) FROM pg_roles WHERE rolname IN ('sport_athlete_app','sport_athlete_migrator','sport_journal_app') AND NOT rolcanlogin")" == 3 ]]
if stream | atomic; then exit 1; fi
# Test the incremental production renderer against this disposable fixture.
# Remove only the new, empty synthetic tables and ledger entry to emulate 013.
sql -d sport_athlete -c "DROP TABLE public.autonomic_recovery_sessions, public.journal_period_reviews, public.garmin_wellness_observations, public.garmin_wellness_coverage, public.garmin_wellness_sync; DELETE FROM public.schema_migrations WHERE migration_name IN ('014_garmin_wellness.sql','015_journal_period_reviews.sql','016_autonomic_recovery_sessions.sql');"
[[ "$(sql -d sport_athlete -c "SELECT count(*) FROM pg_tables WHERE schemaname='public'")" == 27 ]]
upgrade="$(docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges --log-driver none "$image" node scripts/render-wellness-upgrade.mjs)"
printf '%s\n' "$upgrade" | sql -d sport_athlete | grep -qx 'SPORT_WELLNESS_MIGRATION_014=PASS'
printf '%s\n' "$upgrade" | sql -d sport_athlete | grep -qx 'SPORT_WELLNESS_MIGRATION_014=PASS'
review_upgrade="$(docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges --log-driver none "$image" node scripts/render-review-upgrade.mjs)"
printf '%s\n' "$review_upgrade" | sql -d sport_athlete | grep -qx 'SPORT_JOURNAL_REVIEW_MIGRATION_015=PASS'
printf '%s\n' "$review_upgrade" | sql -d sport_athlete | grep -qx 'SPORT_JOURNAL_REVIEW_MIGRATION_015=PASS'
recovery_upgrade="$(docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges --log-driver none "$image" node scripts/render-recovery-upgrade.mjs)"
printf '%s\n' "$recovery_upgrade" | sql -d sport_athlete | grep -qx 'SPORT_AUTONOMIC_RECOVERY_MIGRATION_016=PASS'
printf '%s\n' "$recovery_upgrade" | sql -d sport_athlete | grep -qx 'SPORT_AUTONOMIC_RECOVERY_MIGRATION_016=PASS'
# Independently verify the existing normal migration runner sees every hash as applied.
sql -d postgres -c "ALTER ROLE sport_athlete_migrator LOGIN PASSWORD 'synthetic-migrator-test-only'"
out="$(docker run --rm --network "$net" --log-driver none \
  -e NODE_ENV=development -e AUTH_MODE=dev -e DATABASE_URL=postgresql://sport_athlete_migrator:synthetic-migrator-test-only@db:5432/sport_athlete \
  "$image" node scripts/migrate.mjs)"
grep -Fq '0 newly applied, 16 known' <<<"$out"
sql -d postgres -c 'ALTER ROLE sport_athlete_migrator NOLOGIN'
sql -d postgres -c "ALTER ROLE sport_athlete_app LOGIN PASSWORD 'synthetic-runtime-test-only'"
sql -d postgres -c 'ALTER ROLE sport_athlete_migrator NOLOGIN'
sql -d sport_athlete < deploy/postgres/03-verify-runtime.psql
docker run --rm --network "$net" --log-driver none \
  -e NODE_ENV=production -e PUBLIC_ORIGIN=https://synthetic.invalid -e AUTH_MODE=proxy \
  -e AUTH_PROXY_SHARED_SECRET=synthetic-only-not-a-real-proxy-secret \
  -e DATABASE_URL=postgresql://sport_athlete_app:synthetic-runtime-test-only@db:5432/sport_athlete \
  "$image" node scripts/readiness.mjs
# Personal preview readiness must use the exact restricted role and empty target.
preview_ready() {
  docker run --rm --network "$net" --log-driver none \
    -e NODE_ENV=production -e PUBLIC_ORIGIN=https://synthetic.invalid -e AUTH_MODE=proxy \
    -e AUTH_PROXY_SHARED_SECRET=synthetic-only-not-a-real-proxy-secret \
    -e SAM_PERSONAL_DEPLOYMENT=true -e SAM_PERSONAL_PREVIEW=true -e AUTH_OWNER_SUBJECT=owner-1 \
    -e DATABASE_URL="$1" "$image" node scripts/readiness.mjs
}
runtime_url='postgresql://sport_athlete_app:synthetic-runtime-test-only@db:5432/sport_athlete'
preview_ready "$runtime_url"
if preview_ready 'postgresql://postgres:synthetic-dba-test-only@db:5432/sport_athlete'; then exit 1; fi
sql -d sport_athlete -c "INSERT INTO public.athletes(id,auth_subject) VALUES ('synthetic-preview-fixture','synthetic-preview-fixture')"
if preview_ready "$runtime_url"; then exit 1; fi
sql -d sport_athlete -c "DELETE FROM public.athletes WHERE id='synthetic-preview-fixture'"
preview_ready "$runtime_url"
echo SPORT_PERSONAL_PREVIEW_READINESS_ISOLATED=PASS
docker run --rm --network "$net" --log-driver none \
  -e NODE_ENV=development -e AUTH_MODE=dev \
  -e DATABASE_URL=postgresql://sport_athlete_app:synthetic-runtime-test-only@db:5432/sport_athlete \
  "$image" node scripts/reconcile-postgresql.mjs >/dev/null
for cmd in 'CREATE TABLE public.forbidden(id int)' 'DELETE FROM public.schema_migrations' ; do
  if docker exec -e PGPASSWORD=synthetic-runtime-test-only "$pg" psql -X -w -U sport_athlete_app -h 127.0.0.1 -d sport_athlete -v ON_ERROR_STOP=1 -c "$cmd"; then exit 1; fi
done
if docker exec -e PGPASSWORD=synthetic-runtime-test-only "$pg" psql -X -w -U sport_athlete_app -h 127.0.0.1 -d sibling_fixture -v ON_ERROR_STOP=1 -c 'SELECT 1'; then exit 1; fi
docker rm -fv "$pg" >/dev/null; container_created=0
docker network rm "$net" >/dev/null; network_created=0
echo SPORT_DB_PROVISION_ISOLATED=PASS
