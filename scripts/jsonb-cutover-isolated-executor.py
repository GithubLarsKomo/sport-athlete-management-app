#!/usr/bin/env python3
"""Isolated executor and post-COMMIT recovery qualification. No production mode.
All database-changing calls are restricted to the helper's fresh network-none
container. Production target/fresh capture adapters require separate approval.
"""
import importlib.util
import hashlib
import argparse
import json
import os
import sys
import tempfile
import threading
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


def run_archive(directory,sha,m,docker_root):
    backup,raw,version,dbsize,pgimage,mounts=r.verify_resume_archive(directory,sha,m)
    r.check(min(r.df(r.WORK),r.df(docker_root))>=6*r.GIB+10*dbsize,"EXECUTOR_STORAGE_HEADROOM")
    r.check(r.available_mem()>=2560*1024**2,"EXECUTOR_RAM_HEADROOM")
    print("A02D2_ARCHIVE=PASS_VERIFIED_REUSE",flush=True)
    r.start_isolated(None,version,captured_image=pgimage,captured_mounts=mounts)
    r.restore(backup,m,raw)
    execute(backup,raw,m)
    with backup.open("rb") as f:r.check(hashlib.file_digest(f,"sha256").hexdigest()==sha,"SOURCE_ARCHIVE_CHANGED")
    peak=int(r.docker("exec",r.ISO,"cat","/sys/fs/cgroup/memory.peak",name="executor-memory-peak"))
    events=dict((k,int(v)) for k,v in (x.split() for x in r.docker("exec",r.ISO,"cat","/sys/fs/cgroup/memory.events",name="executor-memory-events").splitlines()))
    oom=r.docker("inspect","--format","{{.State.OOMKilled}}",r.ISO,name="executor-oom")
    metrics={"peak_bytes":peak,"limit_bytes":r.MEM_LIMIT,"oom":events.get("oom"),"oom_kill":events.get("oom_kill"),**r.RESOURCE}
    print("A02D2_EXECUTOR_RESOURCES="+json.dumps(metrics,sort_keys=True,separators=(",",":")),flush=True)
    r.check(oom=="false" and events.get("oom")==events.get("oom_kill")==0,"EXECUTOR_OOM")
    r.check(peak<r.MEM_LIMIT*.90,"EXECUTOR_MEMORY_HEADROOM")
    r.check(not r.ABORT.is_set() and not r.RESOURCE.get("monitor_error"),"EXECUTOR_HOST_HEADROOM")
    r.check(r.RESOURCE.get("host_available_bytes",0)>=512*1024**2 and min(r.RESOURCE.get("backup_fs_free_bytes",0),r.RESOURCE.get("docker_fs_free_bytes",0))>=4*r.GIB,"EXECUTOR_RESOURCE_GATE")
    print("A02D2_EXECUTOR_RESOURCE_GATE=PASS",flush=True)

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--resume-backup",type=Path,required=True)
    parser.add_argument("--backup-sha256",required=True)
    args=parser.parse_args()
    r.check(os.geteuid()==0,"ROOT_REQUIRED")
    os.umask(0o077)
    directory=args.resume_backup
    r.check(directory.is_absolute() and directory.parent==Path("/var/backups") and re.fullmatch(r"sport-a02d1\.[a-z0-9_-]+",directory.name) and directory.resolve()==directory,"RESUME_PATH_INVALID")
    r.WORK=Path(tempfile.mkdtemp(prefix="sport-a02d2b0.",dir="/var/backups"))
    print("A02D2_REPORT_DIRECTORY="+str(r.WORK),flush=True)
    r.check(not r.run(["git","-C",str(r.ROOT),"status","--porcelain","--untracked-files=all"],name="executor-git-status"),"DIRTY_CHECKOUT")
    base="d99fe43f7dbef4b0064f377f6c7bf33ddb313b47"
    r.run(["git","-C",str(r.ROOT),"merge-base","--is-ancestor",base,"HEAD"],name="executor-ancestor")
    r.check(not r.run(["git","-C",str(r.ROOT),"diff","--name-only",base,"HEAD","--","migrations","src","deploy","package.json","package-lock.json","Dockerfile"],name="executor-code-diff"),"QUALIFIED_CODE_CHANGED")
    m=r.manifest();r.migration_sql()
    docker_root=Path(r.docker("info","--format","{{.DockerRootDir}}",name="executor-docker-root"))
    r.check(docker_root.is_dir(),"DOCKER_ROOT_INVALID")
    r.MONITOR=threading.Thread(target=r.monitor,args=(docker_root,),daemon=True);r.MONITOR.start()
    run_archive(directory,args.backup_sha256,m,docker_root)

if __name__=="__main__":
    status=1
    try:
        main()
        status=0
    except r.Hold as exc:
        print("A02D2_EXECUTOR_HOLD="+str(exc),flush=True)
    except Exception as exc:
        print("A02D2_EXECUTOR_HOLD="+type(exc).__name__,flush=True)
    finally:
        r.STOP.set()
        if r.MONITOR:r.MONITOR.join(timeout=3)
        if r.WORK:
            try:
                # The only cleanup candidates are the unique isolated container
                # created by this invocation and its anonymous volumes.
                if r.ISO_NAME and not r.ISO:
                    try:
                        candidate=r.docker("inspect","--format","{{.Id}}",r.ISO_NAME,name="cleanup-discovery")
                        if re.fullmatch(r"[a-f0-9]{64}",candidate):r.ISO=candidate
                    except Exception:pass
                if r.ISO:
                    label=r.docker("inspect","--format",'{{.HostConfig.NetworkMode}}|{{index .Config.Labels "sam.rehearsal"}}',r.ISO,name="cleanup-identity")
                    r.check(label=="none|"+r.WORK.name,"CLEANUP_IDENTITY")
                    r.docker("rm","-fv",r.ISO,name="isolated-cleanup",limit=60)
                    print("A02D2_EXECUTOR_CLEANUP=PASS",flush=True)
                stage=r.WORK/"rollback-stage.dump"
                if stage.exists():stage.unlink()
            except Exception:
                print("A02D2_EXECUTOR_CLEANUP=HOLD",flush=True)
                status=1
            (r.WORK/"timings.json").write_text(json.dumps(r.TIMINGS,indent=2,sort_keys=True)+"\n")
            print("A02D2_EXECUTOR_TIMINGS="+json.dumps(r.TIMINGS,sort_keys=True,separators=(",",":")),flush=True)
        print("SPORT_ANALYTICS_A02D2B0_EXECUTOR="+("PASS_ARCHIVED_DATA_ISOLATED" if status==0 else "HOLD"),flush=True)
    sys.exit(status)
