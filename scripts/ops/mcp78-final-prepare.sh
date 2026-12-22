#!/usr/bin/env bash
# MCP.7–8: prepare only. No live migration, deployment, policy change or restart.
set -Eeuo pipefail
set +x
umask 077
[[ $# == 1 && "$1" == --prepare && "$EUID" == 0 ]]
REV=66b67df00fd4a45ce82b83a3e4d8cfe5e8ec40c6
BASE=/mnt/HC_Volume_107316890/sport-mcp-pilot
PG=n5fixrv7eaigylckgrf8dyti
NODE="$BASE/runtime/node/bin/node"
UNIT=sport-journal-mcp.service
W="$(mktemp -d /var/backups/sport-mcp78-final.XXXXXX)"
CID=""
STEP=preflight
cleanup(){
 if [[ -n "$CID" ]]; then docker rm -fv "$CID" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT
trap 'echo "MCP78_PREPARE=HOLD step=$STEP evidence=$W" >&2' ERR
exec 8>/run/lock/sport-mcp78-final.lock
flock -n 8
test -x "$NODE"
mountpoint -q /mnt/HC_Volume_107316890
test "$(findmnt -n -o UUID --target /mnt/HC_Volume_107316890)" = 939e700e-f42f-4cbc-bc22-910628be0c62
mapfile -t APPS < <(docker ps --filter label=coolify.resourceName=sport-athlete-management-app --filter health=healthy --format '{{.ID}}')
test "${#APPS[@]}" = 1
APP="${APPS[0]}"
docker inspect --format '{{.Config.Image}}' "$APP" > "$W/current-app-image"
PGIMG="$(docker inspect --format '{{.Image}}' "$PG")"
docker image inspect "$PGIMG" >/dev/null
test "$(systemctl show -p LoadState --value "$UNIT")" = loaded
SERVICE_BEFORE="$(systemctl show -p ActiveState --value "$UNIT")"
printf 'MCP78_CURRENT_APP_IMAGE=%s\nMCP78_CURRENT_MCP_SERVICE=%s\n' "$(cat "$W/current-app-image")" "$SERVICE_BEFORE"
live_sql(){
 docker exec -u postgres "$PG" sh -ec 'exec psql -X -w -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d sport_athlete -At -F "|" -c "$1"' sh "$1"
}
test "$(live_sql "SELECT current_setting('server_version_num')::int BETWEEN 180000 AND 189999 AND NOT pg_is_in_recovery()")" = t
test "$(live_sql "SELECT count(*) FROM public.schema_migrations")" = 14
test "$(live_sql "SELECT count(*) FROM pg_tables WHERE schemaname='public'")" = 30
git init -q "$W/source"
git -C "$W/source" remote add origin https://github.com/GithubLarsKomo/sport-athlete-management-app.git
git -C "$W/source" fetch --no-tags --depth=1 origin "$REV"
git -C "$W/source" checkout -q --detach FETCH_HEAD
test "$(git -C "$W/source" rev-parse HEAD)" = "$REV"
(cd "$W/source"; "$NODE" scripts/render-review-upgrade.mjs > "$W/review-015.psql")
test -s "$W/review-015.psql"
sha256sum "$W/review-015.psql" > "$W/review-015.sha256"
python3 - "$W/source/migrations/postgresql" > "$W/expected-014-ledger" <<'PY'
import hashlib,pathlib,sys
fs=sorted(pathlib.Path(sys.argv[1]).glob('[0-9]*.sql'))
assert len(fs)==15 and fs[-1].name=='015_journal_period_reviews.sql'
for f in fs[:-1]:
 print(f.name+'|'+hashlib.sha256(f.read_bytes().replace(b'\r\n',b'\n')).hexdigest())
PY
live_sql "SELECT migration_name,trim(sha256) FROM public.schema_migrations ORDER BY migration_name" > "$W/live-014-ledger"
cmp "$W/expected-014-ledger" "$W/live-014-ledger"
mkdir "$W/rollback"
for p in "$BASE/bin/launch-personal" "$BASE/personal-release/config/release.json" "$BASE/home/config/tunnel-client/sport-journal-synthetic.yaml"; do
 test -f "$p" && test ! -L "$p"
 cp -p "$p" "$W/rollback/"
done
echo MCP78_SOURCE_AND_BASELINE=PASS
STEP=regular-backup
export RESTIC_REPOSITORY=rclone:gdrive-backup:Hetzner-Backups/schwachsinn/restic
export RESTIC_PASSWORD_FILE=/root/.config/restic/schwachsinn.pass
export RCLONE_CONFIG=/root/.config/rclone/rclone.conf
RESTIC=(restic --no-cache -o rclone.program=/usr/bin/rclone)
test -r "$RESTIC_PASSWORD_FILE"
for svc in hetzner-postgres-offsite.service hetzner-application-offsite.service; do
 case "$(systemctl show -p ActiveState --value "$svc")" in
  inactive|failed) ;;
  *) echo "MCP78_BACKUP=BUSY"; exit 2 ;;
 esac
done
START="$(date -u +%s)"
systemctl start hetzner-postgres-offsite.service
test "$(systemctl show -p Result --value hetzner-postgres-offsite.service)" = success
"${RESTIC[@]}" snapshots --json --tag postgres-daily > "$W/pg-snapshots.json"
"${RESTIC[@]}" snapshots --json --tag application-weekly > "$W/app-snapshots.json"
python3 - "$W" "$START" <<'PY'
import datetime,json,pathlib,re,sys
w=pathlib.Path(sys.argv[1]); started=int(sys.argv[2])
now=datetime.datetime.now(datetime.timezone.utc).timestamp()
def stamp(x):
 return datetime.datetime.fromisoformat(x['time'].replace('Z','+00:00')).timestamp()
def valid_id(x):
 return re.fullmatch('[a-f0-9]{64}',x.get('id','')) is not None
p=[]
for s in json.loads((w/'pg-snapshots.json').read_text()):
 paths=[x for x in s.get('paths',[]) if re.fullmatch('/var/backups/schwachsinn/20[0-9]{6}T[0-9]{6}Z',x)]
 if len(paths)==1 and valid_id(s) and started-2<=stamp(s)<=now+60: p.append((s,paths[0]))
assert p,'FRESH_DAILY_SNAPSHOT_REQUIRED'
s,path=max(p,key=lambda q:stamp(q[0]))
(w/'pg-selection').write_text(s['id']+'\n'+path+'\n')
a=[s for s in json.loads((w/'app-snapshots.json').read_text()) if valid_id(s) and set(s.get('paths',[]))=={'/data/coolify'} and 0<=now-stamp(s)<36*3600]
assert a,'RECENT_WEEKLY_SNAPSHOT_REQUIRED'
(w/'app-selection').write_text(max(a,key=stamp)['id']+'\n')
PY
mapfile -t SNAP < "$W/pg-selection"
SID="${SNAP[0]}"
P="${SNAP[1]}"
ASID="$(cat "$W/app-selection")"
echo "MCP78_POSTGRES_OFFSITE_SNAPSHOT=$SID"
echo "MCP78_APPLICATION_OFFSITE_SNAPSHOT=$ASID"
STEP=offsite-restore
mkdir "$W/restore" "$W/app-restore"
"${RESTIC[@]}" restore "$SID" --verify --target "$W/restore" \
 --include "$P/applications.sql.gz" --include "$P/SHA256SUMS" \
 --include "$P/MANIFEST" --include "$P/STATUS" > "$W/pg-restic-restore.log" 2>&1
D="$W/restore$P"
test -s "$D/applications.sql.gz"
test -s "$D/MANIFEST"
test -s "$D/STATUS"
grep -Fq 'DATABASE_DUMPS_COMPLETE' "$D/STATUS"
python3 - "$D" <<'PY'
import hashlib,pathlib,re,sys
d=pathlib.Path(sys.argv[1]); p=d/'applications.sql.gz'
matches=[]
for line in (d/'SHA256SUMS').read_text().splitlines():
 m=re.fullmatch(r'([a-fA-F0-9]{64}) [ *](.+)',line)
 if m and pathlib.PurePosixPath(m.group(2)).name==p.name:matches.append(m.group(1).lower())
assert len(matches)==1
h=hashlib.sha256()
with p.open('rb') as f:
 for b in iter(lambda:f.read(1024*1024),b''): h.update(b)
assert h.hexdigest()==matches[0]
PY
gzip -t "$D/applications.sql.gz"
"${RESTIC[@]}" restore "$ASID" --verify --target "$W/app-restore" \
 --include '/data/coolify/proxy/dynamic' > "$W/app-restic-restore.log" 2>&1
test -d "$W/app-restore/data/coolify/proxy/dynamic"
grep -rFl -- 'sport.ratzeburg-ai.de' "$W/app-restore/data/coolify/proxy/dynamic" > "$W/recovered-sport-ingress-files"
test -s "$W/recovered-sport-ingress-files"
echo MCP78_OFFSITE_FILE_RESTORE=PASS
STEP=isolated-pg-recovery
BOOT="recovery_$(openssl rand -hex 8)"
CID="$(docker run -d --rm --network none --memory 1536m --cpus 1.5 \
 --label sport-mcp78-recovery=isolated \
 -e POSTGRES_USER="$BOOT" -e POSTGRES_DB=postgres -e POSTGRES_HOST_AUTH_METHOD=trust \
 "$PGIMG")"
test "$(docker inspect --format '{{.HostConfig.NetworkMode}}' "$CID")" = none
ready=0
for i in $(seq 1 90); do
 if docker exec "$CID" pg_isready -h 127.0.0.1 -U "$BOOT" -d postgres >/dev/null 2>&1; then ready=1; break; fi
 sleep 1
done
test "$ready" = 1
gzip -dc "$D/applications.sql.gz" | docker exec -i "$CID" \
 psql -X -w -v ON_ERROR_STOP=1 -U "$BOOT" -d postgres > "$W/sql-restore.log" 2>&1
iso_sql(){ docker exec "$CID" psql -X -w -v ON_ERROR_STOP=1 -U "$BOOT" -d sport_athlete -At -F '|' -c "$1"; }
iso_sql "SELECT migration_name,trim(sha256) FROM public.schema_migrations ORDER BY migration_name" > "$W/recovered-014-ledger"
cmp "$W/expected-014-ledger" "$W/recovered-014-ledger"
test "$(iso_sql "SELECT count(*) FROM pg_tables WHERE schemaname='public'")" = 30
COUNTS="SELECT (SELECT count(*) FROM athletes),(SELECT count(*) FROM activities),(SELECT count(*) FROM planned_sessions),(SELECT count(*) FROM daily_checkins),(SELECT count(*) FROM garmin_wellness_observations)"
iso_sql "$COUNTS" > "$W/before-counts.private"
echo MCP78_PG18_RECOVERY=PASS
STEP=isolated-migration-015
for i in 1 2; do
 docker exec -i "$CID" psql -X -w -qAt -v ON_ERROR_STOP=1 -U "$BOOT" -d sport_athlete \
 < "$W/review-015.psql" > "$W/migration-rehearsal-$i.log" 2>&1
 grep -qx SPORT_JOURNAL_REVIEW_MIGRATION_015=PASS "$W/migration-rehearsal-$i.log"
done
test "$(iso_sql "SELECT count(*) FROM public.schema_migrations")" = 15
test "$(iso_sql "SELECT count(*) FROM pg_tables WHERE schemaname='public'")" = 31
test "$(iso_sql "SELECT count(*) FROM journal_period_reviews")" = 0
iso_sql "$COUNTS" > "$W/after-counts.private"
cmp "$W/before-counts.private" "$W/after-counts.private"
docker exec -i "$CID" psql -X -w -qAt -v ON_ERROR_STOP=1 -U "$BOOT" -d sport_athlete \
 < "$W/source/deploy/postgres/03-verify-runtime.psql" > "$W/isolated-acl.log" 2>&1
grep -qx SPORT_DB_RUNTIME_ACL=PASS "$W/isolated-acl.log"
echo MCP78_MIGRATION_REHEARSAL=PASS
docker rm -fv "$CID" >/dev/null
CID=""
# Keep the signed ledger, logs and rollback metadata, not copies of recovered databases.
rm -rf -- "$W/restore" "$W/app-restore"
STEP=versioned-facade-stage
DEST="$BASE/personal-candidate-$REV"
if [[ ! -e "$DEST" && ! -L "$DEST" ]]; then
 bash "$W/source/mcp/stage-personal-candidate.sh" "$REV" --versioned > "$W/facade-stage.log" 2>&1
 grep -qx SPORT_MCP_PERSONAL_STAGE=PASS_SYNTHETIC_ONLY "$W/facade-stage.log"
else
 test -d "$DEST" && test ! -L "$DEST"
 test "$(git -C "$DEST" rev-parse HEAD)" = "$REV"
 test -z "$(git -C "$DEST" status --porcelain --untracked-files=no)"
 test "$(stat -c %u "$DEST")" = 0
 runuser -u sport-mcp-pilot -- test ! -w "$DEST/mcp/personal-stdio.mjs"
 runuser -u sport-mcp-pilot -- env -i HOME="$BASE/home" PATH="$BASE/runtime/node/bin:/usr/bin:/bin" \
  bash -c 'cd "$1/mcp"; npm test && npm audit --omit=dev --audit-level=low' sh "$DEST" > "$W/facade-stage.log" 2>&1
fi
echo MCP78_FACADE_STAGE=PASS
test "$(docker inspect --format '{{.State.Health.Status}}' "$APP")" = healthy
test "$(live_sql "SELECT count(*) FROM public.schema_migrations")" = 14
test "$(systemctl show -p ActiveState --value "$UNIT")" = "$SERVICE_BEFORE"
echo MCP78_LIVE_UNCHANGED=PASS
echo "MCP78_PREPARE=PASS"
echo "MCP78_EVIDENCE=$W"
