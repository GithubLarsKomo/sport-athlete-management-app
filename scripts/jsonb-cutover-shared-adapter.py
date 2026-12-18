#!/usr/bin/env python3
"""A0.2d.2b.0e shared-cluster adapter. No live CLI.
Qualification admits only a disposable network-none fixture. A later live
entry point must bind external fence, offsite and approval receipts.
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
        fixture_scope(self.work,lease);self.verify()
    def command(self,db):
        check(db in NAMES,"DATABASE_OUT_OF_SCOPE")
        return r.DOCKER+["exec","-i",self.container,"sh","-ec",
            'u="$POSTGRES_USER"; test -n "$u" || u=postgres; exec psql -X -w -qAt -v ON_ERROR_STOP=1 -U "$u" -d "$1"',"sh",db]
    def verify(self):
        fixture_scope(self.work,self.lease)
        check(r.WORK==self.work,"TARGET_WORKSPACE_CHANGED")
        v=r.docker("inspect","--format",'{{.Id}}|{{.Image}}|{{.HostConfig.NetworkMode}}|{{index .Config.Labels "sam.adapter.fixture"}}|{{.State.Running}}',self.container,name="adapter-target-identity")
        check(v==self.container+"|"+self.image+"|none|"+self.label+"|true","TARGET_CONTAINER_CHANGED")
        check(r.docker("inspect","--format","{{json .HostConfig.PortBindings}}",self.container,name="adapter-target-ports") in ("null","{}"),"TARGET_PORTS")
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
        q="""SELECT jsonb_build_object(
        'owner',pg_get_userbyid(d.datdba),'encoding',pg_encoding_to_char(d.encoding),'provider',d.datlocprovider,
        'collate',d.datcollate,'ctype',d.datctype,'locale',d.datlocale,'rules',d.daticurules,'version',d.datcollversion,
        'connlimit',d.datconnlimit,'allow',d.datallowconn,'tablespace',(SELECT spcname FROM pg_tablespace WHERE oid=d.dattablespace),
        'acl',(SELECT jsonb_agg(x::text ORDER BY x::text COLLATE "C") FROM unnest(d.datacl) x),
        'settings',(SELECT count(*) FROM pg_db_role_setting s WHERE s.setdatabase=d.oid),
        'comment',shobj_description(d.oid,'pg_database'),
        'security_labels',(SELECT count(*) FROM pg_shseclabel s WHERE s.objoid=d.oid AND s.classoid='pg_database'::regclass)
        ) FROM pg_database d WHERE datname=current_database();"""
        return json.loads(self.sql(db,q,"adapter-dbmeta",readonly=True))
    def source_contract(self):
        v=self.sql(DB,"""SELECT (
        NOT EXISTS(SELECT 1 FROM pg_tables WHERE schemaname='public' AND tableowner<>'sport_athlete_migrator')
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
        t.fence(t.source_oid);t.source_contract()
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
        self.phase="PREPARED"
        mark("A02D2E_FRESH_BACKUP_STAGE=PASS_SOURCE_NAME_OID_UNCHANGED")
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
        check(self.classify()=="ABORTED_012","MIGRATION_BASELINE_HOLD")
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
        t=self.t;self.verify_stage_closed()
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
