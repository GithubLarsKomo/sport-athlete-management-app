import test from 'node:test';
import assert from 'node:assert/strict';
import {createGarminClient} from '../src/domain/garmin-client.mjs';
import {summarizeWellness,validateWellnessRange,probeWellnessWindow} from '../src/domain/garmin-wellness-probe.mjs';
import {GarminError} from '../src/domain/garmin-fit-archive.mjs';
import {runWellnessCapability} from '../src/persistence/garmin-wellness-capability.mjs';

const from='2020-01-01',to='2020-01-07';
test('allowlisted names/types only; explicit dated coverage, null and zero distinct, no identifiers or values',()=>{
  const marker='PRIVATE_RAW_SENTINEL';
  const result=summarizeWellness('daily_summary',{data:[
    {calendarDate:from,restingHeartRate:0,totalSteps:null,displayName:marker,[marker]:marker},
    {calendarDate:to,restingHeartRate:54,totalSteps:0,userProfileId:987654321},
    {restingHeartRate:'PRIVATE_STRING'},
    {calendarDate:'bad',restingHeartRate:1}
  ]},from,to);
  assert.equal(result.dated_days,2);
  assert.equal(result.undated_records,2);
  assert.equal(result.invalid_date_nodes,1);
  assert.deepEqual(result.fields.restingHeartRate,{present:4,non_null:4,types:{number:3,string:1},dated_days:2,non_null_days:2});
  assert.deepEqual(result.fields.totalSteps,{present:2,non_null:1,types:{null:1,number:1},dated_days:2,non_null_days:1});
  const json=JSON.stringify(result);
  for(const s of [marker,'PRIVATE_STRING','987654321',from,to,'"displayName"','"userProfileId"'])assert.ok(!json.includes(s));
});
test('bounded dates, no future or out-of-range coverage, nesting limits',()=>{
  assert.equal(validateWellnessRange(from,to,'2020-01-08'),7);
  for(const dates of [['2020-02-30',to],[to,from],[from,'2020-01-08'],[from,to,to]])assert.throws(()=>validateWellnessRange(...dates));
  assert.throws(()=>summarizeWellness('daily_summary',[{calendarDate:'2020-01-08',restingHeartRate:1}],from,to),{code:'WELLNESS_DATE_RANGE'});
  assert.throws(()=>summarizeWellness('daily_summary',Array.from({length:10001},()=>({})),from,to),{code:'WELLNESS_SHAPE_LIMIT'});
  assert.throws(()=>summarizeWellness('private_family',{},from,to),{code:'WELLNESS_FAMILY'});
});
test('nested known wrappers; unknown paths cannot introduce candidate metric names',()=>{
  const r=summarizeWellness('hrv_summary',{calendarDate:from,hrvSummary:{lastNightAvg:1},unknown:{weeklyAvg:2}},from,to);
  assert.equal(r.fields.lastNightAvg.non_null_days,1);
  assert.equal(r.fields.weeklyAvg,undefined);
  assert.equal(r.dated_days,1);
});
test('fixed GET endpoints; absence distinct from auth failure; stop with no retry',async()=>{
  let calls=[];
  const r=await probeWellnessWindow({from,to,readJson:async path=>{
    calls.push(path);
    if(calls.length===1)throw new GarminError('WELLNESS_HTTP_404');
    if(calls.length===2)throw new GarminError('WELLNESS_HTTP_204');
    if(calls.length===3)throw new GarminError('WELLNESS_HTTP_429');
  }});
  assert.equal(calls.length,3);
  assert.deepEqual(r.families.map(x=>x.status),['NOT_FOUND','NO_CONTENT']);
  assert.equal(r.reason,'WELLNESS_HTTP_429');
  for(const status of [401,403,500]){
    let count=0;
    const r=await probeWellnessWindow({from,to,readJson:async()=>{count++;throw new GarminError('WELLNESS_HTTP_'+status);}});
    assert.equal(r.status,'HOLD');assert.equal(count,1);
  }
  const bad=await probeWellnessWindow({from,to,readJson:async()=>{throw Error('SECRET');}});
  assert.equal(bad.reason,'WELLNESS_UNEXPECTED');
  assert.ok(!JSON.stringify(bad).includes('SECRET'));
});
test('authenticated transport uses fixed host, GET, redirect error, all ten families; no raw output',async()=>{
  const requests=[];
  const token='abc.'+Buffer.from(JSON.stringify({exp:4102444800})).toString('base64url')+'.xyz';
  const client=await createGarminClient('fake-key',{fetchImpl:async(url,init)=>{
    requests.push({url,method:init.method,auth:init.headers.Authorization,redirect:init.redirect});
    return new Response(init.method==='POST'?token:JSON.stringify({data:[],private:'SECRET'}),{status:200});
  }});
  const r=await client.probeWellness({from,to});
  assert.equal(r.status,'PASS');assert.equal(r.families.length,10);
  assert.equal(requests.length,11);
  for(const req of requests.slice(1)){
    assert.equal(new URL(req.url).origin,'https://personal.connectapi.garmin.com');
    assert.equal(req.method,'GET');assert.equal(req.auth,'Bearer '+token);assert.equal(req.redirect,'error');
  }
  assert.ok(requests.some(r=>r.url.endsWith('/weight-service/weight/range/2020-01-01/2020-01-07?includeAll=true')));
  assert.ok(requests.some(r=>r.url.endsWith('/sleep-service/sleep/dailySleep?date=2020-01-07')));
  assert.ok(!JSON.stringify(r).includes('SECRET'));
});
test('invalid UTF8 and oversized response fail closed',async()=>{
  for(const body of [new Uint8Array([0xff]),new Uint8Array(4*1024*1024+1)]){
    let n=0;
    const token='abc.'+Buffer.from(JSON.stringify({exp:4102444800})).toString('base64url')+'.xyz';
    const client=await createGarminClient('fake-key',{fetchImpl:async()=>new Response(++n===1?token:body)});
    const r=await client.probeWellness({from,to});
    assert.equal(r.status,'HOLD');
    assert.ok(['WELLNESS_JSON','WELLNESS_BODY_LIMIT'].includes(r.reason));
    assert.equal(n,2);
  }
});
test('disabled and busy paths never read secret or contact provider',async()=>{
  let called=0;
  const clientFactory=async()=>{called++;throw Error('secret');};
  const sql={begin:async fn=>fn({unsafe:async query=>query.includes('advisory')?[{acquired:false}]:[]})};
  assert.equal((await runWellnessCapability({sql,athleteId:'owner',from,to,clientFactory})).reason,'WELLNESS_DISABLED');
  assert.equal((await runWellnessCapability({sql,athleteId:'owner',from,to,clientFactory,enabled:true})).reason,'WELLNESS_LOCK_BUSY');
  assert.equal(called,0);
});
test('binding guard and pre/post state; no writable statements',async()=>{
  const baseline={profile_fingerprint:'a'.repeat(64),sync_state:'ready',sync_claim:null,sync_hold_reason:null,sync_state_changed_at:'2020-01-01T00:00:00Z',cursor_value:JSON.stringify({version:1,first:from,through:to})};
  const run=async(row,identity='a'.repeat(64))=>{
    const queries=[];let calls=0;
    const sql={begin:async fn=>fn({unsafe:async q=>{queries.push(q);if(q.includes('advisory'))return [{acquired:true}];if(q.startsWith('SELECT'))return [row];return [];}})};
    const r=await runWellnessCapability({sql,athleteId:'owner',from,to,enabled:true,clientFactory:async()=>{
      calls++;return {accountFingerprint:async()=>identity,probeWellness:async()=>({status:'PASS',families:[]})};
    }});
    assert.equal(queries[0],'SET TRANSACTION READ ONLY');
    assert.ok(queries.every(q=>/^(SET|SELECT) /.test(q)));
    return {r,calls};
  };
  assert.equal((await run({...baseline,sync_state:'hold'})).calls,0);
  assert.equal((await run({...baseline,sync_state:'running'})).calls,0);
  assert.equal((await run(baseline,'b'.repeat(64))).r.reason,'WELLNESS_ACCOUNT_MISMATCH');
  const {r,calls}=await run(baseline);
  assert.equal(calls,1);assert.equal(r.status,'PASS');assert.equal(r.activity_state_unchanged,true);assert.equal(r.read_only,true);
});
