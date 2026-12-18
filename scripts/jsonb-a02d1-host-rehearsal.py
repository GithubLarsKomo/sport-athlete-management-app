#!/usr/bin/env python3
"""A0.2d.1: local scoped pg_dump and isolated owner-role 012 -> 013 rehearsal.
No production SQL writes, role changes, service stop, provider access or deploy.
Run as root on the approved host from a clean, pinned checkout.
All logs/dumps/digests stay in a private local directory; only markers/metrics printed.
"""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import select
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time

BASE = "b3ab161d6448a4a85992fab8260be3c2a838c3b3"
LIVE = "0a6e55d4b938dba007dd46da0f9efbe19288009c"
# Reviewed Garmin-only changes: PR #55, then TCX parser/test/docs changes.
# Persistence and schema 001–012 unchanged; main CI 50307502310 and
# 50325304733 passed. No arbitrary revision override is permitted.
LIVE_ALLOWED = {LIVE, "a7623bb4d93107e7a21f39ec513baf159ae94240",
                "c30cdf2b3ce3e79b51b59a82b7964f68da6cde6d"}
DB = "sport_athlete"
OWNER = "sport_athlete_migrator"
RUNTIME = "sport_athlete_app"
MIGRATION = "013_native_jsonb_shapes.sql"
GIB = 1024**3
MEM_LIMIT = 1536 * 1024**2
DOCKER = ["docker", "-H", "unix:///var/run/docker.sock"]
TABLES = """athletes athlete_profiles goals competitions seasons mesocycles microcycles planned_sessions daily_checkins completed_sessions adaptation_decisions training_plan_revisions audit_log specialist_artifacts specialist_reasoning_runs activities activity_sources activity_journal_entries activity_import_cursors app_principals coach_athlete_assignments training_plan_imports coach_session_notes performance_test_protocols performance_tests garmin_personal_bindings""".split()
SHAPES = {
    "athlete_profiles": {"payload_json":"object"},
    "seasons":{"payload_json":"object"}, "mesocycles":{"payload_json":"object"},
    "microcycles":{"payload_json":"object"}, "planned_sessions":{"payload_json":"object"},
    "daily_checkins":{"payload_json":"object"}, "completed_sessions":{"payload_json":"object"},
    "adaptation_decisions":{"input_snapshot_json":"object","previous_plan_json":"object|null","decision_json":"object","revised_plan_json":"object|null"},
    "training_plan_revisions":{"revision_json":"object"}, "audit_log":{"details_json":"object"},
    "specialist_artifacts":{"payload_json":"object","provenance_json":"object|null"},
    "specialist_reasoning_runs":{"selected_types_json":"array","result_json":"array|null"},
    "activities":{"canonical_summary_json":"object"},
    "activity_sources":{"summary_json":"object","intervals_json":"array","samples_json":"array","raw_payload_json":"object"},
    "activity_journal_entries":{"deviations_json":"array"},
    "training_plan_imports":{"producer_json":"object","source_refs_json":"array","bundle_json":"object"},
    "performance_test_protocols":{"definition_json":"object"},
    "performance_tests":{"protocol_snapshot_json":"object","warm_up_json":"object","environment_json":"object","expected_targets_json":"object","result_json":"object|null","interpretation_refs_json":"array"},
}
ROOT = Path(__file__).resolve().parents[1]
WORK = None
STAGE = "PREFLIGHT"
TIMINGS = {}
ISO = None
ISO_NAME = None
MONITOR = None
STOP = threading.Event()
ABORT = threading.Event()
RESOURCE = {}

class Hold(Exception):
    pass

def check(condition, code):
    if not condition:
        raise Hold(code)

def marker(s):
    print(s, flush=True)

def run(args, *, data=None, limit=60, output=None, name="command", ok=(0,)):
    """Never expose command output, SQL error detail or credentials on failure."""
    started = time.monotonic()
    cleanup = name.startswith("cleanup-") or name == "isolated-cleanup"
    check(cleanup or not ABORT.is_set(),"RESOURCE_EMERGENCY_ABORT")
    # Poll the subprocess to stop a long capture if the host crosses the reserve.
    # This never sends a signal to a production container or PostgreSQL backend.
    with (WORK / (name + ".stderr")).open("ab") as err:
        with (output or WORK/(name+".stdout")).open("wb") as out:
            with subprocess.Popen(args,stdin=subprocess.PIPE if data is not None else subprocess.DEVNULL,
                                  stdout=out,stderr=err) as p:
                try:
                    pending=data
                    while True:
                        try:
                            p.communicate(input=pending,timeout=1)
                            break
                        except subprocess.TimeoutExpired:
                            pending=None
                            check(cleanup or not ABORT.is_set(),"RESOURCE_EMERGENCY_ABORT")
                            if time.monotonic()-started>limit:
                                raise subprocess.TimeoutExpired(args,limit)
                except BaseException:
                    p.terminate()
                    try: p.wait(timeout=5)
                    except subprocess.TimeoutExpired: p.kill();p.wait()
                    raise
                rc=p.returncode
    TIMINGS[name] = round(time.monotonic() - started, 3)
    if rc not in ok:
        code=name.upper().replace("-","_")+"_FAILED"
        if name in {"restored-raw","restored-normalized","post-migration","post-replay","owner-migrate","owner-replay"}:
            # Print only a SQLSTATE or a fixed timeout classification; never SQL
            # messages, because malformed JSON detail can contain personal data.
            tail=(WORK/(name+".stderr")).read_bytes()[-16384:].decode("utf-8","replace")
            states=re.findall(r"(?:ERROR|FATAL):\s+([0-9A-Z]{5}):",tail)
            if states: code+="_SQLSTATE_"+states[-1]
            elif "canceling statement due to statement timeout" in tail: code+="_STATEMENT_TIMEOUT"
        raise Hold(code)
    return "" if output else (WORK/(name+".stdout")).read_text().strip()

def docker(*args, **kw):
    return run(DOCKER + list(args), **kw)

def available_mem():
    for line in Path("/proc/meminfo").read_text().splitlines():
        if line.startswith("MemAvailable:"):
            return int(line.split()[1]) * 1024
    raise Hold("HOST_MEMAVAILABLE_MISSING")

def df(path):
    return shutil.disk_usage(path).free

def monitor(root):
    while not STOP.is_set():
        try:
            for k, v in (("host_available_bytes", available_mem()),
                         ("backup_fs_free_bytes", df(WORK)),
                         ("docker_fs_free_bytes", df(root))):
                RESOURCE[k] = min(RESOURCE.get(k, v), v)
                if (k == "host_available_bytes" and v < 512*1024**2) or (k != "host_available_bytes" and v < 4*GIB):
                    ABORT.set()
        except Exception:
            RESOURCE["monitor_error"] = True
        STOP.wait(1)

def manifest():
    files = sorted((ROOT / "migrations/postgresql").glob("[0-9]*.sql"))
    check(len(files) == 13 and files[-1].name == MIGRATION, "MIGRATION_MANIFEST")
    result = []
    for i, p in enumerate(files, 1):
        check(re.fullmatch(rf"{i:03d}_[a-z0-9_]+\.sql", p.name), "MIGRATION_NAME")
        result.append((p.name, hashlib.sha256(p.read_bytes().replace(b"\r\n", b"\n")).hexdigest()))
    return result

def decode(c):
    return ("CASE WHEN jsonb_typeof("+c+")='string' AND pg_input_is_valid("
            +c+" #>> '{}','jsonb') THEN ("+c+" #>> '{}')::jsonb ELSE "+c+" END")

def decode_for_verification(c):
    # On a disposable restored clone, invalid JSON must stop the query.
    # Avoid parsing large JSON strings once for pg_input_is_valid and again
    # for the cast. Migration 013 itself remains byte-identical.
    return ("CASE WHEN jsonb_typeof("+c+")='string' THEN ("+c+
            " #>> '{}')::jsonb ELSE "+c+" END")

def expected_migration():
    r = ["SET LOCAL lock_timeout = '5s'", "SET LOCAL statement_timeout = '300s'",
         "LOCK TABLE "+", ".join("public."+t for t in SHAPES)+" IN ACCESS EXCLUSIVE MODE"]
    for t, cols in SHAPES.items():
        r.append("UPDATE public."+t+" SET "+", ".join(c+" = "+decode(c) for c in cols)
                 +" WHERE "+" OR ".join("jsonb_typeof("+c+")='string'" for c in cols))
        for c, kind in cols.items():
            allowed = ",".join("'"+k+"'" for k in kind.split("|"))
            predicate = (c+" IS NULL OR " if "|null" in kind else "")+"jsonb_typeof("+c+") IN ("+allowed+")"
            r.append("ALTER TABLE public."+t+" ADD CONSTRAINT ck_jsonb_"+c+" CHECK ("+predicate+")")
    return ";\n\n".join(r)+";\n"

def migration_sql():
    content = (ROOT / "migrations/postgresql" / MIGRATION).read_text()
    check(content == expected_migration(), "MIGRATION_STATEMENTS_MISMATCH")
    return content

def ledger_lines(m):
    return ["ledger|"+n+"|"+h for n,h in m]

def shape_lines():
    return sorted("field|"+t+"|"+c for t,cs in SHAPES.items() for c in cs)

def tables_lines():
    return sorted("table|"+t for t in TABLES+["schema_migrations"])

def constraint_lines():
    return sorted("constraint|"+t+"|ck_jsonb_"+c+"|true" for t,cs in SHAPES.items() for c in cs)

def acl_expr(col):
    return ("CASE WHEN "+col+" IS NULL THEN '<NULL>' ELSE "
            "array_to_string(ARRAY(SELECT x::text FROM unnest("+col+") x "
            "ORDER BY x::text COLLATE \"C\"),',') END")

def metadata_sql():
    # Compare persisted ACLs and owners, not live login passwords or membership grants.
    # All data content, including unbound/global audit, is covered by domain hashes.
    return [
        "SELECT 'ledger|'||migration_name||'|'||sha256 FROM public.schema_migrations ORDER BY migration_name",
        "SELECT 'table|'||tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename",
        "SELECT 'field|'||table_name||'|'||column_name FROM information_schema.columns WHERE table_schema='public' AND udt_name='jsonb' ORDER BY table_name,column_name",
        "SELECT 'database_acl|'||pg_get_userbyid(datdba)||'|'||"+acl_expr("datacl")+" FROM pg_database WHERE datname=current_database()",
        "SELECT 'schema_acl|'||pg_get_userbyid(nspowner)||'|'||"+acl_expr("nspacl")+" FROM pg_namespace WHERE nspname='public'",
        "SELECT 'relation_acl|'||c.relname||'|'||c.relkind::text||'|'||pg_get_userbyid(c.relowner)||'|'||"+acl_expr("c.relacl")+" FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','S') ORDER BY c.relname",
        "SELECT 'default_acl|'||pg_get_userbyid(defaclrole)||'|'||coalesce(n.nspname,'<GLOBAL>')||'|'||defaclobjtype::text||'|'||"+acl_expr("defaclacl")+" FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace ORDER BY 1",
        "SELECT 'binding|'||sync_state||'|'||count(*)||'|'||count(*) FILTER(WHERE sync_claim IS NOT NULL) FROM public.garmin_personal_bindings GROUP BY sync_state ORDER BY sync_state",
        "SELECT 'constraint|'||t.relname||'|'||c.conname||'|'||c.convalidated::text FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND c.contype='c' AND left(c.conname,9)='ck_jsonb_' ORDER BY 1",
        "SELECT 'existing_constraint|'||t.relname||'|'||c.conname||'|'||c.convalidated::text||'|'||encode(convert_to(pg_get_constraintdef(c.oid),'UTF8'),'hex') FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND left(c.conname,9)<>'ck_jsonb_' ORDER BY 1",
    ]

def snapshot_sql(normalized=False, include_shapes=False):
    commands = metadata_sql()
    for t in TABLES:
        expr = "to_jsonb(t)"
        cols = SHAPES.get(t, {})
        if normalized and cols:
            expr += " || jsonb_build_object("+",".join("'"+c+"',"+decode_for_verification("t."+c) for c in cols)+")"
        # Bind SQL NULL vs JSON null to each row, not just aggregate counts.
        if cols:
            flags="jsonb_build_object("+",".join("'"+c+"',t."+c+" IS NULL" for c in cols)+")"
            expr="jsonb_build_object('row',("+expr+"),'jsonb_sql_null',"+flags+")"
        # Hash each row inside PG, then hash the sorted multiset of row hashes.
        # Neither raw rows nor measurement values are emitted from PostgreSQL.
        commands.append(
            "SELECT 'row|"+t+"|'||count(*)||'|'||"
            "encode(sha256(convert_to(coalesce(string_agg(h,'' ORDER BY h COLLATE \"C\"),''),'UTF8')),'hex') "
            "FROM (SELECT encode(sha256(convert_to(("+expr+")::text,'UTF8')),'hex') AS h FROM public."+t+" t) s"
        )
        for c, kind in cols.items():
            value = decode_for_verification(c) if normalized else c
            commands.append("SELECT 'nulls|"+t+"|"+c+"|'||count(*) FILTER(WHERE "+c+" IS NULL)||'|'||count(*) FILTER(WHERE jsonb_typeof("+value+")='null') FROM public."+t)
            if include_shapes:
                allowed = ",".join("'"+x+"'" for x in kind.split("|"))
                bad = "("+c+" IS NULL AND "+("false" if "|null" in kind else "true")+") OR ("+c+" IS NOT NULL AND jsonb_typeof("+value+") NOT IN ("+allowed+"))"
                commands.append("SELECT 'shape|"+t+"|"+c+"|'||count(*) FILTER(WHERE jsonb_typeof("+c+")='string')||'|'||count(*) FILTER(WHERE "+bad+") FROM public."+t)
    return ";\n".join(commands)+";\n"

def session_sql(body, *, exported=None, statement_seconds=180):
    check(statement_seconds in (180,600), "SNAPSHOT_TIMEOUT_INVALID")
    check(not exported or statement_seconds==180, "SOURCE_TIMEOUT_MUST_NOT_CHANGE")
    begin = "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\n"
    if exported:
        check(re.fullmatch(r"[0-9A-Fa-f-]{8,128}", exported), "SNAPSHOT_ID_INVALID")
        begin += "SET TRANSACTION SNAPSHOT '"+exported+"';\n"
    return (begin+"SET LOCAL timezone='UTC'; SET LOCAL datestyle='ISO,YMD'; "
            "SET LOCAL extra_float_digits=3; SET LOCAL lock_timeout='5s'; "
            "SET LOCAL statement_timeout='"+str(statement_seconds)+"s'; SET LOCAL search_path=public,pg_catalog;\n"
            +body+"\nCOMMIT;\n").encode()

def live_psql(pg):
    return DOCKER+["exec","-i",pg,"sh","-ec",
        'PGOPTIONS="-c default_transaction_read_only=on -c lock_timeout=5000" exec psql -X -w -qAt -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d sport_athlete']

def iso_psql():
    check(ISO and re.fullmatch(r"[0-9a-f]{64}",ISO), "ISOLATED_ID_INVALID")
    return DOCKER+["exec","-i",ISO,"psql","-X","-w","-qAt","-v","ON_ERROR_STOP=1","-v","VERBOSITY=verbose","-U","postgres","-d",DB]

def validate(lines, m, *, constraints=False, shapes=False):
    def prefix(p): return sorted(l for l in lines if l.startswith(p+"|"))
    check(prefix("ledger") == sorted(ledger_lines(m)), "LEDGER_MISMATCH")
    check(prefix("table") == tables_lines(), "TABLE_INVENTORY_MISMATCH")
    check(prefix("field") == shape_lines(), "JSONB_COLUMN_INVENTORY_MISMATCH")
    check(prefix("constraint") == (constraint_lines() if constraints else []), "CONSTRAINT_INVENTORY_MISMATCH")
    check(len(prefix("row")) == 26 and len(prefix("nulls")) == 33, "DIGEST_INVENTORY_MISMATCH")
    bindings = prefix("binding")
    check(bindings and all(l.split("|")[1]!="running" and l.split("|")[3]=="0" for l in bindings),"SYNC_RUNNING_OR_UNBOUND")
    if shapes:
        shape = prefix("shape")
        check(len(shape)==33,"SHAPE_INVENTORY_MISMATCH")
        check(all(l.split("|")[-1]=="0" for l in shape), "UNEXPECTED_OR_MALFORMED_JSONB")
        if constraints:
            check(all(l.split("|")[-2]=="0" for l in shape),"LEGACY_STRINGS_REMAIN")
        return sum(int(l.split("|")[-2]) for l in shape)

def comparison(lines):
    return sorted(l for l in lines if not l.startswith(("ledger|","constraint|","shape|")))

def read_snapshot(cmd, *, normalized=False, shapes=False, exported=None, name):
    clone=ISO is not None and cmd==iso_psql() and not exported
    check(not normalized or clone,"NORMALIZED_SNAPSHOT_REQUIRES_CLONE")
    out = run(cmd, data=session_sql(snapshot_sql(normalized,shapes),exported=exported,
                  statement_seconds=600 if clone else 180),
              limit=1800 if clone else 600,name=name)
    lines=out.splitlines()
    (WORK/(name+".txt")).write_text(out+"\n")
    return lines

def sequence_state(name):
    out=run(iso_psql(),data=session_sql("SELECT 'sequence|'||last_value||'|'||is_called::text FROM public.audit_log_id_seq;"),name=name)
    check(re.fullmatch(r"sequence\|-?\d+\|(true|false)",out), "SEQUENCE_STATE_INVALID")
    return out

def current_stats(name):
    out=run(iso_psql(),data=session_sql(
        "SELECT pg_database_size(current_database())||'|'||pg_current_wal_insert_lsn()||'|'||temp_bytes FROM pg_stat_database WHERE datname=current_database();"),name=name)
    v=out.split("|")
    check(len(v)==3 and v[0].isdigit() and v[2].isdigit() and re.fullmatch(r"[0-9A-F]+/[0-9A-F]+",v[1]),"PG_RESOURCE_STATS_INVALID")
    a,b=v[1].split("/")
    return {"database_bytes":int(v[0]),"wal_position":(int(a,16)<<32)+int(b,16),"temp_bytes":int(v[2])}

def ledger_guard(m):
    values=",".join("('"+n+"','"+h+"')" for n,h in m)
    return ("DO $guard$ BEGIN IF (SELECT count(*) FROM public.schema_migrations)<>"+str(len(m))+
            " OR EXISTS(SELECT 1 FROM (VALUES "+values+") v(name,digest) LEFT JOIN public.schema_migrations m ON m.migration_name=v.name WHERE m.sha256 IS DISTINCT FROM v.digest) THEN RAISE EXCEPTION 'A02D1_LEDGER_MISMATCH'; END IF; END $guard$;\n")

def apply_sql(m):
    return ("SET LOCAL ROLE sport_athlete_migrator;\nSET LOCAL search_path=public,pg_catalog;\n"
            "DO $guard$ BEGIN IF current_database()<>'sport_athlete' OR current_user<>'sport_athlete_migrator' THEN RAISE EXCEPTION 'A02D1_ISOLATED_OWNER_REQUIRED'; END IF; END $guard$;\n"
            "SELECT pg_advisory_xact_lock(hashtext('sport-athlete-management-app:migrations'));\n"
            "SELECT EXISTS(SELECT 1 FROM public.schema_migrations WHERE migration_name='"+MIGRATION+"') AS applied \\gset\n"
            "\\if :applied\n"+ledger_guard(m)+"\\echo A02D1_LEDGER_REPLAY=PASS\n"
            "\\else\n"+ledger_guard(m[:-1])+migration_sql()+
            "INSERT INTO public.schema_migrations(migration_name,sha256) VALUES ('"+m[-1][0]+"','"+m[-1][1]+"');\n"+
            ledger_guard(m)+"\\echo A02D1_LEDGER_APPLY=PASS\n\\endif\n").encode()

def discover(label):
    x=docker("ps","--no-trunc","--filter","label=coolify.resourceName="+label,"--format","{{.ID}}",name="discover-"+label)
    check(re.fullmatch(r"[0-9a-f]{64}",x),"CONTAINER_NOT_UNIQUE")
    return x

def verify_live(app,pg,m):
    image=docker("inspect","--format","{{.Config.Image}}",app,name="live-app-image")
    revision=image.rsplit(":",1)[-1]
    marker("A02D1_LIVE_REVISION="+(revision if re.fullmatch(r"[a-f0-9]{40}",revision) else "UNRECOGNIZED_TAG"))
    check(revision in LIVE_ALLOWED,"LIVE_REVISION_CHANGED")
    # Verify the app actually connects to the selected PG container, not a sibling.
    js="""import postgres from 'postgres';let s;try{if(process.env.NODE_ENV!=='production')throw Error('config');s=postgres(process.env.DATABASE_URL,{max:1,connect_timeout:5,prepare:false});const r=await s.begin(async t=>{await t.unsafe('SET TRANSACTION READ ONLY');await t.unsafe("SET LOCAL statement_timeout='5s'");return t.unsafe("SELECT current_database() AS db,current_user AS role,inet_server_addr()::text AS addr,current_setting('server_version_num')::int AS version");});if(r.length!==1||r[0].db!=='sport_athlete'||r[0].role!=='sport_athlete_app'||!r[0].addr)throw Error('target');console.log(JSON.stringify(r[0]));}catch{process.exitCode=1;}finally{if(s)await s.end({timeout:5});}"""
    target=json.loads(docker("exec","-w","/app",app,"node","--input-type=module","-e",js,name="app-target"))
    ips=docker("inspect","--format","{{range .NetworkSettings.Networks}}{{.IPAddress}} {{.GlobalIPv6Address}} {{end}}",pg,name="pg-addresses").split()
    check(target["addr"].split("/")[0] in ips,"APP_PG_IDENTITY_MISMATCH")
    guard="""SELECT current_setting('server_version_num')||'|'||pg_database_size(current_database())||'|'||
       (NOT pg_is_in_recovery() AND current_database()='sport_athlete'
       AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
       AND EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND pg_get_userbyid(datdba)='sport_athlete_migrator')
       AND (SELECT count(*) FROM pg_roles WHERE rolname IN ('sport_athlete_app','sport_athlete_migrator') AND NOT(rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolinherit))=2
       AND NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sport_athlete_migrator' AND rolcanlogin)
       AND NOT EXISTS(SELECT 1 FROM pg_auth_members a JOIN pg_roles r ON r.oid=a.member OR r.oid=a.roleid WHERE r.rolname IN ('sport_athlete_app','sport_athlete_migrator'))
       AND NOT EXISTS(SELECT 1 FROM pg_tables WHERE schemaname='public' AND tableowner<>'sport_athlete_migrator')
       AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('public','pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%' AND c.relkind IN ('r','p','S','v','m','f'))
       AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('v','m','f','p'))
       AND (SELECT count(*) FROM pg_sequences WHERE schemaname='public' AND sequencename='audit_log_id_seq')=1
       AND (SELECT count(*) FROM pg_sequences WHERE schemaname='public')=1
       AND NOT EXISTS(SELECT 1 FROM pg_largeobject_metadata)
       AND NOT EXISTS(SELECT 1 FROM pg_extension WHERE extname<>'plpgsql')
       AND NOT EXISTS(SELECT 1 FROM pg_trigger WHERE NOT tgisinternal)
       AND NOT EXISTS(SELECT 1 FROM pg_event_trigger)
       AND NOT EXISTS(SELECT 1 FROM pg_publication)
       AND NOT EXISTS(SELECT 1 FROM pg_subscription WHERE subdbid=(SELECT oid FROM pg_database WHERE datname=current_database()))
       )::text;
       SELECT 'ledger|'||migration_name||'|'||sha256 FROM public.schema_migrations ORDER BY migration_name;"""
    rows=run(live_psql(pg),data=session_sql(guard),name="live-preflight").splitlines()
    v=rows[0].split("|")
    check(len(v)==3 and v[2]=="true" and v[0].isdigit() and v[1].isdigit(),"LIVE_DB_GUARD")
    check(180000<=int(v[0])<190000 and int(v[0])==target["version"],"PG18_VERSION_MISMATCH")
    check(rows[1:]==ledger_lines(m[:-1]),"LIVE_LEDGER_MISMATCH")
    return int(v[0]),int(v[1])

def capture(pg,m):
    partial=WORK/"sport_athlete-012.dump.partial"
    backup=WORK/"sport_athlete-012.dump"
    # Same exported MVCC snapshot for source fingerprints and pg_dump.
    # Sequence values are not MVCC; verify them on restored clone before/after only.
    with (WORK/"snapshot-session.stderr").open("ab") as err:
        p=subprocess.Popen(live_psql(pg),stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=err,
                           text=True,bufsize=1)
        try:
            p.stdin.write("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSET LOCAL idle_in_transaction_session_timeout='900s';\nSELECT pg_export_snapshot();\n")
            p.stdin.flush()
            check(bool(select.select([p.stdout],[],[],25)[0]),"EXPORT_SNAPSHOT_TIMEOUT")
            snap=p.stdout.readline().strip()
            check(re.fullmatch(r"[0-9A-Fa-f-]{8,128}",snap),"EXPORT_SNAPSHOT_INVALID")
            raw=read_snapshot(live_psql(pg),exported=snap,name="live-snapshot-raw")
            validate(raw,m[:-1])
            check(p.poll() is None,"EXPORT_SNAPSHOT_LOST")
            cmd=DOCKER+["exec","-i",pg,"sh","-ec",
                'PGOPTIONS="-c default_transaction_read_only=on -c lock_timeout=5000" exec pg_dump -w -U "${POSTGRES_USER:-postgres}" -d sport_athlete --format=custom --compress=6 --create --lock-wait-timeout=5s --snapshot="$1"',"sh",snap]
            run(cmd,output=partial,limit=600,name="production-pg-dump")
            check(partial.stat().st_size>0 and p.poll() is None,"DUMP_OR_SNAPSHOT_INVALID")
            p.stdin.write("COMMIT;\n\\q\n");p.stdin.flush()
            check(p.wait(timeout=20)==0,"SNAPSHOT_CLOSE_FAILED")
        finally:
            if p.poll() is None:
                p.terminate()
                try: p.wait(timeout=10)
                except subprocess.TimeoutExpired: p.kill();p.wait()
    with partial.open('rb') as f: os.fsync(f.fileno())
    os.replace(partial,backup)
    directory_fd=os.open(WORK,os.O_DIRECTORY)
    try: os.fsync(directory_fd)
    finally: os.close(directory_fd)
    with backup.open("rb") as f:
        digest=hashlib.file_digest(f,"sha256").hexdigest()
    (WORK/"SHA256SUMS").write_text(digest+"  "+backup.name+"\n")
    with backup.open("rb") as f: check(hashlib.file_digest(f,"sha256").hexdigest()==digest,"BACKUP_HASH_MISMATCH")
    marker("A02D1_BACKUP=PASS_LOCAL_SCOPED_SNAPSHOT")
    marker("A02D1_BACKUP_BYTES="+str(backup.stat().st_size))
    marker("A02D1_BACKUP_SHA256="+digest)
    return backup,raw

def private_file(path):
    st=path.lstat()
    check(stat.S_ISREG(st.st_mode) and st.st_uid==0 and not(st.st_mode & 0o077),
          "RESUME_FILE_NOT_PRIVATE")
    return path

def verify_resume_archive(directory, expected_sha, m):
    # No live SQL and no backup writes in this path. Trust only the root-owned
    # retained archive and the source fingerprint from its original MVCC capture.
    st=directory.lstat()
    check(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and not(st.st_mode & 0o077),
          "RESUME_DIRECTORY_NOT_PRIVATE")
    check(re.fullmatch(r"[a-f0-9]{64}",expected_sha), "RESUME_SHA_INVALID")
    backup=private_file(directory/"sport_athlete-012.dump")
    check(backup.stat().st_size>0,"RESUME_ARCHIVE_EMPTY")
    check(private_file(directory/"SHA256SUMS").read_text()==
          expected_sha+"  "+backup.name+"\n","RESUME_RECORDED_HASH_MISMATCH")
    with backup.open("rb") as f:
        check(hashlib.file_digest(f,"sha256").hexdigest()==expected_sha,"RESUME_ARCHIVE_HASH_MISMATCH")
    check(json.loads(private_file(directory/"manifest.json").read_text())==
          [list(x) for x in m],"RESUME_MANIFEST_MISMATCH")
    preflight=private_file(directory/"live-preflight.stdout").read_text().splitlines()
    v=preflight[0].split("|")
    check(len(v)==3 and v[0].isdigit() and v[1].isdigit() and v[2]=="true"
          and 180000<=int(v[0])<190000 and int(v[1])>0,"RESUME_SOURCE_VERSION_INVALID")
    check(preflight[1:]==ledger_lines(m[:-1]),"RESUME_SOURCE_LEDGER_MISMATCH")
    raw=private_file(directory/"live-snapshot-raw.txt").read_text().splitlines()
    validate(raw,m[:-1])
    pgimage=private_file(directory/"pg-image-id.stdout").read_text().strip()
    check(re.fullmatch(r"sha256:[0-9a-f]{64}",pgimage),"RESUME_PG_IMAGE_INVALID")
    source_mounts=json.loads(private_file(directory/"source-mounts.stdout").read_text())
    check(isinstance(source_mounts,list) and source_mounts
          and all(isinstance(x,dict) and isinstance(x.get("Source"),str) for x in source_mounts),
          "RESUME_SOURCE_MOUNTS_INVALID")
    return backup,raw,int(v[0]),int(v[1]),pgimage,source_mounts

def start_isolated(pg,version, *, captured_image=None,captured_mounts=None):
    global ISO, ISO_NAME
    pgimage=(captured_image if captured_image is not None else
             docker("inspect","--format","{{.Image}}",pg,name="pg-image-id"))
    check((captured_image is None)==(captured_mounts is None),"ISOLATION_SOURCE_AMBIGUOUS")
    check(re.fullmatch(r"sha256:[0-9a-f]{64}",pgimage),"PG_IMAGE_ID_INVALID")
    suffix=WORK.name.rsplit(".",1)[-1]
    name="sam-a02d1-pg-"+suffix.lower().replace("_","-")
    check(re.fullmatch(r"[a-z0-9-]+",name),"ISOLATED_NAME_INVALID")
    # Reuse exact locally installed production PG image, but no production
    # volume/env, no published ports, no network connectivity and no restart.
    ISO_NAME=name
    ISO=docker("run","-d","--pull","never","--name",name,"--label","sam.rehearsal="+WORK.name,
        "--network","none","--log-driver","none","--restart","no",
        "--memory","1536m","--memory-swap","1536m","--cpus","1","--pids-limit","128","--shm-size","128m",
        "--security-opt","no-new-privileges",
        "-e","POSTGRES_PASSWORD=isolated-local-synthetic-only",
        "-e","POSTGRES_INITDB_ARGS=--auth-local=trust --auth-host=scram-sha-256",
        pgimage,"-c","shared_buffers=128MB","-c","work_mem=8MB","-c","maintenance_work_mem=64MB",
        "-c","max_parallel_workers=0","-c","max_wal_size=1GB","-c","temp_file_limit=1GB",name="isolated-start")
    check(re.fullmatch(r"[0-9a-f]{64}",ISO) and ISO!=pg,"ISOLATED_ID_INVALID")
    # Verify isolation and no bind mounts or production volume reuse.
    meta=json.loads(docker("inspect","--format","{{json .HostConfig.NetworkMode}}",ISO,name="iso-network"))
    check(meta=="none","ISOLATED_NETWORK_INVALID")
    limits=docker("inspect","--format","{{.HostConfig.Memory}}|{{.HostConfig.MemorySwap}}|{{.HostConfig.NanoCpus}}|{{.HostConfig.PidsLimit}}",ISO,name="iso-limits")
    check(limits==f"{MEM_LIMIT}|{MEM_LIMIT}|1000000000|128","ISOLATED_LIMITS_INVALID")
    ports=json.loads(docker("inspect","--format","{{json .HostConfig.PortBindings}}",ISO,name="iso-ports"))
    check(not ports,"ISOLATED_PORTS_INVALID")
    mounts=json.loads(docker("inspect","--format","{{json .Mounts}}",ISO,name="iso-mounts"))
    source_mounts=(captured_mounts if captured_mounts is not None else
                   json.loads(docker("inspect","--format","{{json .Mounts}}",pg,name="source-mounts")))
    check(mounts and all(x["Type"]=="volume" and x["Source"] not in {y["Source"] for y in source_mounts} for x in mounts),"ISOLATED_VOLUME_INVALID")
    for _ in range(60):
        r=subprocess.run(DOCKER+["exec",ISO,"pg_isready","-h","127.0.0.1","-U","postgres","-d","postgres"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=5)
        if r.returncode==0:break
        time.sleep(1)
    else: raise Hold("ISOLATED_PG_NOT_READY")
    admin=DOCKER+["exec","-i",ISO,"psql","-X","-w","-qAt","-v","ON_ERROR_STOP=1","-U","postgres","-d","postgres"]
    v=run(admin,data=b"SELECT current_setting('server_version_num');\n",name="isolated-version")
    check(v==str(version),"ISOLATED_VERSION_MISMATCH")
    run(admin,data=b"CREATE ROLE sport_athlete_migrator NOLOGIN NOINHERIT; CREATE ROLE sport_athlete_app NOLOGIN NOINHERIT;\n",name="isolated-roles")
    marker("A02D1_ISOLATION=PASS_NETWORK_NONE_NEW_VOLUME_PG_MATCH")

# PostgreSQL 18 pg_dump/restore deparses these reviewed varchar enum checks
# as a text[] cast of an array OR the identical per-element text casts.
# Permit exactly the observed textual transformation; all other text, literals,
# keys, validation flags, row hashes and ACLs must remain identical.
ENUM_CHECKS = {
    ("activities","activities_match_state_check"),
    ("activity_journal_entries","ck_activity_journal_expectation_match"),
    ("activity_sources","activity_sources_provider_check"),
    ("adaptation_decisions","ck_adaptation_level"),
    ("adaptation_decisions","ck_adaptation_safety"),
    ("app_principals","ck_app_principals_role"),
    ("competitions","ck_competitions_priority"),
    ("completed_sessions","ck_completed_status"),
    ("garmin_personal_bindings","garmin_sync_state_valid"),
    ("goals","ck_goals_status"), ("goals","ck_goals_type"),
    ("performance_test_protocols","ck_test_protocol_modality"),
    ("performance_tests","ck_performance_test_modality"),
    ("performance_tests","ck_performance_test_source"),
    ("performance_tests","ck_performance_test_status"),
    ("planned_sessions","ck_sessions_status"),
    ("seasons","ck_seasons_status"),
}
ENUM_CAST = re.compile(r"\(\(ARRAY\[('[A-Za-z0-9_-]+'::character varying(?:, '[A-Za-z0-9_-]+'::character varying)*)\]\)::text\[\]\)")

def restore_equivalence(raw, restored):
    if sorted(raw)==sorted(restored):
        return 0
    check(len(raw)==len(set(raw)) and len(restored)==len(set(restored)),"DUPLICATE_SNAPSHOT_LINE")
    old=set(raw)-set(restored)
    new=set(restored)-set(raw)
    check(len(old)==len(new) and len(old)<=len(ENUM_CHECKS),"SOURCE_RESTORE_FINGERPRINT_MISMATCH")
    for line in old:
        parts=line.split("|")
        check(len(parts)==5 and parts[0]=="existing_constraint" and
              (parts[1],parts[2]) in ENUM_CHECKS and parts[3]=="true",
              "SOURCE_RESTORE_FINGERPRINT_MISMATCH")
        definition=bytes.fromhex(parts[4]).decode("utf-8")
        check(definition.startswith("CHECK ("),"UNEXPECTED_ENUM_CHECK")
        replacement,n=ENUM_CAST.subn(lambda m:"(ARRAY["+", ".join("("+v+")::text" for v in m.group(1).split(", "))+"])",definition)
        check(n==1,"UNEXPECTED_ENUM_CHECK")
        target="|".join(parts[:4]+[replacement.encode("utf-8").hex()])
        check(target in new,"ENUM_CHECK_DEFINITION_MISMATCH")
        new.remove(target)
    check(not new,"SOURCE_RESTORE_FINGERPRINT_MISMATCH")
    return len(old)

def restore(backup,m,raw):
    # No --no-owner / --no-acl: recreate the source database and restore its ACLs.
    # Feed archive from private host file, no bind mounts.
    cmd=DOCKER+["exec","-i",ISO,"pg_restore","-l"]
    with backup.open("rb") as f, (WORK/"restore-list.txt").open("wb") as out, (WORK/"restore-list.stderr").open("wb") as err:
        r=subprocess.run(cmd,stdin=f,stdout=out,stderr=err,timeout=60)
    check(r.returncode==0,"ARCHIVE_TOC_FAILED")
    # Stream from the local file; never load the complete archive in RAM.
    started=time.monotonic()
    with backup.open("rb") as f,(WORK/"restore.stderr").open("wb") as err:
        with subprocess.Popen(DOCKER+["exec","-i",ISO,"pg_restore","--exit-on-error","--create","-U","postgres","-d","postgres"],
                              stdin=f,stdout=subprocess.DEVNULL,stderr=err) as p:
            try:
                while p.poll() is None:
                    check(not ABORT.is_set(),"RESOURCE_EMERGENCY_ABORT")
                    if time.monotonic()-started>600: raise subprocess.TimeoutExpired("pg_restore",600)
                    time.sleep(0.5)
            except BaseException:
                p.terminate()
                try: p.wait(timeout=5)
                except subprocess.TimeoutExpired: p.kill();p.wait()
                raise
            check(p.returncode==0,"ISOLATED_RESTORE_FAILED")
    TIMINGS["restore"]=round(time.monotonic()-started,3)
    after=read_snapshot(iso_psql(),name="restored-raw")
    validate(after,m[:-1])
    changes=restore_equivalence(raw,after)
    marker("A02D1_RESTORE_ENUM_CAST_EQUIVALENCE="+str(changes))
    marker("A02D1_RESTORE=PASS_SOURCE_SNAPSHOT_MATCH")

def resources(root,before,after):
    peak=docker("exec",ISO,"cat","/sys/fs/cgroup/memory.peak",name="memory-peak")
    check(peak.isdigit(),"CGROUP_MEMORY_PEAK_UNAVAILABLE")
    events=docker("exec",ISO,"cat","/sys/fs/cgroup/memory.events",name="memory-events")
    counts={k:int(v) for k,v in (l.split() for l in events.splitlines())}
    check("oom" in counts and "oom_kill" in counts,"CGROUP_OOM_COUNTERS_UNAVAILABLE")
    oom=docker("inspect","--format","{{.State.OOMKilled}}",ISO,name="isolated-oom")
    r={"limit_bytes":MEM_LIMIT,"peak_bytes":int(peak),"oom":counts["oom"],"oom_kill":counts["oom_kill"],
       "db_before_bytes":before["database_bytes"],"db_after_bytes":after["database_bytes"],
       "wal_generated_bytes":after["wal_position"]-before["wal_position"],
       "temp_bytes_counter_delta":after["temp_bytes"]-before["temp_bytes"],
       **RESOURCE}
    marker("A02D1_RESOURCES="+json.dumps(r,sort_keys=True,separators=(",",":")))
    check(oom=="false" and counts["oom"]==0 and counts["oom_kill"]==0,"ISOLATED_OOM")
    check(int(peak)<MEM_LIMIT*0.90,"ISOLATED_MEMORY_HEADROOM")
    check(not ABORT.is_set() and not RESOURCE.get("monitor_error") and RESOURCE.get("host_available_bytes",0)>=512*1024**2,"HOST_MEMORY_HEADROOM")
    check(min(RESOURCE.get("backup_fs_free_bytes",0),RESOURCE.get("docker_fs_free_bytes",0))>=4*GIB,"HOST_DISK_HEADROOM")
    check(TIMINGS.get("owner-migrate",999)>0 and TIMINGS["owner-migrate"]<=300,"MIGRATION_RUNTIME_BUDGET")
    marker("A02D1_RESOURCE_GATE=PASS")

def main():
    global WORK,STAGE,MONITOR
    parser=argparse.ArgumentParser()
    parser.add_argument("--selftest",action="store_true")
    parser.add_argument("--capture-and-rehearse",action="store_true")
    parser.add_argument("--resume-backup",type=Path)
    parser.add_argument("--backup-sha256")
    args=parser.parse_args()
    m=manifest()
    check(len(TABLES)==26 and sum(map(len,SHAPES.values()))==33,"STATIC_CONTRACT")
    migration_sql()
    check(sum((args.selftest,args.capture_and_rehearse,args.resume_backup is not None))==1,'AMBIGUOUS_MODE')
    check((args.resume_backup is not None)==(args.backup_sha256 is not None),"RESUME_HASH_REQUIRED")
    if args.selftest:
        check(len(constraint_lines())==33 and len(shape_lines())==33,"STATIC_CONTRACT")
        check(b"\\if :applied" in apply_sql(m) and b"\\endif" in apply_sql(m),"STATIC_APPLY")
        key="existing_constraint|activities|activities_match_state_check|true|"
        old=key+"CHECK (((match_state)::text = ANY ((ARRAY['standalone'::character varying, 'review'::character varying])::text[])))".encode().hex()
        new=key+"CHECK (((match_state)::text = ANY (ARRAY[('standalone'::character varying)::text, ('review'::character varying)::text])))".encode().hex()
        check(restore_equivalence([old],[new])==1,"ENUM_STATIC_POSITIVE")
        bad=key+"CHECK (((match_state)::text = ANY (ARRAY[('standalone'::character varying)::text, ('changed'::character varying)::text])))".encode().hex()
        try:
            restore_equivalence([old],[bad])
        except Hold:
            pass
        else:
            raise Hold("ENUM_STATIC_NEGATIVE")
        marker("A02D1_STATIC_CONTRACT=PASS")
        return
    check(os.geteuid()==0,"EXPLICIT_ROOT_CAPTURE_REQUIRED")
    os.umask(0o077)
    WORK=Path(tempfile.mkdtemp(prefix="sport-a02d1.",dir="/var/backups"))
    marker("A02D1_WORK="+str(WORK))
    check(not run(["git","-C",str(ROOT),"status","--porcelain","--untracked-files=all"],name="git-status"),"DIRTY_CHECKOUT")
    run(["git","-C",str(ROOT),"merge-base","--is-ancestor",BASE,"HEAD"],name="qualified-ancestor")
    check(not run(["git","-C",str(ROOT),"diff","--name-only",BASE,"HEAD","--","migrations","src","deploy","package.json","package-lock.json","Dockerfile"],name="qualified-code-diff"),"QUALIFIED_CODE_CHANGED")
    (WORK/"manifest.json").write_text(json.dumps(m,indent=2)+"\n")
    if args.resume_backup is not None:
        directory=args.resume_backup
        check(directory.is_absolute() and directory.parent==Path("/var/backups")
              and re.fullmatch(r"sport-a02d1\.[a-z0-9_-]+",directory.name)
              and directory.resolve()==directory,"RESUME_PATH_INVALID")
        STAGE="RESUME_VERIFY"
        backup,raw,version,dbsize,pgimage,source_mounts=verify_resume_archive(directory,args.backup_sha256,m)
        docker_root=Path(docker("info","--format","{{.DockerRootDir}}",name="docker-root"))
        check(docker_root.is_dir(),"DOCKER_ROOT_INVALID")
        check(min(df(WORK),df(docker_root))>=6*GIB+6*dbsize,"STORAGE_HEADROOM")
        check(available_mem()>=2560*1024**2,"RAM_HEADROOM")
        marker("A02D1_BACKUP=PASS_REUSED_VERIFIED_SNAPSHOT")
        marker("A02D1_BACKUP_SHA256="+args.backup_sha256)
        marker("A02D1_SOURCE_DATABASE_BYTES="+str(dbsize))
        # Deliberately do not discover or connect to live containers. No new
        # production capture; only the private archived data are used.
        MONITOR=threading.Thread(target=monitor,args=(docker_root,),daemon=True);MONITOR.start()
        rehearse(None,version,m,backup,raw,docker_root,
                 captured_image=pgimage,captured_mounts=source_mounts)
        return
    lock_path=Path("/run/lock/hetzner-postgres-offsite.lock")
    check(lock_path.is_file(),"BACKUP_LOCK_NOT_FOUND")
    with lock_path.open("r+") as lock:
        try: fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError: raise Hold("POSTGRES_BACKUP_BUSY")
        check(run(["systemctl","is-active","hetzner-postgres-offsite.timer"],name="backup-timer")=="active","OFFSITE_TIMER_INACTIVE")
        state=run(["systemctl","is-active","hetzner-postgres-offsite.service"],name="backup-service",ok=(0,3))
        check(state=="inactive","POSTGRES_BACKUP_SERVICE_BUSY")
        app=discover("sport-athlete-management-app")
        pg=discover("postgres-prod")
        check(app!=pg,"CONTAINER_COLLISION")
        version,dbsize=verify_live(app,pg,m)
        docker_root=Path(docker("info","--format","{{.DockerRootDir}}",name="docker-root"))
        check(docker_root.is_dir(),"DOCKER_ROOT_INVALID")
        required=6*GIB+6*dbsize
        check(min(df(WORK),df(docker_root))>=required,"STORAGE_HEADROOM")
        check(available_mem()>=2560*1024**2,"RAM_HEADROOM")
        marker("A02D1_PREFLIGHT=PASS_PG"+str(version))
        marker("A02D1_SOURCE_DATABASE_BYTES="+str(dbsize))
        MONITOR=threading.Thread(target=monitor,args=(docker_root,),daemon=True);MONITOR.start()
        STAGE="CAPTURE"
        backup,raw=capture(pg,m)
    rehearse(pg,version,m,backup,raw,docker_root)

def rehearse(pg,version,m,backup,raw,docker_root, *, captured_image=None,captured_mounts=None):
    global STAGE
    STAGE="ISOLATED_RESTORE"
    start_isolated(pg,version,captured_image=captured_image,captured_mounts=captured_mounts)
    restore(backup,m,raw)
    STAGE="NORMALIZED_BASELINE"
    marker("A02D1_NORMALIZED_BASELINE_BUDGET=600s_per_statement_1800s_total")
    baseline=read_snapshot(iso_psql(),normalized=True,shapes=True,name="restored-normalized")
    legacy=validate(baseline,m[:-1],shapes=True)
    check(legacy>0,"NO_LEGACY_VALUES")
    seq=sequence_state("sequence-before")
    marker("A02D1_LEGACY_VALUES="+str(legacy))
    before=current_stats("stats-before")
    STAGE="OWNER_MIGRATION"
    out=run(iso_psql()+["-1","-f","-"],data=apply_sql(m),limit=360,name="owner-migrate")
    check("A02D1_LEDGER_APPLY=PASS" in out,"OWNER_MIGRATION_MARKER")
    marker("A02D1_OWNER_MIGRATION=PASS")
    STAGE="POSTFLIGHT"
    after=read_snapshot(iso_psql(),shapes=True,name="post-migration")
    validate(after,m,shapes=True,constraints=True)
    check(comparison(after)==comparison(baseline),"SEMANTIC_OR_ACL_MISMATCH")
    check(sequence_state("sequence-after")==seq,"SEQUENCE_MUTATION")
    out=run(iso_psql()+["-f","-"],data=(ROOT/"deploy/postgres/03-verify-runtime.psql").read_bytes(),name="runtime-acl")
    check("SPORT_DB_RUNTIME_ACL=PASS" in out and "SPORT_DB_MIGRATOR_LOGIN=DISABLED" in out and "SPORT_DB_RUNTIME_LOGIN=DISABLED" in out,"RESTORED_RUNTIME_ACL_INVALID")
    marker("A02D1_SEMANTIC_EQUIVALENCE=PASS_26_TABLES_33_FIELDS")
    marker("A02D1_RUNTIME_ACL=PASS")
    # Check the role can actually read the migrated JSONB types without login.
    runtime=run(iso_psql(),data=("BEGIN READ ONLY; SET LOCAL ROLE sport_athlete_app; "
        "SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM public.activities WHERE jsonb_typeof(canonical_summary_json)<>\'object\') "
        "AND NOT EXISTS(SELECT 1 FROM public.activity_sources WHERE jsonb_typeof(samples_json)<>\'array\') "
        "THEN \'A02D1_RUNTIME_READ=PASS\' ELSE \'A02D1_RUNTIME_READ=HOLD\' END; COMMIT;").encode(),name="runtime-native-read")
    check(runtime=="A02D1_RUNTIME_READ=PASS","RUNTIME_READ_FAILED")
    marker(runtime)
    STAGE="REPLAY"
    out=run(iso_psql()+["-1","-f","-"],data=apply_sql(m),limit=60,name="owner-replay")
    check("A02D1_LEDGER_REPLAY=PASS" in out,"REPLAY_MARKER")
    replay=read_snapshot(iso_psql(),shapes=True,name="post-replay")
    check(sorted(replay)==sorted(after) and sequence_state("sequence-replay")==seq,"REPLAY_MUTATION")
    marker("A02D1_IDEMPOTENCE=PASS")
    STAGE="RESOURCE_GATE"
    end=current_stats("stats-after")
    STOP.set()
    if MONITOR: MONITOR.join(timeout=3)
    resources(docker_root,before,end)
    STAGE="COMPLETE"

if __name__=="__main__":
    status=1
    try:
        main()
        status=0
    except Hold as exc:
        marker("A02D1_HOLD stage="+STAGE+" code="+str(exc))
    except subprocess.TimeoutExpired:
        marker("A02D1_HOLD stage="+STAGE+" code=COMMAND_TIMEOUT")
    except Exception as exc:
        marker("A02D1_HOLD stage="+STAGE+" code="+type(exc).__name__)
    finally:
        STOP.set()
        if MONITOR: MONITOR.join(timeout=3)
        if ISO_NAME and WORK and not ISO:
            try:
                candidate=docker("inspect","--format","{{.Id}}",ISO_NAME,name="cleanup-discovery")
                if re.fullmatch(r"[0-9a-f]{64}",candidate): ISO=candidate
            except Exception: pass
        if ISO and WORK:
            try:
                label=docker("inspect","--format",'{{index .Config.Labels "sam.rehearsal"}}',ISO,name="cleanup-identity")
                check(label==WORK.name,"CLEANUP_IDENTITY_MISMATCH")
                docker("rm","-fv",ISO,name="isolated-cleanup",limit=60)
                marker("A02D1_ISOLATED_CLEANUP=PASS")
            except Exception:
                marker("A02D1_ISOLATED_CLEANUP=HOLD")
                status=1
        if WORK:
            (WORK/"timings.json").write_text(json.dumps(TIMINGS,indent=2,sort_keys=True)+"\n")
            marker("A02D1_TIMINGS="+json.dumps(TIMINGS,sort_keys=True,separators=(",",":")))
            marker("A02D1_REPORT_DIRECTORY="+str(WORK))
            marker("SPORT_ANALYTICS_A02D1="+("PASS_LOCAL_BACKUP_ISOLATED_REHEARSAL" if status==0 and STAGE=="COMPLETE" else "HOLD"))
    sys.exit(status)
