#!/usr/bin/env python3
"""Explicit Sport-only migration 012 -> 013 after accepted offsite recovery.
Uses the previously qualified adapter, never a new migration implementation.
No deployment, ingress release, role LOGIN change or automatic rollback.
"""
import argparse, importlib.util, json, os, sys, threading, uuid
from pathlib import Path
spec=importlib.util.spec_from_file_location("recovery",Path(__file__).with_name("jsonb-cutover-recovery.py"))
recovery=importlib.util.module_from_spec(spec);spec.loader.exec_module(recovery)
f,a,r=recovery.f,recovery.a,recovery.r
WORK=recovery.WORK
MAIN="d0e83ee60d922884504a1bd39d75644d91a13a16"
TREE="059b72ebd9d7b401a2dee783df3da68239585c68"
PREPARED="b3e6e4179bb1e415f36f4c277101afaf420cb3b82404094661d0a1ca77c64aae"
ARCHIVE="4c3b0a555c89835ae3132ee22fca9a16903d1b1577cb33afcbfee423eb28876a"
OFFSITE="e2b628fd6c3383b4a0219a941e8b57706ffe35f7047395379ad6d8a4cd0fa879"
SNAPSHOT="f5d94b5db2c02deeca07bd4028dc5a53822e3f34a604988b0a546f46a9e95438"
STAGE="40644"
CI=50680193866
def check(v,c):a.check(v,c)
def emit(k,v):recovery.emit(k,v)
def recovery_contract(receipt,hashes):
    check(receipt.get("snapshot_id")==SNAPSHOT and receipt.get("prepared_sha256")==PREPARED and receipt.get("archive_sha256")==ARCHIVE and receipt.get("stage_oid")==STAGE and receipt.get("fence_sha256")==recovery.FENCE_SHA,"OFFSITE_IDENTITY")
    check(receipt.get("remote_download_verified") is True and receipt.get("isolated_sql_restore_verified") is True,"OFFSITE_NOT_VERIFIED")
    check(receipt.get("file_hashes")==hashes and hashes.get("adapter-prepared.json")==PREPARED and hashes.get("sport_athlete-012.dump")==ARCHIVE and hashes.get("writer-fence.json")==recovery.FENCE_SHA,"RECOVERY_PACKAGE_DRIFT")
def check_offsite(approval):
    p=r.private_file(WORK/"offsite-recovery.json")
    check(a.sha(p)==OFFSITE,"OFFSITE_RECEIPT_SHA")
    files=[r.private_file(WORK/n) for n in recovery.FILES]+[r.private_file(approval)]
    hashes={p.name:a.sha(p) for p in files}
    recovery_contract(json.loads(p.read_text()),hashes)
    emit("A02D23_OFFSITE_RECEIPT","PASS_EXACT_RECOVERY_PACKAGE")
def check_code():
    check(not r.run(["git","-C",str(r.ROOT),"status","--porcelain","--untracked-files=all"],name="migration-clean"),"DIRTY_CHECKOUT")
    r.run(["git","-C",str(r.ROOT),"merge-base","--is-ancestor",a.CANDIDATE,"HEAD"],name="migration-ancestor")
    check(not r.run(["git","-C",str(r.ROOT),"diff","--name-only",a.CANDIDATE,"HEAD","--","migrations","src","deploy","package.json","package-lock.json","Dockerfile"],name="migration-code-diff"),"QUALIFIED_CODE_CHANGED")
    tree=r.run(["git","-C",str(r.ROOT),"show","-s","--format=%T",MAIN],name="migration-main-tree")
    check(tree==TREE==a.CANDIDATE_TREE,"MAIN_TREE_DRIFT")
    remote=r.run(["git","-C",str(r.ROOT),"ls-remote","--exit-code","origin","refs/heads/main"],limit=60,name="migration-main-remote")
    check(remote==MAIN+"\trefs/heads/main","MAIN_REVISION_DRIFT")
def approval_for(pins):
    check(pins.get("deployment_pin")==MAIN and pins.get("old_revision")==f.EXPECTED_REV and pins.get("old_image")==f.EXPECTED_IMAGE,"MIGRATION_DEPLOYMENT_PIN")
    receipt={"approval_id":uuid.uuid4().hex,"action":"migrate","approved":True,"pins":pins,"candidate":a.CANDIDATE,
        "ingress_closed":True,"external_writers_frozen":True,"no_productive_write_release":True,
        "prepared_sha256":PREPARED,"archive_sha256":ARCHIVE,"stage_oid":STAGE,
        "offsite_recovery_verified":True,"offsite_evidence_ref":"sha256:"+OFFSITE,
        "main_ci":CI}
    a.approval_contract(receipt,"migrate",pins,PREPARED,ARCHIVE,STAGE)
    return receipt
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--confirm",required=True)
    parser.add_argument("--external-writers-frozen",action="store_true")
    args=parser.parse_args()
    check(args.confirm=="SPORT_MIGRATE_012_TO_013" and args.external_writers_frozen,"EXPLICIT_MIGRATION_APPROVAL_REQUIRED")
    os.umask(0o077);f.h.workspace(WORK)
    e=f.h.read_evidence(WORK,f.EXPECTED_ADMISSION)
    check(e["old_revision"]==f.EXPECTED_REV and e["old_image"]==f.EXPECTED_IMAGE,"ADMITTED_RELEASE_DRIFT")
    check_code()
    root=Path(r.docker("info","--format","{{.DockerRootDir}}",name="migration-docker-root"))
    check(root.is_dir() and r.available_mem()>=2560*1024**2 and min(r.df(WORK),r.df(root))>=6*r.GIB,"MIGRATION_HEADROOM")
    r.MONITOR=threading.Thread(target=r.monitor,args=(root,),daemon=True);r.MONITOR.start()
    try:
        with a.Lease(a.CANONICAL_LOCK) as lease:
            f.require_image(e);f.target(e);recovery.check_ingress()
            t=a.ProductionTarget(e["container"],e["image"],e["system_identifier"],e["source_oid"],lease,MAIN,e["old_revision"],e["old_image"])
            obj,prepared,approval=recovery.prepared_audit(t,e,PREPARED)
            check(obj.backup_sha==ARCHIVE and obj.stage_oid==STAGE,"PREPARED_IDENTITY")
            check_offsite(approval)
            # Never issue a second migration authorization automatically,
            # even if a previous attempt returned ABORTED_012.
            dest=WORK/"approval-migrate.json"
            check(not dest.exists() and not dest.is_symlink() and not (WORK/"approval-migrate.partial").exists() and not list(WORK.glob("consumed-migrate-*.json")),"EXISTING_MIGRATION_APPROVAL_CLASSIFY_ONLY")
            check_code();recovery.check_ingress()
            t.fence(t.source_oid,stage_oid=STAGE)
            check(not r.ABORT.is_set() and not r.RESOURCE.get("monitor_error"),"MIGRATION_RESOURCE_GATE")
            a.durable_json(dest,approval_for(t.pins()))
            emit("A02D23_APPROVAL","PASS_MIGRATE_ONLY")
            # This adapter consumes approval once, verifies stage content
            # while temporarily opening it under the fence, reseals it,
            # and uses the reviewed transaction plus independent classification.
            state=obj.migrate()
            emit("A02D23_MIGRATION_OUTCOME",state)
            check(state=="COMMITTED_013","MIGRATION_CLASSIFICATION_"+state)
            recovery.check_ingress()
            t.fence(t.source_oid,stage_oid=STAGE)
            check(obj.classify()=="COMMITTED_013","MIGRATION_POSTFLIGHT")
            check(f.inv.psql(e["container"],"postgres",recovery.HISTORICAL_SQL)==recovery.load(WORK/"writer-fence.json")["catalog"],"MIGRATION_CATALOG_DRIFT")
            check_offsite(approval)
            check(not r.ABORT.is_set() and not r.RESOURCE.get("monitor_error"),"MIGRATION_POST_RESOURCE_GATE")
            emit("A02D23_LEDGER","PASS_013")
            emit("A02D23_NATIVE_JSONB","PASS_33_FIELDS_26_TABLES")
            emit("A02D23_WRITER_FENCE","PASS_RETAINED")
            emit("A02D23_MIGRATION","PASS_COMMITTED_013_NO_WRITER_RELEASE")
    finally:r.STOP.set();r.MONITOR.join(timeout=3)
if __name__=="__main__":
    try:main()
    except Exception as exc:
        emit("A02D23_HOLD",str(exc) if isinstance(exc,r.Hold) else type(exc).__name__)
        sys.exit(1)
