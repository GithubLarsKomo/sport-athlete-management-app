import test from 'node:test';
import assert from 'node:assert/strict';
import {planRecentWindow,runRecentSync} from '../src/persistence/garmin-recent-sync.mjs';
const cp=(first,through)=>({version:1,first,through});
test('one bounded contiguous window, two-day overlap, excludes yesterday and today',()=>{
  assert.deepEqual(planRecentWindow(cp('2026-11-01','2026-12-01'),'2026-12-10'),{from:'2026-11-30',to:'2026-12-06'});
  assert.deepEqual(planRecentWindow(cp('2026-12-01','2026-12-08'),'2026-12-10'),{from:'2026-12-07',to:'2026-12-08'});
  assert.deepEqual(planRecentWindow(cp('2026-12-08','2026-12-08'),'2026-12-10'),{from:'2026-12-08',to:'2026-12-08'});
  assert.deepEqual(planRecentWindow(cp('2024-02-28','2024-03-01'),'2024-03-03'),{from:'2024-02-29',to:'2024-03-01'});
});
test('no historical start inferred and invalid checkpoints fail closed',()=>{
  for(const x of [null,{},cp('2026-12-03','2026-12-01'),cp('2026-12-01','2026-12-09')])
    assert.throws(()=>planRecentWindow(x,'2026-12-10'));
});
test('disabled by default; no DB or factory access',async()=>{
  const result=await runRecentSync({db:null,athleteId:'x',clientFactory:()=>assert.fail('provider call')});
  assert.deepEqual(result,{status:'BLOCKED',reason:'SYNC_DISABLED'});
});
