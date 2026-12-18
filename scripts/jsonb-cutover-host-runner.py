#!/usr/bin/env python3
"""Read-only admission and explicitly approved phase runner. No default write.
Never generates its own approvals, disables fences, merges, deploys or uploads.
"""
import argparse, importlib.util, json, os, re, stat, sys, tempfile, threading, time
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def load(name,file):
    spec=importlib.util.spec_from_file_location(name,ROOT/"scripts"/file)
    mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod);return mod
a=load("adapter","jsonb-cutover-shared-adapter.py");r=a.r
inv=load("inventory","jsonb-cutover-readonly-inventory.py")
def check(v,c):a.check(v,c)
def emit(k,v):print(k+"="+json.dumps(v,sort_keys=True,separators=(",",":")),flush=True)

def validate_admission(e):
    check(e.get("candidate")==a.CANDIDATE and e.get("candidate_tree")==a.CANDIDATE_TREE,"ADMISSION_CANDIDATE")
    check(e.get("old_revision") in a.REVIEWED_OLD_REVISIONS,"LIVE_REVISION_NOT_REVIEWED")
    check(re.fullmatch(r"sha256:[a-f0-9]{64}",e.get("old_image","")),"LIVE_IMAGE_FORMAT")
    check(e["old_revision"]!=a.OLD_REVISION or e["old_image"]==a.OLD_IMAGE,"OLD_IMAGE_MISMATCH")
    check(re.fullmatch(r"[a-f0-9]{64}",e.get("container","")) and re.fullmatch(r"sha256:[a-f0-9]{64}",e.get("image","")),"PG_PIN_FORMAT")
    check(re.fullmatch(r"[0-9]{10,25}",e.get("system_identifier","")) and re.fullmatch(r"[0-9]{1,10}",e.get("source_oid","")),"PG_DB_PIN_FORMAT")
    check(e.get("ledger_012") is True and e.get("runtime_target") is True and e.get("source_metadata_supported") is True,"ADMISSION_DATABASE")
    check(e.get("flags_safe") is True and e.get("stage_collisions")==0,"ADMISSION_SCOPE")

def workspace(path):
    check(os.geteuid()==0 and os.environ.get("GITHUB_ACTIONS")!="true","PRODUCTION_ROOT_REQUIRED")
    check(path.parent==Path("/var/backups") and re.fullmatch(r"sport-cutover\.[a-z0-9_-]+",path.name) and path.resolve()==path,"PRODUCTION_WORK_REQUIRED")
    s=path.lstat();check(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not(s.st_mode&0o077),"PRIVATE_EVIDENCE_DIRECTORY_REQUIRED")
    r.WORK=path

def capture_admission(path):
    workspace(path)
    check(not (path/"admission.json").exists(),"ADMISSION_EXISTS")
    app=inv.one(inv.APP);pg=inv.one("postgres-prod")
    old_ref=inv.run(inv.D+["inspect","--format","{{.Config.Image}}",app])
    old_rev=old_ref.rsplit(":",1)[-1]
    old_image=inv.run(inv.D+["inspect","--format","{{.Image}}",app])
    pg_image=inv.run(inv.D+["inspect","--format","{{.Image}}",pg])
    fields=inv.psql(pg,"sport_athlete","SELECT system_identifier::text||'|'||(SELECT oid::text FROM pg_database WHERE datname=current_database())||'|'||current_setting('server_version_num')||'|'||pg_is_in_recovery()::text FROM pg_control_system();").split("|")
    check(len(fields)==4 and fields[2:] == ["180006","false"],"PG_VERSION_OR_PRIMARY")
    meta=json.loads(inv.psql(pg,"sport_athlete",a.DB_METADATA_SQL))
    supported=True
    try:a.check_metadata(meta)
    except r.Hold:supported=False
    actual=inv.psql(pg,"sport_athlete","SELECT migration_name||'|'||sha256 FROM public.schema_migrations ORDER BY migration_name;").splitlines()
    expected=[n+"|"+h for n,h in r.manifest()[:-1]]
    # Connect from the running app with its actual credential, read-only.
    js="""import postgres from 'postgres';let s;try{s=postgres(process.env.DATABASE_URL,{max:1,connect_timeout:5,prepare:false});let v=await s.begin(async t=>{await t.unsafe('SET TRANSACTION READ ONLY');return t.unsafe("SELECT current_database() db,current_user AS role,inet_server_addr()::text addr");});console.log(JSON.stringify(v[0]));}catch{process.exitCode=1;}finally{if(s)await s.end({timeout:5});}"""
    target=json.loads(inv.run(inv.D+["exec","-w","/app",app,"node","--input-type=module","-e",js]))
    ips=inv.run(inv.D+["inspect","--format","{{range .NetworkSettings.Networks}}{{.IPAddress}} {{.GlobalIPv6Address}} {{end}}",pg]).split()
    target_ok=target.get("db")=="sport_athlete" and target.get("role")=="sport_athlete_app" and str(target.get("addr")).split("/")[0] in ips
    keys=["GARMIN_MANUAL_IMPORT_ENABLED","GARMIN_SCHEDULED_SYNC_ENABLED","GARMIN_PRODUCTION_RELEASE_ENABLED","GARMIN_SYNC_CONTROL_ENABLED","GARMIN_WELLNESS_PROBE_ENABLED"]
    flags=json.loads(inv.run(inv.D+["exec",app,"node","-e","const k="+json.dumps(keys)+";console.log(JSON.stringify(Object.fromEntries(k.map(x=>[x,process.env[x]===undefined?'unset':process.env[x]==='false'?'false':process.env[x]==='true'?'true':'other']))))"]))
    collisions=int(inv.psql(pg,"postgres","SELECT count(*) FROM pg_database WHERE datname IN ('sport_athlete_rb_stage','sport_athlete_rb_quarantine');"))
    e={"candidate":a.CANDIDATE,"candidate_tree":a.CANDIDATE_TREE,"old_revision":old_rev if re.fullmatch(r"[a-f0-9]{40}",old_rev) else "UNKNOWN","old_image":old_image,
       "container":pg,"image":pg_image,"system_identifier":fields[0],"source_oid":fields[1],"ledger_012":actual==expected,"runtime_target":target_ok,
       "source_metadata_supported":supported,"flags_safe":all(v=="false" or (k=="GARMIN_WELLNESS_PROBE_ENABLED" and v=="unset") for k,v in flags.items()),"stage_collisions":collisions,"captured_epoch":int(time.time())}
    # Recheck source identity after the inventory. No mutation.
    check(inv.one(inv.APP)==app and inv.one("postgres-prod")==pg,"ADMISSION_CONTAINER_CHANGED")
    emit("A02D21_LIVE",{"old_revision":e["old_revision"],"old_image":old_image,"ledger_012":e["ledger_012"],"runtime_target":target_ok,"source_metadata_supported":supported,"stage_collisions":collisions})
    emit("A02D21_GARMIN_FLAGS",flags)
    emit("A02D21_DB_METADATA_CLASS",{"encoding":meta["encoding"],"provider":meta["provider"],"default_tablespace":meta["tablespace"]=="pg_default","settings_count":meta["settings"],"comment_present":meta["comment"] is not None,"security_labels":meta["security_labels"]})
    validate_admission(e)
    a.durable_json(path/"admission.json",e)
    emit("A02D21_ADMISSION_SHA256",a.sha(path/"admission.json"))
    print("A02D21_ADMISSION=PASS_CAPTURE_ONLY",flush=True)

def read_evidence(path,digest):
    check(re.fullmatch(r"[a-f0-9]{64}",digest or ""),"ADMISSION_SHA_REQUIRED")
    p=r.private_file(path/"admission.json")
    check(a.sha(p)==digest,"ADMISSION_SHA_MISMATCH")
    e=json.loads(p.read_text());validate_admission(e);return e

def execute_phase(t,action,prepared_sha=None):
    if action=="prepare":
        obj=a.Adapter(t);obj.prepare()
        emit("A02D21_PREPARED",{"prepared_sha256":obj.prepared_sha,"archive_sha256":obj.backup_sha,"stage_oid":obj.stage_oid})
        return "PREPARED"
    check(action in ("classify","migrate","rollback"),"ACTION_SCOPE")
    obj=a.Adapter.resume(t,prepared_sha)
    if action=="classify":return "ABORTED_012" if obj.phase=="PREPARED" else obj.phase
    if action=="migrate":return obj.migrate()
    return obj.rollback()

def validate_phase_args(args):
    check(args.action in ("prepare","classify","migrate","rollback"),"ACTION_SCOPE")
    check(args.work is not None and args.confirm=="SPORT_CUTOVER_"+args.action.upper(),"EXPLICIT_PHASE_CONFIRMATION_REQUIRED")
    check(re.fullmatch(r"[a-f0-9]{64}",args.admission_sha256 or ""),"ADMISSION_SHA_REQUIRED")
    check(re.fullmatch(r"[a-f0-9]{40}",args.deployment_pin or ""),"DEPLOYMENT_PIN_REQUIRED")
    check((args.prepared_sha256 is not None)==(args.action!="prepare"),"PREPARED_EVIDENCE_ARGUMENT")
    if args.prepared_sha256 is not None:
        check(re.fullmatch(r"[a-f0-9]{64}",args.prepared_sha256),"PREPARED_SHA_FORMAT")

def main():
    p=argparse.ArgumentParser()
    p.add_argument("action",choices=("inventory","prepare","classify","migrate","rollback"))
    p.add_argument("--work",type=Path)
    p.add_argument("--admission-sha256")
    p.add_argument("--prepared-sha256")
    p.add_argument("--deployment-pin")
    p.add_argument("--confirm")
    args=p.parse_args()
    check(os.geteuid()==0 and os.environ.get("GITHUB_ACTIONS")!="true","PRODUCTION_ROOT_REQUIRED")
    os.umask(0o077)
    if args.action=="inventory":
        check(not any((args.work,args.admission_sha256,args.prepared_sha256,args.deployment_pin,args.confirm)),"INVENTORY_ARGUMENTS")
        path=Path(tempfile.mkdtemp(prefix="sport-cutover.",dir="/var/backups"))
        print("A02D21_WORK="+str(path),flush=True)
        # No admission receipt if the established Coolify inventory fails.
        inv.main()
        capture_admission(path)
        return
    validate_phase_args(args)
    workspace(args.work)
    e=read_evidence(args.work,args.admission_sha256)
    check(not r.run(["git","-C",str(ROOT),"status","--porcelain","--untracked-files=all"],name="runner-clean"),"DIRTY_CHECKOUT")
    r.run(["git","-C",str(ROOT),"merge-base","--is-ancestor",a.CANDIDATE,"HEAD"],name="runner-ancestor")
    check(not r.run(["git","-C",str(ROOT),"diff","--name-only",a.CANDIDATE,"HEAD","--","migrations","src","deploy","package.json","package-lock.json","Dockerfile"],name="runner-diff"),"QUALIFIED_CODE_CHANGED")
    docker_root=Path(r.docker("info","--format","{{.DockerRootDir}}",name="runner-docker-root"))
    check(docker_root.is_dir() and r.available_mem()>=2560*1024**2 and min(r.df(args.work),r.df(docker_root))>=6*r.GIB,"RUNNER_HEADROOM")
    r.MONITOR=threading.Thread(target=r.monitor,args=(docker_root,),daemon=True);r.MONITOR.start()
    try:
        with a.Lease(a.CANONICAL_LOCK) as lease:
            t=a.ProductionTarget(e["container"],e["image"],e["system_identifier"],e["source_oid"],lease,args.deployment_pin,e["old_revision"],e["old_image"])
            state=execute_phase(t,args.action,args.prepared_sha256)
            emit("A02D21_PHASE_RESULT",state)
            check(state=={"prepare":"PREPARED","migrate":"COMMITTED_013","rollback":"RESTORED_012"}.get(args.action,state) and state not in ("UNKNOWN_HOLD","SWAP_ABORTED"),"PHASE_NOT_ACCEPTED")
    finally:
        r.STOP.set();r.MONITOR.join(timeout=3)
    print("A02D21_RUNNER=PASS_PHASE_ONLY",flush=True)

if __name__=="__main__":
    try:main()
    except Exception as exc:
        # Never output an SQL payload, credential or private diagnostic.
        print("A02D21_RUNNER=HOLD_"+(str(exc) if isinstance(exc,r.Hold) else type(exc).__name__),flush=True)
        sys.exit(1)
