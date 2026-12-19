#!/usr/bin/env python3
"""A0.2d.2b.0e shared-cluster adapter. No live CLI.
Fixture qualification is isolated. Production binding is implemented as a
library with canonical lease, pinned target and separate operator receipts;
a separately approved entry point and real admission are still required.
"""
import fcntl, hashlib, importlib.util, json, os, re, stat, subprocess, time
from pathlib import Path
spec=importlib.util.spec_from_file_location("cutover",Path(__file__).with_name("jsonb-cutover-transaction.py"))
cutover=importlib.util.module_from_spec(spec);spec.loader.exec_module(cutover)
r=cutover.r
DB="sport_athlete"
STAGE="sport_athlete_rb_stage"
QUARANTINE="sport_athlete_rb_quarantine"
NAMES={DB,STAGE,QUARANTINE,"postgres"}
ROLE="sport_athlete_migrator"
APP="sport_athlete_app"
CANONICAL_LOCK=Path("/run/lock/hetzner-postgres-offsite.lock")

def check(v,code):r.check(v,code)
def mark(s):print(s,flush=True)
def sha(path):
    with path.open("rb") as f:return hashlib.file_digest(f,"sha256").hexdigest()
def durable_json(path,data):
    p=path.with_suffix(".partial")
    with p.open("x") as f:
        os.fchmod(f.fileno(),0o600)
        json.dump(data,f,sort_keys=True,indent=2);f.write("\n");f.flush();os.fsync(f.fileno())
    os.replace(p,path)
    fd=os.open(path.parent,os.O_DIRECTORY)
    try:os.fsync(fd)
    finally:os.close(fd)

class Lease:
    def __init__(self,path):self.path=Path(path);self.fd=None
    def __enter__(self):
        fd=os.open(self.path,os.O_RDWR|os.O_NOFOLLOW|os.O_CLOEXEC)
        try:
            s=os.fstat(fd)
            check(stat.S_ISREG(s.st_mode) and s.st_uid==0,"LEASE_FILE_IDENTITY")
            try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            except BlockingIOError:raise r.Hold("BACKUP_LEASE_BUSY")
            self.fd=fd;self.verify()
            return self
        except BaseException:
            self.fd=None;os.close(fd);raise
    def verify(self):
        check(self.fd is not None,"BACKUP_LEASE_REQUIRED")
        a=os.fstat(self.fd);b=self.path.lstat()
        check(stat.S_ISREG(b.st_mode) and (a.st_dev,a.st_ino)==(b.st_dev,b.st_ino),"BACKUP_LEASE_REPLACED")
        fcntl.flock(self.fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
    def __exit__(self,*_):
        if self.fd is not None:os.close(self.fd);self.fd=None

def fixture_scope(work,lease):
    check(os.geteuid()==0 and os.environ.get("CI")=="true" and os.environ.get("GITHUB_ACTIONS")=="true","FIXTURE_EXECUTION_ONLY")
    check(work.parent==Path("/var/tmp") and work.name.startswith("sam-adapter-fixture.") and work.resolve()==work,"FIXTURE_WORK_REQUIRED")
    s=work.lstat();check(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not(s.st_mode&0o077),"PRIVATE_EVIDENCE_DIRECTORY_REQUIRED")
    check(lease.path==work/"backup.lock" and lease.path!=CANONICAL_LOCK,"FIXTURE_LEASE_REQUIRED")
    lease.verify()

class Target:
    """Immutable target pins; no discover-and-write fallback."""
    def __init__(self,container,image,system_identifier,source_oid,fixture_label,lease):
        check(re.fullmatch(r"[a-f0-9]{64}",container) and re.fullmatch(r"sha256:[a-f0-9]{64}",image),"TARGET_PIN_FORMAT")
        check(re.fullmatch(r"[0-9]{10,25}",system_identifier) and re.fullmatch(r"[0-9]{1,10}",str(source_oid)),"TARGET_DB_PIN_FORMAT")
        check(re.fullmatch(r"[a-zA-Z0-9_-]+",fixture_label),"TARGET_LABEL_FORMAT")
        self.container=container;self.image=image;self.system_identifier=system_identifier
        self.source_oid=str(source_oid);self.label=fixture_label;self.lease=lease;self.work=r.WORK
        self.scope();self.verify()
    def scope(self):fixture_scope(self.work,self.lease)
    def authorize(self,action,prepared_sha=None,archive_sha=None,stage_oid=None):
        self.scope()
        check(action in ("prepare","migrate","rollback"),"ACTION_SCOPE")
    def command(self,db):
        check(db in NAMES,"DATABASE_OUT_OF_SCOPE")
        return r.DOCKER+["exec","-i",self.container,"sh","-ec",
            'u="$POSTGRES_USER"; test -n "$u" || u=postgres; exec psql -X -w -qAt -v ON_ERROR_STOP=1 -U "$u" -d "$1"',"sh",db]
    def verify(self):
        self.scope()
        check(r.WORK==self.work,"TARGET_WORKSPACE_CHANGED")
        v=r.docker("inspect","--format",'{{.Id}}|{{.Image}}|{{.HostConfig.NetworkMode}}|{{index .Config.Labels "sam.adapter.fixture"}}|{{.State.Running}}',self.container,name="adapter-target-identity")
        check(v==self.container+"|"+self.image+"|none|"+self.label+"|true","TARGET_CONTAINER_CHANGED")
        check(r.docker("inspect","--format","{{json .HostConfig.PortBindings}}",self.container,name="adapter-target-ports") in ("null","{}"),"TARGET_PORTS")
        self.verify_cluster()
    def verify_cluster(self):
        value=r.run(self.command("postgres"),data=r.session_sql("SELECT system_identifier::text||'|'||current_setting('server_version_num')||'|'||(NOT pg_is_in_recovery() AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper))::text FROM pg_control_system();"),name="adapter-cluster-pin")
        check(value==self.system_identifier+"|180006|true","TARGET_CLUSTER_CHANGED")
    def sql(self,db,body,name,limit=60,readonly=False):
        self.verify()
        return r.run(self.command(db),data=r.session_sql(body,statement_seconds=600) if readonly else body.encode(),name=name,limit=limit)
    def snapshot(self,db,name,normalized=False,shapes=False):
        return self.sql(db,r.snapshot_sql(normalized,shapes),name,limit=1800,readonly=True).splitlines()
    def sequence(self,db):
        return self.sql(db,"SELECT last_value||'|'||is_called::text FROM public.audit_log_id_seq;","adapter-sequence",readonly=True)
    def inventory(self):
        return json.loads(self.sql("postgres","""SELECT coalesce(json_object_agg(datname,json_build_object('oid',oid::text,'allow',datallowconn)),'{}') FROM pg_database WHERE datname IN ('sport_athlete','sport_athlete_rb_stage','sport_athlete_rb_quarantine');""","adapter-db-inventory",readonly=True))
    def fence(self,canonical_oid,stage_oid=None,quarantine_oid=None):
        expected={DB:{"oid":str(canonical_oid),"allow":True}}
        if stage_oid:expected[STAGE]={"oid":str(stage_oid),"allow":False}
        if quarantine_oid:expected[QUARANTINE]={"oid":str(quarantine_oid),"allow":False}
        check(self.inventory()==expected,"TARGET_DATABASE_OID_OR_COLLISION")
        value=self.sql("postgres","""SELECT (
          (SELECT count(*) FROM pg_roles WHERE rolname IN ('sport_athlete_app','sport_athlete_migrator') AND NOT (rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolinherit))=2
          AND NOT EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles p ON p.oid=m.member OR p.oid=m.roleid WHERE p.rolname IN ('sport_athlete_app','sport_athlete_migrator'))
          AND NOT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname IN ('sport_athlete','sport_athlete_rb_stage','sport_athlete_rb_quarantine') AND backend_type='client backend')
          AND NOT EXISTS(SELECT 1 FROM pg_prepared_xacts WHERE database IN ('sport_athlete','sport_athlete_rb_stage','sport_athlete_rb_quarantine'))
          AND NOT EXISTS(SELECT 1 FROM pg_database d CROSS JOIN pg_roles u WHERE d.datname IN ('sport_athlete','sport_athlete_rb_stage','sport_athlete_rb_quarantine') AND u.rolcanlogin AND NOT u.rolsuper AND has_database_privilege(u.oid,d.oid,'CONNECT'))
          AND NOT EXISTS(SELECT 1 FROM pg_database d CROSS JOIN pg_roles u WHERE NOT d.datistemplate AND d.datname NOT IN ('postgres','sport_athlete','sport_athlete_rb_stage','sport_athlete_rb_quarantine') AND u.rolname IN ('sport_athlete_app','sport_athlete_migrator') AND has_database_privilege(u.oid,d.oid,'CONNECT'))
          )::text;""","adapter-fence",readonly=True)
        check(value=="true","TARGET_WRITER_FENCE")
    def sibling_catalog(self):
        # Exclude mutable physical XIDs, statistics and WAL. No sibling
        # application-data reads by the adapter.
        q="""SELECT encode(sha256(convert_to(jsonb_build_object(
        'databases',(SELECT jsonb_agg(to_jsonb(d)-'datfrozenxid'-'datminmxid' ORDER BY oid) FROM pg_database d WHERE datname NOT IN ('sport_athlete','sport_athlete_rb_stage','sport_athlete_rb_quarantine')),
        'roles',(SELECT jsonb_agg(to_jsonb(u) ORDER BY oid) FROM pg_roles u),
        'memberships',(SELECT jsonb_agg(to_jsonb(m) ORDER BY roleid,member,grantor) FROM pg_auth_members m),
        'settings',(SELECT jsonb_agg(to_jsonb(s) ORDER BY setdatabase,setrole) FROM pg_db_role_setting s WHERE NOT EXISTS(SELECT 1 FROM pg_database d WHERE d.oid=s.setdatabase AND d.datname IN ('sport_athlete','sport_athlete_rb_stage','sport_athlete_rb_quarantine')))
        )::text,'UTF8')),'hex');"""
        return self.sql("postgres",q,"adapter-sibling-catalog",readonly=True)
    def meta(self,db):
        return json.loads(self.sql(db,DB_METADATA_SQL,"adapter-dbmeta",readonly=True))
    def source_contract(self):
        v=self.sql(DB,"""SELECT (
        NOT EXISTS(SELECT 1 FROM pg_tables WHERE schemaname='public' AND tableowner<>'sport_athlete_migrator')
        AND NOT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname NOT IN ('public','information_schema') AND nspname NOT LIKE 'pg_%')
        AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('public','pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%' AND c.relkind IN ('r','p','S','v','m','f'))
        AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('v','m','f','p'))
        AND (SELECT count(*) FROM pg_sequences WHERE schemaname='public')=1
        AND EXISTS(SELECT 1 FROM pg_sequences WHERE schemaname='public' AND sequencename='audit_log_id_seq')
        AND NOT EXISTS(SELECT 1 FROM pg_largeobject_metadata)
        AND NOT EXISTS(SELECT 1 FROM pg_extension WHERE extname<>'plpgsql')
        AND NOT EXISTS(SELECT 1 FROM pg_trigger WHERE NOT tgisinternal)
        AND NOT EXISTS(SELECT 1 FROM pg_event_trigger)
        AND NOT EXISTS(SELECT 1 FROM pg_publication)
        AND NOT EXISTS(SELECT 1 FROM pg_subscription WHERE subdbid=(SELECT oid FROM pg_database WHERE datname=current_database()))
        AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public')
        )::text;""","adapter-source-contract",readonly=True)
        check(v=="true","SOURCE_SCHEMA_SCOPE_REVIEW")

DB_METADATA_SQL="""SELECT jsonb_build_object(
        'owner',pg_get_userbyid(d.datdba),'encoding',pg_encoding_to_char(d.encoding),'provider',d.datlocprovider,
        'collate',d.datcollate,'ctype',d.datctype,'locale',d.datlocale,'rules',d.daticurules,'version',d.datcollversion,
        'connlimit',d.datconnlimit,'allow',d.datallowconn,'tablespace',(SELECT spcname FROM pg_tablespace WHERE oid=d.dattablespace),
        'acl',(SELECT jsonb_agg(x::text ORDER BY x::text COLLATE "C") FROM unnest(d.datacl) x),
        'settings',(SELECT count(*) FROM pg_db_role_setting s WHERE s.setdatabase=d.oid),
        'comment',shobj_description(d.oid,'pg_database'),
        'security_labels',(SELECT count(*) FROM pg_shseclabel s WHERE s.objoid=d.oid AND s.classoid='pg_database'::regclass)
        ) FROM pg_database d WHERE datname=current_database();"""

def check_metadata(meta):
    check(meta["owner"]==ROLE and meta["encoding"]=="UTF8" and meta["provider"]=="c"
          and meta["tablespace"]=="pg_default" and meta["allow"] is True
          and meta["locale"] is None and meta["rules"] is None and meta["settings"]==0
          and meta["comment"] is None and meta["security_labels"]==0
          and sorted(meta["acl"] or [])==sorted([ROLE+"=CTc/"+ROLE,APP+"=c/"+ROLE]),
          "DATABASE_METADATA_REVIEW_REQUIRED")

def stage_create(t):
    command=t.sql(DB,"""SELECT format('CREATE DATABASE sport_athlete_rb_stage WITH OWNER sport_athlete_migrator TEMPLATE template0 ENCODING %L LOCALE_PROVIDER libc LC_COLLATE %L LC_CTYPE %L TABLESPACE pg_default CONNECTION LIMIT %s ALLOW_CONNECTIONS false;',pg_encoding_to_char(encoding),datcollate,datctype,datconnlimit) FROM pg_database WHERE datname=current_database();""","adapter-stage-create-sql",readonly=True)
    check(command.startswith("CREATE DATABASE sport_athlete_rb_stage WITH OWNER sport_athlete_migrator TEMPLATE template0 "),"STAGE_CREATE_SQL_INVALID")
    t.fence(t.source_oid)
    t.sql("postgres",command,"adapter-stage-create")
    inv=t.inventory()
    check(set(inv)=={DB,STAGE} and inv[DB]=={"oid":t.source_oid,"allow":True} and inv[STAGE]["allow"] is False,"STAGE_CREATE_IDENTITY")
    oid=inv[STAGE]["oid"]
    t.sql("postgres","BEGIN; SET LOCAL ROLE sport_athlete_migrator; REVOKE ALL ON DATABASE sport_athlete_rb_stage FROM PUBLIC; GRANT CONNECT ON DATABASE sport_athlete_rb_stage TO sport_athlete_app; COMMIT;","adapter-stage-acl")
    t.fence(t.source_oid,stage_oid=oid)
    t.sql("postgres","ALTER DATABASE sport_athlete_rb_stage ALLOW_CONNECTIONS true;","adapter-stage-open")
    return oid

def restore_stage(t,backup,expected_sha):
    t.verify();check(sha(backup)==expected_sha,"BACKUP_HASH_CHANGED")
    args=r.DOCKER+["exec","-i",t.container,"sh","-ec",
        'u="$POSTGRES_USER"; test -n "$u" || u=postgres; exec pg_restore --exit-on-error --single-transaction -w -U "$u" -d sport_athlete_rb_stage']
    started=time.monotonic()
    with backup.open("rb") as f,(r.WORK/"adapter-stage-restore.stderr").open("wb") as err:
        with subprocess.Popen(args,stdin=f,stdout=subprocess.DEVNULL,stderr=err) as p:
            try:
                while p.poll() is None:
                    check(not r.ABORT.is_set(),"RESOURCE_EMERGENCY_ABORT")
                    t.lease.verify()
                    if time.monotonic()-started>600:raise subprocess.TimeoutExpired("pg_restore",600)
                    time.sleep(.5)
            except BaseException:
                p.terminate()
                try:p.wait(timeout=5)
                except subprocess.TimeoutExpired:p.kill();p.wait()
                raise
            check(p.returncode==0,"STAGE_RESTORE_FAILED")
    r.TIMINGS["adapter-stage-restore"]=round(time.monotonic()-started,3)

class Adapter:
    def __init__(self,t):
        self.t=t;self.m=r.manifest();r.migration_sql()
        self.stage_oid=None;self.raw=None;self.semantic=None;self.after=None
        self.backup=None;self.backup_sha=None;self.metadata=None;self.sequence=None;self.catalog=None
        self.phase="NEW"
    def prepare(self):
        t=self.t;check(self.phase=="NEW","ADAPTER_PHASE")
        t.authorize("prepare")
        check(not any((r.WORK/n).exists() for n in ("sport_athlete-012.dump","sport_athlete-012.dump.partial","adapter-prepared.json","adapter-prepared.partial")),"EXISTING_RECOVERY_EVIDENCE")
        t.fence(t.source_oid);t.source_contract()
        dbsize=int(t.sql(DB,"SELECT pg_database_size(current_database());","adapter-db-size",readonly=True))
        docker_root=Path(r.docker("info","--format","{{.DockerRootDir}}",name="adapter-docker-root"))
        check(dbsize>0 and docker_root.is_dir() and min(r.df(r.WORK),r.df(docker_root))>=6*r.GIB+10*dbsize,"ADAPTER_STORAGE_HEADROOM")
        check(r.available_mem()>=2560*1024**2,"ADAPTER_RAM_HEADROOM")
        self.catalog=t.sibling_catalog()
        self.metadata=t.meta(DB);check_metadata(self.metadata)
        self.sequence=t.sequence(DB)
        self.backup,self.raw=r.capture(t.container,self.m)
        self.backup_sha=sha(self.backup)
        t.fence(t.source_oid)
        check(t.sequence(DB)==self.sequence and t.meta(DB)==self.metadata,"SOURCE_METADATA_CHANGED")
        self.semantic=t.snapshot(DB,"adapter-source-normalized",True,True)
        r.validate(self.semantic,self.m[:-1],shapes=True)
        check(sorted(t.snapshot(DB,"adapter-source-recheck"))==sorted(self.raw),"SOURCE_CHANGED_AFTER_CAPTURE")
        check(t.sibling_catalog()==self.catalog,"SIBLING_CATALOG_CHANGED")
        self.stage_oid=stage_create(t)
        try:
            restore_stage(t,self.backup,self.backup_sha)
            self.stage_raw=t.snapshot(STAGE,"adapter-stage-raw")
            r.validate(self.stage_raw,self.m[:-1])
            r.restore_equivalence(self.raw,self.stage_raw)
            check(t.sequence(STAGE)==self.sequence and t.meta(STAGE)==self.metadata,"STAGE_METADATA_MISMATCH")
            check(t.sequence(DB)==self.sequence and t.meta(DB)==self.metadata and sorted(t.snapshot(DB,"adapter-source-stage-recheck"))==sorted(self.raw),"SOURCE_CHANGED_DURING_STAGE")
        finally:
            inv=t.inventory()
            check(inv.get(STAGE,{}).get("oid")==self.stage_oid,"STAGE_OID_CHANGED")
            t.sql("postgres","ALTER DATABASE sport_athlete_rb_stage ALLOW_CONNECTIONS false;","adapter-stage-close")
        t.fence(t.source_oid,stage_oid=self.stage_oid)
        check(t.sibling_catalog()==self.catalog and sha(self.backup)==self.backup_sha,"PREPARED_EVIDENCE_CHANGED")
        durable_json(r.WORK/"adapter-prepared.json",{"phase":"PREPARED","source_oid":t.source_oid,"stage_oid":self.stage_oid,
            "system_identifier":t.system_identifier,"container":t.container,"image":t.image,"archive_sha256":self.backup_sha,
            "manifest":self.m,"sequence":self.sequence,"metadata":self.metadata,"source_raw":self.raw,
            "semantic":self.semantic,"stage_raw":self.stage_raw,"sibling_catalog":self.catalog})
        self.prepared_sha=sha(r.WORK/"adapter-prepared.json")
        self.phase="PREPARED"
        mark("A02D2E_FRESH_BACKUP_STAGE=PASS_SOURCE_NAME_OID_UNCHANGED")
    @classmethod
    def resume(cls,t,expected_prepared_sha):
        # Trust only the root-owned immutable evidence, then independently
        # classify the current database. Never resume from a phase marker alone.
        obj=cls(t)
        check(re.fullmatch(r"[a-f0-9]{64}",expected_prepared_sha),"PREPARED_SHA_FORMAT")
        path=r.private_file(r.WORK/"adapter-prepared.json")
        check(sha(path)==expected_prepared_sha,"PREPARED_SHA_MISMATCH")
        e=json.loads(path.read_text())
        check(e["phase"]=="PREPARED" and e["source_oid"]==t.source_oid and e["system_identifier"]==t.system_identifier
              and e["container"]==t.container and e["image"]==t.image and e["manifest"]==[list(x) for x in obj.m],"PREPARED_TARGET_MISMATCH")
        check(re.fullmatch(r"[0-9]{1,10}",e["stage_oid"]) and e["stage_oid"]!=t.source_oid,"PREPARED_STAGE_PIN")
        obj.stage_oid=e["stage_oid"];obj.raw=e["source_raw"];obj.semantic=e["semantic"];obj.stage_raw=e["stage_raw"]
        obj.metadata=e["metadata"];obj.sequence=e["sequence"];obj.catalog=e["sibling_catalog"];obj.backup_sha=e["archive_sha256"]
        obj.backup=r.private_file(r.WORK/"sport_athlete-012.dump");obj.prepared_sha=expected_prepared_sha
        check_metadata(obj.metadata)
        r.validate(obj.raw,obj.m[:-1]);r.validate(obj.semantic,obj.m[:-1],shapes=True);r.validate(obj.stage_raw,obj.m[:-1])
        r.restore_equivalence(obj.raw,obj.stage_raw)
        check(re.fullmatch(r"[a-f0-9]{64}",obj.backup_sha) and sha(obj.backup)==obj.backup_sha,"BACKUP_HASH_CHANGED")
        state=obj.classify()
        # Explicit new approval is still required by migrate()/rollback().
        obj.phase="PREPARED" if state=="ABORTED_012" else state
        mark("A02D2E_RESUME="+state)
        return obj
    def classify(self):
        """Independent outcome resolution; never retry based on client exit."""
        t=self.t
        try:
            t.fence(t.source_oid,stage_oid=self.stage_oid)
            check(t.sibling_catalog()==self.catalog and t.meta(DB)==self.metadata and t.sequence(DB)==self.sequence,"OUTCOME_METADATA_CHANGED")
            check(sha(self.backup)==self.backup_sha,"BACKUP_HASH_CHANGED")
            actual=t.snapshot(DB,"adapter-outcome",shapes=False)
            ledger=[x for x in actual if x.startswith("ledger|")]
            if sorted(ledger)==sorted(r.ledger_lines(self.m[:-1])):
                check(sorted(actual)==sorted(self.raw),"ABORTED_SOURCE_MISMATCH")
                return "ABORTED_012"
            if sorted(ledger)==sorted(r.ledger_lines(self.m)):
                native=t.snapshot(DB,"adapter-outcome-native",shapes=True)
                r.validate(native,self.m,shapes=True,constraints=True)
                check(r.comparison(native)==r.comparison(self.semantic),"COMMITTED_SEMANTIC_MISMATCH")
                self.after=native
                return "COMMITTED_013"
        except Exception:pass
        return "UNKNOWN_HOLD"
    def migrate(self,fixture_late_fault=False,fixture_lost_receipt=False):
        check(self.phase=="PREPARED","ADAPTER_PHASE")
        check(not isinstance(self.t,ProductionTarget) or not (fixture_late_fault or fixture_lost_receipt),"FIXTURE_FAULT_FORBIDDEN")
        self.t.authorize("migrate",self.prepared_sha,self.backup_sha,self.stage_oid)
        check(self.classify()=="ABORTED_012","MIGRATION_BASELINE_HOLD")
        self.verify_stage_closed()
        tx=cutover.build_transaction(self.raw,self.m)
        if fixture_late_fault:
            tx=tx.replace("\nCOMMIT;\n","\nDO $fault$ BEGIN RAISE EXCEPTION 'FIXTURE_LATE_FAILURE'; END $fault$;\nCOMMIT;\n")
        receipt=False
        try:
            out=self.t.sql(DB,tx,"adapter-owner-migrate",limit=1800)
            receipt="A02D2_TX_COMMIT=PASS" in out and not fixture_lost_receipt
        except (r.Hold,subprocess.TimeoutExpired):pass
        state=self.classify()
        self.phase=state
        durable_json(r.WORK/("adapter-outcome-"+str(time.time_ns())+".json"),{"receipt":receipt,"classification":state})
        mark("A02D2E_MIGRATION_OUTCOME="+state)
        return state
    def verify_stage_closed(self):
        t=self.t;t.fence(t.source_oid,stage_oid=self.stage_oid)
        t.sql("postgres","ALTER DATABASE sport_athlete_rb_stage ALLOW_CONNECTIONS true;","adapter-stage-inspect-open")
        try:
            check(sorted(t.snapshot(STAGE,"adapter-stage-inspect"))==sorted(self.stage_raw),"STAGE_CONTENT_CHANGED")
            check(t.sequence(STAGE)==self.sequence and t.meta(STAGE)==self.metadata,"STAGE_METADATA_CHANGED")
        finally:t.sql("postgres","ALTER DATABASE sport_athlete_rb_stage ALLOW_CONNECTIONS false;","adapter-stage-inspect-close")
        t.fence(t.source_oid,stage_oid=self.stage_oid)
    def rollback(self,fixture_swap_fault=False):
        check(self.phase=="COMMITTED_013" and self.classify()=="COMMITTED_013","ROLLBACK_BOUNDARY_HOLD")
        check(not isinstance(self.t,ProductionTarget) or not fixture_swap_fault,"FIXTURE_FAULT_FORBIDDEN")
        t=self.t
        t.authorize("rollback",self.prepared_sha,self.backup_sha,self.stage_oid)
        self.verify_stage_closed()
        swap="""BEGIN;
SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='15s';
ALTER DATABASE sport_athlete WITH ALLOW_CONNECTIONS false;
ALTER DATABASE sport_athlete RENAME TO sport_athlete_rb_quarantine;
ALTER DATABASE sport_athlete_rb_stage RENAME TO sport_athlete;
ALTER DATABASE sport_athlete WITH ALLOW_CONNECTIONS true;
COMMIT;"""
        if fixture_swap_fault:
            swap=swap.replace("ALTER DATABASE sport_athlete_rb_stage RENAME TO sport_athlete;","DO $fault$ BEGIN RAISE EXCEPTION 'FIXTURE_SWAP_FAILURE'; END $fault$;")
        try:t.sql("postgres",swap,"adapter-swap")
        except (r.Hold,subprocess.TimeoutExpired):pass
        inv=t.inventory()
        if inv=={DB:{"oid":t.source_oid,"allow":True},STAGE:{"oid":self.stage_oid,"allow":False}}:
            check(self.classify()=="COMMITTED_013","SWAP_ABORTED_CONTENT_HOLD")
            mark("A02D2E_SWAP=ABORTED_013_RETAINED")
            return "SWAP_ABORTED"
        t.fence(self.stage_oid,quarantine_oid=t.source_oid)
        check(sorted(t.snapshot(DB,"adapter-restored-012"))==sorted(self.stage_raw),"ROLLBACK_DATA_MISMATCH")
        check(t.sequence(DB)==self.sequence and t.meta(DB)==self.metadata,"ROLLBACK_METADATA_MISMATCH")
        check(t.sibling_catalog()==self.catalog,"SIBLING_CATALOG_CHANGED")
        self.phase="RESTORED_012"
        mark("A02D2E_SWAP=PASS_012_RESTORED_013_QUARANTINED")
        return self.phase


CANDIDATE="fbe5fb7e90368f08bb9357b2e9b89e8ba1c8718a"
OLD_REVISION="0a6e55d4b938dba007dd46da0f9efbe19288009c"
CANDIDATE_TREE="059b72ebd9d7b401a2dee783df3da68239585c68"
REVIEWED_MAIN="93739a0341c08ecccaa63349c461d1d385ddf5bf"
REVIEWED_OLD_REVISIONS={OLD_REVISION,REVIEWED_MAIN}
OLD_IMAGE="sha256:7c99ce58795c469fbdd1158bef9169c659f213e0d03577f48bb8efaed6aea2b6"

def approval_contract(receipt,action,pins,prepared_sha=None,archive_sha=None,stage_oid=None):
    """Pure fail-closed approval predicate. Root-local receipts are operator
    attestations, not cryptographic proof of an offsite or ingress action."""
    check(action in ("prepare","migrate","rollback"),"APPROVAL_ACTION")
    check(isinstance(receipt.get("approval_id"),str) and re.fullmatch(r"[a-f0-9]{32}",receipt["approval_id"]),"APPROVAL_ID_REQUIRED")
    check(receipt.get("action")==action and receipt.get("approved") is True
          and receipt.get("pins")==pins and receipt.get("candidate")==CANDIDATE
          and receipt.get("ingress_closed") is True and receipt.get("external_writers_frozen") is True
          and receipt.get("no_productive_write_release") is True,"APPROVAL_SCOPE_HOLD")
    if action!="prepare":
        check(all(isinstance(x,str) and re.fullmatch(r"[a-f0-9]{64}",x) for x in (prepared_sha,archive_sha))
              and isinstance(stage_oid,str) and re.fullmatch(r"[0-9]{1,10}",stage_oid),"APPROVAL_EVIDENCE_FORMAT")
        check(receipt.get("prepared_sha256")==prepared_sha and receipt.get("archive_sha256")==archive_sha
              and receipt.get("stage_oid")==stage_oid and receipt.get("offsite_recovery_verified") is True
              and isinstance(receipt.get("offsite_evidence_ref"),str) and bool(receipt["offsite_evidence_ref"].strip()),"APPROVAL_RECOVERY_EVIDENCE_HOLD")

def consume_approval(path,receipt):
    # One-shot consumption. An uncertain process outcome cannot reuse the
    # previous authorization. Hardlink creation is exclusive; no overwrite.
    token=receipt["approval_id"];action=receipt["action"]
    check(re.fullmatch(r"[a-f0-9]{32}",token) and action in ("prepare","migrate","rollback"),"APPROVAL_ID_REQUIRED")
    dest=path.parent/("consumed-"+action+"-"+token+".json")
    try:os.link(path,dest,follow_symlinks=False)
    except FileExistsError:raise r.Hold("APPROVAL_ALREADY_CONSUMED")
    fd=os.open(path.parent,os.O_DIRECTORY)
    try:
        os.fsync(fd)
        path.unlink()
        os.fsync(fd)
    finally:os.close(fd)

def coolify_fence_contract(settings,queue,tasks,executions,expected_pin):
    check(len(settings)==1,"COOLIFY_APP_NOT_UNIQUE")
    s=settings[0]
    check(s.get("branch")=="main" and s.get("auto_deploy") is False and s.get("preview_deploy") is False
          and s.get("pre_hook_present") is False and s.get("post_hook_present") is False
          and s.get("build_pack")=="dockerfile" and re.fullmatch(r"[a-f0-9]{40}",expected_pin) and s.get("commit_pin")==expected_pin,"COOLIFY_DEPLOYMENT_FENCE")
    check(all(k in {"finished","failed","cancelled-by-user","skipped"} or n==0 for k,n in queue.items()),"COOLIFY_QUEUE_BUSY")
    check(all(t.get("enabled") is False for t in tasks),"COOLIFY_TASK_ENABLED")
    check(all(k in {"success","failed"} or n==0 for k,n in executions.items()),"COOLIFY_TASK_BUSY")

# Host-specific reviewed exception: the existing private administration
# endpoint is loopback-only, exactly TCP/55432 -> PG TCP/5432. Not permission
# to publish a new port or relax the generic isolated fixture policy.
REVIEWED_LOOPBACK_PORTS={"5432/tcp":[{"HostIp":"127.0.0.1","HostPort":"55432"}]}

def production_port_contract(configured,effective,network,publish_all):
    check(network=="coolify" and publish_all is False,"TARGET_NETWORK_MODE")
    check(configured==REVIEWED_LOOPBACK_PORTS or configured in (None,{}),"TARGET_PORTS")
    check(effective is None or isinstance(effective,dict),"TARGET_EFFECTIVE_PORTS")
    # Docker reports exposed but unpublished ports as null. They are not
    # published bindings; do not treat empty or malformed arrays as null.
    actual={k:v for k,v in (effective or {}).items() if v is not None}
    check(actual==(configured or {}),"TARGET_EFFECTIVE_PORTS")
    return "LOOPBACK_55432" if configured else "UNPUBLISHED"

def production_ports(container):
    values=json.loads(r.docker("inspect","--format",'[{{json .HostConfig.PortBindings}},{{json .NetworkSettings.Ports}},{{json .HostConfig.NetworkMode}},{{json .HostConfig.PublishAllPorts}}]',container,name="production-target-ports"))
    check(isinstance(values,list) and len(values)==4,"TARGET_PORT_INSPECT")
    return production_port_contract(*values)

class ProductionTarget(Target):
    """Explicit, pinned host binding for a future separately approved runner.
    No CLI calls this class at the qualification gate. Every operation requires
    canonical backup lease, private evidence and actual Coolify writer fence.
    """
    def __init__(self,container,image,system_identifier,source_oid,lease,deployment_pin,old_revision,old_image):
        check(re.fullmatch(r"[a-f0-9]{40}",deployment_pin),"DEPLOYMENT_PIN_REQUIRED")
        os.umask(0o077)
        check(old_revision in REVIEWED_OLD_REVISIONS and re.fullmatch(r"sha256:[a-f0-9]{64}",old_image),"OLD_RELEASE_PIN")
        check(old_revision!=OLD_REVISION or old_image==OLD_IMAGE,"OLD_IMAGE_MISMATCH")
        self.old_revision=old_revision;self.old_image=old_image
        self.deployment_pin=deployment_pin
        super().__init__(container,image,system_identifier,source_oid,"postgres-prod",lease)
    def scope(self):
        check(os.geteuid()==0 and os.environ.get("GITHUB_ACTIONS")!="true","PRODUCTION_ROOT_REQUIRED")
        check(self.work.parent==Path("/var/backups") and self.work.name.startswith("sport-cutover.") and self.work.resolve()==self.work,"PRODUCTION_WORK_REQUIRED")
        s=self.work.lstat()
        check(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not(s.st_mode&0o077),"PRIVATE_EVIDENCE_DIRECTORY_REQUIRED")
        check(self.lease.path==CANONICAL_LOCK,"CANONICAL_BACKUP_LEASE_REQUIRED")
        self.lease.verify()
        check(r.MONITOR is not None and r.MONITOR.is_alive() and not r.ABORT.is_set(),"PRODUCTION_RESOURCE_MONITOR_REQUIRED")
    def pins(self):
        return {"container":self.container,"image":self.image,"system_identifier":self.system_identifier,"source_oid":self.source_oid,"deployment_pin":self.deployment_pin,"old_revision":self.old_revision,"old_image":self.old_image}
    def authorize(self,action,prepared_sha=None,archive_sha=None,stage_oid=None):
        self.verify()
        p=r.private_file(self.work/("approval-"+action+".json"))
        receipt=json.loads(p.read_text())
        approval_contract(receipt,action,self.pins(),prepared_sha,archive_sha,stage_oid)
        check(not r.run(["git","-C",str(r.ROOT),"status","--porcelain","--untracked-files=all"],name="production-code-clean"),"DIRTY_CHECKOUT")
        r.run(["git","-C",str(r.ROOT),"merge-base","--is-ancestor",CANDIDATE,"HEAD"],name="production-code-ancestor")
        check(not r.run(["git","-C",str(r.ROOT),"diff","--name-only",CANDIDATE,"HEAD","--","migrations","src","deploy","package.json","package-lock.json","Dockerfile"],name="production-code-diff"),"QUALIFIED_CODE_CHANGED")
        if action=="prepare":
            check(self.deployment_pin==self.old_revision,"PREPARE_OLD_DEPLOYMENT_PIN")
        elif action=="migrate":
            tree=r.run(["git","-C",str(r.ROOT),"show","-s","--format=%T",self.deployment_pin],name="production-deployment-tree")
            check(tree==CANDIDATE_TREE,"DEPLOYMENT_TREE_NOT_QUALIFIED")
        consume_approval(p,receipt)
    def verify(self):
        self.scope();check(r.WORK==self.work,"TARGET_WORKSPACE_CHANGED")
        current=r.discover("postgres-prod")
        check(current==self.container,"TARGET_CONTAINER_CHANGED")
        v=r.docker("inspect","--format",'{{.Id}}|{{.Image}}|{{index .Config.Labels "coolify.resourceName"}}|{{.State.Running}}',self.container,name="production-target-pin")
        check(v==self.container+"|"+self.image+"|postgres-prod|true","TARGET_CONTAINER_CHANGED")
        production_ports(self.container)
        check(r.docker("image","inspect","--format","{{.Id}}",self.old_image,name="production-old-image")==self.old_image,"OLD_IMAGE_NOT_RETAINED")
        check(not r.docker("ps","--no-trunc","--filter","label=coolify.resourceName=sport-athlete-management-app","--format","{{.ID}}",name="production-app-fence"),"SPORT_CONTAINER_RUNNING")
        self.verify_cluster()
        # Actual installed Coolify database is read only. Unknown schemas or
        # unrecognized settings remain HOLD. No SQL writes to Coolify.
        spec=importlib.util.spec_from_file_location("coolify_inventory",Path(__file__).with_name("jsonb-cutover-readonly-inventory.py"))
        inv=importlib.util.module_from_spec(spec);spec.loader.exec_module(inv)
        check(r.docker("inspect","--format","{{.Config.Image}}","coolify",name="production-coolify-version")=="docker.io/coollabsio/coolify:4.7.12","COOLIFY_VERSION_CHANGED")
        name=inv.run(inv.D+["exec","coolify-db","sh","-ec",'u="$POSTGRES_DB"; test -n "$u" || u=coolify; printf "%s" "$u"'])
        check(re.fullmatch(r"[A-Za-z0-9_]+",name),"COOLIFY_DB_NAME")
        data=[json.loads(inv.psql("coolify-db",name,q)) for q in (inv.SETTINGS,inv.QUEUE,inv.TASKS,inv.EXECUTIONS)]
        coolify_fence_contract(*data,self.deployment_pin)
        # Exclusion lock remains held; do not start or stop the backup service.
        check(r.run(["systemctl","is-active","hetzner-postgres-offsite.timer"],name="production-backup-timer")=="active","OFFSITE_TIMER_INACTIVE")
        check(r.run(["systemctl","is-active","hetzner-postgres-offsite.service"],name="production-backup-service",ok=(0,3))=="inactive","POSTGRES_BACKUP_SERVICE_BUSY")
