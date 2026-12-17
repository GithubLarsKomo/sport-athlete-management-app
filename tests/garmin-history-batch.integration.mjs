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
  assert.deepEqual(partial,{status:'PASS',complete:false,windows:1,listed:0,through:'2021-06-03'});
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
