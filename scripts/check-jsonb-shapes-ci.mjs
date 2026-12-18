// CI-only readback: validate actual PostgreSQL JSONB storage, not JS-decoded shapes.
// Run after the full integration suite against its disposable loopback database.
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.mjs';
import { createDatabase } from '../src/persistence/db.mjs';

import { jsonbShapes as expected } from '../src/persistence/jsonb-shape-contract.mjs';
const url=new URL(process.env.DATABASE_URL||'postgres://invalid.invalid');
if(process.env.NODE_ENV!=='development'||process.env.AUTH_MODE!=='dev'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.pathname!=='/sport_athlete')throw Error('ISOLATED_CI_DATABASE_REQUIRED');
const db=createDatabase(loadConfig());
try {
  const report=await db.transaction(async tx=>{
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    await tx.query("SET LOCAL statement_timeout='15s'");
    const actual=await tx.query("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='public' AND udt_name='jsonb' ORDER BY table_name,column_name");
    const keys=Object.entries(expected).flatMap(([t,cs])=>Object.keys(cs).map(c=>t+'.'+c)).sort();
    assert.deepEqual(actual.map(x=>x.table_name+'.'+x.column_name).sort(),keys,'JSONB_SCHEMA_DRIFT');
    let inspected=0;
    const unexercised=[], violations=[], populated=new Set();
    for(const [table,cols] of Object.entries(expected)){
      for(const [col,want] of Object.entries(cols)){
        const key=table+'.'+col;
        const allowed=want.split('|');
        const rows=await tx.query("SELECT COALESCE(jsonb_typeof("+col+"),'sql_null') AS kind,count(*)::int AS n FROM public."+table+" GROUP BY 1 ORDER BY 1");
        if(!rows.length)unexercised.push(key);
        for(const row of rows){
          inspected+=row.n;
          if(row.kind!=='sql_null'&&row.kind!=='null')populated.add(key);
          if(!allowed.includes(row.kind==='sql_null'?'null':row.kind))violations.push({field:key,kind:row.kind,n:row.n});
        }
      }
    }
    const required=['activities.canonical_summary_json','activity_sources.summary_json','activity_sources.intervals_json','activity_sources.samples_json','activity_sources.raw_payload_json','audit_log.details_json','activity_journal_entries.deviations_json','athlete_profiles.payload_json','planned_sessions.payload_json','daily_checkins.payload_json','completed_sessions.payload_json','training_plan_imports.bundle_json','performance_tests.result_json','specialist_artifacts.payload_json','adaptation_decisions.decision_json'];
    const missing=required.filter(key=>!populated.has(key));
    return {columns:keys.length,inspected,unexercised,violations,missing_required_fixture_fields:missing};
  });
  console.log(JSON.stringify(report,null,2));
  assert.equal(report.violations.length,0,'JSONB_SHAPE_VIOLATION');
  assert.equal(report.missing_required_fixture_fields.length,0,'REQUIRED_FIXTURE_COVERAGE_MISSING');
  console.log('JSONB_CI_SHAPES=PASS');
} finally {await db.close();}
