import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomInt,createHash} from 'node:crypto';
import {loadConfig} from '../src/config.mjs';
import {createDatabase} from '../src/persistence/db.mjs';
import {createRepository} from '../src/persistence/repository.mjs';
import {createDataExportRepository} from '../src/persistence/data-export-repository.mjs';
import {bindGarminAccount,syncGarminWindow} from '../src/persistence/garmin-window-sync.mjs';
import {importGarminPilot} from '../src/persistence/garmin-import.mjs';
import {GarminError} from '../src/domain/garmin-fit-archive.mjs';

const db=createDatabase(loadConfig()), athletes=createRepository(db), privacy=createDataExportRepository(db);
test.after(async()=>db.close());
const hash=()=>createHash('sha256').update(randomUUID()).digest('hex');
const cloud=()=>String(randomInt(3000000000,4000000000));
const date='2026-09-10';
const next='2026-09-11';
const after='2026-09-12';
async function athlete(){
  const id='garmin-window-it-'+randomUUID();
  await athletes.ensureAthlete({subject:id,athleteId:id,email:null,displayName:'Synthetic Garmin Window Athlete'});
  return id;
}
function source(day=date,id=cloud(),hour='12'){
  const startedAt=day+'T'+hour+':00:00.000Z';
  return {provider:'garmin',activityType:'indoor_rowing',externalActivityId:'fit:'+randomUUID(),
    startedAt,endedAt:day+'T'+hour+':30:00.000Z',durationS:1800,distanceM:7500,
    rawSha256:hash(),summary:{duration_s:1800,distance_m:7500},intervals:[],samples:[],
    rawPayload:{garmin_connect_activity_id:id,ingestion:'garmin_personal_api'}};
}
function fake(items=[],fp=hash()){
  const referenceId=items[0]?.rawPayload.garmin_connect_activity_id||cloud();
  const calls={list:0,download:0,identity:0};
  return {referenceId,calls,fp,
    accountFingerprint:async()=>{calls.identity++;return fp;},
    listPage:async()=>[referenceId],
    listWindowPage:async({from,to,start,limit})=>{
      calls.list++;
      return items.map(x=>({id:x.rawPayload.garmin_connect_activity_id,date:x.startedAt.slice(0,10)}))
        .filter(x=>x.date>=from&&x.date<=to).slice(start,start+limit);
    },
    downloadFit:async id=>{calls.download++;const x=items.find(a=>a.rawPayload.garmin_connect_activity_id===id);
      if(!x)throw new GarminError('MISSING');return x;}
  };
}
const binding=(id,client)=>({db,client,athleteId:id,referenceId:client.referenceId,profileDate:date});
const run=(id,client,from=date,to=date,apply=true)=>syncGarminWindow({db,client,athleteId:id,profileDate:date,from,to,apply});
async function counts(id){
  const r={};
  for(const name of ['activities','activity_sources','activity_import_cursors','garmin_personal_bindings','audit_log','completed_sessions']){
    r[name]=Number((await db.query('SELECT COUNT(*)::int AS n FROM '+name+' WHERE athlete_id=?',[id]))[0].n);
  }
  return r;
}
async function checkpoint(id){
  const rows=await db.query("SELECT cursor_value FROM activity_import_cursors WHERE athlete_id=? AND provider='garmin' AND cursor_key='history_window_v1'",[id]);
  return rows.length?JSON.parse(rows[0].cursor_value):null;
}
test('binding is unique, idempotent and immutable; mismatched account cannot enumerate or write',async()=>{
  const id=await athlete(),other=await athlete(),c=fake([source()]);
  assert.equal((await bindGarminAccount(binding(id,c))).disposition,'bound');
  const before=await counts(id);
  assert.equal((await bindGarminAccount(binding(id,c))).disposition,'already_bound');
  await assert.rejects(bindGarminAccount(binding(other,c)),{message:'PROFILE_ALREADY_BOUND'});
  const wrong=fake([source()]);
  await assert.rejects(bindGarminAccount(binding(id,wrong)),{message:'ACCOUNT_MISMATCH'});
  await assert.rejects(run(id,wrong),{message:'ACCOUNT_MISMATCH'});
  assert.equal(wrong.calls.list,0);
  assert.deepEqual(await counts(id),before);
  await assert.rejects(run(other,c),{message:'ACCOUNT_NOT_BOUND'});
});
test('existing cloud import must serve as reference before enrollment; legacy CLI then refuses bypass',async()=>{
  const id=await athlete(),a=source(),c=fake([a]);
  const opts={db,client:c,athleteId:id,referenceId:c.referenceId,apply:true};
  await importGarminPilot(opts);
  await assert.rejects(bindGarminAccount(binding(id,fake([source()]))),{message:'EXISTING_ACCOUNT_ANCHOR_REQUIRED'});
  assert.equal((await bindGarminAccount(binding(id,c))).disposition,'bound');
  await assert.rejects(importGarminPilot(opts),{message:'USE_BOUND_WINDOW_IMPORT'});
  assert.equal((await run(id,c)).exact_duplicate,1);
});
test('preview rolls back entire window; replay is idempotent; contiguous extension and empty days',async()=>{
  const id=await athlete(),c=fake([source(date),source(date,cloud(),'15'),source(next)]);
  await bindGarminAccount(binding(id,c));
  const before=await counts(id);
  const preview=await run(id,c,date,date,false);
  assert.equal(preview.created,2);assert.equal(preview.committed,false);assert.equal(preview.checkpoint_advanced,false);
  assert.deepEqual(await counts(id),before);assert.equal(await checkpoint(id),null);
  const first=await run(id,c);assert.equal(first.created,2);assert.equal(first.checkpoint_advanced,true);
  assert.deepEqual(await checkpoint(id),{version:1,first:date,through:date});
  const repeated=await run(id,c);assert.equal(repeated.exact_duplicate,2);assert.equal(repeated.checkpoint_advanced,false);
  await assert.rejects(run(id,c,after,after),{message:'WINDOW_NOT_CONTIGUOUS'});
  const extend=await run(id,c,next,after);assert.equal(extend.created,1);
  assert.deepEqual(await checkpoint(id),{version:1,first:date,through:after});
  await assert.rejects(run(id,c,'2026-09-09',date),{message:'WINDOW_NOT_CONTIGUOUS'});
  assert.equal((await counts(id)).activities,3);assert.equal((await counts(id)).completed_sessions,0);
});
test('interrupted second download and changed listing leave no writes/checkpoint; restart succeeds',async()=>{
  const id=await athlete(),c=fake([source(date),source(date,cloud(),'15')]);
  await bindGarminAccount(binding(id,c));const before=await counts(id);
  let downloads=0;
  const interrupted={...c,downloadFit:async id=>{if(++downloads===2)throw new GarminError('DOWNLOAD_TRANSPORT');return c.downloadFit(id);}};
  await assert.rejects(run(id,interrupted),{message:'DOWNLOAD_TRANSPORT'});
  assert.deepEqual(await counts(id),before);assert.equal(await checkpoint(id),null);
  let reads=0;
  const changed={...c,listWindowPage:async args=>++reads===1?c.listWindowPage(args):[]};
  await assert.rejects(run(id,changed),{message:'WINDOW_CHANGED'});
  assert.deepEqual(await counts(id),before);
  assert.equal((await run(id,c)).created,2);
});
test('second activity identity conflict rolls back first insert and checkpoint; prior source preserved',async()=>{
  const id=await athlete(),a=source(date,cloud(),'18'),c=fake([a]);
  await bindGarminAccount(binding(id,c));await run(id,c);
  const pair=randomInt(4000000000,4999999999);
  const b=source(next,String(pair)),bad={...source(next,String(pair+1),'15'),externalActivityId:a.externalActivityId};
  const failed=fake([b,bad],c.fp),before=await counts(id);
  await assert.rejects(run(id,failed,next,next),{message:'SOURCE_REVISION_CONFLICT'});
  assert.deepEqual(await counts(id),before);assert.equal((await checkpoint(id)).through,date);
  assert.equal((await run(id,fake([b],c.fp),next,next)).created,1);
});
test('bound profile and checkpoint are exported and removed by privacy deletion',async()=>{
  const id=await athlete(),c=fake([source()]);
  await bindGarminAccount(binding(id,c));await run(id,c);
  const data=await privacy.getAthleteDataExportSource(id);
  assert.equal(data.journal.garmin_personal_bindings.length,1);
  assert.equal(data.journal.garmin_history_windows[0].checkpoint.through,date);
  assert.equal((await privacy.deleteAthleteData(id,'operator:test')).deleted,true);
  const remaining=await counts(id);
  for(const table of ['garmin_personal_bindings','activity_import_cursors','activity_sources','activities'])assert.equal(remaining[table],0);
});
