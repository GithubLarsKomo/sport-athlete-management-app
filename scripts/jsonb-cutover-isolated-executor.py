#!/usr/bin/env python3
"""Isolated executor and post-COMMIT recovery qualification. No production mode.
All database-changing calls are restricted to the helper's fresh network-none
container. Production target/fresh capture adapters require separate approval.
"""
import importlib.util
import hashlib
from pathlib import Path
import re
import subprocess
import time

spec=importlib.util.spec_from_file_location("cutover",Path(__file__).with_name("jsonb-cutover-transaction.py"))
cutover=importlib.util.module_from_spec(spec);spec.loader.exec_module(cutover)
r=cutover.r
STAGE="sport_athlete_rb_stage"
QUARANTINE="sport_athlete_rb_quarantine"
NAMES={r.DB,STAGE,QUARANTINE,"postgres"}

def require_isolated():
    r.check(r.ISO and re.fullmatch(r"[a-f0-9]{64}",r.ISO),"ISOLATED_TARGET_REQUIRED")
    r.check(r.docker("inspect","--format",'{{.HostConfig.NetworkMode}}|{{index .Config.Labels "sam.rehearsal"}}',r.ISO,name="executor-identity")=="none|"+r.WORK.name,"ISOLATED_TARGET_IDENTITY")
    r.check(r.docker("inspect","--format","{{json .HostConfig.PortBindings}}",r.ISO,name="executor-ports") in ("null","{}"),"ISOLATED_TARGET_PORTS")

def command(db):
    r.check(db in NAMES,"DATABASE_NAME_INVALID")
    return r.DOCKER+["exec","-i",r.ISO,"psql","-X","-w","-qAt","-v","ON_ERROR_STOP=1","-U","postgres","-d",db]

def sql(db,body,name,limit=60):
    require_isolated()
    return r.run(command(db),data=body.encode(),name=name,limit=limit)

def snap(db,name,normalized=False,shapes=False):
    require_isolated()
    return r.run(command(db),data=r.session_sql(r.snapshot_sql(normalized,shapes),statement_seconds=600),name=name,limit=1800).splitlines()

def seq(db,name):
    return sql(db,"SELECT last_value||'|'||is_called::text FROM public.audit_log_id_seq;",name)

def dbmeta(db,name):
    # Compare database-level settings without including DB name, OID, frozen XID,
    # physical size or any configuration values in the printed report.
    body="""SELECT encode(sha256(convert_to(jsonb_build_object(
      'owner',pg_get_userbyid(d.datdba),'encoding',d.encoding,'locale_provider',d.datlocprovider,
      'collate',d.datcollate,'ctype',d.datctype,'locale',d.datlocale,'rules',d.daticurules,
      'collation_version',d.datcollversion,'connlimit',d.datconnlimit,'allowconn',d.datallowconn,
      'tablespace',(SELECT spcname FROM pg_tablespace WHERE oid=d.dattablespace),
      'acl',coalesce((SELECT jsonb_agg(x::text ORDER BY x::text COLLATE "C") FROM unnest(d.datacl) x),'null'::jsonb),
      'settings',coalesce((SELECT jsonb_agg(jsonb_build_array(CASE WHEN s.setrole=0 THEN '' ELSE pg_get_userbyid(s.setrole) END,s.setconfig) ORDER BY s.setrole) FROM pg_db_role_setting s WHERE s.setdatabase=d.oid),'null'::jsonb)
      )::text,'UTF8')),'hex') FROM pg_database d WHERE datname=current_database();"""
    v=sql(db,body,name)
    r.check(re.fullmatch(r"[a-f0-9]{64}",v),"DATABASE_METADATA_INVALID")
    return v

def fence():
    require_isolated()
    result=sql("postgres","""SELECT CASE WHEN
      (SELECT count(*) FROM pg_roles WHERE rolname IN ('sport_athlete_app','sport_athlete_migrator') AND NOT rolcanlogin AND NOT rolsuper)=2
      AND NOT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname IN ('sport_athlete','sport_athlete_rb_stage','sport_athlete_rb_quarantine') AND backend_type='client backend')
      AND NOT EXISTS(SELECT 1 FROM pg_prepared_xacts WHERE database IN ('sport_athlete','sport_athlete_rb_stage','sport_athlete_rb_quarantine'))
      THEN 'PASS' ELSE 'HOLD' END;""","executor-fence")
    r.check(result=="PASS","EXECUTOR_FENCE")

def restore_archive(path,name):
    require_isolated()
    start=time.monotonic()
    with path.open("rb") as f,(r.WORK/(name+".stderr")).open("wb") as err:
        with subprocess.Popen(r.DOCKER+["exec","-i",r.ISO,"pg_restore","--exit-on-error","--create","-U","postgres","-d","postgres"],stdin=f,stdout=subprocess.DEVNULL,stderr=err) as p:
            try:
                while p.poll() is None:
                    r.check(not r.ABORT.is_set(),"RESOURCE_EMERGENCY_ABORT")
                    if time.monotonic()-start>600: raise subprocess.TimeoutExpired("pg_restore",600)
                    time.sleep(.5)
            except BaseException:
                p.terminate()
                try:p.wait(timeout=5)
                except subprocess.TimeoutExpired:p.kill();p.wait()
                raise
            r.check(p.returncode==0,"STAGE_RESTORE_FAILED")
    r.TIMINGS[name]=round(time.monotonic()-start,3)

def inventory():
    return sql("postgres","SELECT datname||'|'||datallowconn::text FROM pg_database WHERE datname IN ('sport_athlete','sport_athlete_rb_stage','sport_athlete_rb_quarantine') ORDER BY datname;","executor-inventory").splitlines()

def execute(backup,raw,m):
    """The actual transaction and recovery SQL are run only in a fenced clone."""
    require_isolated()
    fence()
    r.check(inventory()==["sport_athlete|true"],"DATABASE_NAME_COLLISION")
    baseline=snap(r.DB,"executor-raw")
    r.validate(baseline,m[:-1])
    r.restore_equivalence(raw,baseline)
    sequence=seq(r.DB,"executor-sequence-before")
    metadata=dbmeta(r.DB,"executor-dbmeta-before")
    # Prepare a staged archive using the verified restored clone, not by text
    # replacement of pg_restore output. Rename, dump with --create, rename back.
    sql("postgres","ALTER DATABASE sport_athlete RENAME TO sport_athlete_rb_stage;","stage-rename")
    stage_archive=r.WORK/"rollback-stage.dump"
    require_isolated()
    r.run(r.DOCKER+["exec","-i",r.ISO,"pg_dump","-w","-U","postgres","-d",STAGE,"--format=custom","--create","--compress=6"],output=stage_archive,name="stage-dump",limit=600)
    with stage_archive.open("rb") as f: stage_sha=hashlib.file_digest(f,"sha256").hexdigest()
    sql("postgres","ALTER DATABASE sport_athlete_rb_stage RENAME TO sport_athlete;","stage-rename-back")
    with stage_archive.open("rb") as f:r.check(hashlib.file_digest(f,"sha256").hexdigest()==stage_sha,"STAGE_ARCHIVE_HASH")
    restore_archive(stage_archive,"stage-restore")
    r.check(sorted(snap(STAGE,"stage-raw"))==sorted(baseline),"STAGE_RAW_MISMATCH")
    r.check(seq(STAGE,"stage-sequence")==sequence and dbmeta(STAGE,"stage-dbmeta")==metadata,"STAGE_METADATA_MISMATCH")
    sql("postgres","ALTER DATABASE sport_athlete_rb_stage WITH ALLOW_CONNECTIONS false;","stage-fence")
    fence()
    print("A02D2_STAGE_RESTORE=PASS_DATA_ACL_SEQUENCE_DB_SETTINGS",flush=True)
    expected=snap(r.DB,"executor-semantic-before",True,True)
    r.validate(expected,m[:-1],shapes=True)
    r.check(sorted(snap(r.DB,"executor-raw-before"))==sorted(baseline),"EXECUTOR_BASELINE_CHANGED")
    tx=cutover.build_transaction(baseline,m)
    out=sql(r.DB,tx,"executor-migrate",limit=1800)
    r.check("A02D2_TX_PRECOMMIT=PASS" in out and "A02D2_TX_COMMIT=PASS" in out,"EXECUTOR_COMMIT_UNCERTAIN")
    after=snap(r.DB,"executor-postcommit",shapes=True)
    r.validate(after,m,shapes=True,constraints=True)
    r.check(r.comparison(expected)==r.comparison(after),"EXECUTOR_SEMANTIC_MISMATCH")
    r.check(seq(r.DB,"executor-sequence-after")==sequence and dbmeta(r.DB,"executor-dbmeta-after")==metadata,"EXECUTOR_METADATA_MISMATCH")
    print("A02D2_EXECUTOR_COMMIT=PASS_INDEPENDENT_POSTFLIGHT",flush=True)
    fence()
    # Quarantine without deletion. Test a fault after first rename, then the
    # exact swap transaction. Runtime remains NOLOGIN throughout.
    swap="""BEGIN;
    SET LOCAL lock_timeout='5s';
    SET LOCAL statement_timeout='15s';
    ALTER DATABASE sport_athlete WITH ALLOW_CONNECTIONS false;
    ALTER DATABASE sport_athlete RENAME TO sport_athlete_rb_quarantine;
    ALTER DATABASE sport_athlete_rb_stage RENAME TO sport_athlete;
    ALTER DATABASE sport_athlete WITH ALLOW_CONNECTIONS true;
    COMMIT;"""
    failed=swap.replace("ALTER DATABASE sport_athlete_rb_stage RENAME TO sport_athlete;","DO $fault$ BEGIN RAISE EXCEPTION 'SYNTHETIC_SWAP_FAULT'; END $fault$;")
    try:
        sql("postgres",failed,"swap-fault")
    except r.Hold:
        r.check("SYNTHETIC_SWAP_FAULT" in (r.WORK/"swap-fault.stderr").read_text(),"SWAP_FAULT_UNCLASSIFIED")
    else: raise r.Hold("SWAP_FAULT_COMMITTED")
    r.check(inventory()==["sport_athlete|true","sport_athlete_rb_stage|false"],"SWAP_FAULT_STATE_CHANGED")
    r.check(sorted(snap(r.DB,"swap-fault-post"))==sorted([x for x in after if not x.startswith("shape|")]),"SWAP_FAULT_DATA_CHANGED")
    print("A02D2_SWAP_NEGATIVE=PASS_ATOMIC_RENAME_ROLLBACK",flush=True)
    fence()
    sql("postgres",swap,"swap-commit")
    r.check(inventory()==["sport_athlete|true","sport_athlete_rb_quarantine|false"],"SWAP_FINAL_STATE")
    restored=snap(r.DB,"swap-restored")
    r.validate(restored,m[:-1])
    r.check(sorted(restored)==sorted(baseline),"SWAP_RESTORE_DATA_MISMATCH")
    r.check(seq(r.DB,"swap-sequence")==sequence and dbmeta(r.DB,"swap-dbmeta")==metadata,"SWAP_RESTORE_METADATA")
    fence()
    print("A02D2_POSTCOMMIT_ROLLBACK=PASS_012_RESTORED_013_QUARANTINED",flush=True)
    # Check quarantine retained all 013 content, without granting runtime access.
    sql("postgres","ALTER DATABASE sport_athlete_rb_quarantine WITH ALLOW_CONNECTIONS true;","quarantine-inspect-enable")
    try:
        retained=snap(QUARANTINE,"quarantine-retained",shapes=True)
        r.check(sorted(retained)==sorted(after),"QUARANTINE_CONTENT_MISMATCH")
        r.check(seq(QUARANTINE,"quarantine-sequence")==sequence and dbmeta(QUARANTINE,"quarantine-dbmeta")==metadata,"QUARANTINE_METADATA_MISMATCH")
    finally:
        sql("postgres","ALTER DATABASE sport_athlete_rb_quarantine WITH ALLOW_CONNECTIONS false;","quarantine-inspect-disable")
    fence()
    print("A02D2_QUARANTINE_RETENTION=PASS",flush=True)
    print("A02D2_EXECUTOR=PASS_ISOLATED_ONLY",flush=True)
