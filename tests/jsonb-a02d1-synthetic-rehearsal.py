#!/usr/bin/env python3
"""Exercise the actual A0.2d.1 capture/rehearse functions on disposable CI fixtures.
No production endpoint, data, roles or backup paths are used.
"""
import importlib.util
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time

assert os.environ.get("GITHUB_ACTIONS")=="true" and os.environ.get("CI")=="true" and os.geteuid()==0
root=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location("rehearsal",root/"scripts/jsonb-a02d1-host-rehearsal.py")
r=importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
os.umask(0o077)
r.WORK=Path(tempfile.mkdtemp(prefix="sam-synthetic-rehearsal.",dir="/var/tmp"))
suffix=r.WORK.name.rsplit(".",1)[-1].replace("_","-")
network="sam-a02d1-test-net-"+suffix
pg_name="sam-a02d1-test-src-"+suffix
app_name="sam-a02d1-test-app-"+suffix
tag="sam-a02d1-test:"+r.LIVE
pg=app=None
network_created=False
success=False

def sql(database,body,name,atomic=False):
    args=r.DOCKER+["exec","-i",pg,"psql","-X","-qAt","-w","-U","postgres","-d",database,"-v","ON_ERROR_STOP=1"]
    if atomic:args+=["-1","-f","-"]
    return r.run(args,data=body.encode(),name=name,limit=120)

try:
    r.migration_sql()
    r.docker("network","create","--internal",network,name="fixture-network")
    network_created=True
    pg=r.docker("run","-d","--name",pg_name,"--label","sam.fixture="+suffix,"--network",network,"--network-alias","db",
                "--log-driver","none","-e","POSTGRES_PASSWORD=synthetic-admin-only","postgres:18.6-alpine",name="fixture-pg")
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
    r.docker("build","-t",tag,str(root),name="fixture-app-build",limit=300)
    app=r.docker("run","-d","--name",app_name,"--label","sam.fixture="+suffix,"--network",network,
                 "--log-driver","none","--no-healthcheck","--entrypoint","sleep",
                 "-e","NODE_ENV=production","-e","DATABASE_URL=postgresql://sport_athlete_app:synthetic-runtime-only@db:5432/sport_athlete",
                 tag,"3600",name="fixture-app")
    version,dbsize=r.verify_live(app,pg,m)
    print("A02D1_SYNTHETIC_TARGET=PASS",flush=True)
    docker_root=Path(r.docker("info","--format","{{.DockerRootDir}}",name="fixture-docker-root"))
    r.MONITOR=threading.Thread(target=r.monitor,args=(docker_root,),daemon=True)
    r.MONITOR.start()
    r.STAGE="CAPTURE"
    backup,raw=r.capture(pg,m)
    # Exercise the actual archive reuse contract, with no live SQL in resume.
    (r.WORK/"manifest.json").write_text(r.json.dumps(m,indent=2)+"\n")
    r.docker("inspect","--format","{{.Image}}",pg,name="pg-image-id")
    r.docker("inspect","--format","{{json .Mounts}}",pg,name="source-mounts")
    sha=(r.WORK/"SHA256SUMS").read_text().split()[0]
    try:
        r.verify_resume_archive(r.WORK,"0"*64,m)
    except r.Hold as exc:
        assert str(exc)=="RESUME_RECORDED_HASH_MISMATCH"
    else:
        raise AssertionError("Wrong backup SHA accepted")
    restored=r.verify_resume_archive(r.WORK,sha,m)
    assert restored[:4]==(backup,raw,version,dbsize)
    print("A02D1_RESUME_ARCHIVE_CONTRACT=PASS",flush=True)
    spec=importlib.util.spec_from_file_location("executor",root/"scripts/jsonb-cutover-isolated-executor.py")
    executor=importlib.util.module_from_spec(spec);spec.loader.exec_module(executor)
    executor.r=r
    executor.cutover.r=r
    executor.run_archive(r.WORK,sha,m,docker_root)
    # This source is an explicitly disposable CI container, not production.
    spec=importlib.util.spec_from_file_location("cutover",root/"scripts/jsonb-cutover-transaction.py")
    cutover=importlib.util.module_from_spec(spec); spec.loader.exec_module(cutover)
    tx=cutover.build_transaction(raw,m)
    assert tx.count("COMMIT;")==1 and tx.rstrip().endswith("A02D2_TX_COMMIT=PASS")
    # Reject an unfenced runtime role before touching the ledger.
    try:
        sql("sport_athlete",tx,"tx-unfenced")
    except r.Hold:
        assert "CUTOVER_TARGET_OR_QUIESCENCE" in (r.WORK/"tx-unfenced.stderr").read_text()
    else: raise AssertionError("Unfenced runtime role accepted")
    r.docker("stop",app,name="fixture-stop")
    sql("sport_athlete","ALTER ROLE sport_athlete_app NOLOGIN;","fixture-fence")
    def check_012():
        raw_now=r.read_snapshot(r.live_psql(pg),name="tx-raw-check")
        assert sorted(raw_now)==sorted(raw),"Atomic rollback changed source"
        r.validate(raw_now,m[:-1])
    check_012()
    # Deliberately break the expected source fingerprint, but retain the same shape.
    wrong=[line.rsplit("|",1)[0]+"|"+"0"*64 if line.startswith("row|activities|") else line for line in raw]
    try:
        sql("sport_athlete",cutover.build_transaction(wrong,m),"tx-wrong-baseline")
    except r.Hold:
        assert "CUTOVER_FRESH_SNAPSHOT_MISMATCH" in (r.WORK/"tx-wrong-baseline.stderr").read_text()
    else: raise AssertionError("Changed source accepted")
    check_012()
    # Induce a failure AFTER migration and all precommit checks, before COMMIT.
    broken=tx.replace("\nCOMMIT;\n","\nDO $ BEGIN RAISE EXCEPTION 'SYNTHETIC_LATE_FAILURE'; END $;\nCOMMIT;\n")
    assert broken!=tx
    try:
        sql("sport_athlete",broken,"tx-late-failure")
    except r.Hold:
        assert "SYNTHETIC_LATE_FAILURE" in (r.WORK/"tx-late-failure.stderr").read_text()
    else: raise AssertionError("Late failure committed")
    check_012()
    print("A02D2_TX_NEGATIVE_FENCE_BASELINE_LATE_ROLLBACK=PASS",flush=True)
    out=sql("sport_athlete",tx,"tx-commit")
    assert "A02D2_TX_PRECOMMIT=PASS" in out and "A02D2_TX_COMMIT=PASS" in out
    actual=r.read_snapshot(r.live_psql(pg),shapes=True,name="tx-post-commit")
    r.validate(actual,m,shapes=True,constraints=True)
    print("A02D2_TX_COMMIT_AND_POSTFLIGHT=PASS",flush=True)
    # Reproduce Coolify v4.7.12 ID types; verify Sport-only counts and
    # never let unrelated app queue/tasks masquerade as Sport status.
    spec=importlib.util.spec_from_file_location("inventory",root/"scripts/jsonb-cutover-readonly-inventory.py")
    inv=importlib.util.module_from_spec(spec);spec.loader.exec_module(inv)
    fixture="""BEGIN;
      CREATE TEMP TABLE applications(id bigint,name text);
      CREATE TEMP TABLE application_deployment_queues(application_id varchar,status varchar);
      CREATE TEMP TABLE scheduled_tasks(id bigint,application_id bigint,enabled boolean,frequency text,command text);
      CREATE TEMP TABLE scheduled_task_executions(scheduled_task_id bigint,status text);
      INSERT INTO applications VALUES (17,'sport-athlete-management-app'),(18,'unrelated');
      INSERT INTO application_deployment_queues VALUES ('17','finished'),('17','queued'),('17','finished'),('18','in_progress'),('bad','queued');
      INSERT INTO scheduled_tasks VALUES (21,17,false,'0 6 * * *','node scripts/garmin-recent-sync.mjs'),(22,18,true,'0 7 * * *','unrelated');
      INSERT INTO scheduled_task_executions VALUES (21,'success'),(21,'failed'),(22,'running');
    """
    query=lambda x:x.replace("public.","pg_temp.")
    result=sql("postgres",fixture+"\n"+query(inv.QUEUE)+"\n"+query(inv.TASKS)+"\n"+query(inv.EXECUTIONS)+"\nROLLBACK;","coolify-queue-type-fixture")
    q,t,e=map(r.json.loads,result.splitlines())
    assert q=={"finished":2,"queued":1},q
    assert len(t)==1 and t[0]["enabled"] is False and t[0]["garmin_recent_sync"] is True,t
    assert e=={"success":1,"failed":1},e
    print("A02D2_COOLIFY_V4712_TYPED_JOIN_FIXTURE=PASS",flush=True)
    success=True
finally:
    r.STOP.set()
    if r.MONITOR:r.MONITOR.join(timeout=3)
    for c,label,key in ((r.ISO,r.WORK.name,"sam.rehearsal"),(app,suffix,"sam.fixture"),(pg,suffix,"sam.fixture")):
        if c and re.fullmatch(r"[a-f0-9]{64}",c):
            actual=r.docker("inspect","--format",'{{index .Config.Labels "'+key+'"}}',c,name="cleanup-"+c[:12])
            assert actual==label
            r.docker("rm","-fv",c,name="cleanup-remove-"+c[:12])
    if network_created:r.docker("network","rm",network,name="cleanup-network")
    if not success:
        print("A02D1_SYNTHETIC_HOLD stage="+r.STAGE,flush=True)
        # All files in this fixture are synthetic. Print bounded diagnostics
        # only in this CI harness, never from a production host execution.
        a=r.WORK/"live-snapshot-raw.txt"; b=r.WORK/"restored-raw.txt"
        if a.exists() and b.exists():
            x=set(a.read_text().splitlines());y=set(b.read_text().splitlines())
            def show(line):
                if line.startswith("existing_constraint|"):
                    key,definition=line.rsplit("|",1)
                    return key+"|"+bytes.fromhex(definition).decode()
                return line
            for line in sorted(x-y)[:40]:print("FIXTURE_SOURCE_ONLY "+show(line),flush=True)
            for line in sorted(y-x)[:40]:print("FIXTURE_RESTORE_ONLY "+show(line),flush=True)
        for f in sorted(r.WORK.glob("*.stderr")):
            if f.stat().st_size:
                print(f.name+": "+f.read_text(errors="replace")[-2000:],flush=True)
    shutil.rmtree(r.WORK)
if success:print("A02D1_SYNTHETIC_HOST_REHEARSAL=PASS",flush=True)
