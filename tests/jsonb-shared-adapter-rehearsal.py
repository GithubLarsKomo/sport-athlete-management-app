#!/usr/bin/env python3
"""Actual PG18 multi-DB adapter qualification; disposable network-none fixture."""
import importlib.util
import os, re, shutil, subprocess, tempfile, time
from pathlib import Path
assert os.environ.get("GITHUB_ACTIONS")=="true" and os.environ.get("CI")=="true" and os.geteuid()==0
root=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location("adapter",root/"scripts/jsonb-cutover-shared-adapter.py")
a=importlib.util.module_from_spec(spec);spec.loader.exec_module(a)
r=a.r
os.umask(0o077)
r.WORK=Path(tempfile.mkdtemp(prefix="sam-adapter-fixture.",dir="/var/tmp"))
suffix=r.WORK.name.rsplit(".",1)[-1]
pg=None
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
    image=r.docker("inspect","--format","{{.Image}}",pg,name="fixture-image")
    sysid=sql("postgres","SELECT system_identifier FROM pg_control_system();","fixture-sysid")
    oid=sql("postgres","SELECT oid FROM pg_database WHERE datname='sport_athlete';","fixture-oid")
    lock=r.WORK/"backup.lock";lock.touch(mode=0o600)
    with a.Lease(lock) as lease:
        rejects(lambda:a.Lease(lock).__enter__(),"BACKUP_LEASE_BUSY")
        rejects(lambda:a.Target(pg,image,"1"*len(sysid),oid,suffix,lease),"TARGET_CLUSTER_CHANGED")
        t=a.Target(pg,image,sysid,oid,suffix,lease)
        rejects(lambda:t.command("neighbor_one"),"DATABASE_OUT_OF_SCOPE")
        rejects(lambda:a.Adapter(t).prepare(),"TARGET_WRITER_FENCE")
        sql("sport_athlete","ALTER ROLE sport_athlete_app NOLOGIN;","fixture-fence")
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
        adapter=a.Adapter(t);adapter.prepare()
        assert t.inventory()["sport_athlete"]["oid"]==oid
        assert t.inventory()["sport_athlete_rb_stage"]["allow"] is False
        assert siblings()==sibling_before
        # Late transaction fault rolls back exactly. No automatic retry.
        assert adapter.migrate(fixture_late_fault=True)=="ABORTED_012"
        rejects(lambda:adapter.migrate(),"ADAPTER_PHASE")
        # Explicit fixture reauthorization after independently verified 012.
        adapter.phase="PREPARED"
        assert adapter.migrate(fixture_lost_receipt=True)=="COMMITTED_013"
        assert adapter.classify()=="COMMITTED_013"
        # Unknown outcome under changed metadata must not trigger a retry/swap.
        sql("postgres","ALTER DATABASE sport_athlete CONNECTION LIMIT 9;","fixture-unknown")
        assert adapter.classify()=="UNKNOWN_HOLD"
        rejects(lambda:adapter.rollback(),"ROLLBACK_BOUNDARY_HOLD")
        sql("postgres","ALTER DATABASE sport_athlete CONNECTION LIMIT -1;","fixture-unknown-reset")
        assert adapter.classify()=="COMMITTED_013"
        print("A02D2E_COMMIT_CLASSIFICATION=PASS_ABORTED_COMMITTED_WITHOUT_RECEIPT_UNKNOWN",flush=True)
        assert adapter.rollback(fixture_swap_fault=True)=="SWAP_ABORTED"
        assert adapter.rollback()=="RESTORED_012"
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
        print("A02D2E_SIBLINGS=PASS_DATA_SEQUENCE_ACL_ROLES_AND_CATALOG",flush=True)
        print("A02D2E_QUARANTINE=PASS_013_RETAINED",flush=True)
    success=True
finally:
    if pg:
        label=r.docker("inspect","--format",'{{index .Config.Labels "sam.adapter.fixture"}}',pg,name="cleanup-fixture-identity")
        assert label==suffix
        r.docker("rm","-fv",pg,name="cleanup-fixture-remove")
    if not success:
        for f in sorted(r.WORK.glob("*.stderr")):
            if f.stat().st_size:print(f.name+": "+f.read_text(errors="replace")[-3000:],flush=True)
    shutil.rmtree(r.WORK)
if success:print("SPORT_ANALYTICS_A02D2E=PASS_SHARED_CLUSTER_FIXTURE",flush=True)
