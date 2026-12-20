#!/usr/bin/env python3
"""Read-only admission inventory. No deployment, SQL writes, lock or role changes."""
import json
import re
import subprocess
import sys
import os
import hashlib
from pathlib import Path
D=["docker","-H","unix:///var/run/docker.sock"]
APP="sport-athlete-management-app"
LIVE="93739a0341c08ecccaa63349c461d1d385ddf5bf"
REVIEWED_LIVE={LIVE,"0a6e55d4b938dba007dd46da0f9efbe19288009c"}
def run(args,data=None):
    p=subprocess.run(args,input=data,text=True,capture_output=True,timeout=30)
    if p.returncode:
        # Never print raw SQL diagnostics, which may contain private values.
        states=re.findall(r"(?:ERROR|FATAL):\s+([0-9A-Z]{5}):",p.stderr)
        raise RuntimeError("COMMAND_FAILED"+("_SQLSTATE_"+states[-1] if states else ""))
    return p.stdout.strip()
def emit(key,v): print(key+"="+json.dumps(v,ensure_ascii=True,separators=(",",":")),flush=True)
def one(label):
    ids=run(D+["ps","--no-trunc","--filter","label=coolify.resourceName="+label,"--format","{{.ID}}"]).splitlines()
    if len(ids)!=1 or not re.fullmatch(r"[a-f0-9]{64}",ids[0]):raise RuntimeError("RESOURCE_NOT_UNIQUE")
    return ids[0]
def psql(container,db,body):
    # Only SELECTs in a read-only transaction. Use existing local DB user.
    shell='PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=10000 -c lock_timeout=3000" exec psql -X -w -qAt -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -U "${POSTGRES_USER:-postgres}" -d '+db
    return run(D+["exec","-i",container,"sh","-ec",shell], "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\n"+body+"\nCOMMIT;\n")
# Coolify v4.7.12 declares deployment queue application_id as VARCHAR;
# scheduled task and execution foreign IDs are BIGINT. Match the exact model.
TARGET="""WITH a AS (SELECT * FROM public.applications WHERE name='sport-athlete-management-app') """
SETTINGS=TARGET+"""SELECT coalesce(json_agg(json_build_object(
      'branch',to_jsonb(a)->>'git_branch','commit_pin',CASE WHEN (to_jsonb(a)->>'git_commit_sha') ~ '^[a-f0-9]{40}$' THEN to_jsonb(a)->>'git_commit_sha' WHEN to_jsonb(a)->>'git_commit_sha' IN ('HEAD','head') THEN 'HEAD' ELSE 'OTHER_OR_UNSET' END,
      'auto_deploy',to_jsonb(s)->'is_auto_deploy_enabled','preview_deploy',to_jsonb(s)->'is_preview_deployments_enabled',
      'pre_hook_present',coalesce(to_jsonb(a)->>'pre_deployment_command','')<>'',
      'post_hook_present',coalesce(to_jsonb(a)->>'post_deployment_command','')<>'',
      'build_pack',CASE WHEN to_jsonb(a)->>'build_pack' IN ('dockerfile','dockercompose','nixpacks','static','dockerimage') THEN to_jsonb(a)->>'build_pack' ELSE 'OTHER' END
      )),'[]') FROM a JOIN public.application_settings s ON s.application_id=a.id;"""
QUEUE=TARGET+"""SELECT coalesce(json_object_agg(status,n),'{}') FROM (SELECT coalesce(q.status,'unknown') AS status,count(*) AS n FROM public.application_deployment_queues q JOIN a ON q.application_id=a.id::text GROUP BY 1) z;"""
TASKS=TARGET+"""SELECT coalesce(json_agg(json_build_object('enabled',to_jsonb(t)->'enabled','is_enabled',to_jsonb(t)->'is_enabled',
       'schedule',CASE WHEN (to_jsonb(t)->>'frequency') ~ '^[0-9*/ ,\\-]+$' THEN to_jsonb(t)->>'frequency' ELSE 'OTHER_OR_UNSET' END,
       'garmin_recent_sync',coalesce(to_jsonb(t)->>'command','') LIKE '%garmin-recent-sync.mjs%')),'[]') FROM public.scheduled_tasks t JOIN a ON t.application_id=a.id;"""
EXECUTIONS=TARGET+"""SELECT coalesce(json_object_agg(status,n),'{}') FROM (SELECT coalesce(to_jsonb(e)->>'status','unknown') AS status,count(*) AS n FROM public.scheduled_task_executions e JOIN public.scheduled_tasks t ON e.scheduled_task_id=t.id JOIN a ON t.application_id=a.id GROUP BY 1) z;"""

# Reviewed upstream 4.7.12 -> 4.7.13 models and deployment status enum.
# Image identities are exact Docker IDs observed on this host. 4.7.13
# additionally matches the official coollabsio package index digest.
COOLIFY_IMAGES={
    "docker.io/coollabsio/coolify:4.7.12":"sha256:05694e662811a0dce6ffec5d8ddd2b3c48bcc53fe60af99ffa7d212edd83ed79",
    "docker.io/coollabsio/coolify:4.7.13":"sha256:2a6d994513284cae8b5d8a07ae02f981d78fd286e096a0157a2fd38e482191f4",
}
REQUIRED_COLUMNS={
    "applications":("id","name","git_branch","git_commit_sha","pre_deployment_command","post_deployment_command","build_pack"),
    "application_settings":("application_id","is_auto_deploy_enabled","is_preview_deployments_enabled"),
    "application_deployment_queues":("application_id","status"),
    "scheduled_tasks":("id","application_id","enabled","frequency","command"),
    "scheduled_task_executions":("scheduled_task_id","status"),
}
SCHEMA_SQL="""SELECT coalesce(json_object_agg(table_name||'.'||column_name,data_type),'{}')
FROM information_schema.columns WHERE table_schema='public' AND table_name IN
('applications','application_settings','application_deployment_queues','scheduled_tasks','scheduled_task_executions');"""
APP_COUNT=TARGET+"SELECT count(*) FROM a;"
def require(value,code):
    if not value:raise RuntimeError(code)
def coolify_image_contract(value):
    parts=value.split("|")
    require(len(parts)==3 and parts[0] in COOLIFY_IMAGES and COOLIFY_IMAGES[parts[0]]==parts[1] and parts[2]=="true","COOLIFY_VERSION_CHANGED")
    return parts[0]
def coolify_schema_contract(columns):
    require(isinstance(columns,dict) and all(t+"."+k in columns for t,ks in REQUIRED_COLUMNS.items() for k in ks),"COOLIFY_SCHEMA_REVIEW")
    require(columns.get("application_deployment_queues.application_id") in ("character varying","text") and all(columns.get(k)=="bigint" for k in ("applications.id","application_settings.application_id","scheduled_tasks.id","scheduled_tasks.application_id","scheduled_task_executions.scheduled_task_id")),"COOLIFY_JOIN_SCHEMA_REVIEW")
    require(all(columns.get(k)=="boolean" for k in ("application_settings.is_auto_deploy_enabled","application_settings.is_preview_deployments_enabled","scheduled_tasks.enabled")),"COOLIFY_FLAG_SCHEMA_REVIEW")
def coolify_snapshot():
    fmt="{{.Config.Image}}|{{.Image}}|{{.State.Running}}"
    before=run(D+["inspect","--format",fmt,"coolify"])
    coolify_image_contract(before)
    require(run(D+["inspect","--format","{{.State.Running}}","coolify-db"])=="true","COOLIFY_DB_NOT_RUNNING")
    dbname=run(D+["exec","coolify-db","sh","-ec",'printf "%s" "\${POSTGRES_DB:-coolify}"'])
    require(re.fullmatch(r"[A-Za-z0-9_]+",dbname),"COOLIFY_DB_NAME")
    # One repeatable read snapshot, not four unrelated transactions.
    rows=psql("coolify-db",dbname,"\n".join((SCHEMA_SQL,APP_COUNT,SETTINGS,QUEUE,TASKS,EXECUTIONS))).splitlines()
    require(len(rows)==6,"COOLIFY_SNAPSHOT_FORMAT")
    coolify_schema_contract(json.loads(rows[0]))
    require(rows[1]=="1","COOLIFY_APP_NOT_UNIQUE")
    data=[json.loads(x) for x in rows[2:]]
    require(run(D+["inspect","--format",fmt,"coolify"])==before,"COOLIFY_VERSION_CHANGED")
    return data

PHASE='HOST_INVENTORY'

def main():
    global PHASE
    try:
        if os.geteuid()!=0:raise RuntimeError("ROOT_REQUIRED")
        app=one(APP);pg=one("postgres-prod")
        version=run(D+["inspect","--format","{{.Config.Image}}","coolify"])
        image=run(D+["inspect","--format","{{.Config.Image}}",app])
        image_id=run(D+["inspect","--format","{{.Image}}",app])
        revision=image.rsplit(":",1)[-1]
        emit("A02D2_LIVE",{"revision":revision if re.fullmatch(r"[a-f0-9]{40}",revision) else "UNKNOWN","image_id":image_id,"reviewed_revision":revision in REVIEWED_LIVE})
        emit("A02D2_COOLIFY_IMAGE",version if re.fullmatch(r"[A-Za-z0-9_./:@-]+",version) else "UNKNOWN")
        # Read only fixed boolean/enum flags from app process; no other env output.
        js="""let o={};for(const k of ['APP_STATUS','SAM_PERSONAL_DEPLOYMENT','SAM_PERSONAL_PREVIEW','GARMIN_SCHEDULED_SYNC_ENABLED','GARMIN_PRODUCTION_RELEASE_ENABLED','GARMIN_SYNC_CONTROL_ENABLED']){const v=process.env[k];o[k]=v===undefined?'unset':['true','false','active','inactive','maintenance'].includes(v)?v:'other'}; console.log(JSON.stringify(o))"""
        emit("A02D2_RUNTIME_FLAGS",json.loads(run(D+["exec",app,"node","-e",js])))
        target_js="""import postgres from 'postgres';let s;try{s=postgres(process.env.DATABASE_URL,{max:1,connect_timeout:5,prepare:false});const rows=await s.begin(async t=>{await t.unsafe('SET TRANSACTION READ ONLY');await t.unsafe("SET LOCAL statement_timeout='5s'");return t.unsafe("SELECT current_database() AS db,current_user AS role,inet_server_addr()::text AS addr,current_setting('server_version_num') AS version");});console.log(JSON.stringify(rows[0]));}catch{process.exitCode=1;}finally{if(s)await s.end({timeout:5});}"""
        target=json.loads(run(D+["exec","-w","/app",app,"node","--input-type=module","-e",target_js]))
        ips=run(D+["inspect","--format","{{range .NetworkSettings.Networks}}{{.IPAddress}} {{.GlobalIPv6Address}} {{end}}",pg]).split()
        if target.get("db")!="sport_athlete" or target.get("role")!="sport_athlete_app" or str(target.get("addr")).split("/")[0] not in ips:raise RuntimeError("APP_PG_IDENTITY_MISMATCH")
        emit("A02D2_APP_DB_TARGET","PASS")
        root=Path(__file__).resolve().parents[1]
        files=sorted((root/"migrations/postgresql").glob("[0-9]*.sql"))
        if len(files)!=13:raise RuntimeError("EXPECTED_MANIFEST_INVALID")
        expected=[p.name+"|"+hashlib.sha256(p.read_bytes().replace(b"\r\n",b"\n")).hexdigest() for p in files[:-1]]
        actual=psql(pg,"sport_athlete","SELECT migration_name||'|'||sha256 FROM public.schema_migrations ORDER BY migration_name;").splitlines()
        emit("A02D2_LEDGER_012_MATCH",actual==expected)
        emit("A02D2_SPORT_CONTAINER_COUNT",len(run(D+["ps","-a","--filter","label=coolify.resourceName="+APP,"--format","{{.ID}}"]).splitlines()))
        body="""SELECT json_build_object('database',current_database(),'version',current_setting('server_version_num'),'replica',pg_is_in_recovery(),
           'owner_ok',(SELECT pg_get_userbyid(datdba)='sport_athlete_migrator' FROM pg_database WHERE datname=current_database()),
           'runtime_login',(SELECT rolcanlogin FROM pg_roles WHERE rolname='sport_athlete_app'),
           'owner_login',(SELECT rolcanlogin FROM pg_roles WHERE rolname='sport_athlete_migrator'),
           'client_sessions',(SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND backend_type='client backend' AND pid<>pg_backend_pid()),
           'prepared',(SELECT count(*) FROM pg_prepared_xacts WHERE database=current_database()),
           'migrations',(SELECT count(*) FROM public.schema_migrations),
           'last_migration',(SELECT max(migration_name) FROM public.schema_migrations),
           'running_bindings',(SELECT count(*) FROM public.garmin_personal_bindings WHERE sync_state='running' OR sync_claim IS NOT NULL),
           'stage_collisions',(SELECT count(*) FROM pg_database WHERE datname IN ('sport_athlete_rb_stage','sport_athlete_rb_quarantine')),
           'db_bytes',pg_database_size(current_database()));"""
        emit("A02D2_DATABASE",json.loads(psql(pg,"sport_athlete",body)))
        emit("A02D2_BACKUP_SERVICE",run(["systemctl","show","hetzner-postgres-offsite.service","-p","ActiveState","-p","Result"]).splitlines())
        emit("A02D2_BACKUP_TIMER",run(["systemctl","show","hetzner-postgres-offsite.timer","-p","ActiveState","-p","NextElapseUSecRealtime"]).splitlines())
        # Coolify's local DB: no API token, no direct environment output, no SQL
        # mutation. Schema and column drift cause a HOLD, not guessing.
        cdb=run(D+["inspect","--format","{{.State.Running}}","coolify-db"])
        if cdb!="true":raise RuntimeError("COOLIFY_DB_NOT_RUNNING")
        dbname=run(D+["exec","coolify-db","sh","-ec",'printf "%s" "${POSTGRES_DB:-coolify}"'])
        if not re.fullmatch(r"[A-Za-z0-9_]+",dbname):raise RuntimeError("COOLIFY_DB_NAME")
        tables=json.loads(psql("coolify-db",dbname,"SELECT coalesce(json_agg(table_name ORDER BY table_name),'[]') FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('applications','application_settings','application_deployment_queues','scheduled_tasks','scheduled_task_executions');"))
        emit("A02D2_COOLIFY_TABLES",tables)
        if not {"applications","application_settings","application_deployment_queues","scheduled_tasks"}.issubset(tables):raise RuntimeError("COOLIFY_SCHEMA_REVIEW")
        PHASE="COOLIFY_SETTINGS"
        rows=json.loads(psql("coolify-db",dbname,SETTINGS))
        if len(rows)!=1:raise RuntimeError("COOLIFY_APP_NOT_UNIQUE")
        emit("A02D2_COOLIFY_SETTINGS",rows[0])
        PHASE="COOLIFY_QUEUE_SCHEMA"
        columns=json.loads(psql("coolify-db",dbname,"SELECT coalesce(json_object_agg(table_name||'.'||column_name,data_type),'{}') FROM information_schema.columns WHERE table_schema='public' AND (table_name,column_name) IN (('applications','id'),('application_deployment_queues','application_id'),('scheduled_tasks','id'),('scheduled_tasks','application_id'),('scheduled_task_executions','scheduled_task_id'));"))
        emit("A02D2_COOLIFY_JOIN_TYPES",columns)
        if columns.get("application_deployment_queues.application_id") not in ("character varying","text") or any(columns.get(x)!="bigint" for x in ("applications.id","scheduled_tasks.id","scheduled_tasks.application_id","scheduled_task_executions.scheduled_task_id")):
            raise RuntimeError("COOLIFY_JOIN_SCHEMA_REVIEW")
        PHASE="COOLIFY_QUEUE"
        q=json.loads(psql("coolify-db",dbname,QUEUE))
        emit("A02D2_DEPLOYMENT_STATUS_COUNTS",q)
        emit("A02D2_DEPLOYMENT_NONFINAL_COUNT",sum(n for status,n in q.items() if status not in {"finished","failed","cancelled-by-user","skipped"}))
        PHASE="COOLIFY_TASKS"
        emit("A02D2_SCHEDULED_TASKS",json.loads(psql("coolify-db",dbname,TASKS)))
        PHASE="COOLIFY_EXECUTIONS"
        executions=json.loads(psql("coolify-db",dbname,EXECUTIONS))
        emit("A02D2_SCHEDULED_EXECUTION_STATUS_COUNTS",executions)
        emit("A02D2_SCHEDULED_NONFINAL_COUNT",sum(n for status,n in executions.items() if status not in {"success","failed"}))
        print("A02D2_READONLY_INVENTORY=PASS_CAPTURE_ONLY")
    except Exception as exc:
        print("A02D2_READONLY_PHASE="+PHASE,flush=True)
        print("A02D2_READONLY_INVENTORY=HOLD_"+(str(exc) if isinstance(exc,RuntimeError) else type(exc).__name__))
        sys.exit(1)

if __name__=='__main__':
    main()
