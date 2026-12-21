#!/usr/bin/env python3
"""Sport-only 013 release. One interactive host run, no automatic data rollback.
Coolify deploy and owner SSO are supported-UI operator checkpoints, not DB edits.
No secrets, dump contents or authenticated responses are emitted.
"""
import argparse, gzip, hashlib, importlib.util, json, os, re, select, signal, stat, subprocess, sys, tempfile, threading, time
from pathlib import Path
from urllib.parse import urlparse
spec=importlib.util.spec_from_file_location("migration",Path(__file__).with_name("jsonb-cutover-migrate-approved.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
rec,f,a,r,inv=m.recovery,m.f,m.a,m.r,m.f.inv
W=m.WORK
UNIT="hetzner-postgres-offsite.service"
PREFIX="A02D24_"
def check(v,c):a.check(v,c)
def emit(k,v):print(PREFIX+k+"="+str(v),flush=True)
def prompt(message,expected,seconds=900):
    check(sys.stdin.isatty(),"INTERACTIVE_TERMINAL_REQUIRED")
    print(message+"\nType "+expected+" within "+str(seconds)+" seconds:",flush=True)
    ready,_,_=select.select([sys.stdin],[],[],seconds)
    check(bool(ready) and sys.stdin.readline().strip()==expected,"OPERATOR_CHECKPOINT_HOLD")
def docker(*args,name="release-docker",limit=60):
    return r.docker(*args,name=name,limit=limit)
def sql(e,db,body,name,readonly=True):
    check(db in ("postgres","sport_athlete"),"RELEASE_DB_SCOPE")
    args=r.DOCKER+["exec","-i",e["container"],"sh","-ec",'u="$POSTGRES_USER"; test -n "$u" || u=postgres; exec psql -X -w -qAt -v ON_ERROR_STOP=1 -U "$u" -d "$1"',"sh",db]
    return r.run(args,data=r.session_sql(body,statement_seconds=600) if readonly else body.encode(),name=name,limit=1800)
def db_pin(e):
    check(inv.one("postgres-prod")==e["container"] and inv.run(inv.D+["inspect","--format","{{.Image}}",e["container"]])==e["image"],"RELEASE_PG_CONTAINER_DRIFT")
    a.production_ports(e["container"])
    value=sql(e,"sport_athlete","SELECT system_identifier::text||'|'||(SELECT oid::text FROM pg_database WHERE datname=current_database())||'|'||current_setting('server_version_num')||'|'||pg_is_in_recovery()::text FROM pg_control_system();","release-pg-pin")
    check(value==e["system_identifier"]+"|"+e["source_oid"]+"|180006|false","RELEASE_PG_PIN")
    check(sql(e,"sport_athlete","SELECT migration_name||'|'||sha256 FROM public.schema_migrations ORDER BY migration_name;","release-ledger").splitlines()==[n+"|"+h for n,h in r.manifest()],"RELEASE_LEDGER")
    check(json.loads(sql(e,"postgres","SELECT coalesce(json_object_agg(datname,json_build_object('oid',oid::text,'allow',datallowconn)),'{}') FROM pg_database WHERE datname IN ('sport_athlete','sport_athlete_rb_stage','sport_athlete_rb_quarantine');","release-stage"))=={a.DB:{"oid":e["source_oid"],"allow":True},a.STAGE:{"oid":m.STAGE,"allow":False}},"RELEASE_STAGE_DRIFT")
def role_sql(e,enable,stage_oid=m.STAGE):
    # Used in real isolated PG fixture as well as pinned live target.
    check(re.fullmatch(r"[0-9]{10,25}",e["system_identifier"]) and re.fullmatch(r"[0-9]{1,10}",e["source_oid"]) and re.fullmatch(r"[0-9]{1,10}",stage_oid),"RELEASE_ROLE_PIN_FORMAT")
    target=("current_database()='sport_athlete' AND NOT pg_is_in_recovery() AND current_setting('server_version_num')='180006'"
        +" AND (SELECT system_identifier::text FROM pg_control_system())='"+e["system_identifier"]+"'"
        +" AND (SELECT oid::text FROM pg_database WHERE datname=current_database())='"+e["source_oid"]+"'"
        +" AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)"
        +" AND EXISTS(SELECT 1 FROM pg_database WHERE datname='sport_athlete_rb_stage' AND oid::text='"+stage_oid+"' AND NOT datallowconn)"
        +" AND NOT EXISTS(SELECT 1 FROM pg_database WHERE datname='sport_athlete_rb_quarantine')"
        +" AND (SELECT count(*) FROM pg_roles WHERE rolname IN ('sport_athlete_app','sport_athlete_migrator') AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolinherit))=2"
        +" AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sport_athlete_migrator' AND NOT rolcanlogin)"
        +" AND NOT EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles p ON p.oid=m.member OR p.oid=m.roleid WHERE p.rolname IN ('sport_athlete_app','sport_athlete_migrator'))"
        +" AND NOT EXISTS(SELECT 1 FROM pg_database d CROSS JOIN pg_roles u WHERE NOT d.datistemplate AND d.datname NOT IN ('postgres','sport_athlete','sport_athlete_rb_stage') AND u.rolname IN ('sport_athlete_app','sport_athlete_migrator') AND has_database_privilege(u.oid,d.oid,'CONNECT'))"
        +" AND NOT EXISTS(SELECT 1 FROM pg_database d CROSS JOIN pg_roles u WHERE d.datname='sport_athlete' AND u.rolcanlogin AND NOT u.rolsuper AND u.rolname<>'sport_athlete_app' AND has_database_privilege(u.oid,d.oid,'CONNECT'))")
    quiet=" AND NOT EXISTS(SELECT 1 FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND (usename IN ('sport_athlete_app','sport_athlete_migrator') OR (datname='sport_athlete' AND backend_type='client backend'))) AND NOT EXISTS(SELECT 1 FROM pg_prepared_xacts WHERE database='sport_athlete' OR owner IN ('sport_athlete_app','sport_athlete_migrator')) AND NOT EXISTS(SELECT 1 FROM public.garmin_personal_bindings WHERE sync_state='running' OR sync_claim IS NOT NULL)"
    login="EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sport_athlete_app' AND "+("" if enable else "NOT ")+"rolcanlogin)"
    before=target+(" AND NOT "+login+quiet if enable else "")
    return ("BEGIN;\nSET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='15s';\n"+r.ledger_guard(r.manifest())+"\n"
        +"DO $release$ BEGIN IF ("+before+") IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'SPORT_RELEASE_GUARD'; END IF; END $release$;\n"
        +"ALTER ROLE sport_athlete_app "+("LOGIN" if enable else "NOLOGIN")+";\n"
        +"DO $release$ BEGIN IF ("+target+" AND "+login+") IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'SPORT_RELEASE_POST'; END IF; END $release$;\nCOMMIT;\n")
def runtime_acl(e,enabled):
    out=sql(e,a.DB,(r.ROOT/"deploy/postgres/03-verify-runtime.psql").read_text(),"release-runtime-acl")
    check("SPORT_DB_RUNTIME_ACL=PASS" in out.splitlines() and "SPORT_DB_RUNTIME_LOGIN="+("ENABLED" if enabled else "DISABLED") in out.splitlines() and "SPORT_DB_MIGRATOR_LOGIN=DISABLED" in out.splitlines(),"RELEASE_ACL")
def historical(e):
    check(inv.psql(e["container"],"postgres",rec.HISTORICAL_SQL)==rec.load(W/"writer-fence.json")["catalog"],"RELEASE_HISTORICAL_CATALOG")
def stopped():
    check(not docker("ps","--no-trunc","--filter","label=coolify.resourceName="+inv.APP,"--format","{{.ID}}",name="release-app-stopped"),"SPORT_CONTAINER_RUNNING")
def ensure_old_image(e):
    # Recurrent local image cleanup is known; restore only the accepted archive,
    # never start the old image or accept a different digest.
    archive=r.private_file(W/"rollback-image.tar")
    check(a.sha(archive)=="4b6f1070a0c08b8e3051e32a8fa36b0409bdeef0a7bf499a9ba1188f14b0d7ae","ROLLBACK_ARCHIVE_SHA")
    check(a.sha(r.private_file(W/"offsite-recovery.json"))==m.OFFSITE,"OFFSITE_RECEIPT_SHA")
    receipt=rec.load(W/"image-receipt.json")
    check(receipt["image"]==e["old_image"] and receipt["bytes"]==archive.stat().st_size and receipt["archive_sha256"]==a.sha(archive),"ROLLBACK_IMAGE_EVIDENCE")
    f.image_verify(archive,e["old_image"])
    args=r.DOCKER+["image","inspect","--format","{{.Id}}"]
    def inspect(ref):
        p=subprocess.run(args+[ref],capture_output=True,text=True,timeout=30)
        if p.returncode==0:return p.stdout.strip()
        check("No such image" in p.stderr,"ROLLBACK_IMAGE_INSPECT_FAILED")
        return None
    old=inspect(e["old_image"])
    tag="sport-cutover-rollback:012"
    tagged=inspect(tag)
    check(tagged in (None,e["old_image"]),"ROLLBACK_TAG_CONFLICT")
    if old is None:
        docker("image","load","--input",str(archive),name="release-restore-old-image",limit=180)
        check(inspect(e["old_image"])==e["old_image"],"ROLLBACK_IMAGE_LOAD_IDENTITY")
        emit("OLD_IMAGE","RELOADED_EXACT_ARCHIVE")
    else:check(old==e["old_image"],"ROLLBACK_IMAGE_IDENTITY")
    if tagged is None:docker("image","tag",e["old_image"],tag,name="release-retain-old-image")
    check(inspect(tag)==e["old_image"],"ROLLBACK_TAG_IDENTITY")
    f.require_image(e)
    emit("OLD_IMAGE","PASS_LOCAL_EXACT")
def preflight(e,lease):
    m.check_code();rec.check_ingress();stopped()
    ensure_old_image(e)
    t=a.ProductionTarget(e["container"],e["image"],e["system_identifier"],e["source_oid"],lease,m.MAIN,e["old_revision"],e["old_image"])
    obj=a.Adapter.resume(t,m.PREPARED)
    check(obj.phase=="COMMITTED_013" and obj.stage_oid==m.STAGE and obj.backup_sha==m.ARCHIVE,"RELEASE_MIGRATION_STATE")
    approvals=list(W.glob("consumed-prepare-*.json"));check(len(approvals)==1,"PREPARE_APPROVAL_STATE")
    a.approval_contract(rec.load(approvals[0]),"prepare",{**t.pins(),"deployment_pin":e["old_revision"]})
    migrations=list(W.glob("consumed-migrate-*.json"));check(len(migrations)==1 and not (W/"approval-migrate.json").exists(),"MIGRATION_APPROVAL_STATE")
    approval=rec.load(migrations[0]);a.approval_contract(approval,"migrate",t.pins(),m.PREPARED,m.ARCHIVE,m.STAGE)
    outcomes=list(W.glob("adapter-outcome-*.json"));check(len(outcomes)==1 and rec.load(outcomes[0]).get("classification")=="COMMITTED_013","MIGRATION_OUTCOME_STATE")
    m.check_offsite(approvals[0]);historical(e);runtime_acl(e,False)
    t.fence(t.source_oid,stage_oid=m.STAGE)
    emit("PREFLIGHT","PASS_013_NOLOGIN_RECOVERY_AND_FENCES")
def git_blob(path):
    data=path.read_bytes()
    return hashlib.sha1(("blob "+str(len(data))+"\0").encode()+data).hexdigest()
def backup_contract(e):
    base=Path("/usr/local/libexec/hetzner-backup")
    for n,h in (("daily-postgres-offsite.sh","21a9ecf074c8ee3cad8e736f1f3882e843c0fa91"),("first-postgres-backup.sh","fe8e3e4fb99e01154e2605357a4638aceec4287a")):
        p=base/n;check(p.is_file() and p.resolve()==p and p.stat().st_uid==0 and not p.stat().st_mode&0o022 and git_blob(p)==h,"BACKUP_SCRIPT_DRIFT")
    frag=Path(r.run(["systemctl","show",UNIT,"--property=FragmentPath","--value"],name="release-backup-unit-path"))
    check(frag.is_file() and frag.stat().st_uid==0 and not frag.stat().st_mode&0o022 and git_blob(frag)=="a2c64b473ddd159a9c637de527dec0fc1f1c1d57","BACKUP_UNIT_DRIFT")
    check(not r.run(["systemctl","show",UNIT,"--property=DropInPaths","--value"],name="release-backup-dropins"),"BACKUP_UNIT_DROPIN_REVIEW")
    check(docker("inspect","--format","{{.Id}}","n5fixrv7eaigylckgrf8dyti",name="release-backup-pg")==e["container"],"BACKUP_APPLICATION_CLUSTER_DRIFT")
    rec.restic_env()
    check(r.run(["systemctl","is-active","hetzner-postgres-offsite.timer"],name="release-backup-timer")=="active","BACKUP_TIMER_INACTIVE")
def dump_contract(lines,manifest):
    # Verify exact table-qualified constraint identities; PG emits CHECKs
    # inside CREATE TABLE, and may repeat the same name on different tables.
    # COPY payloads are never interpreted as DDL or printed.
    in_sport=False; copy_kind=None; ledger=[]; sport_count=0; constraints=set(); table=None
    for line in lines:
        if isinstance(line,bytes):line=line.decode("utf-8")
        line=line.rstrip("\r\n")
        if copy_kind is not None:
            if line=="\\.":copy_kind=None;continue
            if copy_kind=="ledger":
                fields=line.split("\t")
                check(len(fields)==3,"DUMP_LEDGER_ROW")
                ledger.append((fields[0],fields[1]))
            continue
        if line.startswith("\\connect "):
            in_sport=line in ("\\connect sport_athlete",'\\connect "sport_athlete"')
            if in_sport:sport_count+=1
            table=None
            continue
        if not in_sport:continue
        if line.startswith("COPY ") and line.endswith(" FROM stdin;"):
            copy_kind="ledger" if line=="COPY public.schema_migrations (migration_name, sha256, applied_at) FROM stdin;" else "other"
            continue
        match=re.match(r"^(?:CREATE TABLE |ALTER TABLE (?:ONLY )?)public\.([a-z0-9_]+)\b",line)
        if match:table=match.group(1)
        match=re.match(r"^\s*(?:ALTER TABLE (?:ONLY )?public\.[a-z0-9_]+\s+)?(?:ADD )?CONSTRAINT (ck_jsonb_[a-z0-9_]+)\s+CHECK\b",line)
        if match:
            check(table is not None and (table,match.group(1)) not in constraints,"DUMP_CONSTRAINT_SCOPE")
            constraints.add((table,match.group(1)))
        if line.endswith(";"):table=None
    check(sport_count==1 and copy_kind is None and sorted(ledger)==sorted(manifest) and len(ledger)==13,"REGULAR_BACKUP_LEDGER_013")
    expected={(x.split("|")[1],x.split("|")[2]) for x in r.constraint_lines()}
    check(constraints==expected and len(constraints)==33,"REGULAR_BACKUP_CONSTRAINTS_33")
def backup_receipt(e):
    backup_contract(e)
    receipt=W/"release-backup.json"
    if receipt.exists() or receipt.is_symlink():
        info=rec.load(receipt)
        check(info.get("main")==m.MAIN and info.get("prepared_sha256")==m.PREPARED and info.get("offsite_recovery_sha256")==m.OFFSITE and info.get("verified_013") is True,"REGULAR_BACKUP_RECEIPT_DRIFT")
        sid=info["snapshot_id"];directory=Path(info["directory"])
    else:
        check(r.run(["systemctl","is-active",UNIT],name="release-backup-idle",ok=(0,3))=="inactive","REGULAR_BACKUP_BUSY")
        started=int(time.time())
        emit("REGULAR_BACKUP","RUN_EXISTING_UNIT")
        # No canonical lease here: the existing unit takes it itself.
        r.run(["systemctl","start",UNIT],limit=21600,name="release-backup-start")
        check(r.run(["systemctl","show",UNIT,"--property=Result","--value"],name="release-backup-result")=="success","REGULAR_BACKUP_FAILED")
        logs=r.run(["journalctl","-u",UNIT,"--since","@"+str(started),"--no-pager","-o","cat"],limit=120,name="release-backup-journal")
        paths=re.findall(r"^DATABASE_BACKUP_PATH=(/var/backups/schwachsinn/[0-9]{8}T[0-9]{6}Z)$",logs,re.M)
        short=re.findall(r"^OFFSITE_SNAPSHOT_CONFIRMED=([a-f0-9]{8,64})$",logs,re.M)
        check(len(paths)==len(short)==1 and "POSTGRES_OFFSITE_BACKUP=SUCCESS" in logs.splitlines(),"REGULAR_BACKUP_RUN_EVIDENCE")
        directory=Path(paths[0])
        rows=json.loads(r.run(["restic","snapshots","--json","--tag","postgres-daily","--path",str(directory)],limit=120,name="release-backup-snapshots"))
        sid=rec.snapshot_id(rows,short[0],[str(directory)])
        info=None
    check(re.fullmatch(r"/var/backups/schwachsinn/[0-9]{8}T[0-9]{6}Z",str(directory)) and directory.resolve()==directory and directory.stat().st_uid==0 and not directory.stat().st_mode&0o077,"REGULAR_BACKUP_DIRECTORY")
    archive=r.private_file(directory/"applications.sql.gz")
    manifest=r.private_file(directory/"MANIFEST").read_text()
    check("applications_container=n5fixrv7eaigylckgrf8dyti" in manifest.splitlines(),"REGULAR_BACKUP_SOURCE")
    digest=a.sha(archive)
    check(digest+"  applications.sql.gz" in r.private_file(directory/"SHA256SUMS").read_text().splitlines(),"REGULAR_BACKUP_ARCHIVE_SHA")
    if info:check(info["applications_sha256"]==digest,"REGULAR_BACKUP_LOCAL_DRIFT")
    with gzip.open(archive,"rb") as stream:dump_contract(stream,r.manifest())
    # Download the exact application-cluster gzip from the regular encrypted
    # snapshot, hash it and parse its 013 ledger. No broad cluster restore.
    check(r.df(W)>=6*r.GIB+archive.stat().st_size,"REGULAR_BACKUP_DOWNLOAD_HEADROOM")
    fd,tmp=tempfile.mkstemp(prefix="release-regular-download.",dir=W);os.close(fd);tmp=Path(tmp)
    try:
        r.run(["restic","dump",sid,str(archive)],output=tmp,limit=7200,name="release-backup-download")
        check(a.sha(tmp)==digest,"REGULAR_BACKUP_REMOTE_SHA")
        with gzip.open(tmp,"rb") as stream:dump_contract(stream,r.manifest())
    finally:tmp.unlink(missing_ok=True)
    if not receipt.exists():a.durable_json(receipt,{"main":m.MAIN,"prepared_sha256":m.PREPARED,"offsite_recovery_sha256":m.OFFSITE,"snapshot_id":sid,"directory":str(directory),"applications_sha256":digest,"verified_013":True})
    emit("REGULAR_BACKUP","PASS_013_DAILY_ENCRYPTED_REMOTE_BYTES")
    emit("REGULAR_SNAPSHOT",sid)
    return a.sha(receipt)
def route_contract(doc,callback):
    # All secret values are local only; return a digest, never the secret.
    middle=doc["http"]["middlewares"]
    chain=middle["sport-preview-chain"]["chain"]["middlewares"]
    check(chain==["sport-preview-strip","sport-preview-auth","sport-preview-inject"],"AUTH_CHAIN_ORDER")
    strip={k.lower():v for k,v in middle["sport-preview-strip"]["headers"]["customRequestHeaders"].items()}
    check(all(strip.get(k)=="" for k in ("x-sam-proxy-secret","x-authentik-uid","x-authentik-email","x-authentik-name","x-authentik-jwt","x-authentik-username","x-authentik-groups","x-sam-target-athlete")),"AUTH_STRIP_HEADERS")
    auth=middle["sport-preview-auth"]["forwardAuth"]
    addr=urlparse(auth["address"])
    check(addr.scheme=="http" and addr.hostname and addr.port==9000 and addr.path=="/outpost.goauthentik.io/auth/traefik" and not (addr.username or addr.password or addr.query or addr.fragment),"AUTH_OUTPOST_ADDRESS")
    check(auth.get("trustForwardHeader") is False and set(x.lower() for x in auth.get("authRequestHeaders",[]))=={"cookie","user-agent","accept"} and [x.lower() for x in auth.get("authResponseHeaders",[])]==["x-authentik-uid"] and not auth.get("authResponseHeadersRegex"),"AUTH_FORWARD_CONTRACT")
    inject={k.lower():v for k,v in middle["sport-preview-inject"]["headers"]["customRequestHeaders"].items()}
    check(set(inject)=={"x-sam-proxy-secret"} and isinstance(inject["x-sam-proxy-secret"],str) and len(inject["x-sam-proxy-secret"])>=32,"AUTH_INJECT_CONTRACT")
    routers=callback["http"]["routers"];services=callback["http"]["services"]
    check(len(routers)==1,"OUTPOST_ROUTER_SCOPE")
    router=next(iter(routers.values()))
    expected="Host(\x60"+f.HOST+"\x60) && PathPrefix(\x60/outpost.goauthentik.io/\x60)"
    check(router["rule"]==expected and router["entryPoints"]==["https"] and router.get("priority",0)>1 and router.get("tls") is not None and router.get("middlewares",[]) in (["sport-preview-strip"],["sport-preview-strip@file"]),"OUTPOST_ROUTER_CONTRACT")
    svc=services[router["service"].removesuffix("@file")]["loadBalancer"]["servers"]
    check(svc==[{"url":addr.scheme+"://"+addr.netloc}],"OUTPOST_SERVICE_DRIFT")
    return hashlib.sha256(inject["x-sam-proxy-secret"].encode()).hexdigest(),addr.scheme+"://"+addr.netloc+"/outpost.goauthentik.io/ping"
def read_routes():
    import yaml
    class UniqueLoader(yaml.SafeLoader):pass
    def mapping(loader,node):
        result={}
        for k,v in node.value:
            key=loader.construct_object(k,deep=True)
            check(key not in result,"DUPLICATE_YAML_KEY")
            result[key]=loader.construct_object(v,deep=True)
        return result
    UniqueLoader.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG,mapping)
    directory=f.dynamic_dir()
    documents=[]
    for n in ("sport-journal-authentik.yaml","sport-journal-outpost.yaml"):
        p=directory/n
        check(p.resolve()==p and p.is_file() and p.stat().st_uid==0 and not p.stat().st_mode&0o022,"AUTH_CONFIG_FILE")
        documents.append(yaml.load(p.read_text(),Loader=UniqueLoader))
    return route_contract(*documents)
def image_manifest():
    data=subprocess.check_output(["git","-C",str(r.ROOT),"ls-tree","-r","-z",m.MAIN,"--","server.mjs","runtime-config.json","package.json","package-lock.json","src","site","migrations","scripts","contracts"])
    files={}
    for entry in data.decode().split("\0"):
        if not entry:continue
        meta,path=entry.split("\t",1);mode,kind,blob=meta.split()
        check(kind=="blob" and mode in ("100644","100755") and re.fullmatch(r"[a-zA-Z0-9_./-]+",path),"IMAGE_MANIFEST_PATH")
        files[path]=blob
    check(len(files)>20 and "server.mjs" in files,"IMAGE_MANIFEST_EMPTY")
    return files
IMAGE_JS="""const fs=require('fs'),crypto=require('crypto');let files=JSON.parse(fs.readFileSync(0,'utf8'));for(const [p,h] of Object.entries(files)){let path='/app/'+p;if(!fs.lstatSync(path).isFile())process.exit(1);let b=fs.readFileSync(path);if(crypto.createHash('sha1').update('blob '+b.length+'\\0').update(b).digest('hex')!==h)process.exit(1);} console.log('MATCH');"""
CONFIG_JS="""import {loadConfig} from './src/config.mjs';import {createHash} from 'node:crypto';const c=loadConfig();const flags=['GARMIN_MANUAL_IMPORT_ENABLED','GARMIN_SCHEDULED_SYNC_ENABLED','GARMIN_PRODUCTION_RELEASE_ENABLED','GARMIN_SYNC_CONTROL_ENABLED','GARMIN_WELLNESS_PROBE_ENABLED'];let u=new URL(c.db.url);if(c.nodeEnv!=='production'||c.appStatus!=='active'||!c.personal.enabled||c.personal.preview||c.auth.mode!=='proxy'||c.publicOrigin!=='https://sport.ratzeburg-ai.de'||!c.auth.ownerSubject||c.auth.sharedSecretHeader!=='x-sam-proxy-secret'||c.auth.subjectHeader!=='x-authentik-uid'||c.auth.emailHeader!=='x-authentik-email'||c.auth.nameHeader!=='x-authentik-name'||u.username!=='sport_athlete_app'||u.pathname!=='/sport_athlete'||flags.some(k=>process.env[k]!=='false'&&!(k==='GARMIN_WELLNESS_PROBE_ENABLED'&&process.env[k]===undefined)))process.exit(1);console.log(createHash('sha256').update(c.auth.sharedSecret).digest('hex'));"""
TARGET_JS="""import postgres from 'postgres';let s;try{s=postgres(process.env.DATABASE_URL,{max:1,connect_timeout:5,prepare:false});let v=await s.begin(async t=>{await t.unsafe('SET TRANSACTION READ ONLY');await t.unsafe("SET LOCAL statement_timeout='5s'");return t.unsafe("SELECT current_database() db,current_user AS role,inet_server_addr()::text addr,current_setting('server_version_num') AS version");});console.log(JSON.stringify(v[0]));}catch{process.exitCode=1;}finally{if(s)await s.end({timeout:5});}"""
SMOKE_JS="""const tests=[['/healthz',{},200],['/api/v1/me',{},401],['/api/v1/me',{'x-authentik-uid':'forged','x-sam-proxy-secret':'forged'},401],['/api/v1/internal/specialists/artifacts/invalid',{},401]];for(let i=0;i<3;i++){let [p,h,status]=tests[i];let r=await fetch('http://127.0.0.1:3000'+p,{headers:h,redirect:'manual',signal:AbortSignal.timeout(5000)});if(r.status!==status)process.exit(1);if(i===0){let j=await r.json();if(j.ok!==true||j.status!=='active')process.exit(1);}}console.log('PASS');"""
def verify_app(e,secret_digest,ping):
    app=inv.one(inv.APP)
    v=docker("inspect","--format",'[{{json .Config.Image}},{{json .Image}},{{json .HostConfig.PortBindings}},{{json .Config.User}},{{json .Config.Cmd}},{{json .Mounts}},{{json .NetworkSettings.Networks}},{{json .State.Health.Status}}]',app,name="release-app-fields")
    ref,image,ports,user,cmd,mounts,net,health=json.loads(v)
    check(ref.rsplit(":",1)[-1]==m.MAIN and re.fullmatch(r"sha256:[a-f0-9]{64}",image) and not ports and user in ("node","1000","1000:1000") and cmd==["node","server.mjs"] and health=="healthy","NEW_APP_IMAGE_OR_HEALTH")
    check(set(net)=={"coolify"} and not any(x["Destination"]=="/app" or x["Destination"].startswith("/app/") for x in mounts),"NEW_APP_NETWORK_OR_MOUNTS")
    check(f.live_app({**e,"old_revision":m.MAIN,"old_image":image})==app,"NEW_APP_ROUTE")
    files=image_manifest()
    check(r.run(r.DOCKER+["exec","-i","-w","/app",app,"node","-e",IMAGE_JS],data=json.dumps(files).encode(),limit=120,name="release-app-content")=="MATCH","NEW_APP_SOURCE_HASH")
    check(docker("exec","-w","/app",app,"node","--input-type=module","-e",CONFIG_JS,name="release-config")==secret_digest,"NEW_APP_CONFIG_AUTH_OR_GARMIN")
    target=json.loads(docker("exec","-w","/app",app,"node","--input-type=module","-e",TARGET_JS,name="release-db-target"))
    ips=docker("inspect","--format","{{range .NetworkSettings.Networks}}{{.IPAddress}} {{.GlobalIPv6Address}} {{end}}",e["container"],name="release-db-ips").split()
    check(target["db"]==a.DB and target["role"]==a.APP and target["version"]=="180006" and target["addr"].split("/")[0] in ips,"NEW_APP_DB_TARGET")
    check(docker("exec","-w","/app",app,"node","scripts/readiness.mjs",name="release-readiness")=="READY","NEW_APP_READINESS")
    check(docker("exec",app,"node","--input-type=module","-e",SMOKE_JS,name="release-smoke")=="PASS","NEW_APP_SMOKE")
    js="const r=await fetch("+json.dumps(ping)+",{redirect:'manual',signal:AbortSignal.timeout(5000)});if(r.status!==204)process.exit(1);console.log('PASS');"
    check(docker("exec",app,"node","--input-type=module","-e",js,name="release-outpost-internal")=="PASS","OUTPOST_INTERNAL")
    emit("APP","PASS_EXACT_SOURCE_IMAGE_DB_READY_AUTH_GARMIN_OFF")
    emit("IMAGE",image)
    return app,image
def remove_overlay(directory,name,content):
    f.verify_overlay(directory,name,content)
    (directory/name).unlink()
    fd=os.open(directory,os.O_DIRECTORY)
    try:os.fsync(fd)
    finally:os.close(fd)
def probe_open():
    for local in (True,False):
        for path in ("/","/healthz","/api/v1/me","/api/v1/deployment-check"):
            for spoof in (False,True):
                args=["curl","--noproxy","*","--silent","--show-error","--max-time","8","--output","/dev/null","--write-out","%{http_code}|%{redirect_url}"]
                if local:args+=["--resolve",f.HOST+":443:127.0.0.1"]
                if spoof:args+=["-H","X-Authentik-Uid: forged","-H","X-Sam-Proxy-Secret: forged"]
                code,_,location=inv.run(args+["https://"+f.HOST+path]).partition("|")
                if code=="418":raise r.Hold("TLS_OVERLAY_RELOAD_PENDING")
                check(code in ("302","303","307") and urlparse(location).scheme=="https" and urlparse(location).hostname,"PUBLIC_AUTH_NOT_REDIRECT")
            emit("AUTH_PROBE",("LOCAL" if local else "DNS")+"|"+path+"|PASS")
        args=["curl","--noproxy","*","--silent","--show-error","--max-time","8","--output","/dev/null","--write-out","%{http_code}"]
        if local:args+=["--resolve",f.HOST+":443:127.0.0.1"]
        status=inv.run(args+["https://"+f.HOST+"/outpost.goauthentik.io/ping"])
        if status=="418":raise r.Hold("TLS_OVERLAY_RELOAD_PENDING")
        check(status=="204","PUBLIC_OUTPOST_PING")
        # The HTTP overlay deliberately remains in place. Never allow
        # application bytes over plaintext during or after the release.
        for path in ("/","/healthz","/api/v1/me","/api/v1/deployment-check","/outpost.goauthentik.io/ping"):
            args=["curl","--noproxy","*","--silent","--show-error","--max-time","8","--output","/dev/null","--write-out","%{http_code}"]
            if local:args+=["--resolve",f.HOST+":80:127.0.0.1"]
            check(inv.run(args+["http://"+f.HOST+path])=="418","PLAINTEXT_HTTP_NOT_CLOSED")
    emit("AUTH_BOUNDARY","PASS_REDIRECT_SPOOF_DENIED_OUTPOST_HTTP_CLOSED")
def open_https(directory):
    # Keep plaintext HTTP closed by the exact existing maintenance overlay.
    f.verify_ingress_files(directory)
    remove_overlay(directory,f.NAME,f.OVERLAY)
    for i in range(10):
        try:probe_open();return
        except r.Hold as exc:
            # Never keep an unexpectedly unprotected route open to retry.
            if str(exc)!="TLS_OVERLAY_RELOAD_PENDING" or i==9:raise
            time.sleep(2)
def refence(e):
    # No data rollback. On any failure after LOGIN intent, restore exact
    # overlays and disable only the admitted runtime role. Stop only Sport.
    ok=True
    try:
        directory=f.dynamic_dir()
        for name,content in ((f.NAME,f.OVERLAY),(f.HTTP_NAME,f.HTTP_OVERLAY)):
            p=directory/name
            if not p.exists() and not p.is_symlink():f.install_overlay(directory,name,content)
            f.verify_overlay(directory,name,content)
        f.ingress_probe()
    except Exception:ok=False;emit("FAILSAFE_INGRESS","HOLD_MANUAL_REVIEW")
    try:
        # Cleanup command bypasses emergency abort; still pinned inside SQL.
        check(inv.one("postgres-prod")==e["container"],"FAILSAFE_DB_TARGET")
        sql(e,a.DB,role_sql(e,False),"cleanup-release-role",readonly=False)
        emit("FAILSAFE_RUNTIME","NOLOGIN")
    except Exception:ok=False;emit("FAILSAFE_RUNTIME","HOLD_MANUAL_REVIEW")
    try:
        ids=inv.run(inv.D+["ps","--no-trunc","--filter","label=coolify.resourceName="+inv.APP,"--format","{{.ID}}"]).splitlines()
        for cid in ids:
            check(re.fullmatch(r"[a-f0-9]{64}",cid),"FAILSAFE_APP_ID")
            check(inv.run(inv.D+["inspect","--format",'{{index .Config.Labels "coolify.resourceName"}}',cid])==inv.APP,"FAILSAFE_APP_SCOPE")
            docker("stop","--time","20",cid,name="cleanup-release-app-stop",limit=45)
        check(not inv.run(inv.D+["ps","--filter","label=coolify.resourceName="+inv.APP,"--format","{{.ID}}"]),"FAILSAFE_APP_STILL_RUNNING")
        q="SELECT (NOT EXISTS(SELECT 1 FROM pg_stat_activity WHERE usename='sport_athlete_app' AND backend_type='client backend') AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sport_athlete_app' AND NOT rolcanlogin))::text;"
        # Use private readonly inventory here, because resource ABORT may be set.
        check(inv.psql(e["container"],"postgres",q)=="true","FAILSAFE_SESSIONS_REMAIN")
        a.coolify_fence_contract(*inv.coolify_snapshot(),m.MAIN)
        emit("FAILSAFE_APP","STOPPED_QUEUE_IDLE")
    except Exception:ok=False;emit("FAILSAFE_APP","HOLD_MANUAL_REVIEW")
    emit("FAILSAFE","REFENCED_NO_DATA_ROLLBACK" if ok else "HOLD_MANUAL_FENCE_CHECK")
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--confirm",required=True)
    parser.add_argument("--external-writers-frozen",action="store_true")
    args=parser.parse_args()
    check(args.confirm=="SPORT_RELEASE_013" and args.external_writers_frozen,"RELEASE_AUTHORIZATION")
    check(sys.stdin.isatty(),"INTERACTIVE_TERMINAL_REQUIRED")
    os.umask(0o077);f.h.workspace(W)
    e=f.h.read_evidence(W,f.EXPECTED_ADMISSION)
    intent=W/"release-intent.json";done=W/"release-complete.json"
    check(not any(p.exists() or p.is_symlink() for p in (intent,intent.with_suffix(".partial"),done,done.with_suffix(".partial"))),"EXISTING_RELEASE_INTENT_CLASSIFY_ONLY")
    secret_digest,ping=read_routes()
    root=Path(docker("info","--format","{{.DockerRootDir}}",name="release-docker-root"))
    check(root.is_dir() and r.available_mem()>=2560*1024**2 and min(r.df(W),r.df(root))>=6*r.GIB,"RELEASE_HEADROOM")
    r.MONITOR=threading.Thread(target=r.monitor,args=(root,),daemon=True);r.MONITOR.start()
    boundary=False;complete=False
    try:
        with a.Lease(a.CANONICAL_LOCK) as lease:preflight(e,lease)
        backup_sha=backup_receipt(e)
        # Operator confirms supported UI settings and external writers before
        # crossing the deliberately conservative, irreversible rollback boundary.
        prompt("Coolify: only Sport, exact main pin, auto/preview/scheduler OFF, no hooks. Confirm no alternate public route/Caddy bypass and owner-only Authentik policy; all external/admin writers remain frozen. No data rollback after LOGIN.","RELEASE_013")
        with a.Lease(a.CANONICAL_LOCK) as lease:
            preflight(e,lease)
            check(read_routes()==(secret_digest,ping),"AUTH_CONFIG_DRIFT")
            check(not r.ABORT.is_set() and not r.RESOURCE.get("monitor_error"),"RELEASE_RESOURCE_GATE")
            a.durable_json(intent,{"main":m.MAIN,"prepared_sha256":m.PREPARED,"offsite_sha256":m.OFFSITE,"regular_backup_sha256":backup_sha,"rollback_boundary":"NO_DATA_ROLLBACK_FROM_INTENT","captured_epoch":int(time.time())})
            boundary=True
            sql(e,a.DB,role_sql(e,True),"release-role-login",readonly=False)
            runtime_acl(e,True);historical(e);emit("WRITER_BOUNDARY","LOGIN_ENABLED_NO_DATA_ROLLBACK")
            # Coolify deploy is deliberately via the supported UI, not direct
            # internal database mutation, shell token discovery, or guessed API.
            prompt("In Coolify click Deploy ONLY for Sport on the pinned main. Wait for successful deployment and healthy status; do not activate Garmin or change routing. Then return here.","DEPLOYED_013",1800)
            a.coolify_fence_contract(*inv.coolify_snapshot(),m.MAIN)
            rec.check_ingress();db_pin(e);runtime_acl(e,True);historical(e)
            app,image=verify_app(e,secret_digest,ping)
            # Startup/readiness and our unauthenticated smoke must not change
            # the source before opening ingress. DB may be LOGIN, so use a
            # read-only snapshot directly rather than the NOLOGIN adapter.
            prepared=rec.load(W/"adapter-prepared.json")
            actual=sql(e,a.DB,r.snapshot_sql(False,True),"release-startup-snapshot").splitlines()
            r.validate(actual,r.manifest(),constraints=True,shapes=True)
            check(r.comparison(actual)==r.comparison(prepared["semantic"]),"STARTUP_DATA_DRIFT")
            emit("STARTUP_DATA","PASS_UNCHANGED_BEFORE_INGRESS")
            check(read_routes()==(secret_digest,ping),"AUTH_CONFIG_DRIFT")
            open_https(f.dynamic_dir())
            prompt("Open https://sport.ratzeburg-ai.de in browser. Verify Authentik owner login and that your existing Sport Journal and activities load correctly. Do not test a write or change provider settings. If any failure, Ctrl-C.","OWNER_SSO_PASS")
            probe_open();f.verify_overlay(f.dynamic_dir(),f.HTTP_NAME,f.HTTP_OVERLAY)
            check(read_routes()==(secret_digest,ping),"AUTH_CONFIG_DRIFT")
            a.coolify_fence_contract(*inv.coolify_snapshot(),m.MAIN)
            db_pin(e);runtime_acl(e,True);historical(e)
            check(inv.one(inv.APP)==app,"APP_CONTAINER_DRIFT")
            check(r.run(["systemctl","is-active","hetzner-postgres-offsite.timer"],name="release-final-backup-timer")=="active","BACKUP_TIMER_INACTIVE")
            check(not r.ABORT.is_set() and not r.RESOURCE.get("monitor_error"),"RELEASE_RESOURCE_GATE")
            a.durable_json(done,{"main":m.MAIN,"image":image,"app":app,"schema":"013","runtime_login":True,"https_open":True,"http_policy":"EXACT_418_CLOSED","owner_sso_operator_verified":True,"garmin_disabled":True,"regular_backup_sha256":backup_sha,"offsite_recovery_sha256":m.OFFSITE,"no_data_rollback":True,"captured_epoch":int(time.time())})
            complete=True
            emit("RELEASE_SHA256",a.sha(done))
            emit("RELEASE","PASS_013_HTTPS_OWNER_SSO_BACKUP_GARMIN_OFF")
    except BaseException:
        if boundary and not complete:
            # Ignore a second terminal signal during emergency re-fencing.
            for sig in (signal.SIGTERM,signal.SIGHUP,signal.SIGINT):signal.signal(sig,signal.SIG_IGN)
            refence(e)
        raise
    finally:r.STOP.set();r.MONITOR.join(timeout=3)
if __name__=="__main__":
    def interrupted(*_):raise KeyboardInterrupt
    signal.signal(signal.SIGTERM,interrupted);signal.signal(signal.SIGHUP,interrupted)
    try:main()
    except BaseException as exc:
        emit("HOLD",str(exc) if isinstance(exc,r.Hold) else type(exc).__name__)
        sys.exit(1)
