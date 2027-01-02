// Disposable CI only; never use with production data or credentials.
// Test the actual 012 -> 013 migrator on the integration suite's synthetic DB.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { loadConfig } from '../src/config.mjs';
import { createDatabase } from '../src/persistence/db.mjs';
import { loadMigrations, ledgerDDL, migrationLock } from '../src/persistence/migration-source.mjs';
import { jsonbShapes, decodeLegacySql, jsonbNormalizationMigration, jsonbNormalizationStatements } from '../src/persistence/jsonb-shape-contract.mjs';

const url=new URL(process.env.DATABASE_URL||'postgres://invalid.invalid');
if(process.env.CI!=='true'||process.env.NODE_ENV!=='development'||process.env.AUTH_MODE!=='dev'||
   url.hostname!=='127.0.0.1'||url.pathname!=='/sport_athlete'||url.username!=='sport_athlete')throw Error('DISPOSABLE_CI_ONLY');
const mode=process.argv[2];
if(!['baseline','exercise'].includes(mode))throw Error('INVALID_CI_MODE');
const db=createDatabase(loadConfig());
const files=await loadMigrations();
const legacy=files.slice(0,12), migration=files[12];
assert.equal(files.length,16);
assert.equal(files[15].name,'016_autonomic_recovery_sessions.sql');
assert.equal(files[14].name,'015_journal_period_reviews.sql');
assert.equal(files[13].name,'014_garmin_wellness.sql');
assert.equal(legacy.at(-1).name,'012_garmin_sync_control.sql');
assert.equal(migration.name,jsonbNormalizationMigration);
assert.deepEqual(migration.statements,jsonbNormalizationStatements());
const domains=['athletes','athlete_profiles','goals','competitions','seasons','mesocycles','microcycles','planned_sessions','daily_checkins','completed_sessions','adaptation_decisions','training_plan_revisions','audit_log','specialist_artifacts','specialist_reasoning_runs','activities','activity_sources','activity_journal_entries','activity_import_cursors','app_principals','coach_athlete_assignments','training_plan_imports','coach_session_notes','performance_test_protocols','performance_tests','garmin_personal_bindings'];

async function verifyTarget(q){
  const [r]=await q.query("SELECT current_database() AS db,current_user AS role,current_setting('server_version_num')::int AS version,pg_is_in_recovery() AS replica");
  assert.equal(r.db,'sport_athlete');assert.equal(r.role,'sport_athlete');assert.equal(r.replica,false);
  assert.ok(r.version>=180000&&r.version<190000);
}
async function verifyLedger(q,expected){
  const actual=await q.query('SELECT migration_name,sha256 FROM public.schema_migrations ORDER BY migration_name');
  assert.deepEqual(actual.map(x=>[x.migration_name,x.sha256.trim()]),expected.map(x=>[x.name,x.digest]));
}
async function apply(q,m){
  await q.query(migrationLock);
  for(const statement of m.statements)await q.query(statement);
  await q.query('INSERT INTO public.schema_migrations(migration_name,sha256) VALUES (?,?)',[m.name,m.digest]);
}
async function snapshot(q,normalized){
  // PG canonical JSON text, not JS numeric conversion; separate SQL/JSON nulls.
  const result={tables:{},nulls:{}};
  for(const table of domains){
    const names=Object.keys(jsonbShapes[table]||{});
    let expr='to_jsonb(t)';
    if(normalized&&names.length)expr+=" || jsonb_build_object("+names.map(c=>"'"+c+"',"+decodeLegacySql("t."+c)).join(',')+")";
    const rows=await q.query('SELECT canonical FROM (SELECT ('+expr+')::text AS canonical FROM public.'+table+' t) s ORDER BY canonical COLLATE "C"');
    const digest=createHash('sha256');
    for(const row of rows)digest.update(row.canonical+'\n');
    result.tables[table]={rows:rows.length,digest:digest.digest('hex')};
    for(const col of names){
      const value=normalized?decodeLegacySql(col):col;
      const [r]=await q.query("SELECT count(*) FILTER(WHERE "+col+" IS NULL)::int AS sql_null,count(*) FILTER(WHERE jsonb_typeof("+value+")='null')::int AS json_null FROM public."+table);
      result.nulls[table+'.'+col]=r;
    }
  }
  return result;
}
async function counts(q){
  let fields=0,strings=0,native=0;
  for(const [table,cols] of Object.entries(jsonbShapes)){
    for(const [col,kind] of Object.entries(cols)){
      const [r]=await q.query("SELECT count(*) FILTER(WHERE "+col+" IS NOT NULL)::int AS present,count(*) FILTER(WHERE jsonb_typeof("+col+")='string')::int AS strings,count(*) FILTER(WHERE jsonb_typeof("+col+") IN ("+kind.split('|').map(v=>"'"+v+"'").join(',')+"))::int AS native FROM public."+table);
      assert.ok(r.present>0,table+'.'+col+':FIXTURE_EMPTY');
      fields++;strings+=r.strings;native+=r.native;
    }
  }
  return {fields,strings,native};
}
async function rawSnapshot(){
  return db.transaction(async q=>{await q.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');return snapshot(q,false);});
}
function realMigrator(expected){
  const r=spawnSync(process.execPath,['scripts/migrate.mjs'],{encoding:'utf8',timeout:120000});
  if(r.status!==0)throw Error('REAL_MIGRATOR_FAILED: '+String(r.stderr||'').slice(0,1500));
  assert.ok(r.stdout.includes(expected),'MIGRATOR_LEDGER_RESULT');
  console.log(r.stdout.trim());
}

try {
  await verifyTarget(db);
  if(mode==='baseline'){
    await db.transaction(async q=>{
      const [r]=await q.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'");
      assert.equal(r.n,0,'BASELINE_REQUIRES_EMPTY_DB');
      await q.query(ledgerDDL);
      for(const m of legacy)await apply(q,m);
      await verifyLedger(q,legacy);
    });
    console.log('JSONB_UPGRADE_CI_BASELINE_012=PASS');
  } else {
    await verifyLedger(db,legacy);
    const prepared=await db.transaction(async q=>{
      await q.query("INSERT INTO public.audit_log(athlete_id,actor_subject,event_type,entity_type,details_json) VALUES (NULL,'synthetic-jsonb-upgrade','synthetic.native','fixture','{\"nested\":[1,null,2],\"text\":\"unicode α\"}'::jsonb),(NULL,'synthetic-jsonb-upgrade','synthetic.legacy','fixture','{\"large\":9007199254740993,\"nested\":{\"null\":null}}'::jsonb)");
      // Dedicated synthetic fixtures for SQL NULL, JSON null and arrays.
      const [athlete]=await q.query("SELECT id FROM public.athletes ORDER BY id LIMIT 1");
      assert.ok(athlete,'NULL_FIXTURE_ATHLETE_MISSING');
      for(const value of [null,'null','[]']){
        await q.query("INSERT INTO public.specialist_reasoning_runs(id,athlete_id,trigger_type,selected_types_json,status,result_json,created_by_subject) VALUES (?,?,'synthetic-jsonb-upgrade','[]'::jsonb,'completed',?::text::jsonb,'synthetic-jsonb-upgrade')",[randomUUID(),athlete.id,value]);
      }
      const native=await counts(q);
      assert.equal(native.fields,33);assert.equal(native.strings,0);
      const before=await snapshot(q,true);
      assert.ok(before.nulls['specialist_reasoning_runs.result_json'].sql_null>0);
      assert.ok(before.nulls['specialist_reasoning_runs.result_json'].json_null>0);
      for(const [table,cols] of Object.entries(jsonbShapes)){
        const names=Object.keys(cols);
        const guard=table==='audit_log'?" WHERE actor_subject<>'synthetic-jsonb-upgrade' OR event_type<>'synthetic.native'":"";
        await q.query('UPDATE public.'+table+' SET '+names.map(c=>c+'=CASE WHEN '+c+' IS NULL THEN NULL ELSE to_jsonb('+c+'::text) END').join(',')+guard);
      }
      const shapes=await counts(q);
      assert.ok(shapes.strings>0);assert.ok(shapes.native>0);
      assert.deepEqual(await snapshot(q,true),before,'LEGACY_SYNTHESIS_SEMANTIC_MISMATCH');
      return {before,shapes};
    });
    console.log('JSONB_LEGACY_FIXTURE=PASS fields='+prepared.shapes.fields+' strings='+prepared.shapes.strings+' native='+prepared.shapes.native);
    const rawBefore=await rawSnapshot();
    // Reject malformed JSON, wrong shape and extra encoding, including rollback
    // of preceding UPDATEs and constraints in the same migration transaction.
    for(const [name,value] of [['malformed','{not-json'],['wrong_shape','[]'],['nested_serialization',JSON.stringify(JSON.stringify({ok:true}))]]){
      await assert.rejects(db.transaction(async q=>{
        await q.query("UPDATE public.audit_log SET details_json=to_jsonb(?::text) WHERE actor_subject='synthetic-jsonb-upgrade' AND event_type='synthetic.legacy'",[value]);
        await apply(q,migration);
      }),e=>e?.code==='23514');
      await verifyLedger(db,legacy);
      assert.deepEqual(await rawSnapshot(),rawBefore,'NEGATIVE_ATOMIC_ROLLBACK_MISMATCH');
      console.log('JSONB_UPGRADE_NEGATIVE_'+name.toUpperCase()+'=PASS');
    }
    realMigrator('4 newly applied, 16 known');
    await verifyLedger(db,files);
    const after=await db.transaction(async q=>{
      await q.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const shapes=await counts(q);
      assert.equal(shapes.strings,0);
      const checks=await q.query("SELECT c.convalidated,t.relname AS tbl,c.conname FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND c.contype='c' AND c.conname LIKE 'ck_jsonb_%'");
      const expected=Object.entries(jsonbShapes).flatMap(([t,cs])=>Object.keys(cs).map(c=>t+'.ck_jsonb_'+c)).sort();
      assert.deepEqual(checks.map(x=>x.tbl+'.'+x.conname).sort(),expected);
      assert.ok(checks.every(x=>x.convalidated));
      return snapshot(q,false);
    });
    assert.deepEqual(after,prepared.before,'FULL_DOMAIN_SEMANTIC_DIGEST_MISMATCH');
    console.log('JSONB_UPGRADE_SEMANTIC_EQUIVALENCE=PASS tables='+domains.length+' fields=33');
    await assert.rejects(db.transaction(async q=>{
      await q.query("UPDATE public.audit_log SET details_json=to_jsonb(?::text) WHERE actor_subject='synthetic-jsonb-upgrade' AND event_type='synthetic.legacy'",[JSON.stringify({ok:true})]);
    }),e=>e?.code==='23514');
    console.log('JSONB_OLD_WRITER_REJECTED=PASS');
    realMigrator('0 newly applied, 16 known');
    await verifyLedger(db,files);
    assert.deepEqual(await rawSnapshot(),after,'REPLAY_MUTATION');
    console.log('JSONB_UPGRADE_IDEMPOTENT_LEDGER=PASS');
    console.log('JSONB_UPGRADE_CI_013=PASS');
  }
} finally {await db.close();}
