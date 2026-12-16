#!/usr/bin/env bash
# Read-only on Hetzner, no credentials or deployment changes.
set +x
set -Eeuo pipefail
trap 'echo SPORT_COOLIFY_PREFLIGHT=HOLD >&2' ERR
cd "$(dirname "$0")/.."
[[ "$EUID" == 0 && $# == 0 ]]
docker=(docker -H unix:///var/run/docker.sock)
pg="${APP_PG_CONTAINER:-n5fixrv7eaigylckgrf8dyti}"
[[ "$pg" =~ ^[A-Za-z0-9_.-]+$ ]]
discovery="$(bash scripts/garmin-host-discovery.sh)"
printf '%s\n' "$discovery"
for marker in SPORT_CONTAINER_CANDIDATES=0 PG18_PRIMARY=PASS SPORT_ATHLETE_DB=PRESENT SPORT_JOURNAL_LEGACY_DB=ABSENT SPORT_ATHLETE_ROLE=PRESENT SPORT_ATHLETE_MIGRATOR_ROLE=PRESENT SPORT_JOURNAL_APP_ROLE=PRESENT SPORT_JOURNAL_MIGRATOR_ROLE=ABSENT POSTGRES_OFFSITE_TIMER=ACTIVE GARMIN_G2A3_DISCOVERY=PASS; do
  grep -qx "$marker" <<<"$discovery"
done
ports="$("${docker[@]}" inspect --format '{{json .NetworkSettings.Ports}}' "$pg")"
networks="$("${docker[@]}" inspect --format '{{json .NetworkSettings.Networks}}' "$pg")"
python3 - "$ports" "$networks" <<'PY'
import json,sys
ports,networks=map(json.loads,sys.argv[1:])
assert 'coolify' in networks and networks['coolify']['IPAddress']
assert all(m.get('HostIp') in ('127.0.0.1','::1') for bindings in ports.values() for m in (bindings or []))
print('SPORT_DB_NETWORK=PASS')
PY
dbcheck="$("${docker[@]}" exec -i "$pg" sh -ec 'PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=10000" exec psql -X -w -qAt -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d sport_athlete' < deploy/postgres/03-verify-runtime.psql)"
printf '%s\n' "$dbcheck"
for marker in SPORT_DB_RUNTIME_ACL=PASS SPORT_DB_RUNTIME_LOGIN=DISABLED SPORT_DB_MIGRATOR_LOGIN=DISABLED; do grep -qx "$marker" <<<"$dbcheck"; done
expected="$(python3 - <<'PY'
import hashlib,pathlib
files=sorted(pathlib.Path('migrations/postgresql').glob('[0-9]*.sql'))
assert len(files)==12
for p in files: print(p.name+'|'+hashlib.sha256(p.read_bytes().replace(b'\r\n',b'\n')).hexdigest())
PY
)"
actual="$("${docker[@]}" exec -i "$pg" sh -ec 'PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=10000" exec psql -X -w -qAt -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d sport_athlete' <<'SQL'
SELECT migration_name || '|' || sha256 FROM public.schema_migrations ORDER BY migration_name;
SQL
)"
[[ "$expected" == "$actual" ]]
echo SPORT_DB_MIGRATION_LEDGER=PASS
empty="$("${docker[@]}" exec -i "$pg" sh -ec 'PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=10000" exec psql -X -w -qAt -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d sport_athlete' <<'SQL'
SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM public.athletes) AND NOT EXISTS(SELECT 1 FROM public.app_principals) AND NOT EXISTS(SELECT 1 FROM public.garmin_personal_bindings) AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sport_journal_app' AND NOT rolcanlogin) THEN 'SPORT_DB_PREVIEW_EMPTY=PASS' ELSE 'SPORT_DB_PREVIEW_EMPTY=HOLD' END;
SQL
)"
printf '%s\n' "$empty"
grep -qx 'SPORT_DB_PREVIEW_EMPTY=PASS' <<<"$empty"
# Inspect only names/images/network aliases, never labels, environment or secrets.
inventory="$("${docker[@]}" ps --format '{{.Names}}|{{.Image}}')"
# Known observed release blockers, not an exhaustive vulnerability scanner.
# New tags NEVER imply ingress acceptance; infrastructure owner reviews evidence.
security_review=PENDING
while IFS='|' read -r name image; do
  [[ "$name" =~ ^[A-Za-z0-9_.-]+$ ]] || continue
  case "${name,,}|${image,,}" in
    *traefik*|*authentik*|*coolify-proxy*)
      if [[ "$image" =~ (^|/)traefik:v?3\.([0-6])($|[.@]) ]]; then
        echo SPORT_INGRESS_VERSION_BLOCKER=TRAEFIK_EOL
        security_review=HOLD
      fi
      if [[ "$image" =~ ^ghcr\.io/goauthentik/(server|proxy|ldap|radius|rac):2026\.8\.[0-6]($|@) ]]; then
        echo SPORT_INGRESS_VERSION_BLOCKER=AUTHENTIK_GHSA_HP5V_FGCF_JHRH
        security_review=HOLD
      fi
      printf 'SPORT_PROXY_CANDIDATE=%s image=%s networks=' "$name" "$image"
      "${docker[@]}" inspect --format '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$name"
      ;;
  esac
done <<<"$inventory"
echo SPORT_COOLIFY_PREFLIGHT=PASS
echo "SPORT_INGRESS_REVIEW=$security_review"
