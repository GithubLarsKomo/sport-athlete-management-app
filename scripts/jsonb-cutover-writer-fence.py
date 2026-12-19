#!/usr/bin/env python3
"""Sport-only operational fence. No merge, migration, task deletion or release.
Coolify settings and stop use its supported UI; never edit its internal DB.
"""
import argparse, importlib.util, json, os, re, stat, subprocess, sys, tarfile, tempfile, time, threading
from pathlib import Path
import hashlib
spec=importlib.util.spec_from_file_location("runner",Path(__file__).with_name("jsonb-cutover-host-runner.py"))
h=importlib.util.module_from_spec(spec);spec.loader.exec_module(h)
a=h.a;r=a.r;inv=h.inv
HOST="sport.ratzeburg-ai.de"
DYNAMIC=Path("/data/coolify/proxy/dynamic")
NAME="sport-jsonb-cutover-maintenance.yaml"
# Exact Host, TLS only; existing HTTP redirect remains in place. No forwarding
# or identity injection. noop@internal intentionally returns HTTP 418.
OVERLAY="""http:
  routers:
    sport-jsonb-cutover-maintenance:
      rule: "Host(\x60sport.ratzeburg-ai.de\x60)"
      entryPoints:
        - https
      priority: 2147480000
      service: noop@internal
      tls: {}
"""
HTTP_NAME="sport-jsonb-cutover-maintenance-http.yaml"
HTTP_OVERLAY="""http:
  routers:
    sport-jsonb-cutover-maintenance-http:
      rule: "Host(\x60sport.ratzeburg-ai.de\x60)"
      entryPoints:
        - http
      priority: 2147480000
      service: noop@internal
"""
EXPECTED_ADMISSION="526deed0390e80d6dfe0b04c59191e0eb4dfebd2608b8f400b427d367d8c2c7e"
EXPECTED_REV="93739a0341c08ecccaa63349c461d1d385ddf5bf"
EXPECTED_IMAGE="sha256:cf26535ede1de277e6b13cb1575b57112195bd6ec63fb7e943861590cc349744"
def check(v,c):a.check(v,c)
def mark(k,v):h.emit(k,v)
def locate(digest):
    check(re.fullmatch(r"[a-f0-9]{64}",digest),"ADMISSION_SHA_FORMAT")
    found=[]
    for p in Path("/var/backups").glob("sport-cutover.*/admission.json"):
        try:
            if p.resolve()!=p or p.parent.stat().st_uid!=0 or p.parent.stat().st_mode&0o077:continue
            if r.private_file(p) and a.sha(p)==digest:found.append(p.parent)
        except (OSError,r.Hold):continue
    check(len(found)==1,"ADMISSION_NOT_UNIQUE")
    return found[0]
def settings(e,closed=False):
    check(inv.run(inv.D+["inspect","--format","{{.Config.Image}}","coolify"])=="docker.io/coollabsio/coolify:4.7.12","COOLIFY_VERSION_CHANGED")
    name=inv.run(inv.D+["exec","coolify-db","sh","-ec",'u="$POSTGRES_DB"; test -n "$u" || u=coolify; printf "%s" "$u"'])
    check(re.fullmatch(r"[A-Za-z0-9_]+",name),"COOLIFY_DB_NAME")
    data=[json.loads(inv.psql("coolify-db",name,q)) for q in (inv.SETTINGS,inv.QUEUE,inv.TASKS,inv.EXECUTIONS)]
    if closed:a.coolify_fence_contract(*data,e["old_revision"])
    else:
        check(len(data[0])==1 and data[0][0]["branch"]=="main","COOLIFY_APP_SCOPE")
        check(all(k in {"finished","failed","cancelled-by-user","skipped"} or n==0 for k,n in data[1].items()),"COOLIFY_QUEUE_BUSY")
        check(all(k in {"success","failed"} or n==0 for k,n in data[3].items()),"COOLIFY_TASK_BUSY")
    return data
def target(e):
    check(inv.one("postgres-prod")==e["container"],"PG_CONTAINER_CHANGED")
    check(inv.run(inv.D+["inspect","--format","{{.Image}}",e["container"]])==e["image"],"PG_IMAGE_CHANGED")
    q="SELECT system_identifier::text||'|'||(SELECT oid::text FROM pg_database WHERE datname=current_database())||'|'||current_setting('server_version_num')||'|'||pg_is_in_recovery()::text FROM pg_control_system();"
    check(inv.psql(e["container"],"sport_athlete",q)==e["system_identifier"]+"|"+e["source_oid"]+"|180006|false","PG_TARGET_CHANGED")
    actual=inv.psql(e["container"],"sport_athlete","SELECT migration_name||'|'||sha256 FROM public.schema_migrations ORDER BY migration_name;").splitlines()
    check(actual==[n+"|"+s for n,s in r.manifest()[:-1]],"LEDGER_CHANGED")
    a.check_metadata(json.loads(inv.psql(e["container"],"sport_athlete",a.DB_METADATA_SQL)))
def live_app(e):
    app=inv.one(inv.APP)
    v=inv.run(inv.D+["inspect","--format","{{.Config.Image}}|{{.Image}}|{{json .HostConfig.PortBindings}}",app]).split("|")
    check(len(v)==3 and v[0].rsplit(":",1)[-1]==e["old_revision"] and v[1]==e["old_image"] and not json.loads(v[2]),"LIVE_APP_CHANGED_OR_PORTS")
    labels=json.loads(inv.run(inv.D+["inspect","--format","{{json .Config.Labels}}",app]))
    routes={k:v for k,v in labels.items() if k.startswith("traefik.http.routers.") and k.endswith(".rule")}
    # Exact expected host rule; no alternate Sport app public router.
    check(len(routes)==1 and list(routes.values())==["Host(\x60"+HOST+"\x60)"],"SPORT_ROUTER_REVIEW")
    key=next(iter(routes)).removesuffix(".rule")
    check(labels.get(key+".entrypoints")=="https" and labels.get(key+".middlewares")=="sport-preview-chain@file" and labels.get("traefik.enable")=="true","SPORT_ROUTER_REVIEW")
    check(not any(k.startswith(("traefik.tcp.routers.","traefik.udp.routers.")) for k in labels),"ALTERNATE_ROUTER")
    # Do not assume dormant Caddy labels imply an active Caddy listener; the
    # operator must verify no alternate ingress before sealing.
    return app
def image_verify(path,expected):
    # Docker's legacy graphdriver identifies the config; the containerd
    # image store identifies an OCI manifest/index. Bind the actual daemon
    # digest to a verified reachable image graph, not just a tar filename.
    check(re.fullmatch(r"sha256:[a-f0-9]{64}",expected),"IMAGE_DIGEST_FORMAT")
    with tarfile.open(path,"r:") as t:
        m=json.load(t.extractfile("manifest.json"))
        check(len(m)==1,"IMAGE_ARCHIVE_SCOPE")
        cfg=m[0]["Config"];layers=m[0]["Layers"]
        check(isinstance(cfg,str) and isinstance(layers,list) and layers,"IMAGE_ARCHIVE_MANIFEST")
        f=t.extractfile(cfg)
        check(f is not None,"IMAGE_CONFIG_MISSING")
        cfg_digest="sha256:"+hashlib.file_digest(f,"sha256").hexdigest()
        check(all(t.getmember(x).isfile() and t.getmember(x).size>0 for x in layers),"IMAGE_ARCHIVE_LAYER")
        if expected==cfg_digest:
            # Classic docker save may contain uncompressed layer.tar members.
            config=json.load(t.extractfile(cfg))
            diffs=config["rootfs"]["diff_ids"]
            check(len(diffs)==len(layers),"IMAGE_LAYER_COUNT")
            for name,diff in zip(layers,diffs):
                if re.fullmatch(r"blobs/sha256/[a-f0-9]{64}",name):
                    wanted="sha256:"+name.rsplit("/",1)[1]
                else:wanted=diff
                check("sha256:"+hashlib.file_digest(t.extractfile(name),"sha256").hexdigest()==wanted,"IMAGE_LAYER_DIGEST")
            return "CONFIG"
        # OCI content-addressed graph. Verify selected image manifest,
        # configuration and every referenced layer. An index identity must
        # appear on the path from exported index.json to this manifest.
        index=json.load(t.extractfile("index.json"))
        def blob(desc,parse=False):
            digest=desc["digest"]
            check(re.fullmatch(r"sha256:[a-f0-9]{64}",digest),"OCI_DIGEST_FORMAT")
            name="blobs/sha256/"+digest.split(":")[1]
            member=t.getmember(name)
            check(member.isfile() and member.size==desc["size"],"OCI_BLOB_SIZE")
            check("sha256:"+hashlib.file_digest(t.extractfile(member),"sha256").hexdigest()==digest,"OCI_BLOB_DIGEST")
            return json.load(t.extractfile(member)) if parse else name
        def walk(desc,ancestors):
            dig=desc["digest"]
            check(len(ancestors)<8 and dig not in ancestors,"OCI_GRAPH_CYCLE")
            obj=blob(desc,True);chain=ancestors+[dig]
            if "manifests" in obj:
                for child in obj["manifests"]:
                    try:
                        if walk(child,chain):return True
                    except KeyError:continue # nonlocal platform not exported
                return False
            if "config" not in obj or "layers" not in obj:return False
            if obj["config"]["digest"]!=cfg_digest:return False
            if expected not in chain:return False
            check(blob(obj["config"])==cfg,"OCI_CONFIG_PATH")
            check([blob(x) for x in obj["layers"]]==layers,"OCI_LAYER_PATHS")
            return True
        check(any(walk(desc,[]) for desc in index["manifests"]),"IMAGE_OCI_IDENTITY")
        return "OCI_GRAPH"
def save_image(e):
    target(e);live_app(e);data=settings(e)
    dest=r.WORK/"rollback-image.tar"
    check(not dest.exists() and not (r.WORK/"rollback-image.tar.partial").exists() and not (r.WORK/"image-receipt.json").exists(),"IMAGE_EVIDENCE_EXISTS")
    size=int(inv.run(inv.D+["image","inspect","--format","{{.Size}}",e["old_image"]]))
    check(r.df(r.WORK)>=6*r.GIB+2*size,"IMAGE_DISK_HEADROOM")
    part=r.WORK/"rollback-image.tar.partial"
    r.run(r.DOCKER+["image","save",e["old_image"]],output=part,name="fence-image-save",limit=600)
    os.chmod(part,0o600);image_verify(part,e["old_image"])
    with part.open("rb") as f:os.fsync(f.fileno())
    os.replace(part,dest)
    a.durable_json(r.WORK/"image-receipt.json",{"image":e["old_image"],"archive_sha256":a.sha(dest),"bytes":dest.stat().st_size,"settings_before":data})
    mark("A02D21B_IMAGE",{"sha256":a.sha(dest),"bytes":dest.stat().st_size})
    print("A02D21B_IMAGE=PASS_LOCAL_ARCHIVE",flush=True)
def require_image(e):
    p=r.private_file(r.WORK/"rollback-image.tar")
    m=json.loads(r.private_file(r.WORK/"image-receipt.json").read_text())
    check(m["image"]==e["old_image"] and m["bytes"]==p.stat().st_size and a.sha(p)==m["archive_sha256"],"ROLLBACK_IMAGE_EVIDENCE")
    image_verify(p,e["old_image"])
    check(inv.run(inv.D+["image","inspect","--format","{{.Id}}",e["old_image"]])==e["old_image"],"ROLLBACK_IMAGE_NOT_LOCAL")
def dynamic_dir():
    # Confirm actual file-provider directory is the reviewed host mount.
    check(DYNAMIC.resolve()==DYNAMIC and DYNAMIC.is_dir(),"DYNAMIC_DIRECTORY_REVIEW")
    v=json.loads(inv.run(inv.D+["inspect","--format","{{json .Config.Cmd}}","coolify-proxy"]))
    args=[x.split("=",1)[1] for x in (v or []) if x.lower().startswith("--providers.file.directory=")]
    check(len(args)==1 and args[0].startswith("/") and not any(x.lower()=="--providers.file.watch=false" for x in v),"FILE_PROVIDER_DIRECTORY_REVIEW")
    inside=Path(args[0]);mounts=json.loads(inv.run(inv.D+["inspect","--format","{{json .Mounts}}","coolify-proxy"]))
    matches=[m for m in mounts if inside==Path(m["Destination"]) or Path(m["Destination"]) in inside.parents]
    check(bool(matches),"FILE_PROVIDER_MOUNT_REVIEW")
    m=max(matches,key=lambda x:len(Path(x["Destination"]).parts))
    check(m["Type"]=="bind" and Path(m["Source"])/inside.relative_to(m["Destination"])==DYNAMIC,"FILE_PROVIDER_MOUNT_REVIEW")
    check(not any(inside in Path(x["Destination"]).parents for x in mounts),"FILE_PROVIDER_SHADOW_MOUNT")
    for n in ("sport-journal-authentik.yaml","sport-journal-outpost.yaml"):
        p=DYNAMIC/n
        check(p.resolve()==p and p.is_file(),"SPORT_FILE_PROVIDER_REVIEW")
    return DYNAMIC
def install_overlay(directory,name=NAME,content=OVERLAY):
    check((name,content) in ((NAME,OVERLAY),(HTTP_NAME,HTTP_OVERLAY)),"OVERLAY_SCOPE")
    dest=directory/name
    check(not dest.exists() and not dest.is_symlink(),"MAINTENANCE_FILE_EXISTS")
    fd,p=tempfile.mkstemp(prefix=".sport-cutover-",suffix=".tmp",dir=directory)
    try:
        with os.fdopen(fd,"wb") as f:
            os.fchmod(f.fileno(),0o600);f.write(content.encode());f.flush();os.fsync(f.fileno())
        os.link(p,dest,follow_symlinks=False)
        d=os.open(directory,os.O_DIRECTORY)
        try:os.fsync(d)
        finally:os.close(d)
    finally:os.unlink(p)
def verify_overlay(directory,name=NAME,content=OVERLAY):
    check((name,content) in ((NAME,OVERLAY),(HTTP_NAME,HTTP_OVERLAY)),"OVERLAY_SCOPE")
    p=directory/name
    check(p.resolve()==p and p.is_file() and p.stat().st_uid==0 and p.stat().st_mode&0o077==0 and p.read_text()==content,"MAINTENANCE_FILE_MISMATCH")
def verify_ingress_files(directory):
    verify_overlay(directory)
    verify_overlay(directory,HTTP_NAME,HTTP_OVERLAY)
def http_entrypoint():
    v=json.loads(inv.run(inv.D+["inspect","--format","{{json .Config.Cmd}}","coolify-proxy"]))
    args=[x.split("=",1)[1] for x in (v or []) if x.lower().startswith("--entrypoints.http.address=")]
    check(len(args)==1 and args[0] in (":80","0.0.0.0:80","[::]:80","80/tcp"),"HTTP_ENTRYPOINT_REVIEW")
def http_closed(result,path):
    # No follow of arbitrary redirects, and no blanket acceptance of 503.
    return result=="418|" or any(result==str(code)+"|https://"+HOST+path for code in (301,302,307,308))
def ingress_probe():
    paths=("/","/healthz","/api/v1/deployment-check","/outpost.goauthentik.io/ping")
    for local in (True,False):
        for scheme,port in (("https",443),("http",80)):
            for path in paths:
                args=["curl","--noproxy","*","--silent","--show-error","--max-time","8","--output","/dev/null","--write-out","%{http_code}|%{redirect_url}"]
                if local:args+=["--resolve",HOST+":"+str(port)+":127.0.0.1"]
                result=inv.run(args+[scheme+"://"+HOST+path])
                ok=result=="418|" if scheme=="https" else http_closed(result,path)
                # Sanitized status only, no headers, location values or body.
                print("A02D21B_PROBE="+("LOCAL" if local else "DNS")+"|"+scheme+"|"+path+"|"+(result.split("|")[0] if re.fullmatch(r"[0-9]{3}",result.split("|")[0]) else "UNKNOWN")+"|"+("PASS" if ok else "HOLD"),flush=True)
                check(ok,"INGRESS_"+scheme.upper()+"_NOT_CLOSED")
def ingress_receipt():
    return {"overlay_sha256":hashlib.sha256(OVERLAY.encode()).hexdigest(),"http_overlay_sha256":hashlib.sha256(HTTP_OVERLAY.encode()).hexdigest(),"host":HOST,"status":418,"http_policy":"EXACT_418_OR_CANONICAL_HTTPS_REDIRECT"}
def close_ingress(e,resume=False):
    require_image(e);target(e);settings(e,True);live_app(e)
    directory=dynamic_dir();http_entrypoint()
    check(not (r.WORK/"ingress-fence.json").exists(),"INGRESS_RECEIPT_EXISTS")
    if resume:
        # The existing exact HTTPS overlay is a prerequisite; never rewrite it.
        verify_overlay(directory)
    else:
        install_overlay(directory)
    p=directory/HTTP_NAME
    if resume and (p.exists() or p.is_symlink()):
        verify_overlay(directory,HTTP_NAME,HTTP_OVERLAY)
    else:
        install_overlay(directory,HTTP_NAME,HTTP_OVERLAY)
    verify_ingress_files(directory)
    for i in range(10):
        try:ingress_probe();break
        except (r.Hold,RuntimeError,subprocess.TimeoutExpired):
            if i==9:raise r.Hold("INGRESS_RELOAD_NOT_VERIFIED")
            time.sleep(2)
    a.durable_json(r.WORK/"ingress-fence.json",ingress_receipt())
    print("A02D21B_INGRESS=PASS_CLOSED_418",flush=True)
# This role is global to the cluster; guard its entire usage and memberships.
ROLE_GUARD="""(SELECT count(*) FROM pg_roles WHERE rolname IN ('sport_athlete_app','sport_athlete_migrator') AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit))=2
AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sport_athlete_migrator' AND NOT rolcanlogin)
AND NOT EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles p ON p.oid=m.member OR p.oid=m.roleid WHERE p.rolname IN ('sport_athlete_app','sport_athlete_migrator'))
AND NOT EXISTS(SELECT 1 FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND (usename IN ('sport_athlete_app','sport_athlete_migrator') OR (datname='sport_athlete' AND backend_type='client backend')))
AND NOT EXISTS(SELECT 1 FROM pg_prepared_xacts WHERE database='sport_athlete' OR owner IN ('sport_athlete_app','sport_athlete_migrator'))
AND NOT EXISTS(SELECT 1 FROM pg_database d CROSS JOIN pg_roles u WHERE d.datname='sport_athlete' AND u.rolcanlogin AND NOT u.rolsuper AND u.rolname<>'sport_athlete_app' AND has_database_privilege(u.oid,d.oid,'CONNECT'))
AND NOT EXISTS(SELECT 1 FROM pg_database d CROSS JOIN pg_roles u WHERE NOT d.datistemplate AND d.datname NOT IN ('postgres','sport_athlete') AND u.rolname IN ('sport_athlete_app','sport_athlete_migrator') AND has_database_privilege(u.oid,d.oid,'CONNECT'))
AND NOT EXISTS(SELECT 1 FROM public.garmin_personal_bindings WHERE sync_state='running' OR sync_claim IS NOT NULL)
AND NOT EXISTS(SELECT 1 FROM pg_database WHERE datname IN ('sport_athlete_rb_stage','sport_athlete_rb_quarantine'))"""
def role_sql(e):
    check(re.fullmatch(r"[0-9]{10,25}",e["system_identifier"]) and re.fullmatch(r"[0-9]{1,10}",e["source_oid"]),"PG_PIN_FORMAT")
    pin="current_database()='sport_athlete' AND NOT pg_is_in_recovery() AND current_setting('server_version_num')='180006' AND (SELECT system_identifier::text FROM pg_control_system())='"+e["system_identifier"]+"' AND (SELECT oid::text FROM pg_database WHERE datname=current_database())='"+e["source_oid"]+"' AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)"
    return "BEGIN;\nSET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='15s';\n"+r.ledger_guard(r.manifest()[:-1])+"\nDO $fence$ BEGIN IF ("+pin+" AND "+ROLE_GUARD+") IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'SPORT_FENCE_GUARD'; END IF; END $fence$;\nALTER ROLE sport_athlete_app NOLOGIN;\nSELECT pg_stat_clear_snapshot();\nDO $fence$ BEGIN IF ("+ROLE_GUARD+" AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sport_athlete_app' AND NOT rolcanlogin)) IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'SPORT_FENCE_POST'; END IF; END $fence$;\nCOMMIT;\n"
def role_catalog(pg):
    q="""SELECT encode(sha256(convert_to(jsonb_build_object('roles',(SELECT jsonb_agg(CASE WHEN rolname='sport_athlete_app' THEN to_jsonb(p)-'rolcanlogin' ELSE to_jsonb(p) END ORDER BY oid) FROM pg_roles p),'db',(SELECT jsonb_agg(to_jsonb(d)-'datfrozenxid'-'datminmxid' ORDER BY oid) FROM pg_database d),'members',(SELECT jsonb_agg(to_jsonb(m) ORDER BY roleid,member,grantor) FROM pg_auth_members m))::text,'UTF8')),'hex');"""
    return inv.psql(pg,"postgres",q)
def resume_intent(work,e,digest):
    p=r.private_file(work/"writer-fence-intent.json")
    intent=json.loads(p.read_text())
    check(intent.get("admission_sha256")==digest and intent.get("image")==e["old_image"] and intent.get("original_runtime_login") is True and intent.get("operator_external_writers_frozen") is True and re.fullmatch(r"[a-f0-9]{64}",intent.get("catalog","")),"FENCE_INTENT_MISMATCH")
    return intent["catalog"]
def final_role_fence(t,e,before):
    t.fence(e["source_oid"])
    value=t.sql("sport_athlete","SELECT ("+ROLE_GUARD+" AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sport_athlete_app' AND NOT rolcanlogin))::text;","fence-final-role-guard",readonly=True)
    check(value=="true","RUNTIME_FINAL_GUARD")
    check(role_catalog(e["container"])==before,"NEIGHBOR_CATALOG_CHANGED")
def seal(e,digest,resume=False):
    require_image(e);target(e);settings(e,True)
    check(not (r.WORK/"writer-fence.json").exists(),"FENCE_RECEIPT_EXISTS")
    mark("A02D21B_PG_PORT_POLICY",a.production_ports(e["container"]))
    receipt=json.loads(r.private_file(r.WORK/"ingress-fence.json").read_text())
    check(receipt==ingress_receipt(),"INGRESS_RECEIPT_REQUIRED")
    verify_ingress_files(dynamic_dir());ingress_probe()
    check(not inv.run(inv.D+["ps","--no-trunc","--filter","label=coolify.resourceName="+inv.APP,"--format","{{.ID}}"]),"SPORT_CONTAINER_RUNNING")
    root=Path(r.docker("info","--format","{{.DockerRootDir}}",name="fence-docker-root"))
    check(r.available_mem()>=2560*1024**2 and min(r.df(r.WORK),r.df(root))>=6*r.GIB,"FENCE_HEADROOM")
    r.MONITOR=threading.Thread(target=r.monitor,args=(root,),daemon=True);r.MONITOR.start()
    try:
        with a.Lease(a.CANONICAL_LOCK) as lease:
            check(r.run(["systemctl","is-active","hetzner-postgres-offsite.timer"],name="fence-backup-timer")=="active","BACKUP_TIMER")
            check(r.run(["systemctl","is-active","hetzner-postgres-offsite.service"],name="fence-backup-service",ok=(0,3))=="inactive","BACKUP_BUSY")
            target(e);settings(e,True);ingress_probe()
            check(not inv.run(inv.D+["ps","--no-trunc","--filter","label=coolify.resourceName="+inv.APP,"--format","{{.ID}}"]),"SPORT_CONTAINER_RUNNING")
            # Preflight the full host binding before any role mutation.
            t=a.ProductionTarget(e["container"],e["image"],e["system_identifier"],e["source_oid"],lease,e["old_revision"],e["old_revision"],e["old_image"])
            original=inv.psql(e["container"],"postgres","SELECT rolcanlogin::text FROM pg_roles WHERE rolname='sport_athlete_app';")
            if resume:
                before=resume_intent(r.WORK,e,digest)
                check(original=="false","RESUME_RUNTIME_NOT_FENCED")
                check(role_catalog(e["container"])==before,"NEIGHBOR_CATALOG_CHANGED")
                print("A02D21B_ROLE_TRANSACTION=SKIPPED_ALREADY_NOLOGIN",flush=True)
            else:
                before=role_catalog(e["container"])
                check(original=="true","RUNTIME_ORIGINAL_LOGIN_REVIEW")
                check(not (r.WORK/"writer-fence-intent.json").exists(),"FENCE_INTENT_EXISTS")
                a.durable_json(r.WORK/"writer-fence-intent.json",{"admission_sha256":digest,"original_runtime_login":True,"catalog":before,"image":e["old_image"],"operator_external_writers_frozen":True})
                lease.verify()
                args=r.DOCKER+["exec","-i",e["container"],"sh","-ec",'u="$POSTGRES_USER"; test -n "$u" || u=postgres; exec psql -X -w -qAt -v ON_ERROR_STOP=1 -U "$u" -d sport_athlete']
                r.run(args,data=role_sql(e).encode(),limit=60,name="fence-runtime-role")
            final_role_fence(t,e,before)
            verify_ingress_files(dynamic_dir());ingress_probe()
            target(e);final_role_fence(t,e,before)
            check(not (r.WORK/"writer-fence.json").exists(),"FENCE_RECEIPT_EXISTS")
            a.durable_json(r.WORK/"writer-fence.json",{"admission_sha256":digest,"runtime_nologin":True,"ingress_closed":True,"operator_external_writers_frozen":True,"catalog":before,"image":e["old_image"],"captured_epoch":int(time.time())})
            mark("A02D21B_FENCE_SHA256",a.sha(r.WORK/"writer-fence.json"))
    finally:r.STOP.set();r.MONITOR.join(timeout=3)
    print("A02D21B_WRITER_FENCE=PASS_SPORT_ONLY",flush=True)
def main():
    p=argparse.ArgumentParser()
    p.add_argument("action",choices=("image","ingress","ingress-resume","seal","seal-resume"))
    p.add_argument("--admission-sha256",required=True)
    p.add_argument("--confirm",required=True)
    args=p.parse_args()
    check(os.geteuid()==0 and os.environ.get("GITHUB_ACTIONS")!="true","PRODUCTION_ROOT_REQUIRED")
    os.umask(0o077)
    check(args.confirm=={"image":"SPORT_SAVE_IMAGE","ingress":"SPORT_CLOSE_INGRESS","ingress-resume":"SPORT_RESUME_INGRESS","seal":"SPORT_STOPPED_EXTERNAL_WRITERS_FROZEN","seal-resume":"SPORT_RESUME_FENCED_EXTERNAL_WRITERS_FROZEN"}[args.action],"EXPLICIT_FENCE_CONFIRMATION")
    check(args.admission_sha256==EXPECTED_ADMISSION,"ADMISSION_NOT_QUALIFIED")
    path=locate(args.admission_sha256);h.workspace(path)
    e=h.read_evidence(path,args.admission_sha256)
    check(e["old_revision"]==EXPECTED_REV and e["old_image"]==EXPECTED_IMAGE,"LIVE_PIN_MISMATCH")
    mark("A02D21B_WORK",str(path))
    check(not r.run(["git","-C",str(h.ROOT),"status","--porcelain","--untracked-files=all"],name="fence-code-clean"),"DIRTY_CHECKOUT")
    if args.action=="image":save_image(e)
    elif args.action=="ingress":close_ingress(e)
    elif args.action=="ingress-resume":close_ingress(e,resume=True)
    else:seal(e,args.admission_sha256,resume=args.action=="seal-resume")
if __name__=="__main__":
    try:main()
    except Exception as exc:
        print("A02D21B_HOLD="+(str(exc) if isinstance(exc,r.Hold) else type(exc).__name__),flush=True)
        sys.exit(1)
