#!/usr/bin/env python3
"""A0.2d.2.4R: separately approved release-only recovery after fenced 013.
Reuse the qualified original release contracts; never replay 013, restore data,
delete the original release intent, or modify Coolify through its database.
No credential value, verifier or authenticated response is emitted.
"""
import argparse, getpass, importlib.util, json, os, re, secrets, select, signal, subprocess, sys, termios, threading, time
from pathlib import Path

spec=importlib.util.spec_from_file_location("original_release",Path(__file__).with_name("jsonb-cutover-release-oneshot.py"))
o=importlib.util.module_from_spec(spec);spec.loader.exec_module(o)
m,rec,f,a,r,inv,W=o.m,o.rec,o.f,o.a,o.r,o.inv,o.W
PG_ALIAS="n5fixrv7eaigylckgrf8dyti"
IMAGE_REF="wuglsiy0mgvhssn3c9yisssu:"+m.MAIN
IMAGE_ID="sha256:09d8c3556890c03ec454694f419de68e23da6d40e4ede35a05137b34b1d53079"

def check(v,c):a.check(v,c)
def emit(k,v):print("A02D24R_"+k+"="+str(v),flush=True)

def wait_checkpoint(fd,expected,seconds):
    deadline=time.monotonic()+seconds
    pending=b""
    while True:
        remaining=deadline-time.monotonic()
        check(remaining>0,"OPERATOR_CHECKPOINT_HOLD")
        ready,_,_=select.select([fd],[],[],remaining)
        check(bool(ready),"OPERATOR_CHECKPOINT_HOLD")
        chunk=os.read(fd,4096)
        check(bool(chunk),"OPERATOR_TERMINAL_EOF")
        pending+=chunk
        while b"\n" in pending:
            line,pending=pending.split(b"\n",1)
            if line.strip()==expected.encode("ascii"):
                return
            # A pasted newline or other non-confirmation is not authorization
            # and must not prematurely terminate a valid interactive session.
            print("Waiting for exact confirmation: "+expected,flush=True)
        check(len(pending)<=4096,"OPERATOR_INPUT_TOO_LONG")

def tty_prompt(message,expected,seconds=900):
    # Read the controlling terminal directly, independent of shell stdin
    # and Python text buffering. Discard input queued before the prompt.
    fd=os.open("/dev/tty",os.O_RDONLY|os.O_NOCTTY)
    try:
        check(os.isatty(fd),"INTERACTIVE_TERMINAL_REQUIRED")
        termios.tcflush(fd,termios.TCIFLUSH)
        print(message+"\nType "+expected+" within "+str(seconds)+" seconds:",flush=True)
        wait_checkpoint(fd,expected,seconds)
    finally:
        os.close(fd)

o.prompt=tty_prompt

def validate_intent(i,b,backup_sha):
    check(i.get("main")==b.get("main")==m.MAIN,"ORIGINAL_RELEASE_MAIN")
    check(i.get("prepared_sha256")==b.get("prepared_sha256")==m.PREPARED,"ORIGINAL_RELEASE_PREPARED")
    check(i.get("offsite_sha256")==b.get("offsite_recovery_sha256")==m.OFFSITE,"ORIGINAL_RELEASE_OFFSITE")
    check(b.get("verified_013") is True and i.get("regular_backup_sha256")==backup_sha,"ORIGINAL_RELEASE_BACKUP")
    check(i.get("rollback_boundary")=="NO_DATA_ROLLBACK_FROM_INTENT","ORIGINAL_RELEASE_BOUNDARY")

def original_evidence(allow_fenced_retry=False):
    for name in ("release-complete.json","release-intent.partial","release-backup.partial",
                 "release-recovery-intent.partial",
                 "release-recovery-complete.json","release-recovery-complete.partial"):
        p=W/name
        check(not p.exists() and not p.is_symlink(),"EXISTING_OR_COMPLETED_RECOVERY_CLASSIFY_ONLY")
    prior=W/"release-recovery-intent.json"
    if not allow_fenced_retry:
        check(not prior.exists() and not prior.is_symlink(),"EXISTING_OR_COMPLETED_RECOVERY_CLASSIFY_ONLY")
    intent=r.private_file(W/"release-intent.json")
    backup=r.private_file(W/"release-backup.json")
    bs=a.sha(backup)
    validate_intent(rec.load(intent),rec.load(backup),bs)
    return a.sha(intent),bs

def archive_fenced_attempt(original_sha,backup_sha):
    # Called only under the canonical lease, after the complete live NOLOGIN
    # preflight has independently classified the unchanged source as 013.
    prior=r.private_file(W/"release-recovery-intent.json")
    value=rec.load(prior)
    check(value.get("main")==m.MAIN and value.get("original_intent_sha256")==original_sha
          and value.get("regular_backup_sha256")==backup_sha
          and value.get("prepared_sha256")==m.PREPARED and value.get("offsite_sha256")==m.OFFSITE
          and value.get("rollback_boundary")=="NO_DATA_ROLLBACK_FROM_INTENT","PRIOR_RECOVERY_INTENT_DRIFT")
    check(not o.docker("ps","-a","--filter","label=sam.release.recovery.probe","--format","{{.ID}}",name="prior-probe-inventory"),"PRIOR_PROBE_REMAINS")
    digest=a.sha(prior)
    dest=W/("release-recovery-attempt-"+digest+".json")
    check(not dest.exists() and not dest.is_symlink(),"PRIOR_ATTEMPT_ARCHIVE_EXISTS")
    prior.rename(dest)
    fd=os.open(W,os.O_DIRECTORY)
    try:os.fsync(fd)
    finally:os.close(fd)
    check(a.sha(dest)==digest,"PRIOR_ATTEMPT_ARCHIVE_DRIFT")
    emit("PRIOR_ATTEMPT","PRESERVED_REFENCED_013")

def unique_logs():
    # Keep every original stdout/stderr intact. Preserve cleanup prefix so
    # the original resource-abort exception for emergency cleanup still works.
    base=r.run
    token=str(time.time_ns())
    def run(args,*,data=None,limit=60,output=None,name="command",ok=(0,)):
        prefix=("cleanup-recovery-"+token+"-" if name.startswith("cleanup-") or name=="isolated-cleanup"
                else "recovery-"+token+"-")
        return base(args,data=data,limit=limit,output=output,name=prefix+name,ok=ok)
    r.run=run

def verifier(e):
    # Return only a hash of the stored verifier in memory, never its value
    # or the hash in stdout/receipt. A fresh password is operator-attested.
    s=inv.psql(e["container"],"postgres",
        "SELECT encode(sha256(convert_to(rolpassword,'UTF8')),'hex') FROM pg_authid WHERE rolname='sport_athlete_app' AND rolpassword LIKE 'SCRAM-SHA-256$%';")
    check(re.fullmatch(r"[a-f0-9]{64}",s),"RUNTIME_SCRAM_REQUIRED")
    return s

PROBE_JS="""import fs from 'node:fs';
import postgres from 'postgres';
import {localManifest,probeTarget} from './scripts/garmin-release-preflight.mjs';
let s;
try {
  const pw=fs.readFileSync(0,'utf8');
  if(!/^[a-f0-9]{64}$/.test(pw)) throw Error('INPUT');
  s=postgres({host:'n5fixrv7eaigylckgrf8dyti',port:5432,database:'sport_athlete',
    username:'sport_athlete_app',password:pw,max:1,connect_timeout:5,prepare:false});
  const [v]=await s.unsafe('SELECT inet_server_addr()::text addr');
  const z=await probeTarget(s,await localManifest(),'');
  console.log(JSON.stringify({status:z.status,reason:z.reason,addr:v.addr}));
} catch(e) {
  console.log(JSON.stringify({status:'HOLD',reason:
    ['28P01','28000','42501','3D000','57014'].includes(e?.code)?e.code:'CONNECTION_OR_PROBE_FAILED'}));
} finally {if(s)await s.end({timeout:5}).catch(()=>{});}
"""

def probe(e,password):
    # No credentials in Docker args/env/inspect, shell history, or logs.
    # This disposable process has no published port, no server or writer.
    image=o.docker("image","inspect","--format","{{.Id}}",IMAGE_REF,name="probe-image")
    check(re.fullmatch(r"sha256:[a-f0-9]{64}",image),"RECOVERY_PROBE_IMAGE_ID")
    # Coolify may rebuild the same commit, yielding a new OCI digest.
    # Verify the exact pinned Git source inside the immutable local image
    # without network or credentials before the database authentication probe.
    if image!=IMAGE_ID:
        result=r.run(r.DOCKER+["run","--rm","-i","--pull","never","--network","none",
            "--read-only","--log-driver","none","--cap-drop","ALL",
            "--security-opt","no-new-privileges","--workdir","/app","--entrypoint","node",
            image,"-e",o.IMAGE_JS],data=json.dumps(o.image_manifest()).encode(),
            name="probe-rebuilt-source",limit=120)
        check(result=="MATCH","RECOVERY_PROBE_REBUILT_SOURCE_DRIFT")
        emit("PROBE_IMAGE","PASS_REBUILT_PINNED_SOURCE")
    else:
        emit("PROBE_IMAGE","PASS_ORIGINAL_DIGEST")
    ips=o.docker("inspect","--format","{{range .NetworkSettings.Networks}}{{.IPAddress}} {{.GlobalIPv6Address}} {{end}}",e["container"],name="probe-pg-ips").split()
    token=secrets.token_hex(8)
    name="sport-013-recovery-probe-"+token
    label="sam.release.recovery.probe"
    args=r.DOCKER+["run","--rm","-i","--pull","never","--network","coolify","--read-only",
        "--log-driver","none","--cap-drop","ALL","--security-opt","no-new-privileges",
        "--name",name,"--label",label+"="+token,"--workdir","/app","--entrypoint","node",
        image,"--input-type=module","-e",PROBE_JS]
    try:
        v=json.loads(r.run(args,data=password.encode(),name="runtime-auth-probe",limit=45))
        check(v.get("status")=="PREPARATION_REQUIRED" and v.get("reason")=="ATHLETE_NOT_CONFIGURED",
              "RUNTIME_PROBE_"+(v.get("reason") if re.fullmatch(r"[A-Z0-9_]{1,60}",str(v.get("reason"))) else "HOLD"))
        check(str(v.get("addr")).split("/")[0] in ips,"RUNTIME_PROBE_TARGET_DRIFT")
        emit("RUNTIME_PROBE","PASS_ACTUAL_PASSWORD_NETWORK_LEDGER")
    finally:
        # Docker --rm normally removes the container before returning. A
        # successful empty exact-name listing proves absence, independent
        # of Docker version, capitalization or wording of inspect errors.
        fmt='{{.ID}}|{{.Label "sam.release.recovery.probe"}}'
        filters=["ps","-a","--no-trunc","--filter","name=^/"+name+"$","--format",fmt]
        rows=o.docker(*filters,name="cleanup-probe-inventory",limit=30).splitlines()
        if rows:
            check(len(rows)==1,"PROBE_CLEANUP_SCOPE")
            cid,sep,actual=rows[0].partition("|")
            check(sep and re.fullmatch(r"[a-f0-9]{64}",cid) and actual==token,"PROBE_CLEANUP_SCOPE")
            o.docker("rm","-f",cid,name="cleanup-recovery-probe",limit=30)
            check(not o.docker(*filters,name="cleanup-probe-postflight",limit=30),"PROBE_CLEANUP_REMAINS")
        emit("PROBE_CLEANUP","PASS_ABSENT")

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--classify-only",action="store_true")
    parser.add_argument("--confirm")
    parser.add_argument("--retry-refenced-attempt",action="store_true",help="Preserve and supersede a prior incomplete recovery intent only after full fenced preflight")
    parser.add_argument("--rotation-already-completed",action="store_true",help="Operator attests both exposed credentials were already replaced; retain actual DB login and proxy-match checks")
    parser.add_argument("--external-writers-frozen",action="store_true")
    args=parser.parse_args()
    check(args.classify_only or (args.confirm=="SPORT_RELEASE_RECOVERY_013" and args.external_writers_frozen),
          "RECOVERY_EXPLICIT_AUTHORIZATION")
    check(not args.retry_refenced_attempt or (not args.classify_only and args.rotation_already_completed),"RECOVERY_RETRY_AUTHORIZATION")
    check(sys.stdin.isatty(),"INTERACTIVE_TERMINAL_REQUIRED")
    os.umask(0o077);f.h.workspace(W);unique_logs()
    original_sha,backup_sha=original_evidence(args.retry_refenced_attempt)
    e=f.h.read_evidence(W,f.EXPECTED_ADMISSION)
    root=Path(o.docker("info","--format","{{.DockerRootDir}}",name="recovery-docker-root"))
    check(root.is_dir() and r.available_mem()>=2560*1024**2 and min(r.df(W),r.df(root))>=6*r.GIB,"RECOVERY_HEADROOM")
    r.MONITOR=threading.Thread(target=r.monitor,args=(root,),daemon=True);r.MONITOR.start()
    boundary=False;complete=False
    intent=W/"release-recovery-intent.json";done=W/"release-recovery-complete.json"
    try:
        with a.Lease(a.CANONICAL_LOCK) as lease:
            o.preflight(e,lease) # may re-load only the exact old rollback image into local cache
            o.db_pin(e)
            check(original_evidence(args.retry_refenced_attempt)==(original_sha,backup_sha),"ORIGINAL_RECEIPT_DRIFT")
            previous_verifier=verifier(e)
            previous_secret,ping=o.read_routes()
            check(inv.psql(e["container"],"postgres","SELECT (NOT EXISTS(SELECT 1 FROM pg_stat_activity WHERE usename IN ('sport_athlete_app','sport_athlete_migrator','sport_journal_app') AND backend_type='client backend') AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sport_journal_app' AND NOT rolcanlogin))::text;")=="true","RECOVERY_WRITER_FENCE")
            if args.retry_refenced_attempt:
                archive_fenced_attempt(original_sha,backup_sha)
                check(original_evidence()==(original_sha,backup_sha),"ORIGINAL_RECEIPT_DRIFT")
        emit("CLASSIFICATION","COMMITTED_013_FENCED_ORIGINAL_INTENT_RETAINED")
        if args.classify_only:
            emit("CLASSIFY_ONLY","PASS_NO_LOGIN_NO_DEPLOY_NO_INGRESS_CHANGE")
            return
        check(o.backup_receipt(e)==backup_sha,"REGULAR_BACKUP_RECEIPT_DRIFT")
        if args.rotation_already_completed:
            o.prompt("Confirm BOTH previously exposed credentials have been replaced with distinct new secrets: database password in PostgreSQL and Coolify, proxy secret in Coolify and the Sport injection middleware. If only one has been rotated, rotate only the remaining one now. Save, do NOT deploy. Confirm pinned main, auto/preview deploy OFF, tasks OFF, no hooks, no other writer, no alternate ingress, owner-only Authentik. Existing rotation is operator-attested; actual login and proxy equality will be checked.","ROTATION_ALREADY_COMPLETED_013",1800)
        else:
            o.prompt("Rotate the exposed secrets while both ingress overlays and runtime NOLOGIN remain in place. In a separate local terminal use PostgreSQL psql \\password sport_athlete_app with a NEW random 64-character lowercase hex password (do not enter a SQL password literal). Set the corresponding DATABASE_URL in Coolify, runtime only. Generate a DIFFERENT new random proxy secret; change AUTH_PROXY_SHARED_SECRET in Coolify and ONLY the Sport injection middleware in sport-journal-authentik.yaml. Save, do NOT deploy. Never send secrets to chat. Confirm exact pinned main, auto/preview deploy OFF, tasks OFF, no hooks, no other writer, no alternate ingress, owner-only Authentik.","ROTATED_RECOVERY_013",1800)
        password=getpass.getpass("Enter NEW runtime database password locally for the isolated read-only probe (hidden): ")
        check(re.fullmatch(r"[a-f0-9]{64}",password) is not None,"RECOVERY_PASSWORD_FORMAT")
        secret_digest,new_ping=o.read_routes()
        current_verifier=verifier(e)
        check(new_ping==ping,"AUTH_OUTPOST_DRIFT")
        if not args.rotation_already_completed:
            check(secret_digest!=previous_secret and current_verifier!=previous_verifier,"ROTATION_NOT_VERIFIED")
        else:
            emit("ROTATION","OPERATOR_ATTESTED_PREVIOUSLY_COMPLETED")
        with a.Lease(a.CANONICAL_LOCK) as lease:
            o.preflight(e,lease);o.db_pin(e)
            check(original_evidence()==(original_sha,backup_sha),"ORIGINAL_RECEIPT_DRIFT")
            check(o.read_routes()==(secret_digest,ping),"AUTH_CONFIG_DRIFT")
            check(verifier(e)==current_verifier,"RUNTIME_VERIFIER_DRIFT")
            check(not r.ABORT.is_set() and not r.RESOURCE.get("monitor_error"),"RECOVERY_RESOURCE_GATE")
            a.durable_json(intent,{"main":m.MAIN,"original_intent_sha256":original_sha,
                "regular_backup_sha256":backup_sha,"prepared_sha256":m.PREPARED,"offsite_sha256":m.OFFSITE,
                "rollback_boundary":"NO_DATA_ROLLBACK_FROM_INTENT","rotation_operator_verified":True,"rotation_mode":"prior_operator_attestation" if args.rotation_already_completed else "observed_during_run",
                "captured_epoch":int(time.time())})
            boundary=True
            o.sql(e,a.DB,o.role_sql(e,True),"recovery-role-login",readonly=False)
            o.runtime_acl(e,True);o.historical(e)
            try:probe(e,password)
            finally:del password
            o.prompt("Deploy ONLY sport-athlete-management-app in Coolify on exact pinned main. Wait for healthy. Keep Garmin OFF. If deploy fails, Ctrl-C now. Do not retry manually.","RECOVERY_DEPLOYED_013",600)
            emit("STEP","COOLIFY_DEPLOYMENT_QUEUE")
            a.coolify_fence_contract(*inv.coolify_snapshot(),m.MAIN)
            emit("STEP","DATABASE_AND_INGRESS_CHECK")
            rec.check_ingress();o.db_pin(e);o.runtime_acl(e,True);o.historical(e)
            emit("STEP","RUNNING_CONTAINER_VERIFICATION")
            app,image=o.verify_app(e,secret_digest,ping)
            prepared=rec.load(W/"adapter-prepared.json")
            actual=o.sql(e,a.DB,r.snapshot_sql(False,True),"recovery-startup-snapshot").splitlines()
            r.validate(actual,r.manifest(),constraints=True,shapes=True)
            check(r.comparison(actual)==r.comparison(prepared["semantic"]),"STARTUP_DATA_DRIFT")
            emit("STARTUP_DATA","PASS_UNCHANGED_BEFORE_INGRESS")
            check(o.read_routes()==(secret_digest,ping),"AUTH_CONFIG_DRIFT")
            o.open_https(f.dynamic_dir())
            o.prompt("Open https://sport.ratzeburg-ai.de, verify owner Authentik login and existing Sport Journal/activities. No writes or Garmin changes. If anything fails, Ctrl-C.","RECOVERY_OWNER_SSO_PASS",600)
            o.probe_open();f.verify_overlay(f.dynamic_dir(),f.HTTP_NAME,f.HTTP_OVERLAY)
            check(o.read_routes()==(secret_digest,ping),"AUTH_CONFIG_DRIFT")
            a.coolify_fence_contract(*inv.coolify_snapshot(),m.MAIN)
            o.db_pin(e);o.runtime_acl(e,True);o.historical(e)
            check(inv.one(inv.APP)==app,"APP_CONTAINER_DRIFT")
            check(r.run(["systemctl","is-active","hetzner-postgres-offsite.timer"],name="recovery-final-timer")=="active","BACKUP_TIMER_INACTIVE")
            check(a.sha(r.private_file(W/"release-intent.json"))==original_sha and a.sha(r.private_file(W/"release-backup.json"))==backup_sha,"ORIGINAL_RECEIPT_DRIFT")
            check(not r.ABORT.is_set() and not r.RESOURCE.get("monitor_error"),"RECOVERY_RESOURCE_GATE")
            a.durable_json(done,{"main":m.MAIN,"image":image,"app":app,"schema":"013","runtime_login":True,
                "https_open":True,"http_policy":"EXACT_418_CLOSED","owner_sso_operator_verified":True,
                "garmin_disabled":True,"regular_backup_sha256":backup_sha,"offsite_recovery_sha256":m.OFFSITE,
                "original_intent_sha256":original_sha,"recovery_intent_sha256":a.sha(intent),
                "rotation_operator_verified":True,"rotation_mode":"prior_operator_attestation" if args.rotation_already_completed else "observed_during_run","no_data_rollback":True,"captured_epoch":int(time.time())})
            complete=True
            emit("RELEASE_SHA256",a.sha(done))
            emit("RELEASE","PASS_013_RECOVERY_HTTPS_OWNER_SSO_BACKUP_GARMIN_OFF")
    except BaseException:
        if boundary and not complete:
            for sig in (signal.SIGTERM,signal.SIGHUP,signal.SIGINT):signal.signal(sig,signal.SIG_IGN)
            o.refence(e)
        raise
    finally:
        r.STOP.set();r.MONITOR.join(timeout=3)

if __name__=="__main__":
    def interrupted(*_):raise KeyboardInterrupt
    signal.signal(signal.SIGTERM,interrupted);signal.signal(signal.SIGHUP,interrupted)
    try:main()
    except BaseException as exc:
        # Never print exception details outside the original fixed Hold codes.
        code=str(exc) if isinstance(exc,r.Hold) else type(exc).__name__
        emit("HOLD",code)
        sys.exit(1)
