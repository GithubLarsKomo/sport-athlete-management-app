import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchConcept2Results} from '../src/domain/concept2-client.mjs';
import {normalizeConcept2Result} from '../src/domain/activity-import.mjs';
import {runConcept2Sync} from '../src/persistence/concept2-sync.mjs';
const row=(id=11)=>({id,user_id:7,type:'rower',date_utc:'2026-12-20 07:00:00',time:36000,distance:15000});
const config={athleteId:'owner',accessToken:'fake',expectedUserId:'7'};
const response=data=>new Response(JSON.stringify(data));
test('Concept2 documented end time, work/rest separation, HR max and null UTC',()=>{
  const n=normalizeConcept2Result({...row(),time:30000,rest_time:6000,workout_type:'VariableInterval',heart_rate:{max:165}});
  assert.equal(n.startedAt,'2026-12-20T06:00:00.000Z');
  assert.equal(n.endedAt,'2026-12-20T07:00:00.000Z');
  assert.equal(n.durationS,3000);assert.equal(n.summary.elapsed_s,3600);assert.equal(n.summary.max_hr_bpm,165);
  assert.throws(()=>normalizeConcept2Result({...row(),date_utc:null,date:'2026-12-20 07:00:00'}),/utc_end_required/);
  assert.throws(()=>normalizeConcept2Result({...row(),workout_type:'FixedTimeInterval'}),/duration_unqualified/);
});
test('profile bound pagination retains filter and rejects foreign origin before request',async()=>{
  let calls=[];
  const fetchImpl=async(u,init)=>{
    calls.push(u);assert.equal(init.redirect,'error');
    if(calls.length===1)return response({data:{id:7}});
    return response({data:[row()],meta:{pagination:{total:2,total_pages:2,current_page:1,links:{next:'https://example.invalid/api/users/7/results?page=2'}}}});
  };
  await assert.rejects(fetchConcept2Results({...config,fetchImpl,updatedAfter:'2026-12-19'}),/pagination_origin/);
  assert.equal(calls.length,2);
  calls=[];
  const ok=async(u)=>{
    calls.push(u);
    if(calls.length===1)return response({data:{id:7}});
    const page=calls.length-1;
    return response({data:[row(10+page)],meta:{pagination:{total:2,total_pages:2,current_page:page,links:page===1?{next:'http://log.concept2.com/api/users/7/results?page=2'}:[]}}});
  };
  assert.equal((await fetchConcept2Results({...config,fetchImpl:ok,updatedAfter:'2026-12-19'})).length,2);
  assert.equal(new URL(calls[2]).searchParams.get('updated_after'),'2026-12-19');
  assert.equal(new URL(calls[2]).pathname,'/api/users/me/results');
  await assert.rejects(fetchConcept2Results({...config,fetchImpl:async()=>response({data:{id:8}})}),/owner_mismatch/);
});
function fixture({stored='2026-12-19 00:00:00',existing=null,acquired=true}={}){
  const writes=[];
  const conn={query:async sql=>sql.includes('FROM athletes')?[{id:'owner'}]:existing?[existing]:[]};
  const repo={getImportCursor:async()=>stored,ingestActivity:async(_,n)=>{writes.push(n);return{disposition:'created'};},setImportCursor:async(...a)=>writes.push(a)};
  return {writes,opts:{db:{withConcept2Exclusive:async(_,fn)=>acquired?{acquired:true,value:await fn(conn)}:{acquired:false}},createRepository:()=>repo,athleteId:'owner',config,now:()=>new Date('2026-12-23T12:00:00Z'),fetchResults:async()=>[row()]}};
}
test('probe never writes; daily requires cursor and never advances over unqualified or changed sources',async()=>{
  let f=fixture();assert.equal((await runConcept2Sync({...f.opts,mode:'probe'})).status,'PASS');assert.equal(f.writes.length,0);
  f=fixture({stored:null});await assert.rejects(runConcept2Sync({...f.opts,mode:'daily'}),/bootstrap_required/);assert.equal(f.writes.length,0);
  f=fixture({existing:{raw_sha256:'a'.repeat(64),source_started_at:'2026-12-20T06:00:00Z',source_ended_at:'2026-12-20T07:00:00Z'}});assert.equal((await runConcept2Sync({...f.opts,mode:'daily'})).status,'HOLD');assert.equal(f.writes.length,0);
  f=fixture();assert.equal((await runConcept2Sync({...f.opts,mode:'daily',fetchResults:async()=>[{...row(),date_utc:null}]})).status,'HOLD');assert.equal(f.writes.length,0);
  f=fixture();assert.equal((await runConcept2Sync({...f.opts,mode:'daily'})).status,'PASS');assert.equal(f.writes.length,2);
  f=fixture({acquired:false});await assert.rejects(runConcept2Sync({...f.opts,mode:'daily'}),/sync_busy/);
});
