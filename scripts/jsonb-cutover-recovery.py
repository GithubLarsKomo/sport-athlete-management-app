#!/usr/bin/env python3
"""Stage-aware recovery audit and scoped encrypted offsite verification.
Never prepare, migrate, reopen stage, release writers or change backup units.
Production run requires root, exact receipts, clean reviewed tree and explicit action.
Only sanitized markers are emitted; raw receipts/dumps/logs stay on host.
"""
import argparse, importlib.util, json, os, re, shlex, stat, subprocess, sys, tempfile, threading, time
from pathlib import Path
spec=importlib.util.spec_from_file_location("fence",Path(__file__).with_name("jsonb-cutover-writer-fence.py"))
f=importlib.util.module_from_spec(spec);spec.loader.exec_module(f)
a,r=f.a,f.r
FENCE_SHA="d3c95960327e2d948410aa91703e1cc6de455c9aea973580a25fd25d831a350f"
WORK=Path("/var/backups/sport-cutover.zqo15xjq")
REPO="rclone:gdrive-backup:Hetzner-Backups/schwachsinn/restic"
UNIT="hetzner-postgres-offsite.service"
TAG="sport-cutover-012"
FILES=("sport_athlete-012.dump","adapter-prepared.json","SHA256SUMS","admission.json","writer-fence.json","writer-fence-intent.json","ingress-fence.json","rollback-image.tar","image-receipt.json")
# Same historical query as role_catalog; only remove the one authorized stage.
HISTORICAL_SQL="""SELECT encode(sha256(convert_to(jsonb_build_object('roles',(SELECT jsonb_agg(CASE WHEN rolname='sport_athlete_app' THEN to_jsonb(p)-'rolcanlogin' ELSE to_jsonb(p) END ORDER BY oid) FROM pg_roles p),'db',(SELECT jsonb_agg(to_jsonb(d)-'datfrozenxid'-'datminmxid' ORDER BY oid) FROM pg_database d WHERE datname<>'sport_athlete_rb_stage'),'members',(SELECT jsonb_agg(to_jsonb(m) ORDER BY roleid,member,grantor) FROM pg_auth_members m))::text,'UTF8')),'hex');"""
def check(v,c):a.check(v,c)
def emit(k,v):print(k+"="+str(v),flush=True)
def load(p):return json.loads(r.private_file(p).read_text())
def hexid(v):return isinstance(v,str) and re.fullmatch(r"[a-f0-9]{64}",v) is not None
def check_ingress():
    check(load(WORK/"ingress-fence.json")==f.ingress_receipt(),"INGRESS_RECEIPT_DRIFT")
    f.verify_ingress_files(f.dynamic_dir());f.ingress_probe()
def prepared_audit(t,e,expected_prepared):
    receipt=load(WORK/"writer-fence.json")
    check(a.sha(WORK/"writer-fence.json")==FENCE_SHA and receipt["admission_sha256"]==f.EXPECTED_ADMISSION and receipt["image"]==e["old_image"] and all(receipt.get(k) is True for k in ("runtime_nologin","ingress_closed","operator_external_writers_frozen")),"FENCE_RECEIPT_MISMATCH")
    check(f.resume_intent(WORK,e,f.EXPECTED_ADMISSION)==receipt["catalog"],"FENCE_INTENT_MISMATCH")
    p=WORK/"adapter-prepared.json";prepared=load(p)
    check(hexid(expected_prepared) and a.sha(p)==expected_prepared,"PREPARED_SHA_MISMATCH")
    approvals=list(WORK.glob("consumed-prepare-*.json"))
    check(len(approvals)==1 and not (WORK/"approval-prepare.json").exists(),"PREPARE_APPROVAL_STATE")
    approval=load(approvals[0])
    # Prepare was approved with the OLD deployment pin, even when the
    # later migration target is pinned to the reviewed merged revision.
    a.approval_contract(approval,"prepare",{**t.pins(),"deployment_pin":e["old_revision"]})
    check(approvals[0].name=="consumed-prepare-"+approval["approval_id"]+".json","APPROVAL_IDENTITY")
    t.fence(t.source_oid,stage_oid=prepared["stage_oid"])
    emit("A02D22_STAGE_AWARE_FENCE","PASS")
    # Use original read-only query path to preserve timestamp serialization.
    check(f.inv.psql(e["container"],"postgres",HISTORICAL_SQL)==receipt["catalog"],"UNEXPECTED_HISTORICAL_CATALOG_DRIFT")
    emit("A02D22_CATALOG_DRIFT","PASS_STAGE_ONLY")
    obj=a.Adapter.resume(t,expected_prepared)
    check(obj.phase=="PREPARED","PREPARE_CLASSIFICATION_"+obj.phase)
    stage_sql=a.DB_METADATA_SQL.replace("datname=current_database()","datname='sport_athlete_rb_stage'")
    check(stage_sql!=a.DB_METADATA_SQL,"STAGE_METADATA_QUERY")
    actual=json.loads(t.sql("postgres",stage_sql,"recovery-stage-metadata",readonly=True))
    check(actual=={**prepared["metadata"],"allow":False},"SEALED_STAGE_METADATA_DRIFT")
    claim=t.sql(a.DB,"SELECT (NOT EXISTS(SELECT 1 FROM public.garmin_personal_bindings WHERE sync_state='running' OR sync_claim IS NOT NULL))::text;","recovery-claims",readonly=True)
    check(claim=="true","GARMIN_CLAIMS")
    t.fence(t.source_oid,stage_oid=prepared["stage_oid"])
    emit("A02D22_PREPARED_SHA256",expected_prepared)
    emit("A02D22_ARCHIVE_SHA256",obj.backup_sha)
    emit("A02D22_STAGE_OID",obj.stage_oid)
    emit("A02D22_PREPARE_RECOVERY","PASS_EXISTING_VERIFIED_STAGE")
    return obj,prepared,approvals[0]
def snapshot_id(rows,short,paths):
    check(isinstance(short,str) and re.fullmatch(r"[a-f0-9]{8,64}",short),"SNAPSHOT_ID_FORMAT")
    found=[x["id"] for x in rows if isinstance(x.get("id"),str) and x["id"].startswith(short) and set(x.get("paths",[]))==set(paths)]
    check(len(found)==1 and hexid(found[0]),"SNAPSHOT_SCOPE")
    return found[0]
def restic_env():
    data=r.run(["systemctl","show",UNIT,"--property=Environment","--value"],name="recovery-restic-env")
    env=dict(x.split("=",1) for x in shlex.split(data))
    keys=("HOME","RCLONE_CONFIG","RESTIC_REPOSITORY","RESTIC_PASSWORD_FILE")
    check(all(env.get(k) for k in keys) and env["HOME"]=="/root" and env["RESTIC_REPOSITORY"]==REPO,"RESTIC_REPOSITORY_DRIFT")
    check(env["RESTIC_PASSWORD_FILE"]=="/root/.config/restic/schwachsinn.pass" and env["RCLONE_CONFIG"]=="/root/.config/rclone/rclone.conf","RESTIC_CREDENTIAL_PATH_DRIFT")
    for k in ("RESTIC_PASSWORD_FILE","RCLONE_CONFIG"):r.private_file(Path(env[k]))
    for k in list(os.environ):
        if k.startswith(("RESTIC_","RCLONE_")):del os.environ[k]
    os.environ.update({k:env[k] for k in keys})
def offsite(t,e,obj,prepared,approval,root):
    check(not (WORK/"offsite-recovery.json").exists(),"OFFSITE_ALREADY_ACCEPTED")
    restic_env()
    files=[r.private_file(WORK/n) for n in FILES]+[r.private_file(approval)]
    hashes={p.name:a.sha(p) for p in files}
    check(hashes["sport_athlete-012.dump"]==obj.backup_sha and hashes["adapter-prepared.json"]==obj.prepared_sha,"LOCAL_PACKAGE_DRIFT")
    paths=list(map(str,files))
    check(min(r.df(WORK),r.df(root))>=6*r.GIB+3*sum(p.stat().st_size for p in files),"RECOVERY_DISK_HEADROOM")
    r.run(["restic","snapshots","--json","--latest","1"],limit=120,name="recovery-restic-access")
    upload=WORK/"offsite-upload.json"
    if upload.exists():
        record=load(upload)
        check(record.get("file_hashes")==hashes and record.get("prepared_sha256")==obj.prepared_sha,"UPLOAD_RECEIPT_DRIFT")
        short=record["snapshot_id"]
    else:
        out=r.run(["restic","backup","--json","--tag",TAG,"--",*paths],limit=3600,name="recovery-restic-backup")
        summaries=[x for x in map(json.loads,out.splitlines()) if x.get("message_type")=="summary"]
        check(len(summaries)==1,"RESTIC_SUMMARY")
        short=summaries[0]["snapshot_id"]
    rows=json.loads(r.run(["restic","snapshots","--json","--tag",TAG],limit=120,name="recovery-restic-snapshots"))
    sid=snapshot_id(rows,short,paths)
    if not upload.exists():a.durable_json(upload,{"snapshot_id":sid,"prepared_sha256":obj.prepared_sha,"file_hashes":hashes})
    emit("A02D22_OFFSITE_SNAPSHOT",sid)
    restored=Path(tempfile.mkdtemp(prefix="offsite-restored.",dir=WORK))
    r.run(["restic","restore",sid,"--target",str(restored),"--verify"],limit=3600,name="recovery-restic-download")
    recovered=restored/str(WORK).lstrip("/")
    for p in files:
        q=r.private_file(recovered/p.name)
        check(a.sha(q)==hashes[p.name] and a.sha(p)==hashes[p.name],"OFFSITE_HASH_MISMATCH")
    emit("A02D22_OFFSITE_HASHES","PASS_ALL_FILES")
    f.image_verify(recovered/"rollback-image.tar",e["old_image"])
    # Independent isolated SQL restore using only downloaded archive bytes.
    verify=Path(tempfile.mkdtemp(prefix="sport-offsite-verify.",dir=WORK))
    r.WORK=verify
    try:
        r.start_isolated(e["container"],180006)
        r.restore(recovered/"sport_athlete-012.dump",r.manifest(),prepared["source_raw"])
        check(r.sequence_state("offsite-sequence")=="sequence|"+prepared["sequence"],"OFFSITE_SEQUENCE")
        meta=json.loads(r.run(r.iso_psql(),data=r.session_sql(a.DB_METADATA_SQL),name="offsite-db-metadata"))
        check(meta==prepared["metadata"],"OFFSITE_DB_METADATA")
        peak=int(r.docker("exec",r.ISO,"cat","/sys/fs/cgroup/memory.peak",name="offsite-memory-peak"))
        counts=dict(line.split() for line in r.docker("exec",r.ISO,"cat","/sys/fs/cgroup/memory.events",name="offsite-memory-events").splitlines())
        check(peak<r.MEM_LIMIT*0.90 and int(counts["oom"])==0 and int(counts["oom_kill"])==0 and not r.ABORT.is_set() and not r.RESOURCE.get("monitor_error"),"OFFSITE_RESOURCE_GATE")
        emit("A02D22_OFFSITE_SQL_RESTORE","PASS_26_TABLES_ACL_SEQUENCE")
        emit("A02D22_OFFSITE_PEAK_BYTES",peak)
    finally:
        try:
            if r.ISO_NAME and not r.ISO:
                try:r.ISO=r.docker("inspect","--format","{{.Id}}",r.ISO_NAME,name="cleanup-discovery")
                except Exception:pass
            if r.ISO:
                label=r.docker("inspect","--format",'{{index .Config.Labels "sam.rehearsal"}}',r.ISO,name="cleanup-identity")
                check(label==verify.name,"ISOLATED_CLEANUP_IDENTITY")
                r.docker("rm","-fv",r.ISO,name="isolated-cleanup",limit=60)
                emit("A02D22_ISOLATED_CLEANUP","PASS")
        finally:r.WORK=WORK
    check_ingress()
    t.fence(t.source_oid,stage_oid=obj.stage_oid)
    check(obj.classify()=="ABORTED_012","POST_OFFSITE_CLASSIFICATION")
    check(f.inv.psql(e["container"],"postgres",HISTORICAL_SQL)==load(WORK/"writer-fence.json")["catalog"],"POST_OFFSITE_CATALOG_DRIFT")
    check(all(a.sha(p)==hashes[p.name] for p in files),"POST_OFFSITE_PACKAGE_DRIFT")
    check(not r.ABORT.is_set() and not r.RESOURCE.get("monitor_error"),"OFFSITE_HOST_RESOURCE_GATE")
    a.durable_json(WORK/"offsite-recovery.json",{"snapshot_id":sid,"prepared_sha256":obj.prepared_sha,"archive_sha256":obj.backup_sha,"fence_sha256":FENCE_SHA,"stage_oid":obj.stage_oid,"file_hashes":hashes,"remote_download_verified":True,"isolated_sql_restore_verified":True,"captured_epoch":int(time.time())})
    emit("A02D22_RECOVERY_SHA256",a.sha(WORK/"offsite-recovery.json"))
    emit("A02D22_RECOVERY","PASS_FRESH_STAGE_ENCRYPTED_OFFSITE_RESTORE")
def main():
    p=argparse.ArgumentParser()
    p.add_argument("action",choices=("audit","offsite"))
    p.add_argument("--prepared-sha256",required=True)
    p.add_argument("--confirm",required=True)
    args=p.parse_args()
    check(args.confirm=="SPORT_RECOVERY_"+args.action.upper(),"EXPLICIT_ACTION_REQUIRED")
    os.umask(0o077);f.h.workspace(WORK)
    e=f.h.read_evidence(WORK,f.EXPECTED_ADMISSION)
    check(e["old_revision"]==f.EXPECTED_REV and e["old_image"]==f.EXPECTED_IMAGE,"ADMITTED_RELEASE_DRIFT")
    check(not r.run(["git","-C",str(r.ROOT),"status","--porcelain","--untracked-files=all"],name="recovery-tree-clean"),"DIRTY_CHECKOUT")
    r.run(["git","-C",str(r.ROOT),"merge-base","--is-ancestor",a.CANDIDATE,"HEAD"],name="recovery-ancestor")
    check(not r.run(["git","-C",str(r.ROOT),"diff","--name-only",a.CANDIDATE,"HEAD","--","migrations","src","deploy","package.json","package-lock.json","Dockerfile"],name="recovery-tree-diff"),"QUALIFIED_CODE_CHANGED")
    root=Path(r.docker("info","--format","{{.DockerRootDir}}",name="recovery-docker-root"))
    check(root.is_dir() and r.available_mem()>=2560*1024**2 and min(r.df(WORK),r.df(root))>=6*r.GIB,"RECOVERY_HEADROOM")
    r.MONITOR=threading.Thread(target=r.monitor,args=(root,),daemon=True);r.MONITOR.start()
    try:
        with a.Lease(a.CANONICAL_LOCK) as lease:
            f.require_image(e);f.target(e);check_ingress()
            t=a.ProductionTarget(e["container"],e["image"],e["system_identifier"],e["source_oid"],lease,e["old_revision"],e["old_revision"],e["old_image"])
            obj,prepared,approval=prepared_audit(t,e,args.prepared_sha256)
            if args.action=="offsite":offsite(t,e,obj,prepared,approval,root)
    finally:r.STOP.set();r.MONITOR.join(timeout=3)
if __name__=="__main__":
    try:main()
    except Exception as exc:
        emit("A02D22_HOLD",str(exc) if isinstance(exc,r.Hold) else type(exc).__name__)
        sys.exit(1)
