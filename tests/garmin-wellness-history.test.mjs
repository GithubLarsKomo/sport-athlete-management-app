import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {normalizeWellnessDaily,planWellnessWindow,wellnessDays,WELLNESS_FAMILIES,validWellnessScalarGroup} from '../src/domain/garmin-wellness-history.mjs';
import {createGarminClient} from '../src/domain/garmin-client.mjs';
import {createWellnessRepository} from '../src/persistence/wellness-repository.mjs';

const from='2020-01-01',to='2020-01-02';
test('explicit dates, zero, null, invalid values, unknown fields and provenance',()=>{
  const result=normalizeWellnessDaily('daily_summary',[
    {calendarDate:from,restingHeartRate:50,totalSteps:0,averageSpO2:null,averageStressLevel:-1,unknownSecret:'sentinel'},
    {restingHeartRate:44},{calendarDate:to,restingHeartRate:'42'}
  ],from,to);
  assert.deepEqual(result.observations.map(x=>[x.metric,x.values]),[['resting_hr',[50]],['steps',[0]]]);
  assert.deepEqual(result.coverage.map(x=>x.status),['DATA','NO_DATED_DATA']);
  assert.equal(result.invalid,2);assert.equal(result.undated,1);
  assert.doesNotMatch(JSON.stringify(result),/sentinel|unknownSecret/);
  assert.throws(()=>normalizeWellnessDaily('daily_summary',{calendarDate:'2020-01-03',restingHeartRate:50},from,to),{code:'WELLNESS_DATE_RANGE'});
  assert.throws(()=>normalizeWellnessDaily('daily_summary',{calendarDate:from,date:to,restingHeartRate:50},from,to),{code:'WELLNESS_DATE_INVALID'});
});
test('nested HRV, VO2 variants, explicit grams and distinct readings',()=>{
  const h=normalizeWellnessDaily('hrv_summary',{calendarDate:from,hrvSummary:{lastNightAvg:52}},from,to);
  assert.equal(h.observations[0].metric,'overnight_hrv');assert.equal(h.observations[0].unit,'ms');
  assert.equal(validWellnessScalarGroup(h.observations[0]),true);
  assert.equal(validWellnessScalarGroup({...h.observations[0],unit:'bpm'}),false);
  const v=normalizeWellnessDaily('vo2max',[{calendarDate:from,generic:{vo2MaxValue:45},cycling:{vo2MaxValue:51}}],from,to);
  assert.deepEqual(v.observations.map(x=>x.variant),['generic','cycling']);
  const w=normalizeWellnessDaily('weight',[{calendarDate:from,weightInGrams:65000,weight:12345},{calendarDate:from,weightInGrams:65000},{calendarDate:from,weightInGrams:65100}],from,to);
  assert.deepEqual(w.observations[0].values,[65,65.1]);assert.equal(w.observations.length,1);
  assert.throws(()=>normalizeWellnessDaily('weight',Array.from({length:17},(_,i)=>({calendarDate:from,weightInGrams:65000+i})),from,to),{code:'WELLNESS_SCALAR_LIMIT'});
});
test('bounded contiguous history, daily overlap and closed days',()=>{
  const plan=opts=>planWellnessWindow({first:from,through:null,mode:'history',start:from,target:'2020-02-01',today:'2020-02-03',...opts});
  assert.deepEqual(plan({}),{from,to:'2020-01-07'});
  assert.deepEqual(plan({through:'2020-01-07'}),{from:'2020-01-08',to:'2020-01-14'});
  assert.deepEqual(plan({through:'2020-01-07',mode:'daily'}),{from:'2020-01-06',to:'2020-01-12'});
  assert.equal(plan({through:'2020-02-01'}),null);
  assert.throws(()=>plan({mode:'daily'}),{code:'WELLNESS_BOOTSTRAP_REQUIRED'});
  assert.throws(()=>plan({target:'2020-02-02'}),{code:'WELLNESS_HISTORY_RANGE'});
  assert.equal(wellnessDays(from,to).length,2);
});
const token='e30.'+Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')+'.sig';
test('fixed provider endpoints; one daily request per day; no retry on HTTP 429',async()=>{
  const calls=[];
  const fetchImpl=async(url,init)=>{
    calls.push(url);
    if(init.method==='POST')return new Response(token);
    if(url.includes('dailysummaries'))return Response.json([{calendarDate:from,restingHeartRate:50}]);
    return new Response(null,{status:204});
  };
  const client=await createGarminClient('synthetic-key',{fetchImpl});
  const result=await client.readWellnessDaily({from,to});
  assert.equal(result.status,'PASS');
  assert.equal(result.coverage.length,2*WELLNESS_FAMILIES.length);
  assert.equal(calls.length,1+7+3*2);
  assert.equal(calls.filter(x=>x.includes('dailyHeartRate')).length,2);
  assert.equal(result.observations[0].values[0],50);
  let count=0;
  const limited=await createGarminClient('synthetic-key',{fetchImpl:async(_url,init)=>{count++;return init.method==='POST'?new Response(token):new Response('private sentinel',{status:429});}});
  const hold=await limited.readWellnessDaily({from,to});
  assert.deepEqual(hold,{status:'HOLD',reason:'WELLNESS_HTTP_429'});
  assert.equal(count,2);
});
test('invalid API date does not throw or query observations',async()=>{
  let calls=0;
  const repo=createWellnessRepository({query:async()=>{calls++;return [];}});
  assert.equal(await repo.listWellness('owner',{through:'invalid'}),null);
  assert.equal(calls,1);
});
test('CLI is disabled by default before DB/key access',()=>{
  for(const name of ['garmin-wellness-history.mjs','garmin-daily-sync.mjs']){
    const r=spawnSync(process.execPath,['scripts/'+name],{env:{...process.env,DATABASE_URL:'invalid',GARMIN_WELLNESS_IMPORT_ENABLED:'false',GARMIN_WELLNESS_SCHEDULED_SYNC_ENABLED:'false'},encoding:'utf8',timeout:10000});
    assert.equal(r.status,2);assert.match(r.stdout,/=BLOCKED/);
  }
});

test('explicit null dates: empty sleep response, no invented dates, valid aliases and strict malformed-date rejection',()=>{
  const empty={calendarDate:null,sleepTimeSeconds:null,deepSleepSeconds:null,lightSleepSeconds:null,remSleepSeconds:null,awakeSleepSeconds:null};
  const r=normalizeWellnessDaily('sleep_detail',empty,from,from);
  assert.deepEqual(r.observations,[]);
  assert.deepEqual(r.coverage,[{date:from,family:'sleep_detail',status:'NO_DATED_DATA'}]);
  assert.equal(r.invalid,0);assert.equal(r.undated,0);
  const undated=normalizeWellnessDaily('sleep_detail',{calendarDate:from,dailySleepDTO:{calendarDate:null,sleepTimeSeconds:3600}},from,from);
  assert.deepEqual(undated.observations,[]);assert.equal(undated.undated,1);
  const dated=normalizeWellnessDaily('sleep_detail',{calendarDate:null,calendarDateLocal:from,sleepTimeSeconds:3600},from,from);
  assert.equal(dated.observations[0].date,from);
  for(const date of ['',0,'2020-02-30','2020-01-01T00:00:00Z']){
    assert.throws(()=>normalizeWellnessDaily('sleep_detail',{calendarDate:null,date},from,from),{code:'WELLNESS_DATE_INVALID'});
  }
  assert.throws(()=>normalizeWellnessDaily('sleep_detail',{calendarDate:null,date:to},from,from),{code:'WELLNESS_DATE_RANGE'});
});
test('daily client continues after HTTP 200 null sleep date and retains subsequent dated sleep',async()=>{
  const client=await createGarminClient('synthetic-key',{fetchImpl:async(url,init)=>{
    if(init.method==='POST')return new Response(token);
    const u=new URL(url);
    if(u.pathname==='/sleep-service/sleep/dailySleep'){
      const d=u.searchParams.get('date');
      return Response.json(d===from?{calendarDate:null,sleepTimeSeconds:null,deepSleepSeconds:null,lightSleepSeconds:null,remSleepSeconds:null,awakeSleepSeconds:null}:{calendarDate:d,sleepTimeSeconds:25200});
    }
    return new Response(null,{status:204});
  }});
  const result=await client.readWellnessDaily({from,to});
  assert.equal(result.status,'PASS');
  assert.deepEqual(result.coverage.filter(c=>c.family==='sleep_detail').map(c=>c.status),['NO_DATED_DATA','DATA']);
  assert.deepEqual(result.observations.map(o=>[o.date,o.metric,o.values]),[[to,'sleep_duration',[25200]]]);
});

test('G2b.2 daily V2 paths: preserve names, units and strict date ancestry',()=>{
  const r=normalizeWellnessDaily('daily_summary',{data:[{calendarDate:from,
    movement:{steps:{value:1234,goal:8000,distanceInMeters:1200}},calories:{burnedActive:300,burnedResting:1500,burnedTotal:1800},pulseOx:{avgValue:96},hydration:{consumedInMl:500},heartRate:{restingValue:52},stress:{avgLevel:20,restDurationInMillis:3600000},
    bodyBattery:{maxValue:80},intensityMinutes:{moderate:25},respiration:{avgValue:14},unknown:{steps:{value:999}}}]},from,from);
  assert.deepEqual(Object.fromEntries(r.observations.map(o=>[o.field,o.values[0]])),{
    'movement.steps.value':1234,'movement.steps.goal':8000,'movement.steps.distanceInMeters':1200,'calories.burnedActive':300,'calories.burnedResting':1500,'calories.burnedTotal':1800,'pulseOx.avgValue':96,'hydration.consumedInMl':500,'heartRate.restingValue':52,'stress.avgLevel':20,'stress.restDurationInMillis':3600,
    'bodyBattery.maxValue':80,'intensityMinutes.moderate':25,'respiration.avgValue':14
  });
  assert.ok(r.observations.every(o=>validWellnessScalarGroup(o)));
  assert.equal(normalizeWellnessDaily('daily_summary',{calendarDate:from,movement:{calendarDate:null,steps:{value:123}}},from,from).undated,1);
  assert.throws(()=>normalizeWellnessDaily('daily_summary',{calendarDate:from,heartRate:{calendarDate:to,restingValue:55}},from,to),{code:'WELLNESS_DATE_INVALID'});
  assert.equal(normalizeWellnessDaily('daily_summary',{calendarDate:from,other:{movement:{steps:{value:123}}}},from,from).observations.length,0);
});
test('G2b.2 exact nested stress score, sleep score, weight timestamp and explicit units',()=>{
  const s=normalizeWellnessDaily('stress',[{calendarDate:from,values:{overallStressLevel:23,lowStressDuration:123}}],from,from);
  assert.deepEqual(s.observations.map(o=>[o.field,o.values]),[['values.overallStressLevel',[23]],['values.lowStressDuration',[123]]]);
  const sl=normalizeWellnessDaily('sleep_detail',{dailySleepDTO:{calendarDate:from,sleepScores:{overall:{value:82},stress:{value:90}}}},from,from);
  assert.deepEqual(sl.observations.map(o=>[o.field,o.values]),[['sleepScores.overall.value',[82]]]);
  const data={dateWeightList:[{calendarDate:from,date:1577836800000,weight:65000,bodyFat:15}],totalAverage:{calendarDate:from,weight:70000}};
  const w=normalizeWellnessDaily('weight',data,from,from);
  assert.equal(w.observations.length,0);assert.deepEqual(w.pending_weight_fields,['bodyFat','weight']);
  const confirmed=normalizeWellnessDaily('weight',data,from,from,{weightGramsConfirmed:true});
  assert.deepEqual(confirmed.observations.map(o=>[o.field,o.values]),[['weight',[65]],['bodyFat',[15]]]);
  assert.ok(confirmed.observations.every(o=>validWellnessScalarGroup(o,{weightGramsConfirmed:true})));
  assert.ok(confirmed.observations.every(o=>!validWellnessScalarGroup(o)));
  assert.equal(normalizeWellnessDaily('weight',{date:1577836800000,weight:65000},from,from,{weightGramsConfirmed:true}).undated,1);
  assert.equal(normalizeWellnessDaily('weight',{calendarDate:from,weight:65},from,from,{weightGramsConfirmed:true}).invalid,1);
  assert.throws(()=>normalizeWellnessDaily('weight',{calendarDate:'bad',date:1577836800000,weight:65000},from,from),{code:'WELLNESS_DATE_INVALID'});
});
test('selected families request only selected endpoints, all requested dates, no retry',async()=>{
  const calls=[];
  const client=await createGarminClient('fake-key',{fetchImpl:async(url,init)=>{
    calls.push(url);if(init.method==='POST')return new Response(token);
    return Response.json({data:[{calendarDate:from,movement:{steps:{value:123}}}]});
  }});
  const result=await client.readWellnessDaily({from,to,families:['daily_summary']});
  assert.equal(result.status,'PASS');assert.equal(calls.length,2);assert.equal(result.coverage.length,2);
  assert.equal(result.observations[0].field,'movement.steps.value');
  await assert.rejects(client.readWellnessDaily({from,to,families:['arbitrary']}),{code:'WELLNESS_FAMILY'});
  assert.equal(calls.length,2);
});
test('enrichment CLI disabled by default',()=>{
  const r=spawnSync(process.execPath,['scripts/garmin-wellness-enrichment.mjs'],{env:{...process.env,GARMIN_WELLNESS_ENRICHMENT_ENABLED:'false',DATABASE_URL:'invalid'},encoding:'utf8',timeout:10000});
  assert.equal(r.status,2);assert.match(r.stdout,/GARMIN_WELLNESS_ENRICHMENT=BLOCKED/);
});
