import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomInt,createHash} from 'node:crypto';
import {loadConfig} from '../src/config.mjs';
import {createDatabase} from '../src/persistence/db.mjs';
import {createRepository} from '../src/persistence/repository.mjs';
import {createDataExportRepository} from '../src/persistence/data-export-repository.mjs';
import {bindGarminAccount,readGarminHistoryCheckpoint} from '../src/persistence/garmin-window-sync.mjs';
import {runScheduledGarmin,inspectGarminSchedule,clearGarminScheduleHold} from '../src/persistence/garmin-scheduled-sync.mjs';
import {GarminError} from '../src/domain/garmin-fit-archive.mjs';

const db=createDatabase(loadConfig()), athletes=createRepository(db), privacy=createDataExportRepository(db);
test.after(async()=>db.close());
const shift=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
const startDate=shift(-3),cutoff=shift(-2),profileDate=cutoff;
const config={startDate,profileDate,windowDays:1};
const hash=()=>createHash('sha256').update(randomUUID()).digest('hex');
async function fixture(){
 const athleteId='garmin-schedule-it-'+randomUUID();
 await athletes.ensureAthlete({subject:athleteId,athleteId,email:null,displayName:'Synthetic schedule'});
 const fp=hash(),items=[startDate,cutoff].map(day=>{
   const id=String(randomInt(5000000000,6000000000));
   return {provider:'garmin',activityType:'indoor_rowing',externalActivityId:'fit:'+randomUUID(),
     startedAt:day+'T12:00:00Z',endedAt:day+'T12:30:00Z',durationS:1800,distanceM:7500,
     rawSha256:hash(),summary:{duration_s:1800,distance_m:7500},intervals:[],samples:[],
     rawPayload:{garmin_connect_activity_id:id,ingestion:'garmin_personal_api'}};
 });
 const client={accountFingerprint:async()=>fp,listPage:async()=>items.map(x=>x.rawPayload.garmin_connect_activity_id),
   listWindowPage:async({from,to,start,limit})=>items.map(x=>({id:x.rawPayload.garmin_connect_activity_id,date:x.startedAt.slice(0,10)})).filter(x=>x.date>=from&&x.date<=to).slice(start,start+limit),
   downloadFit:async id=>items.find(x=>x.rawPayload.garmin_connect_activity_id===id)};
 await bindGarminAccount({db,client,athleteId,referenceId:items[0].rawPayload.garmin_connect_activity_id,profileDate});
 return {athleteId,client};
}
const run=(athleteId,client,opts={})=>runScheduledGarmin({db,athleteId,config,enabled:true,createClient:async()=>client,...opts});
const sources=async id=>Number((await db.query('SELECT COUNT(*)::int AS n FROM activity_sources WHERE athlete_id=?',[id]))[0].n);
test('scheduled catch-up advances bounded windows; replay does not duplicate',async()=>{
 const {athleteId,client}=await fixture();
 assert.equal((await inspectGarminSchedule({db,athleteId,config})).from,startDate);
 const a=await run(athleteId,client);assert.equal(a.status,'PASS');assert.equal(a.created,1);
 assert.equal((await readGarminHistoryCheckpoint(db,athleteId)).through,startDate);
 const b=await run(athleteId,client);assert.equal(b.created,1);assert.equal(b.checkpoint_advanced,true);
 const c=await run(athleteId,client);assert.equal(c.phase,'reconcile');assert.equal(c.exact_duplicate,1);assert.equal(c.checkpoint_advanced,false);
 assert.equal(await sources(athleteId),2);
 assert.equal((await readGarminHistoryCheckpoint(db,athleteId)).through,cutoff);
});
test('rate limit persists hold; subsequent run makes no provider call until explicit clear',async()=>{
 const {athleteId,client}=await fixture();
 const bad={...client,downloadFit:async()=>{throw new GarminError('DOWNLOAD_HTTP_429');}};
 assert.deepEqual(await run(athleteId,bad),{status:'FAIL',reason:'DOWNLOAD_HTTP_429',hold:true});
 assert.equal(await sources(athleteId),0);assert.equal(await readGarminHistoryCheckpoint(db,athleteId),null);
 let calls=0;
 const held=await run(athleteId,client,{createClient:async()=>{calls++;return client;}});
 assert.deepEqual(held,{status:'HOLD',reason:'DOWNLOAD_HTTP_429'});assert.equal(calls,0);
 await assert.rejects(clearGarminScheduleHold({db,athleteId,enabled:true,confirmed:athleteId}),{message:'CLEAR_REQUIRES_DISABLED_CONFIRMATION'});
 await assert.rejects(clearGarminScheduleHold({db,athleteId,enabled:false,confirmed:'wrong'}));
 assert.equal((await clearGarminScheduleHold({db,athleteId,enabled:false,confirmed:athleteId})).status,'PASS');
 assert.equal((await run(athleteId,client)).created,1);
});
test('second scheduled process cannot overlap; session lock releases after success',async()=>{
 const {athleteId,client}=await fixture();
 let entered,release;const ready=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
 const first=run(athleteId,client,{createClient:async()=>{entered();await gate;return client;}});
 await ready;
 try {
  let calls=0;
  const second=await run(athleteId,client,{createClient:async()=>{calls++;return client;}});
  assert.deepEqual(second,{status:'SKIP',reason:'ALREADY_RUNNING'});assert.equal(calls,0);
 }finally{release();await first;}
 assert.equal((await run(athleteId,client)).status,'PASS');
});
test('account mismatch fails before enumeration and persists hold; privacy deletes it',async()=>{
 const {athleteId,client}=await fixture();
 let listed=0;
 const wrong={...client,accountFingerprint:async()=>hash(),listWindowPage:async()=>{listed++;return [];}};
 assert.deepEqual(await run(athleteId,wrong),{status:'FAIL',reason:'ACCOUNT_MISMATCH',hold:true});
 assert.equal(listed,0);assert.equal(await sources(athleteId),0);
 const data=await privacy.getAthleteDataExportSource(athleteId);
 assert.equal(data.journal.garmin_schedule_state.length,1);
 assert.equal((await privacy.deleteAthleteData(athleteId,'operator:test')).deleted,true);
 const rows=await db.query('SELECT 1 FROM activity_import_cursors WHERE athlete_id=?',[athleteId]);assert.equal(rows.length,0);
});
