import test from 'node:test';
import assert from 'node:assert/strict';
import {GarminError} from '../src/domain/garmin-fit-archive.mjs';
import {validateHistoryScope,nextHistoryWindow,sizeHistoryWindow,runHistoryBatch} from '../src/persistence/garmin-history-batch.mjs';

const first='2021-05-27',through='2021-06-20',profileDate='2026-12-16',utcToday='2026-12-17';
const cp=through=>({version:1,first,through});
test('scope validates explicit closed range and finite run budget',()=>{
  const scope={first,through,profileDate,utcToday,maxWindows:20};
  assert.doesNotThrow(()=>validateHistoryScope(scope));
  for(const delta of [{through:'2026-12-16'},{first:'2021-02-29'},{maxWindows:0},{maxWindows:401},{profileDate:'2026-12-18'}])
    assert.throws(()=>validateHistoryScope({...scope,...delta}),/BATCH_SCOPE/);
});
test('resume starts next day, never rewinds or exceeds seven days',()=>{
  assert.deepEqual(nextHistoryWindow(cp(first),first,through),{from:'2021-05-28',to:'2021-06-03'});
  assert.deepEqual(nextHistoryWindow(cp('2021-06-18'),first,through),{from:'2021-06-19',to:through});
  assert.equal(nextHistoryWindow(cp(through),first,through),null);
  assert.throws(()=>nextHistoryWindow(cp(first),'2021-05-26',through),/BATCH_CHECKPOINT/);
  assert.throws(()=>nextHistoryWindow(cp('2021-06-21'),first,through),/BATCH_CHECKPOINT/);
});
test('capacity overflow shrinks contiguous window only; empty valid',async()=>{
  const calls=[];
  const result=await sizeHistoryWindow({}, {from:'2021-05-28',to:'2021-06-03'},async(c,f,t)=>{
    calls.push([f,t]);
    if(calls.length===1)throw new GarminError('WINDOW_ACTIVITY_LIMIT');
    return [];
  });
  assert.deepEqual(calls,[['2021-05-28','2021-06-03'],['2021-05-28','2021-05-31']]);
  assert.deepEqual(result,{from:'2021-05-28',to:'2021-05-31',listed:0});
});
test('rate limit and single-day capacity stop without retry',async()=>{
  for(const code of ['LIST_HTTP_429','WINDOW_ACTIVITY_LIMIT']){
    let calls=0;
    await assert.rejects(sizeHistoryWindow({}, {from:first,to:first},async()=>{calls++;throw new GarminError(code);}),e=>e.code===code);
    assert.equal(calls,1);
  }
  let calls=0;
  await assert.rejects(sizeHistoryWindow({}, {from:first,to:'2021-06-02'},async()=>{calls++;throw new GarminError('LIST_TRANSPORT');}),e=>e.code==='LIST_TRANSPORT');
  assert.equal(calls,1);
});

// Fake transaction boundary: only successful operations commit the cursor.
// This tests orchestration; existing integration tests cover the actual DB/lock.
function fixture({initial=cp(first),badIdentity=false,reviewAt=0,failAt=0,badCountAt=0}={}){
  let saved=initial,attempts=0,clients=0,commits=0;
  const progress=[];
  const opts={db:{},athleteId:'owner',first,through,profileDate,utcToday,maxWindows:2,
    manual:async({operation})=>{
      let pending=saved;
      const conn={query:async q=>q.includes('activity_import_cursors')?[{cursor_value:JSON.stringify(pending)}]:[{profile_fingerprint:'abc',sync_state:'disabled'}],advance:to=>{pending=cp(to);}};
      try{const r=await operation(conn);saved=pending;commits++;return r;}
      catch(e){return {status:'FAIL',reason:e.code};}
    },
    clientFactory:async()=>{clients++;return {accountFingerprint:async()=>badIdentity?'wrong':'abc'};},
    list:async()=>[{}],
    sync:async({db,to})=>{
      attempts++;
      if(attempts===failAt)throw new GarminError('DOWNLOAD_HTTP_429');
      db.advance(to);
      return {status:'PASS',mode:'apply',committed:true,checkpoint_advanced:true,listed:1,created:attempts===reviewAt?0:1,linked_existing:0,exact_duplicate:0,auto_merged:0,review:attempts===badCountAt?2:attempts===reviewAt?1:0};
    },
    onProgress:r=>{assert.equal(saved.through,r.through);progress.push(r);}
  };
  return {opts,progress,state:()=>({saved,attempts,clients,commits})};
}
test('bounded run commits each window then resumes to completion',async()=>{
  const f=fixture();
  const r=await runHistoryBatch(f.opts);
  assert.deepEqual(r,{status:'PASS',complete:false,windows:2,listed:2,review:0,through:'2021-06-10'});
  assert.equal(f.progress.length,2);
  const resumed=await runHistoryBatch({...f.opts,maxWindows:3});
  assert.equal(resumed.complete,true);
  assert.equal(resumed.through,through);
  assert.equal(f.state().saved.through,through);
});
test('already complete makes no provider request',async()=>{
  const f=fixture({initial:cp(through)});
  const r=await runHistoryBatch(f.opts);
  assert.equal(r.complete,true);
  assert.equal(f.state().clients,0);
});
test('wrong provider account blocks before any import',async()=>{
  const f=fixture({badIdentity:true});
  const r=await runHistoryBatch(f.opts);
  assert.equal(r.status,'HOLD');
  assert.equal(r.reason,'ACCOUNT_MISMATCH');
  assert.equal(f.state().attempts,0);
});
test('semantic review commits, is counted and does not stop history',async()=>{
  const f=fixture({reviewAt:2});
  const r=await runHistoryBatch(f.opts);
  assert.equal(r.status,'PASS');
  assert.equal(r.review,1);
  assert.equal(r.windows,2);
  assert.equal(f.progress[1].review,1);
  assert.equal(f.progress[1].review_total,1);
  assert.equal(f.state().saved.through,'2021-06-10');
});
test('invalid count or HTTP failure stops, preserves previous committed cursor',async()=>{
  for(const scenario of [{badCountAt:2},{failAt:2}]){
    const f=fixture(scenario);
    const r=await runHistoryBatch(f.opts);
    assert.equal(r.status,'HOLD');
    assert.equal(r.windows,1);
    assert.equal(f.state().saved.through,'2021-06-03');
    assert.equal(f.state().attempts,2);
    assert.equal(f.progress.length,1);
  }
});
