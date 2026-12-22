import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createApplication } from '../../src/app.mjs';
import { buildSeries,sourceKey } from '../../site/app/wellness-series.js';
import { createFixtureDependencies,OWNER,ATHLETE,FIXTURE_NOW } from '../fixtures.mjs';
import { createReadPort } from '../read-port.mjs';
import { SCOPES,berlinMidnight,localDate,shiftDate } from '../catalog.mjs';

const actor={sub:OWNER,scopes:[...SCOPES]};
const day='2026-12-21',range={from:'2026-12-20',through:day},today=localDate(FIXTURE_NOW);
const marked=x=>({...x,fixture_lineage:'synthetic-approved'});

test('parity with existing Sport HTTP application routes on shared synthetic repository',async()=>{
  const deps=createFixtureDependencies();
  const repo=deps.repository;
  // Browser routes use the application's existing default-date behavior; pin that
  // default in the synthetic repository for reproducibility across runner dates.
  for(const method of ['getTodaySession','getTodayCheckin']){
    const original=repo[method];repo[method]=(a,d=today)=>original(a,d);
  }
  repo.resolvePrincipal=async identity=>{
    assert.equal(identity.subject,OWNER);
    return {role:'athlete',subject:OWNER,athleteId:ATHLETE};
  };
  repo.listPerformanceTests=(a,limit)=>repo.listPerformanceTestsInRange(a,{from:berlinMidnight(range.from),to:berlinMidnight(shiftDate(range.through,1)),limit:Number(limit)});
  const protectedRepo=new Proxy(repo,{get(target,key){if(!Object.hasOwn(target,key))throw Error('unexpected repository operation');return target[key];}});
  const config={nodeEnv:'development',appStatus:'active',personal:{preview:false},auth:{mode:'dev',devUserId:OWNER}};
  const server=createServer(createApplication({config,repository:protectedRepo}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const root='http://127.0.0.1:'+server.address().port;
  const get=async(path,query={})=>{
    const params=new URLSearchParams(query);
    const res=await fetch(root+path+(params.size?'?'+params:''));
    assert.equal(res.status,200,path);
    return res.json();
  };
  const port=createReadPort(deps),call=async(name,args)=>(await port.call(name,args,actor)).data;
  try{
    assert.equal((await get('/healthz')).status,'active');
    assert.equal((await call('sport_get_status',{})).live_data,false);
    assert.equal((await call('sport_get_today',{})).planned_duration_min,(await get('/api/v1/training/today')).session.planned_duration_min);
    assert.equal((await call('sport_get_training_week',{from:day}))[0].local_date,(await get('/api/v1/training/week',{from:day})).sessions[0].local_date);
    assert.equal((await call('sport_get_week_comparison',{from:day}))[0].actual.duration_min,(await get('/api/v1/training/week-comparison',{from:day})).sessions[0].actual.duration_min);
    assert.equal((await call('sport_list_activities',{...range,limit:10}))[0].distance_m,(await get('/api/v1/journal',{from:berlinMidnight(range.from),to:berlinMidnight(shiftDate(day,1)),limit:'10'})).activities[0].distance_m);
    assert.equal((await call('sport_get_checkin',{})).fatigue_1_5,(await get('/api/v1/checkins/today')).checkin.fatigue_1_5);
    assert.equal((await call('sport_get_wellness',range)).observations[0].value,(await get('/api/v1/wellness',range)).observations[0].value);
    const a=await get('/api/v1/wellness/analytics',{days:'7',through:day}),projected=await call('sport_get_wellness_analytics',{days:7,through:day});
    assert.equal(projected.rows[0].n,a.rows[0].n);
    assert.deepEqual(projected.latest_series[0].latest,buildSeries(a,sourceKey(a.rows[0])).at(-1));
    const assessment=(await get('/api/v1/tests',{limit:'10'})).tests[0];
    assert.equal((await call('sport_list_performance_tests',{...range,limit:10}))[0].metrics[0].value,assessment.result.metrics.duration_s.value);
    const decision=(await get('/api/v1/adaptation/history',{limit:'10'})).decisions[0];
    const d=(await call('sport_get_adaptation_history',{limit:10}))[0];
    assert.equal(d.action,decision.action);assert.equal(d.applied_at,decision.applied_at);assert.equal(d.decision_id,decision.adaptation_decision_id);
    for(const layer of ['P1','P2']){
      const api=(await get('/api/v1/'+layer.toLowerCase()+'/artifacts/latest')).artifacts;
      const mcp=await call('sport_get_specialist_artifacts',{layer});
      assert.equal(mcp.length,1);assert(api.some(x=>x.artifact_type===mcp[0].artifact_type));
    }
    assert.equal((await call('sport_get_goals',{}))[0].target_value,(await get('/api/v1/goals')).goals[0].target_value);
    assert(deps.calls.every(x=>x.athlete===ATHLETE));
    deps.mutableState.preview=true;
    config.personal.preview=true;
    assert.equal((await fetch(root+'/api/v1/journal')).status,503);
    await assert.rejects(port.call('sport_list_activities',{...range,limit:10},actor),e=>e.code==='DISABLED');
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});

test('canonical wellness windows: 7-day rolling and preceding 28-day reference; no imputed gaps',async()=>{
  const deps=createFixtureDependencies(),port=createReadPort(deps);
  const original=deps.repository.listWellnessAnalytics;
  deps.repository.listWellnessAnalytics=async(...args)=>{
    const r=await original(...args),base=r.rows[0];
    r.rows=Array.from({length:29},(_,i)=>marked({...base,local_date:shiftDate(day,i-28),n:1,lo:i===28?70:50,hi:i===28?70:50}));
    return r;
  };
  const data=(await port.call('sport_get_wellness_analytics',{days:7,through:day},actor)).data;
  const p=data.latest_series[0].latest;
  assert.equal(p.reference.mean,50);assert.equal(p.reference.sd,0);assert.equal(p.reference.n,28);assert.equal(p.rolling.mean,370/7);assert.equal(p.rolling.n,7);
  assert.equal(data.context_from,'2026-11-17');
  deps.repository.listWellnessAnalytics=async(...args)=>{
    const r=await original(...args);r.rows=[r.rows[0],r.rows[0]];return r;
  };
  await assert.rejects(port.call('sport_get_wellness_analytics',{days:7,through:day},actor),e=>e.code==='SOURCE_SCHEMA_INVALID');
  deps.repository.listWellnessAnalytics=async(...args)=>{
    const r=await original(...args);r.rows[0]={...r.rows[0],n:2,lo:52,hi:52};return r;
  };
  const ambiguous=(await port.call('sport_get_wellness_analytics',{days:7,through:day},actor)).data;
  assert.equal(ambiguous.rows[0].representative,null);assert.equal(ambiguous.latest_series[0].latest.value,null);
});

test('source-side range overreach, staged lactate classification and applied-state parity',async()=>{
  const deps=createFixtureDependencies(),port=createReadPort(deps);
  const journal=deps.repository.listJournal;
  deps.repository.listJournal=async(...a)=>{const r=await journal(...a);r[0].started_at='2026-12-19T10:00:00Z';return r;};
  await assert.rejects(port.call('sport_list_activities',{...range,limit:10},actor),e=>e.code==='SOURCE_SCHEMA_INVALID');
  const tests=deps.repository.listPerformanceTestsInRange;
  deps.repository.listPerformanceTestsInRange=async(...a)=>{
    const rows=await tests(...a);const r=rows[0];r.protocol={protocol_kind:'staged'};
    r.result={performed_at:r.performed_at,device:'synthetic-device',stages:[{stage_number:1,metrics:{power_w:marked({value:200,unit:'W',measurement_class:'measured'}),lactate_mmol_l:marked({value:2.4,unit:'mmol/L',measurement_class:'measured'})},comment:'private-note'}]};
    return rows;
  };
  const perf=(await port.call('sport_list_performance_tests',{...range,limit:10},actor)).data;
  assert.deepEqual(perf[0].metrics.find(x=>x.code==='lactate_mmol_l'),{code:'lactate_mmol_l',value:2.4,unit:'mmol/L',measurement_class:'measured',stage_number:1});
  assert.doesNotMatch(JSON.stringify(perf),/private-note/);
  deps.repository.getAdaptationById=async()=>marked({applied_at:'2026-12-21T20:00:00Z'});
  const d=(await port.call('sport_get_adaptation_history',{limit:10},actor)).data[0];
  assert.equal(d.applied_at,'2026-12-21T20:00:00.000Z');
  deps.repository.getAdaptationById=async()=>null;
  await assert.rejects(port.call('sport_get_adaptation_history',{limit:10},actor),e=>e.code==='SOURCE_NOT_APPROVED');
});
