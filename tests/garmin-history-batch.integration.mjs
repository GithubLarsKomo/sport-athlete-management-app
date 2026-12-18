import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {loadConfig} from '../src/config.mjs';
import {createDatabase} from '../src/persistence/db.mjs';
import {createRepository} from '../src/persistence/repository.mjs';
import {bindGarminAccount,syncGarminWindow} from '../src/persistence/garmin-window-sync.mjs';
import {runManualGarmin} from '../src/persistence/garmin-manual-control.mjs';
import {runHistoryBatch} from '../src/persistence/garmin-history-batch.mjs';
import {GarminError} from '../src/domain/garmin-fit-archive.mjs';
import {normalizeGarminTcx} from '../src/domain/garmin-tcx.mjs';

const db=createDatabase(loadConfig()),other=createDatabase(loadConfig()),athletes=createRepository(db);
test.after(async()=>{await db.close();await other.close();});
const first='2021-05-27',through='2021-06-10',profileDate=first,utcToday='2021-06-12';
async function setup(){
  const athleteId='garmin-batch-'+randomUUID(),fp=createHash('sha256').update(athleteId).digest('hex');
  await athletes.ensureAthlete({subject:athleteId,athleteId,email:null,displayName:'Synthetic History'});
  const client={accountFingerprint:async()=>fp,listPage:async()=>['12345'],listWindowPage:async()=>[]};
  const bound=await runManualGarmin({db,athleteId,operation:conn=>bindGarminAccount({db:conn,client,athleteId,profileDate,referenceId:'12345'})});
  assert.equal(bound.status,'PASS');
  const seed=await runManualGarmin({db,athleteId,operation:conn=>syncGarminWindow({db:conn,client,athleteId,profileDate,from:first,to:first,apply:true})});
  assert.equal(seed.committed,true);
  return {athleteId,client};
}
async function checkpoint(id){
  const [row]=await other.query("SELECT cursor_value FROM activity_import_cursors WHERE athlete_id=? AND provider='garmin' AND cursor_key='history_window_v1'",[id]);
  return JSON.parse(row.cursor_value);
}
async function binding(id){
  const [row]=await other.query("SELECT sync_state,sync_hold_reason FROM garmin_personal_bindings WHERE athlete_id=?",[id]);return row;
}
test('real PostgreSQL manual locks and cursor: bounded run then resume',async()=>{
  const {athleteId,client}=await setup();
  const scope={db,athleteId,first,through,profileDate,utcToday,clientFactory:async()=>client,maxWindows:1};
  const partial=await runHistoryBatch(scope);
  assert.deepEqual(partial,{status:'PASS',complete:false,windows:1,listed:0,review:0,through:'2021-06-03'});
  assert.equal((await checkpoint(athleteId)).through,'2021-06-03');
  const done=await runHistoryBatch(scope);
  assert.equal(done.complete,true);
  assert.equal((await checkpoint(athleteId)).through,through);
  assert.equal((await binding(athleteId)).sync_state,'disabled');
});
test('real PostgreSQL: failed second window leaves first committed and durable HOLD',async()=>{
  const {athleteId,client}=await setup();
  const failing={...client,listWindowPage:async({from})=>{if(from==='2021-06-04')throw new GarminError('LIST_HTTP_429');return [];}};
  const scope={db,athleteId,first,through,profileDate,utcToday,clientFactory:async()=>failing,maxWindows:2};
  const result=await runHistoryBatch(scope);
  assert.equal(result.status,'HOLD');
  assert.equal(result.reason,'LIST_HTTP_429');
  assert.equal(result.windows,1);
  assert.equal((await checkpoint(athleteId)).through,'2021-06-03');
  assert.deepEqual(await binding(athleteId),{sync_state:'hold',sync_hold_reason:'LIST_HTTP_429'});
  const blocked=await runHistoryBatch({...scope,clientFactory:async()=>assert.fail('provider called on HOLD')});
  assert.equal(blocked.status,'HOLD');
  assert.equal(blocked.reason,'SYNC_MANUAL_BLOCKED');
});

test('real PostgreSQL: distinct overlapping Garmin sources retained for review, cursor advances',async()=>{
  const {athleteId,client}=await setup();
  const day='2021-05-28';
  const entries=[0,1].map(()=>{
    const id=String(BigInt('0x'+randomUUID().replaceAll('-','').slice(0,15))+1n);
    return {provider:'garmin',activityType:'indoor_rowing',externalActivityId:'fit:'+randomUUID(),
      startedAt:day+'T12:00:00.000Z',endedAt:day+'T12:30:00.000Z',durationS:1800,distanceM:7500,
      rawSha256:createHash('sha256').update(randomUUID()).digest('hex'),
      summary:{duration_s:1800,distance_m:7500},intervals:[],samples:[],
      rawPayload:{garmin_connect_activity_id:id,ingestion:'garmin_personal_api'}};
  });
  const provider={...client,
    listWindowPage:async({from,to,start,limit})=>entries.map(x=>({id:x.rawPayload.garmin_connect_activity_id,date:day}))
      .filter(x=>x.date>=from&&x.date<=to).slice(start,start+limit),
    downloadFit:async id=>entries.find(x=>x.rawPayload.garmin_connect_activity_id===id)
  };
  const progress=[];
  const result=await runHistoryBatch({db,athleteId,first,through,profileDate,utcToday,
    clientFactory:async()=>provider,maxWindows:2,onProgress:r=>progress.push(r)});
  assert.equal(result.status,'PASS');
  assert.equal(result.complete,true);
  assert.equal(result.review,1);
  assert.equal(progress[0].created,1);
  assert.equal(progress[0].review,1);
  assert.equal(progress[0].auto_merged,0);
  assert.equal((await checkpoint(athleteId)).through,through);
  assert.equal((await binding(athleteId)).sync_state,'disabled');
  const rows=await other.query(`SELECT a.match_state,a.match_candidate_activity_id,s.activity_id,s.garmin_connect_activity_id
    FROM activity_sources s JOIN activities a ON a.id=s.activity_id WHERE s.athlete_id=?`,[athleteId]);
  assert.equal(rows.length,2);
  assert.equal(new Set(rows.map(r=>r.activity_id)).size,2);
  assert.deepEqual(new Set(rows.map(r=>String(r.garmin_connect_activity_id))),new Set(entries.map(r=>r.rawPayload.garmin_connect_activity_id)));
  const review=rows.find(r=>r.match_state==='review');
  assert.ok(review);
  assert.equal(review.match_candidate_activity_id,rows.find(r=>r.match_state==='standalone').activity_id);
});

test('real PostgreSQL: mixed FIT/TCX history commits both source formats and replays idempotently',async()=>{
  const {athleteId,client}=await setup();
  const day='2021-05-28',hash=()=>createHash('sha256').update(randomUUID()).digest('hex');
  const id=()=>String(BigInt('0x'+randomUUID().replaceAll('-','').slice(0,15))+1n);
  const tcxId=id(),fitId=id();
  const xml=Buffer.from('<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities><Activity Sport="Running"><Id>'+day+'T08:00:00Z</Id><Lap StartTime="'+day+'T08:00:00Z"><TotalTimeSeconds>1800</TotalTimeSeconds><DistanceMeters>5000</DistanceMeters></Lap></Activity></Activities></TrainingCenterDatabase>');
  const tcx=normalizeGarminTcx(xml,'garmin-'+tcxId+'.tcx');
  tcx.rawPayload={...tcx.rawPayload,garmin_connect_activity_id:tcxId,ingestion:'garmin_personal_api'};
  const fit={provider:'garmin',activityType:'indoor_rowing',externalActivityId:'fit:'+randomUUID(),
    startedAt:day+'T12:00:00Z',endedAt:day+'T12:30:00Z',durationS:1800,distanceM:7500,
    rawSha256:hash(),summary:{duration_s:1800,distance_m:7500,source_format:'fit'},intervals:[],samples:[],
    rawPayload:{format:'fit',garmin_connect_activity_id:fitId,ingestion:'garmin_personal_api'}};
  const items=[fit,tcx];
  const provider={...client,listWindowPage:async({from,to,start,limit})=>items.map(x=>({id:x.rawPayload.garmin_connect_activity_id,date:day}))
    .filter(x=>x.date>=from&&x.date<=to).slice(start,start+limit),
    downloadFit:async id=>items.find(x=>x.rawPayload.garmin_connect_activity_id===id)};
  const result=await runHistoryBatch({db,athleteId,first,through,profileDate,utcToday,clientFactory:async()=>provider,maxWindows:2});
  assert.equal(result.status,'PASS');assert.equal(result.complete,true);assert.equal(result.listed,2);
  assert.equal(result.review,0);assert.equal((await checkpoint(athleteId)).through,through);
  const rows=await other.query('SELECT garmin_connect_activity_id,raw_sha256,summary_json FROM activity_sources WHERE athlete_id=?',[athleteId]);
  assert.equal(rows.length,2);
  for(const item of items){
    const row=rows.find(r=>String(r.garmin_connect_activity_id)===item.rawPayload.garmin_connect_activity_id);
    assert.ok(row);assert.equal(row.raw_sha256.trim(),item.rawSha256);
    const summary=typeof row.summary_json==='string'?JSON.parse(row.summary_json):row.summary_json;
    assert.equal(summary.source_format,item.rawPayload.format);
  }
  const repeated=await runManualGarmin({db,athleteId,operation:conn=>syncGarminWindow({db:conn,client:provider,athleteId,profileDate,from:day,to:day,apply:true})});
  assert.equal(repeated.exact_duplicate,2);
  assert.equal((await checkpoint(athleteId)).through,through);
});
