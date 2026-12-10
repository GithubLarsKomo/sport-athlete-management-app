import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {planGarminWindow,runScheduledGarmin} from '../src/persistence/garmin-scheduled-sync.mjs';
const today='2026-12-10', startDate='2026-12-01';
const plan=(checkpoint,windowDays=3)=>planGarminWindow({startDate,windowDays,today,checkpoint});
test('bounded catch-up and replay do not finalize current or previous UTC day',()=>{
 assert.deepEqual(plan(null),{from:'2026-12-01',to:'2026-12-03',phase:'catch_up'});
 assert.deepEqual(plan({version:1,first:startDate,through:'2026-12-07'}),{from:'2026-12-08',to:'2026-12-08',phase:'catch_up'});
 assert.deepEqual(plan({version:1,first:startDate,through:'2026-12-08'}),{from:'2026-12-06',to:'2026-12-08',phase:'reconcile'});
});
test('explicit start is required and checkpoint scope cannot silently change',()=>{
 for(const bad of [{startDate:'2026-12-09'},{startDate:''},{windowDays:8},{windowDays:0}]){
   assert.throws(()=>planGarminWindow({startDate,today,...bad}));
 }
 for(const checkpoint of [{version:1,first:'2026-12-02',through:'2026-12-07'},{version:1,first:startDate,through:'2026-12-09'}]){
   assert.throws(()=>plan(checkpoint),{message:'CHECKPOINT_SCOPE'});
 }
});
test('disabled service does not touch database or provider',async()=>{
 assert.deepEqual(await runScheduledGarmin({enabled:false}),{status:'SKIP',reason:'DISABLED'});
});
test('disabled CLI works without credentials or database; invalid flag fails closed',()=>{
 for(const [flag,status,code] of [['false','SKIP',0],['trueish','FAIL',1]]){
   const env={PATH:process.env.PATH,GARMIN_SYNC_ENABLED:flag};
   const r=spawnSync(process.execPath,['scripts/garmin-scheduled-sync.mjs'],{env,encoding:'utf8'});
   assert.equal(r.status,code);assert.match(r.stdout,new RegExp('GARMIN_G2A='+status));
   assert.equal(r.stderr,'');
 }
});
