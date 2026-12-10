import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {loadConfig} from '../src/config.mjs';
import {createDatabase} from '../src/persistence/db.mjs';
import {createRepository} from '../src/persistence/repository.mjs';
import {createDataExportRepository} from '../src/persistence/data-export-repository.mjs';
import {bindGarminAccount,syncGarminWindow} from '../src/persistence/garmin-window-sync.mjs';
import {runRecentSync} from '../src/persistence/garmin-recent-sync.mjs';
import {GarminError} from '../src/domain/garmin-fit-archive.mjs';
const db=createDatabase(loadConfig()), athletes=createRepository(db), privacy=createDataExportRepository(db);
test.after(()=>db.close());
const date='2026-09-10', utcToday='2026-09-13';
async function setup({checkpoint=true,ready=true}={}){
  const athleteId='garmin-g2a-'+randomUUID(),fp=createHash('sha256').update(athleteId).digest('hex');
  await athletes.ensureAthlete({subject:athleteId,athleteId,email:null,displayName:'Synthetic G2a'});
  const client={accountFingerprint:async()=>fp,listPage:async()=>['12345'],listWindowPage:async()=>[]};
  await bindGarminAccount({db,client,athleteId,profileDate:date,referenceId:'12345'});
  if(checkpoint) await syncGarminWindow({db,client,athleteId,profileDate:date,from:date,to:date,apply:true});
  // Synthetic DB only. No production arming route is delivered by G2a.1.
  if(ready) await db.query("UPDATE garmin_personal_bindings SET sync_state='ready' WHERE athlete_id=?",[athleteId]);
  return {athleteId,client};
}
const run=(athleteId,clientFactory,enabled=true)=>runRecentSync({db,athleteId,clientFactory,enabled,utcToday});
const state=async id=>(await db.query('SELECT sync_state,sync_claim,sync_hold_reason FROM garmin_personal_bindings WHERE athlete_id=?',[id]))[0];
const cp=async id=>JSON.parse((await db.query("SELECT cursor_value FROM activity_import_cursors WHERE athlete_id=? AND provider='garmin' AND cursor_key='history_window_v1'",[id]))[0].cursor_value);
test('default disabled and missing checkpoint never call provider',async()=>{
  const a=await setup({ready:false});
  assert.equal((await run(a.athleteId,()=>assert.fail('provider'))).reason,'SYNC_DISABLED');
  const b=await setup({checkpoint:false});
  assert.equal((await run(b.athleteId,()=>assert.fail('provider'))).reason,'SYNC_CHECKPOINT_REQUIRED');
  assert.equal((await state(b.athleteId)).sync_state,'hold');
});
test('parallel job cannot acquire claim or access provider; successful run extends checkpoint',async()=>{
  const {athleteId,client}=await setup();
  let entered,release;
  const acquired=new Promise(r=>entered=r), pause=new Promise(r=>release=r);
  const first=run(athleteId,async()=>{entered();await pause;return client;});
  await acquired;
  try {
    assert.equal((await state(athleteId)).sync_state,'running');
    assert.equal((await run(athleteId,()=>assert.fail('provider'))).reason,'SYNC_RUNNING');
  }finally{release();}
  const result=await first;
  assert.equal(result.status,'PASS');
  assert.equal(result.checkpoint_advanced,true);
  assert.equal((await cp(athleteId)).through,'2026-09-11');
  assert.equal((await state(athleteId)).sync_state,'ready');
});
test('429 persists HOLD and prevents future token exchange; checkpoint unchanged',async()=>{
  const {athleteId}=await setup(),before=await cp(athleteId);
  assert.deepEqual(await run(athleteId,()=>{throw new GarminError('TOKEN_HTTP_429');}),{status:'HOLD',reason:'TOKEN_HTTP_429'});
  assert.equal((await state(athleteId)).sync_hold_reason,'TOKEN_HTTP_429');
  assert.equal((await run(athleteId,()=>assert.fail('provider'))).reason,'SYNC_HOLD');
  assert.deepEqual(await cp(athleteId),before);
  const exported=await privacy.getAthleteDataExportSource(athleteId);
  assert.equal(exported.journal.garmin_personal_bindings[0].sync_state,'hold');
  assert.equal((await privacy.deleteAthleteData(athleteId,'operator:test')).deleted,true);
  assert.equal(await state(athleteId),undefined);
});
test('identity mismatch persists HOLD; never enumerates or advances checkpoint',async()=>{
  const {athleteId,client}=await setup(),before=await cp(athleteId);
  const result=await run(athleteId,()=>({...client,accountFingerprint:async()=>'f'.repeat(64),listWindowPage:()=>assert.fail('list')}));
  assert.deepEqual(result,{status:'HOLD',reason:'ACCOUNT_MISMATCH'});
  assert.deepEqual(await cp(athleteId),before);
});
