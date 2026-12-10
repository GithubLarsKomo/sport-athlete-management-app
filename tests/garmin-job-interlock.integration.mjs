import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {loadConfig} from '../src/config.mjs';
import {createDatabase} from '../src/persistence/db.mjs';
import {createRepository} from '../src/persistence/repository.mjs';
import {bindGarminAccount,syncGarminWindow} from '../src/persistence/garmin-window-sync.mjs';
import {runManualGarmin} from '../src/persistence/garmin-manual-control.mjs';
import {runRecentSync} from '../src/persistence/garmin-recent-sync.mjs';
import {controlGarminSync} from '../src/persistence/garmin-sync-admin.mjs';
import {GarminError} from '../src/domain/garmin-fit-archive.mjs';
const db=createDatabase(loadConfig()),other=createDatabase(loadConfig()),athletes=createRepository(db);
test.after(async()=>{await db.close();await other.close();});
const date='2026-09-10',checkpoint=date+':'+date;
async function setup(){
  const athleteId='garmin-job-'+randomUUID(),fp=createHash('sha256').update(athleteId).digest('hex');
  await athletes.ensureAthlete({subject:athleteId,athleteId,email:null,displayName:'Synthetic Job'});
  const client={accountFingerprint:async()=>fp,listPage:async()=>['12345'],listWindowPage:async()=>[]};
  const bound=await runManualGarmin({db,athleteId,operation:conn=>bindGarminAccount({db:conn,client,athleteId,profileDate:date,referenceId:'12345'})});
  assert.equal(bound.status,'PASS');
  const run=apply=>runManualGarmin({db,athleteId,operation:conn=>syncGarminWindow({db:conn,client,athleteId,profileDate:date,from:date,to:date,apply})});
  assert.equal((await run(false)).committed,false);
  assert.equal((await db.query("SELECT 1 FROM activity_import_cursors WHERE athlete_id=? AND provider='garmin'",[athleteId])).length,0);
  assert.equal((await run(true)).committed,true);
  return {athleteId,client};
}
const control=(athleteId,action,expectedState,extra={})=>controlGarminSync({db:other,athleteId,action,expectedState,checkpoint,confirmed:true,...extra});
const state=async id=>(await db.query('SELECT sync_state,sync_claim FROM garmin_personal_bindings WHERE athlete_id=?',[id]))[0];
test('manual lock excludes scheduler and control across separate database pools; bound legacy path blocked',async()=>{
  const {athleteId}=await setup();
  await assert.rejects(runManualGarmin({db,athleteId,legacy:true,operation:()=>assert.fail('provider')}),{message:'USE_BOUND_WINDOW_IMPORT'});
  let entered,release;const started=new Promise(r=>entered=r),pause=new Promise(r=>release=r);
  const manual=runManualGarmin({db,athleteId,operation:async()=>{entered();await pause;return {status:'PASS'};}});
  await started;
  try{
    assert.equal((await runRecentSync({db:other,athleteId,enabled:true,clientFactory:()=>assert.fail('provider')})).reason,'SYNC_RUNNING');
    await assert.rejects(control(athleteId,'arm','disabled'),{message:'SYNC_RUNNING'});
  }finally{release();await manual;}
  assert.equal((await control(athleteId,'arm','disabled')).state,'ready');
  await assert.rejects(runManualGarmin({db,athleteId,operation:()=>assert.fail('provider')}),{message:'SYNC_MANUAL_BLOCKED'});
  assert.equal((await control(athleteId,'disarm','ready')).state,'disabled');
});
test('scheduled failure holds manual and automatic paths; recovery requires exact state/checkpoint and explicit reconciliation',async()=>{
  const {athleteId}=await setup();
  await control(athleteId,'arm','disabled');
  let entered,release;const started=new Promise(r=>entered=r),pause=new Promise(r=>release=r);
  const job=runRecentSync({db,athleteId,enabled:true,utcToday:'2026-09-12',clientFactory:async()=>{entered();await pause;throw new GarminError('TOKEN_HTTP_429');}});
  await started;
  try{
    await assert.rejects(runManualGarmin({db:other,athleteId,operation:()=>assert.fail('provider')}),{message:'SYNC_MANUAL_BLOCKED'});
    await assert.rejects(control(athleteId,'recover','running',{reconciled:true,workersStopped:true}),{message:'SYNC_RUNNING'});
  }finally{release();}
  assert.deepEqual(await job,{status:'HOLD',reason:'TOKEN_HTTP_429'});
  await assert.rejects(runManualGarmin({db,athleteId,operation:()=>assert.fail('provider')}),{message:'SYNC_MANUAL_BLOCKED'});
  await assert.rejects(control(athleteId,'arm','hold'),{message:'ARM_PRECONDITION'});
  await assert.rejects(control(athleteId,'recover','hold'),{message:'RECOVERY_PRECONDITION'});
  await assert.rejects(control(athleteId,'recover','hold',{checkpoint:'none',reconciled:true,workersStopped:true}),{message:'CONTROL_CHECKPOINT_CHANGED'});
  assert.equal((await control(athleteId,'recover','hold',{reconciled:true,workersStopped:true})).state,'disabled');
  assert.equal((await state(athleteId)).sync_state,'disabled');
});
test('stale scheduled claim cannot commit after recovery; manual failure persists hold',async()=>{
  const {athleteId,client}=await setup(),token=randomUUID();
  await db.query("UPDATE garmin_personal_bindings SET sync_state='running',sync_claim=? WHERE athlete_id=?",[token,athleteId]);
  let entered,release;const started=new Promise(r=>entered=r),pause=new Promise(r=>release=r);
  const delayed={...client,listWindowPage:async()=>{entered();await pause;return [];}};
  const stale=syncGarminWindow({db,client:delayed,athleteId,profileDate:date,from:date,to:date,apply:true,syncClaim:token});
  await started;
  await control(athleteId,'recover','running',{reconciled:true,workersStopped:true});
  release();
  await assert.rejects(stale,{message:'SYNC_CLAIM_LOST'});
  const failed=await runManualGarmin({db,athleteId,operation:()=>{throw new GarminError('PROFILE_HTTP_403');}});
  assert.equal(failed.reason,'PROFILE_HTTP_403');
  assert.equal((await state(athleteId)).sync_state,'hold');
});
