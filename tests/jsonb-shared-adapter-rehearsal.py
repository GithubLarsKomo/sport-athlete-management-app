#!/usr/bin/env python3
"""Actual PG18 multi-DB adapter qualification; disposable network-none fixture."""
import importlib.util
import os, re, shutil, subprocess, tempfile, time, select, json
from pathlib import Path
assert os.environ.get("GITHUB_ACTIONS")=="true" and os.environ.get("CI")=="true" and os.geteuid()==0
root=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location("adapter",root/"scripts/jsonb-cutover-shared-adapter.py")
a=importlib.util.module_from_spec(spec);spec.loader.exec_module(a)
r=a.r
spec=importlib.util.spec_from_file_location("runner",root/"scripts/jsonb-cutover-host-runner.py")
runner=importlib.util.module_from_spec(spec);spec.loader.exec_module(runner)
runner.a=a;runner.r=r
os.umask(0o077)
r.WORK=Path(tempfile.mkdtemp(prefix="sam-adapter-fixture.",dir="/var/tmp"))
suffix=r.WORK.name.rsplit(".",1)[-1]
pg=None
neighbor_session=None
success=False
def sql(database,body,name,atomic=False):
    args=r.DOCKER+["exec","-i",pg,"psql","-X","-qAt","-w","-U","postgres","-d",database,"-v","ON_ERROR_STOP=1"]
    if atomic:args+=["-1","-f","-"]
    return r.run(args,data=body.encode(),name=name,limit=120)
def rejects(fn,code):
    try:fn()
    except r.Hold as exc:assert str(exc)==code,(str(exc),code)
    else:raise AssertionError("Expected "+code)
def siblings():
    return [sql(db,"SELECT id||'|'||payload::text FROM public.sentinel ORDER BY id; SELECT last_value||'|'||is_called::text FROM public.sentinel_id_seq; SELECT relacl::text FROM pg_class WHERE oid='public.sentinel'::regclass; SELECT pg_get_userbyid(datdba)||'|'||datacl::text FROM pg_database WHERE datname=current_database();","sibling-"+db) for db in ("neighbor_one","neighbor_two")]

try:
    pg=r.docker("run","-d","--name","sam-adapter-"+suffix.lower().replace("_","-"),"--label","sam.adapter.fixture="+suffix,"--network","none","--log-driver","none","-e","POSTGRES_PASSWORD=synthetic-admin-only","postgres:18.6-alpine",name="fixture-pg")
    assert re.fullmatch(r"[a-f0-9]{64}",pg)
    for _ in range(60):
        p=subprocess.run(r.DOCKER+["exec",pg,"pg_isready","-h","127.0.0.1","-U","postgres"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        if p.returncode==0:break
        time.sleep(1)
    else:raise RuntimeError("fixture PG startup failed")
    sql("postgres",(root/"deploy/postgres/01-provision-fresh.psql").read_text(),"fixture-provision")
    m=r.manifest()
    baseline=["SET LOCAL ROLE sport_athlete_migrator;",
              "SET LOCAL search_path=public,pg_catalog;",
              "CREATE TABLE IF NOT EXISTS schema_migrations (migration_name VARCHAR(191) PRIMARY KEY, sha256 CHAR(64) NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP);"]
    for n,h in m[:-1]:
        baseline.extend([(root/"migrations/postgresql"/n).read_text(),
                         "INSERT INTO public.schema_migrations(migration_name,sha256) VALUES ('"+n+"','"+h+"');"])
    sql("sport_athlete","\n".join(baseline),"fixture-migrations",atomic=True)
    sql("sport_athlete","""SET ROLE sport_athlete_migrator;
      INSERT INTO athletes(id,auth_subject) VALUES ('synthetic','synthetic');
      INSERT INTO garmin_personal_bindings(athlete_id,profile_fingerprint,sync_state,sync_hold_reason) VALUES ('synthetic',repeat('a',64),'hold','SYNTHETIC');
      INSERT INTO activity_import_cursors(athlete_id,provider,cursor_key,cursor_value) VALUES ('synthetic','garmin','history_window_v1','{"version":1,"first":"2021-01-01","through":"2021-01-02"}');
      INSERT INTO activities(id,athlete_id,activity_type,started_at,duration_s,distance_m,canonical_source,canonical_summary_json)
        SELECT 'a'||g,'synthetic','rowing',TIMESTAMPTZ '2021-01-01 10:00:00+00'+g*interval '1 minute',1800,5000,'garmin',
          to_jsonb('{"duration_s":1800,"distance_m":5000,"avg_hr_bpm":140,"large":9007199254740993}'::text)
        FROM generate_series(1,24) g;
      INSERT INTO activity_sources(id,activity_id,athlete_id,provider,raw_sha256,summary_json,intervals_json,samples_json,raw_payload_json)
        SELECT 's'||g,'a'||g,'synthetic','garmin',encode(sha256(convert_to('fixture-'||g,'UTF8')),'hex'),
          to_jsonb('{"duration_s":1800,"distance_m":5000}'::text),to_jsonb('[{"duration_s":1800}]'::text),
          to_jsonb((SELECT jsonb_agg(jsonb_build_object('elapsed_ms',i*1000,'heart_rate_bpm',120+(i%40)) ORDER BY i) FROM generate_series(1,2000) i)::text),
          to_jsonb('{"synthetic":true}'::text)
        FROM generate_series(1,24) g;
      INSERT INTO audit_log(athlete_id,actor_subject,event_type,entity_type,details_json) VALUES
        (NULL,'synthetic','global.synthetic','fixture',to_jsonb('{"text":"α","nested":[1,null,2]}'::text)),
        ('synthetic','synthetic','native.synthetic','fixture','{"native":true}'::jsonb);
      INSERT INTO specialist_reasoning_runs(id,athlete_id,trigger_type,selected_types_json,status,result_json,created_by_subject)
        VALUES ('sql-null','synthetic','fixture','[]','completed',NULL,'synthetic'),
               ('json-null','synthetic','fixture',to_jsonb('[]'::text),'completed',to_jsonb('null'::text),'synthetic');
      RESET ROLE;
      REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
      REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
      GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO sport_athlete_app;
      REVOKE INSERT,UPDATE,DELETE ON public.schema_migrations FROM sport_athlete_app;
      GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO sport_athlete_app;
      ALTER ROLE sport_athlete_app LOGIN PASSWORD 'synthetic-runtime-only';
    ""","fixture-populate")
    # Neighbor DBs with independent roles and real data/sequence/ACL evidence.
    for i,db in enumerate(("neighbor_one","neighbor_two"),1):
        role=db+"_app"
        sql("postgres","CREATE ROLE "+role+" LOGIN NOINHERIT PASSWORD 'fixture-only'; CREATE DATABASE "+db+" OWNER "+role+"; REVOKE ALL ON DATABASE "+db+" FROM PUBLIC;","neighbor-create-"+db)
        sql(db,"SET ROLE "+role+"; CREATE TABLE public.sentinel(id bigserial PRIMARY KEY,payload jsonb NOT NULL); INSERT INTO public.sentinel(payload) VALUES ('{\"value\":"+str(i)+"}'::jsonb); REVOKE ALL ON public.sentinel FROM PUBLIC; RESET ROLE;","neighbor-data-"+db)
    sibling_before=siblings()
    neighbor_session=subprocess.Popen(r.DOCKER+["exec","-i",pg,"psql","-X","-qAt","-w","-U","neighbor_one_app","-d","neighbor_one","-v","ON_ERROR_STOP=1"],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,bufsize=1)
    neighbor_session.stdin.write("BEGIN READ ONLY; SELECT pg_backend_pid();\n");neighbor_session.stdin.flush()
    assert select.select([neighbor_session.stdout],[],[],10)[0]
    neighbor_pid=neighbor_session.stdout.readline().strip();assert re.fullmatch(r"[0-9]+",neighbor_pid)
    image=r.docker("inspect","--format","{{.Image}}",pg,name="fixture-image")
    sysid=sql("postgres","SELECT system_identifier FROM pg_control_system();","fixture-sysid")
    oid=sql("postgres","SELECT oid FROM pg_database WHERE datname='sport_athlete';","fixture-oid")
    lock=r.WORK/"backup.lock";lock.touch(mode=0o600)
    with a.Lease(lock) as lease:
        rejects(lambda:a.Lease(lock).__enter__(),"BACKUP_LEASE_BUSY")
        displaced=lock.with_name("displaced.lock")
        lock.rename(displaced);lock.touch(mode=0o600)
        try:rejects(lease.verify,"BACKUP_LEASE_REPLACED")
        finally:lock.unlink();displaced.rename(lock)
        lease.verify()
        rejects(lambda:a.Target(pg,image,"1"*len(sysid),oid,suffix,lease),"TARGET_CLUSTER_CHANGED")
        t=a.Target(pg,image,sysid,oid,suffix,lease)
        rejects(lambda:t.command("neighbor_one"),"DATABASE_OUT_OF_SCOPE")
        rejects(lambda:a.Adapter(t).prepare(),"TARGET_WRITER_FENCE")
        spec=importlib.util.spec_from_file_location("fence",root/"scripts/jsonb-cutover-writer-fence.py")
        fence=importlib.util.module_from_spec(spec);spec.loader.exec_module(fence)
        fence.a=a;fence.r=r
        pins={"system_identifier":sysid,"source_oid":oid}
        catalog=fence.role_catalog(pg)
        try:sql("sport_athlete",fence.role_sql({**pins,"source_oid":str(int(oid)+1)}),"fixture-fence-wrong-oid")
        except r.Hold:pass
        else:raise AssertionError("Wrong fence target accepted")
        assert sql("postgres","SELECT rolcanlogin FROM pg_roles WHERE rolname='sport_athlete_app';","fixture-login-unchanged")=="t"
        sql("postgres","GRANT CONNECT ON DATABASE sport_athlete TO neighbor_one_app;","fixture-fence-cross-grant")
        try:sql("sport_athlete",fence.role_sql(pins),"fixture-fence-cross-role")
        except r.Hold:pass
        else:raise AssertionError("Cross-access fence accepted")
        sql("postgres","REVOKE CONNECT ON DATABASE sport_athlete FROM neighbor_one_app;","fixture-fence-cross-revoke")
        assert sql("postgres","SELECT rolcanlogin FROM pg_roles WHERE rolname='sport_athlete_app';","fixture-login-still-true")=="t"
        sql("sport_athlete",fence.role_sql(pins),"fixture-fence")
        assert sql("postgres","SELECT rolcanlogin FROM pg_roles WHERE rolname='sport_athlete_app';","fixture-login-disabled")=="f"
        assert fence.role_catalog(pg)==catalog
        assert siblings()==sibling_before
        print("A02D21B_ROLE_FENCE=PASS_EXACT_TARGET_CROSS_ACCESS_AND_SIBLINGS",flush=True)
        # Persist an original intent as if the post-commit port check failed.
        digest="a"*64
        e={**pins,"container":pg,"old_image":image}
        intent={"admission_sha256":digest,"original_runtime_login":True,"catalog":catalog,"image":image,"operator_external_writers_frozen":True}
        a.durable_json(r.WORK/"writer-fence-intent.json",intent)
        assert fence.resume_intent(r.WORK,e,digest)==catalog
        rejects(lambda:fence.resume_intent(r.WORK,e,"b"*64),"FENCE_INTENT_MISMATCH")
        rejects(lambda:fence.final_role_fence(t,e,"0"*64),"NEIGHBOR_CATALOG_CHANGED")
        fence.final_role_fence(t,e,catalog)
        assert sql("postgres","SELECT rolcanlogin FROM pg_roles WHERE rolname='sport_athlete_app';","fixture-resume-still-nologin")=="f"
        assert siblings()==sibling_before
        print("A02D21B_SEAL_RESUME_FIXTURE=PASS_INTENT_NOLOGIN_AND_FINAL_GUARD",flush=True)
        # A nonstandard DB setting is a pre-mutation HOLD.
        sql("postgres","ALTER DATABASE sport_athlete SET statement_timeout='5s';","fixture-meta-change")
        rejects(lambda:a.Adapter(t).prepare(),"DATABASE_METADATA_REVIEW_REQUIRED")
        sql("postgres","ALTER DATABASE sport_athlete RESET statement_timeout;","fixture-meta-reset")
        # Collision must leave pre-existing stage untouched.
        sql("postgres","CREATE DATABASE sport_athlete_rb_stage;","fixture-collision")
        rejects(lambda:a.Adapter(t).prepare(),"TARGET_DATABASE_OID_OR_COLLISION")
        sql("postgres","DROP DATABASE sport_athlete_rb_stage;","fixture-collision-cleanup")
        # Sibling role access to source would defeat quiescence.
        sql("postgres","GRANT CONNECT ON DATABASE sport_athlete TO neighbor_one_app;","fixture-cross-grant")
        rejects(lambda:a.Adapter(t).prepare(),"TARGET_WRITER_FENCE")
        sql("postgres","REVOKE CONNECT ON DATABASE sport_athlete FROM neighbor_one_app;","fixture-cross-revoke")
        print("A02D2E_NEGATIVE_ADMISSION=PASS_LOCK_PIN_SCOPE_LOGIN_METADATA_COLLISION_CROSS_ACCESS",flush=True)
        spec=importlib.util.spec_from_file_location("recovery",root/"scripts/jsonb-cutover-recovery.py")
        recovery=importlib.util.module_from_spec(spec);spec.loader.exec_module(recovery)
        historical_before=recovery.f.role_catalog(pg)
        assert sql("postgres",recovery.HISTORICAL_SQL,"fixture-historical-before")==historical_before
        assert runner.execute_phase(t,"prepare")=="PREPARED"
        prepared_sha=a.sha(r.WORK/"adapter-prepared.json")
        adapter=a.Adapter.resume(t,prepared_sha)
        assert t.inventory()["sport_athlete"]["oid"]==oid
        assert t.inventory()["sport_athlete_rb_stage"]["allow"] is False
        assert recovery.f.role_catalog(pg)!=historical_before
        assert sql("postgres",recovery.HISTORICAL_SQL,"fixture-historical-stage")==historical_before
        stage_meta=json.loads(t.sql("postgres",a.DB_METADATA_SQL.replace("datname=current_database()","datname='sport_athlete_rb_stage'"),"fixture-stage-metadata",readonly=True))
        assert stage_meta=={**adapter.metadata,"allow":False}
        sql("postgres","ALTER DATABASE neighbor_one CONNECTION LIMIT 9;","fixture-historical-drift")
        assert sql("postgres",recovery.HISTORICAL_SQL,"fixture-historical-drift-check")!=historical_before
        sql("postgres","ALTER DATABASE neighbor_one CONNECTION LIMIT -1;","fixture-historical-reset")
        assert sql("postgres",recovery.HISTORICAL_SQL,"fixture-historical-reset-check")==historical_before
        sid="a"*64; paths=["/private/dump","/private/receipt"]
        snapshots=[{"id":sid,"paths":paths},{"id":"b"*64,"paths":["/other"]}]
        assert recovery.snapshot_id(snapshots,sid[:8],paths)==sid
        try:recovery.snapshot_id(snapshots,sid[:8],["/wrong"])
        except recovery.r.Hold as exc:assert str(exc)=="SNAPSHOT_SCOPE"
        else:raise AssertionError("snapshot scope accepted")
        print("A02D22_RECOVERY_AUDIT_FIXTURE=PASS_STAGE_ONLY_CATALOG_METADATA_DRIFT_AND_SNAPSHOT_SCOPE",flush=True)
        spec=importlib.util.spec_from_file_location("migration",root/"scripts/jsonb-cutover-migrate-approved.py")
        migration=importlib.util.module_from_spec(spec);spec.loader.exec_module(migration)
        pins={"container":pg,"image":image,"system_identifier":sysid,"source_oid":oid,
              "deployment_pin":migration.MAIN,"old_revision":migration.f.EXPECTED_REV,
              "old_image":migration.f.EXPECTED_IMAGE}
        approved=migration.approval_for(pins)
        migration.a.approval_contract(approved,"migrate",pins,migration.PREPARED,migration.ARCHIVE,migration.STAGE)
        hashes={n:"c"*64 for n in migration.recovery.FILES}
        hashes.update({"adapter-prepared.json":migration.PREPARED,"sport_athlete-012.dump":migration.ARCHIVE,"writer-fence.json":migration.recovery.FENCE_SHA})
        receipt={"snapshot_id":migration.SNAPSHOT,"prepared_sha256":migration.PREPARED,
                 "archive_sha256":migration.ARCHIVE,"stage_oid":migration.STAGE,
                 "fence_sha256":migration.recovery.FENCE_SHA,"remote_download_verified":True,
                 "isolated_sql_restore_verified":True,"file_hashes":hashes}
        migration.recovery_contract(receipt,hashes)
        def migration_reject(fn,code):
            try:fn()
            except migration.r.Hold as exc:assert str(exc)==code,(str(exc),code)
            else:raise AssertionError("Expected "+code)
        migration_reject(lambda:migration.approval_for({**pins,"deployment_pin":pins["old_revision"]}),"MIGRATION_DEPLOYMENT_PIN")
        migration_reject(lambda:migration.recovery_contract({**receipt,"stage_oid":"1"},hashes),"OFFSITE_IDENTITY")
        migration_reject(lambda:migration.recovery_contract({**receipt,"isolated_sql_restore_verified":False},hashes),"OFFSITE_NOT_VERIFIED")
        migration_reject(lambda:migration.recovery_contract(receipt,{**hashes,"rollback-image.tar":"0"*64}),"RECOVERY_PACKAGE_DRIFT")
        assert approved["offsite_evidence_ref"]=="sha256:"+migration.OFFSITE
        assert approved["main_ci"]==50680193866
        print("A02D23_MIGRATION_POLICY_FIXTURE=PASS_PIN_OFFSITE_APPROVAL_NEGATIVES",flush=True)
        assert siblings()==sibling_before
        # Late transaction fault rolls back exactly. No automatic retry.
        assert adapter.migrate(fixture_late_fault=True)=="ABORTED_012"
        rejects(lambda:adapter.migrate(),"ADAPTER_PHASE")
        # Reacquire the lease and reload evidence as a new invocation.
        prepared_sha=adapter.prepared_sha
        lease.__exit__(None,None,None);lease.__enter__()
        t=a.Target(pg,image,sysid,oid,suffix,lease)
        rejects(lambda:a.Adapter.resume(t,"0"*64),"PREPARED_SHA_MISMATCH")
        adapter=a.Adapter.resume(t,prepared_sha)
        assert adapter.phase=="PREPARED"
        print("A02D2E_RESUME_EVIDENCE=PASS_FRESH_LEASE_HASH_CHECK",flush=True)
        assert adapter.migrate(fixture_lost_receipt=True)=="COMMITTED_013"
        adapter=a.Adapter.resume(t,prepared_sha)
        assert adapter.phase=="COMMITTED_013"
        assert runner.execute_phase(t,"classify",prepared_sha)=="COMMITTED_013"
        assert adapter.classify()=="COMMITTED_013"
        # Unknown outcome under changed metadata must not trigger a retry/swap.
        sql("postgres","ALTER DATABASE sport_athlete CONNECTION LIMIT 9;","fixture-unknown")
        assert adapter.classify()=="UNKNOWN_HOLD"
        rejects(lambda:adapter.rollback(),"ROLLBACK_BOUNDARY_HOLD")
        sql("postgres","ALTER DATABASE sport_athlete CONNECTION LIMIT -1;","fixture-unknown-reset")
        assert adapter.classify()=="COMMITTED_013"
        print("A02D2E_COMMIT_CLASSIFICATION=PASS_ABORTED_COMMITTED_WITHOUT_RECEIPT_UNKNOWN",flush=True)
        # Real PG18 release-role transition and pg_dumpall coverage of the
        # exact migrated 013 database, while stage stays sealed.
        spec=importlib.util.spec_from_file_location("release",root/"scripts/jsonb-cutover-release-oneshot.py")
        release=importlib.util.module_from_spec(spec);spec.loader.exec_module(release)
        rp={"system_identifier":sysid,"source_oid":oid}
        old_catalog=release.f.role_catalog(pg)
        try:sql("sport_athlete",release.role_sql({**rp,"source_oid":str(int(oid)+1)},True,adapter.stage_oid),"fixture-release-wrong-db")
        except r.Hold:pass
        else:raise AssertionError("Wrong release database accepted")
        assert sql("postgres","SELECT rolcanlogin FROM pg_roles WHERE rolname='sport_athlete_app';","fixture-release-login-original")=="f"
        sql("sport_athlete",release.role_sql(rp,True,adapter.stage_oid),"fixture-release-login")
        assert sql("postgres","SELECT rolcanlogin FROM pg_roles WHERE rolname='sport_athlete_app';","fixture-release-login-enabled")=="t"
        assert sql("postgres","SELECT rolcanlogin FROM pg_roles WHERE rolname='sport_athlete_migrator';","fixture-release-owner-still-disabled")=="f"
        assert release.f.role_catalog(pg)==old_catalog
        assert siblings()==sibling_before
        sql("sport_athlete",release.role_sql(rp,False,adapter.stage_oid),"fixture-release-refence")
        t.fence(oid,stage_oid=adapter.stage_oid)
        assert release.f.role_catalog(pg)==old_catalog and adapter.classify()=="COMMITTED_013"
        dump=r.WORK/"fixture-regular-pg-dumpall.sql"
        r.run(r.DOCKER+["exec",pg,"pg_dumpall","--no-role-passwords","-U","postgres"],output=dump,name="fixture-release-dumpall",limit=120)
        with dump.open("rb") as stream:release.dump_contract(stream,r.manifest())
        def release_reject(fn,code):
            try:fn()
            except release.r.Hold as exc:assert str(exc)==code,(str(exc),code)
            else:raise AssertionError("Expected "+code)
        with dump.open("rb") as stream:
            release_reject(lambda:release.dump_contract(stream,[(n,"0"*64) for n,h in r.manifest()]),"REGULAR_BACKUP_LEDGER_013")
        dump.unlink()
        # Verify the exact ordered auth chain and reject a bypass or secret
        # injection before ForwardAuth. No real credentials in the fixture.
        import copy
        host=release.f.HOST
        local="http://fixture-outpost:9000"
        doc={"http":{"middlewares":{
            "sport-preview-chain":{"chain":{"middlewares":["sport-preview-strip","sport-preview-auth","sport-preview-inject"]}},
            "sport-preview-strip":{"headers":{"customRequestHeaders":{x:"" for x in ("X-Sam-Proxy-Secret","X-Authentik-Uid","X-Authentik-Email","X-Authentik-Name","X-Authentik-Jwt","X-Authentik-Username","X-Authentik-Groups","X-Sam-Target-Athlete")}}},
            "sport-preview-auth":{"forwardAuth":{"address":local+"/outpost.goauthentik.io/auth/traefik","trustForwardHeader":False,"authRequestHeaders":["Cookie","User-Agent","Accept"],"authResponseHeaders":["X-Authentik-Uid"]}},
            "sport-preview-inject":{"headers":{"customRequestHeaders":{"X-Sam-Proxy-Secret":"fixture-only-secret-not-production-0000"}}}
        }}}
        cb={"http":{"routers":{"outpost":{"rule":"Host("+chr(96)+host+chr(96)+") && PathPrefix("+chr(96)+"/outpost.goauthentik.io/"+chr(96)+")","entryPoints":["https"],"priority":10000,"tls":{},"middlewares":["sport-preview-strip"],"service":"outpost"}},"services":{"outpost":{"loadBalancer":{"servers":[{"url":local}]}}}}}
        assert release.route_contract(doc,cb)[1]==local+"/outpost.goauthentik.io/ping"
        bad=copy.deepcopy(doc);bad["http"]["middlewares"]["sport-preview-chain"]["chain"]["middlewares"].reverse()
        release_reject(lambda:release.route_contract(bad,cb),"AUTH_CHAIN_ORDER")
        bad=copy.deepcopy(doc);bad["http"]["middlewares"]["sport-preview-auth"]["forwardAuth"]["trustForwardHeader"]=True
        release_reject(lambda:release.route_contract(bad,cb),"AUTH_FORWARD_CONTRACT")
        bad=copy.deepcopy(cb);bad["http"]["routers"]["outpost"]["middlewares"]=["sport-preview-inject"]
        release_reject(lambda:release.route_contract(doc,bad),"OUTPOST_ROUTER_CONTRACT")
        print("A02D24_RELEASE_FIXTURE=PASS_REAL_ROLE_TRANSITION_013_DUMPALL_AUTH_CHAIN_NEGATIVES",flush=True)
        assert adapter.rollback(fixture_swap_fault=True)=="SWAP_ABORTED"
        assert runner.execute_phase(t,"rollback",prepared_sha)=="RESTORED_012"
        assert t.inventory()=={"sport_athlete":{"oid":adapter.stage_oid,"allow":True},"sport_athlete_rb_quarantine":{"oid":oid,"allow":False}}
        # Inspect retained 013 under fixture fence, then reseal it.
        sql("postgres","ALTER DATABASE sport_athlete_rb_quarantine ALLOW_CONNECTIONS true;","fixture-quarantine-open")
        try:
            assert sorted(t.snapshot(a.QUARANTINE,"fixture-quarantine",shapes=True))==sorted(adapter.after)
        finally:sql("postgres","ALTER DATABASE sport_athlete_rb_quarantine ALLOW_CONNECTIONS false;","fixture-quarantine-close")
        t.fence(adapter.stage_oid,quarantine_oid=oid)
        assert siblings()==sibling_before
        assert t.sibling_catalog()==adapter.catalog
        assert a.sha(adapter.backup)==adapter.backup_sha
        assert neighbor_session.poll() is None
        assert sql("postgres","SELECT count(*) FROM pg_stat_activity WHERE pid="+neighbor_pid+" AND datname='neighbor_one' AND usename='neighbor_one_app';","neighbor-session-check")=="1"
        neighbor_session.stdin.write("COMMIT;\n\\q\n");neighbor_session.stdin.flush()
        assert neighbor_session.wait(timeout=10)==0
        print("A02D2E_SIBLINGS=PASS_DATA_SEQUENCE_ACL_ROLES_AND_CATALOG",flush=True)
        print("A02D2E_SIBLING_SESSION=PASS_UNINTERRUPTED",flush=True)
        print("A02D2E_QUARANTINE=PASS_013_RETAINED",flush=True)
    # The production policy predicates are tested without accessing a live
    # host or constructing a ProductionTarget. The actual host admission
    # remains a separate operator gate.
    pins={"container":pg,"image":image,"system_identifier":sysid,"source_oid":oid,"deployment_pin":a.OLD_REVISION,"old_image":a.OLD_IMAGE}
    receipt={"approval_id":"a"*32,"action":"migrate","approved":True,"pins":pins,"candidate":a.CANDIDATE,
      "ingress_closed":True,"external_writers_frozen":True,"no_productive_write_release":True,
      "prepared_sha256":prepared_sha,"archive_sha256":adapter.backup_sha,"stage_oid":adapter.stage_oid,
      "offsite_recovery_verified":True,"offsite_evidence_ref":"synthetic-fixture-only"}
    args=("migrate",pins,prepared_sha,adapter.backup_sha,adapter.stage_oid)
    a.approval_contract(receipt,*args)
    rejects(lambda:a.approval_contract({**receipt,"offsite_recovery_verified":False},*args),"APPROVAL_RECOVERY_EVIDENCE_HOLD")
    rejects(lambda:a.approval_contract({**receipt,"ingress_closed":False},*args),"APPROVAL_SCOPE_HOLD")
    rejects(lambda:a.approval_contract({**receipt,"no_productive_write_release":False},*args),"APPROVAL_SCOPE_HOLD")
    approval=r.WORK/"approval-migrate.json";a.durable_json(approval,receipt);a.consume_approval(approval,receipt)
    assert not approval.exists()
    a.durable_json(approval,receipt)
    rejects(lambda:a.consume_approval(approval,receipt),"APPROVAL_ALREADY_CONSUMED")
    s={"branch":"main","auto_deploy":False,"preview_deploy":False,"pre_hook_present":False,"post_hook_present":False,"build_pack":"dockerfile","commit_pin":a.OLD_REVISION}
    a.coolify_fence_contract([s],{"finished":10},[{"enabled":False}],{"success":1},a.OLD_REVISION)
    rejects(lambda:a.coolify_fence_contract([{**s,"auto_deploy":True}],{},[],{},a.OLD_REVISION),"COOLIFY_DEPLOYMENT_FENCE")
    rejects(lambda:a.coolify_fence_contract([{**s,"commit_pin":"HEAD"}],{},[],{},a.OLD_REVISION),"COOLIFY_DEPLOYMENT_FENCE")
    rejects(lambda:a.coolify_fence_contract([s],{"unknown":1},[],{},a.OLD_REVISION),"COOLIFY_QUEUE_BUSY")
    rejects(lambda:a.coolify_fence_contract([s],{},[{"enabled":True}],{},a.OLD_REVISION),"COOLIFY_TASK_ENABLED")
    rejects(lambda:a.coolify_fence_contract([s],{},[],{"running":1},a.OLD_REVISION),"COOLIFY_TASK_BUSY")
    exact={"5432/tcp":[{"HostIp":"127.0.0.1","HostPort":"55432"}]}
    assert a.production_port_contract(exact,exact,"coolify",False)=="LOOPBACK_55432"
    assert a.production_port_contract({},{"5432/tcp":None},"coolify",False)=="UNPUBLISHED"
    for host,port in (("0.0.0.0","55432"),("::","55432"),("","55432"),("127.0.0.1","5432"),("::1","55432")):
        bad={"5432/tcp":[{"HostIp":host,"HostPort":port}]}
        rejects(lambda:a.production_port_contract(bad,bad,"coolify",False),"TARGET_PORTS")
    rejects(lambda:a.production_port_contract(exact,{"5432/tcp":None},"coolify",False),"TARGET_EFFECTIVE_PORTS")
    rejects(lambda:a.production_port_contract(exact,{**exact,"80/tcp":[{"HostIp":"0.0.0.0","HostPort":"80"}]},"coolify",False),"TARGET_EFFECTIVE_PORTS")
    rejects(lambda:a.production_port_contract(exact,exact,"host",False),"TARGET_NETWORK_MODE")
    rejects(lambda:a.production_port_contract(exact,exact,"coolify",True),"TARGET_NETWORK_MODE")
    print("A02D21B_PORT_POLICY=PASS_EXACT_LOOPBACK_AND_NEGATIVES",flush=True)
    # Execute the real Coolify queries on the disposable PG cluster with
    # the reviewed schema and unrelated application/task/queue rows.
    ci=runner.inv
    fixture="""BEGIN;
      CREATE TABLE public.applications(id bigint,name text,git_branch text,git_commit_sha text,pre_deployment_command text,post_deployment_command text,build_pack text);
      CREATE TABLE public.application_settings(application_id bigint,is_auto_deploy_enabled boolean,is_preview_deployments_enabled boolean);
      CREATE TABLE public.application_deployment_queues(application_id varchar,status text);
      CREATE TABLE public.scheduled_tasks(id bigint,application_id bigint,enabled boolean,frequency text,command text);
      CREATE TABLE public.scheduled_task_executions(scheduled_task_id bigint,status text);
      INSERT INTO applications VALUES (1,'sport-athlete-management-app','main','"""+a.REVIEWED_MAIN+"""',NULL,NULL,'dockerfile'),(2,'neighbor','main','HEAD','x',NULL,'dockerfile');
      INSERT INTO application_settings VALUES (1,false,false),(2,true,true);
      INSERT INTO application_deployment_queues VALUES ('1','finished'),('2','in_progress');
      INSERT INTO scheduled_tasks VALUES (1,1,false,'15 4 * * *','node scripts/garmin-recent-sync.mjs'),(2,2,true,'* * * * *','neighbor');
      INSERT INTO scheduled_task_executions VALUES (1,'success'),(2,'running');
    """
    query="\n".join((ci.SCHEMA_SQL,ci.APP_COUNT,ci.SETTINGS,ci.QUEUE,ci.TASKS,ci.EXECUTIONS))
    rows=sql("postgres",fixture+query+"\nROLLBACK;","fixture-coolify-read-model").splitlines()
    assert len(rows)==6 and rows[1]=="1"
    columns=json.loads(rows[0]);ci.coolify_schema_contract(columns)
    data=[json.loads(x) for x in rows[2:]]
    a.coolify_fence_contract(*data,a.REVIEWED_MAIN)
    assert data[1]=={"finished":1} and data[3]=={"success":1}
    assert data[2]==[{"enabled":False,"is_enabled":None,"schedule":"15 4 * * *","garmin_recent_sync":True}]
    def policy_reject(fn,code):
        try:fn()
        except RuntimeError as exc:assert str(exc)==code,(str(exc),code)
        else:raise AssertionError("Expected "+code)
    for version,digest in ci.COOLIFY_IMAGES.items():
        assert ci.coolify_image_contract(version+"|"+digest+"|true")==version
        policy_reject(lambda:ci.coolify_image_contract(version+"|sha256:"+"0"*64+"|true"),"COOLIFY_VERSION_CHANGED")
        policy_reject(lambda:ci.coolify_image_contract(version+"|"+digest+"|false"),"COOLIFY_VERSION_CHANGED")
    policy_reject(lambda:ci.coolify_schema_contract({k:v for k,v in columns.items() if k!="applications.post_deployment_command"}),"COOLIFY_SCHEMA_REVIEW")
    policy_reject(lambda:ci.coolify_schema_contract({**columns,"application_deployment_queues.application_id":"bigint"}),"COOLIFY_JOIN_SCHEMA_REVIEW")
    policy_reject(lambda:ci.coolify_schema_contract({**columns,"scheduled_tasks.enabled":"text"}),"COOLIFY_FLAG_SCHEMA_REVIEW")
    version="docker.io/coollabsio/coolify:4.7.13"
    identity=version+"|"+ci.COOLIFY_IMAGES[version]+"|true"
    real_run,real_psql=ci.run,ci.psql
    calls=[]
    def mock_run(args):
        calls.append(args)
        if args[-1]=="coolify":return identity
        if args[-1]=="coolify-db":return "true"
        assert args[-1]=='printf "%s" "\u0024{POSTGRES_DB:-coolify}"'
        return "coolify"
    def mock_psql(container,db,body):
        assert (container,db,body)==("coolify-db","coolify",query)
        return "\n".join(rows)
    try:
        ci.run=mock_run;ci.psql=mock_psql
        assert ci.coolify_snapshot()==data
        assert len(calls)==4
        ci.run=lambda args: (identity if args[-1]=="coolify" and len(calls)==4 else mock_run(args))
        # Deliberately change the image identity during the SQL snapshot.
        def drift_run(args):
            if args[-1]=="coolify":
                return identity if not drift_seen else identity.replace("|true","|false")
            return mock_run(args)
        drift_seen=[]
        def drift_psql(*args):
            drift_seen.append(True)
            return mock_psql(*args)
        ci.run=drift_run;ci.psql=drift_psql
        policy_reject(ci.coolify_snapshot,"COOLIFY_VERSION_CHANGED")
    finally:ci.run=real_run;ci.psql=real_psql
    print("A02D22_COOLIFY_4713_FIXTURE=PASS_EXACT_IMAGE_SCHEMA_SCOPED_QUERIES_DRIFT_REJECTED",flush=True)
    print("A02D2E_PRODUCTION_POLICY=PASS_RECEIPTS_ONE_SHOT_AND_COOLIFY_FENCE",flush=True)
    from types import SimpleNamespace
    args=SimpleNamespace(action="migrate",work=r.WORK,confirm="SPORT_CUTOVER_MIGRATE",admission_sha256="b"*64,prepared_sha256=prepared_sha,deployment_pin=a.CANDIDATE)
    runner.validate_phase_args(args)
    rejects(lambda:runner.validate_phase_args(SimpleNamespace(**{**vars(args),"confirm":None})),"EXPLICIT_PHASE_CONFIRMATION_REQUIRED")
    rejects(lambda:runner.validate_phase_args(SimpleNamespace(**{**vars(args),"prepared_sha256":None})),"PREPARED_EVIDENCE_ARGUMENT")
    evidence={"candidate":a.CANDIDATE,"candidate_tree":a.CANDIDATE_TREE,"old_revision":a.OLD_REVISION,"old_image":a.OLD_IMAGE,"container":pg,"image":image,"system_identifier":sysid,"source_oid":oid,"ledger_012":True,"runtime_target":True,"source_metadata_supported":True,"flags_safe":True,"stage_collisions":0}
    runner.validate_admission(evidence)
    rejects(lambda:runner.validate_admission({**evidence,"old_revision":"0"*40}),"LIVE_REVISION_NOT_REVIEWED")
    rejects(lambda:runner.validate_admission({**evidence,"old_image":"sha256:"+"0"*64}),"OLD_IMAGE_MISMATCH")
    rejects(lambda:runner.validate_admission({**evidence,"source_metadata_supported":False}),"ADMISSION_DATABASE")
    rejects(lambda:runner.validate_admission({**evidence,"flags_safe":False}),"ADMISSION_SCOPE")
    a.durable_json(r.WORK/"admission.json",evidence)
    assert runner.read_evidence(r.WORK,a.sha(r.WORK/"admission.json"))==evidence
    rejects(lambda:runner.read_evidence(r.WORK,"0"*64),"ADMISSION_SHA_MISMATCH")
    print("A02D21_RUNNER_PHASE_DISPATCH=PASS_PREPARE_CLASSIFY_ROLLBACK",flush=True)
    print("A02D21_RUNNER_ADMISSION_CONTRACT=PASS_PINS_CONFIRMATION_EVIDENCE",flush=True)
    success=True
finally:
    if neighbor_session and neighbor_session.poll() is None:
        neighbor_session.terminate()
        try:neighbor_session.wait(timeout=5)
        except subprocess.TimeoutExpired:neighbor_session.kill();neighbor_session.wait()
    if pg:
        label=r.docker("inspect","--format",'{{index .Config.Labels "sam.adapter.fixture"}}',pg,name="cleanup-fixture-identity")
        assert label==suffix
        r.docker("rm","-fv",pg,name="cleanup-fixture-remove")
    if not success:
        for f in sorted(r.WORK.glob("*.stderr")):
            if f.stat().st_size:print(f.name+": "+f.read_text(errors="replace")[-3000:],flush=True)
    shutil.rmtree(r.WORK)
if success:print("SPORT_ANALYTICS_A02D2E=PASS_SHARED_CLUSTER_FIXTURE",flush=True)
