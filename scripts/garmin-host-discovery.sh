#!/usr/bin/env bash
# Read-only inventory on trusted Hetzner host. No provider, credentials, dumps,
# deployment or writes. Exact database names, not an inference from backup history.
set +x
set -Eeuo pipefail
trap 'echo GARMIN_G2A3_DISCOVERY=HOLD >&2' ERR
[[ $# == 0 ]] || { echo 'USAGE: garmin-host-discovery.sh' >&2; exit 2; }
docker=(docker -H unix:///var/run/docker.sock)
pg="${APP_PG_CONTAINER:-n5fixrv7eaigylckgrf8dyti}"
[[ "$pg" =~ ^[A-Za-z0-9_.-]+$ ]]
[[ "$("${docker[@]}" inspect --format '{{.State.Running}}' "$pg" 2>/dev/null)" == true ]]
# Inspect only names/images/selected owner labels, never full env/inspect JSON.
inventory="$("${docker[@]}" ps -a --format '{{.Names}}|{{.Image}}|{{.Label "coolify.name"}}|{{.Label "coolify.resourceName"}}|{{.Label "com.docker.compose.service"}}')"
candidates="$(printf '%s\n' "$inventory" | awk -F'|' 'tolower($0) ~ /sport[-_ ]?(athlete|journal)|athlete[-_ ]?management/ {if ($1 ~ /^[A-Za-z0-9_.-]+$/) print $1}')"
n="$(printf '%s\n' "$candidates" | awk 'NF{n++} END{print n+0}')"
echo "SPORT_CONTAINER_CANDIDATES=$n"
if [[ "$n" != 0 ]]; then printf '%s\n' "$candidates" | sed 's/^/SPORT_CONTAINER_CANDIDATE=/'; fi
result="$("${docker[@]}" exec -i "$pg" sh -ec 'PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=5000" exec psql -X -w -U "${POSTGRES_USER:-postgres}" -d postgres -At -v ON_ERROR_STOP=1' <<'SQL'
SELECT CASE WHEN current_setting('server_version_num')::int BETWEEN 180000 AND 189999 AND NOT pg_is_in_recovery() THEN 'PG18_PRIMARY=PASS' ELSE 'PG18_PRIMARY=HOLD' END;
SELECT 'SPORT_ATHLETE_DB=' || CASE WHEN EXISTS (SELECT 1 FROM pg_database WHERE datname='sport_athlete') THEN 'PRESENT' ELSE 'ABSENT' END;
SELECT 'SPORT_JOURNAL_LEGACY_DB=' || CASE WHEN EXISTS (SELECT 1 FROM pg_database WHERE datname='sport_journal') THEN 'PRESENT' ELSE 'ABSENT' END;
SELECT 'SPORT_ATHLETE_ROLE=' || CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname='sport_athlete_app') THEN 'PRESENT' ELSE 'ABSENT' END;
SELECT marker || '=' || CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN 'PRESENT' ELSE 'ABSENT' END
FROM (VALUES ('SPORT_ATHLETE_MIGRATOR_ROLE','sport_athlete_migrator'),('SPORT_JOURNAL_APP_ROLE','sport_journal_app'),('SPORT_JOURNAL_MIGRATOR_ROLE','sport_journal_migrator')) v(marker,role_name);
SQL
)"
printf '%s\n' "$result"
grep -qx 'PG18_PRIMARY=PASS' <<<"$result"
grep -Eq '^SPORT_ATHLETE_DB=(PRESENT|ABSENT)$' <<<"$result"
grep -Eq '^SPORT_JOURNAL_LEGACY_DB=(PRESENT|ABSENT)$' <<<"$result"
for marker in SPORT_ATHLETE_ROLE SPORT_ATHLETE_MIGRATOR_ROLE SPORT_JOURNAL_APP_ROLE SPORT_JOURNAL_MIGRATOR_ROLE; do
  grep -Eq "^$marker=(PRESENT|ABSENT)$" <<<"$result"
done
if systemctl is-active --quiet hetzner-postgres-offsite.timer; then
  echo POSTGRES_OFFSITE_TIMER=ACTIVE
else
  echo POSTGRES_OFFSITE_TIMER=NOT_CONFIRMED
fi
# Absence is an inventory finding, not proof there is no legacy/external data.
if [[ "$n" == 0 ]] && grep -qx 'SPORT_ATHLETE_DB=ABSENT' <<<"$result" && grep -qx 'SPORT_JOURNAL_LEGACY_DB=ABSENT' <<<"$result" && grep -qx 'SPORT_ATHLETE_ROLE=ABSENT' <<<"$result" && grep -qx 'SPORT_ATHLETE_MIGRATOR_ROLE=ABSENT' <<<"$result" && grep -qx 'SPORT_JOURNAL_APP_ROLE=ABSENT' <<<"$result" && grep -qx 'SPORT_JOURNAL_MIGRATOR_ROLE=ABSENT' <<<"$result"; then
  echo GARMIN_G2A3_TARGET=NOT_PROVISIONED
elif [[ "$n" == 0 ]] && grep -qx 'SPORT_ATHLETE_DB=ABSENT' <<<"$result" && grep -qx 'SPORT_JOURNAL_LEGACY_DB=ABSENT' <<<"$result" && grep -qx 'SPORT_ATHLETE_ROLE=ABSENT' <<<"$result" && grep -qx 'SPORT_ATHLETE_MIGRATOR_ROLE=ABSENT' <<<"$result" && grep -qx 'SPORT_JOURNAL_APP_ROLE=PRESENT' <<<"$result" && grep -qx 'SPORT_JOURNAL_MIGRATOR_ROLE=ABSENT' <<<"$result"; then
  echo GARMIN_G2A3_TARGET=LEGACY_ROLE_ONLY
else
  echo GARMIN_G2A3_TARGET=REVIEW_REQUIRED
fi
echo GARMIN_G2A3_DISCOVERY=PASS
