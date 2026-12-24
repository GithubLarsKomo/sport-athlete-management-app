import test from 'node:test';
import assert from 'node:assert/strict';
import { groupActivitySessions, groupActivitySessionsDetailed, weeklyWellness } from '../analytics.mjs';
import { createFixtureDependencies, OWNER } from '../fixtures.mjs';
import { createReadPort } from '../read-port.mjs';
import { SCOPES, shiftDate, outputSchema } from '../catalog.mjs';
const actor={sub:OWNER,scopes:[...SCOPES]};
const through='2026-12-21';
const row=(type,start,duration_s,source='garmin')=>({activity_type:type,started_at:'2026-12-21T'+start+'Z',duration_s,distance_m:null,source});
test('session grouping is conservative, deterministic, non-mutating and source-bound',()=>{
  const parent=row('indoor_rowing','10:00:00',3600);
  const a=row('fitnessequipment','09:59:30',1200);
  const b=row('fitnessequipment','10:25:00',1200);
  const outside=row('fitnessequipment','11:30:00',1200);
  const independent=row('cycling','10:00:00',1800);
  const other=row('fitnessequipment','10:30:00',600,'manual');
  const input=[a,parent,b,outside,independent,other],snapshot=JSON.stringify(input);
  const grouped=groupActivitySessions(input);
  assert.deepEqual(grouped,[{...parent,grouped_segments:2},outside,independent,other]);
  assert.equal(JSON.stringify(input),snapshot);
  assert.deepEqual(groupActivitySessions([parent,{...parent},b]),[parent,parent,b]);
  assert.deepEqual(groupActivitySessions([a]),[a]);
  const partial=row('fitnessequipment','10:59:00',1200);
  assert.deepEqual(groupActivitySessions([parent,partial]),[parent,partial]);
});
const withDistance=(type,start,duration,source,distance)=>({...row(type,start,duration,source),distance_m:distance});
test('multi-provider parent + paired segments: count raw rows once, keep parent metrics unchanged',()=>{
  const parent=withDistance('indoor_rowing','10:00:00',3600,'garmin',12000);
  const a=withDistance('fitnessequipment','10:03:00',600,'garmin',2100);
  const b=withDistance('fitnessequipment','10:20:00',900,'garmin',3000);
  const c=withDistance('indoor_rowing','10:03:00.500',600,'concept2',2100.01);
  const d=withDistance('indoor_rowing','10:20:00',900,'rp3',3000);
  const independent=withDistance('indoor_rowing','12:00:00',1200,'concept2',4000);
  const input=[d,parent,c,b,a,independent],snapshot=JSON.stringify(input);
  const expected=[{...parent,grouped_segments:4},independent];
  assert.deepEqual(groupActivitySessionsDetailed(input),{sessions:expected,ambiguous:false});
  assert.deepEqual(groupActivitySessionsDetailed(input.slice().reverse()),{sessions:expected.slice().reverse(),ambiguous:false});
  assert.equal(JSON.stringify(input),snapshot);
});
test('standalone exact pairs and whole-session duplicate preserve one original representative',()=>{
  const g=withDistance('indoor_rowing','10:00:00',1800,'garmin',6000);
  for(const provider of ['concept2','rp3']){
    const e=withDistance('indoor_rowing','10:00:01',1801,provider,6001);
    assert.deepEqual(groupActivitySessionsDetailed([e,g]),{sessions:[{...g,grouped_segments:1}],ambiguous:false});
  }
  const manual={...g,source:'manual'};
  assert.deepEqual(groupActivitySessions([g,manual]),[g,manual]);
});
test('cross-provider weak, conflicting, missing or competing evidence is retained and flagged',()=>{
  const g=withDistance('indoor_rowing','10:00:00',1800,'garmin',6000);
  const e={...g,source:'concept2'};
  for(const bad of [{...e,distance_m:null},{...e,distance_m:0},{...e,distance_m:6100},{...e,duration_s:1790},{...e,started_at:'2026-12-21T10:00:03Z'}]){
    assert.deepEqual(groupActivitySessionsDetailed([g,bad]),{sessions:[g,bad],ambiguous:true});
  }
  for(const input of [[g,e,{...e}],[g,{...g},e],[g,e,{...e,source:'rp3'}],[e,{...e,source:'rp3'}]]){
    assert.deepEqual(groupActivitySessionsDetailed(input),{sessions:input,ambiguous:true});
  }
  const cycling={...e,activity_type:'cycling'};
  assert.deepEqual(groupActivitySessionsDetailed([g,cycling]),{sessions:[g,cycling],ambiguous:false});
  const partial={...e,started_at:'2026-12-21T10:20:00Z'};
  assert.deepEqual(groupActivitySessions([g,partial]),[g,partial]);
});
test('same Berlin start date partitions preserve grouping across wider windows and DST',()=>{
  for(const [a,b] of [['2026-03-28T22:59:59Z','2026-03-28T23:00:00Z'],['2026-10-24T21:59:59Z','2026-10-24T22:00:00Z']]){
    const g={...withDistance('indoor_rowing','10:00:00',1800,'garmin',6000),started_at:a};
    const e={...g,source:'concept2',started_at:b};
    assert.deepEqual(groupActivitySessions([g,e]),[...groupActivitySessions([g]),...groupActivitySessions([e])]);
  }
  const g=withDistance('indoor_rowing','10:00:00',1800,'garmin',6000),e={...g,source:'concept2'};
  const other={...g,started_at:'2026-12-20T10:00:00Z'};
  assert.deepEqual(groupActivitySessions([other,g,e]),[...groupActivitySessions([other]),...groupActivitySessions([g,e])]);
});
test('sessions view preserves raw result, validates every candidate and bounds input',async()=>{
  const deps=createFixtureDependencies(),port=createReadPort(deps);
  const args={from:through,through,limit:10};
  const original=deps.repository.listJournal;
  const raw=await port.call('sport_list_activities',args,actor);
  const grouped=await port.call('sport_list_activities',{...args,view:'sessions'},actor);
  assert.deepEqual(grouped.data,raw.data);
  assert(grouped.limitations.includes('analytic_grouping'));
  deps.repository.listJournal=async(...a)=>{const r=await original(...a);return Array.from({length:401},()=>r[0]);};
  await assert.rejects(port.call('sport_list_activities',{...args,view:'sessions'},actor),e=>e.code==='SOURCE_LIMIT');
  deps.repository.listJournal=async(...a)=>{const r=await original(...a);return [...r,{...r[0],fixture_lineage:'denied'}];};
  await assert.rejects(port.call('sport_list_activities',{...args,view:'sessions'},actor),e=>e.code==='SOURCE_NOT_APPROVED');
});
const largeFixture=(deps,count=74)=>{
  deps.repository.listWellnessAnalytics=async(_a,{days,through,metric_codes})=>{
    const from=shiftDate(through,1-Number(days)),context_from=shiftDate(from,-28);
    const rows=[];
    for(let i=0;i<count;i++){
      const metric_code='metric_'+i;
      if(metric_codes&&!metric_codes.includes(metric_code))continue;
      for(let d=context_from;d<=through;d=shiftDate(d,1)){
        const ambiguous=i===0&&d===through;
        rows.push({local_date:d,family:'synthetic_family',variant:'default',source_field:'field_'+i,metric_code,unit:'score',n:ambiguous?2:1,lo:50+i,hi:50+i,fixture_lineage:'synthetic-approved'});
      }
    }
    const coverage=[];
    for(let d=from;d<=through;d=shiftDate(d,1))coverage.push({local_date:d,family:'synthetic_family',status:'DATA',fixture_lineage:'synthetic-approved'});
    return {from,through,context_from,rows,coverage,sync:null,fixture_lineage:'synthetic-approved'};
  };
};
test('realistic wide wellness fixture compacts within unchanged 256 KiB cap for 7 and 28 days',async()=>{
  const deps=createFixtureDependencies(),port=createReadPort(deps);largeFixture(deps);
  for(const days of [7,28]){
    const args={days,through};
    const out=await port.call('sport_get_wellness_analytics',args,actor);
    assert(outputSchema('sport_get_wellness_analytics').safeParse(out).success);
    assert.equal(out.coverage.status,'partial');assert.equal(out.coverage.truncated,true);
    assert(out.limitations.includes('summary_only'));assert(out.limitations.includes('bounded_result'));
    assert.equal(out.data.rows.length,0);assert.equal(out.data.latest_series.length,74);
    assert.equal(out.data.weekly_series.length,74);
    assert(Buffer.byteLength(JSON.stringify(out))<=256*1024);
    const weeks=out.data.weekly_series.find(x=>x.metric_code==='metric_0').weeks;
    assert.equal(weeks.length,days/7);assert.equal(weeks.at(-1).n,6);assert.equal(weeks.at(-1).mean,50);
    assert.equal(out.data.latest_series.find(x=>x.metric_code==='metric_0').latest.value,null);
    await assert.rejects(port.call('sport_get_wellness_analytics',{...args,view:'full'},actor),e=>e.code===(days===28?'SOURCE_LIMIT':'RESPONSE_LIMIT'));
  }
  const exact=await port.call('sport_get_wellness_analytics',{days:28,through,view:'full',metric_codes:['metric_0','metric_1']},actor);
  assert.equal(exact.data.rows.length,112);assert.equal(exact.data.latest_series.length,2);
  assert.equal(exact.coverage.truncated,false);
  const compact=await port.call('sport_get_wellness_analytics',{days:28,through,view:'summary',metric_codes:['metric_0']},actor);
  assert.equal(compact.coverage.status,'data');assert.equal(compact.coverage.truncated,false);
  assert(compact.limitations.includes('summary_only'));
  assert.equal(compact.data.rows.length,0);assert.equal(compact.data.weekly_series[0].weeks.length,4);
  await assert.rejects(port.call('sport_get_wellness_analytics',{days:28,through,metric_codes:['metric_0','metric_0']},actor),e=>e.code==='INVALID_ARGUMENTS');
  await assert.rejects(port.call('sport_get_wellness_analytics',{days:28,through,metric_codes:['metric_0']},{...actor,scopes:[SCOPES[0]]}),e=>e.code==='INSUFFICIENT_SCOPE');
});
test('weekly summaries do not combine source identities, context or ambiguous samples',()=>{
  const base={metric_code:'m',unit:'score',family:'f',variant:'default',source_field:'s',n:1,lo:1,hi:1,representative:1};
  const rows=[{...base,local_date:'2026-12-14',representative:99},{...base,local_date:'2026-12-15'},{...base,local_date:through,n:2,representative:null},{...base,local_date:through,source_field:'other',representative:3}];
  const out=weeklyWellness(rows,'2026-12-15',through);
  assert.equal(out.length,2);
  assert.deepEqual(out.find(x=>x.source_field==='s').weeks,[{from:'2026-12-15',through,n:1,mean:1,min:1,max:1}]);
  assert.equal(out.find(x=>x.source_field==='other').weeks[0].mean,3);
});

test('74-stream 90/365-day windows preserve all source identities under 256 KiB with declared compaction',async()=>{
 const deps=createFixtureDependencies(),port=createReadPort(deps);largeFixture(deps);
 for(const days of [90,365]){
  const r=await port.call('sport_get_wellness_analytics',{days,through,view:'summary'},actor);
  assert(outputSchema('sport_get_wellness_analytics').safeParse(r).success);
  assert.equal(r.data.latest_series.length,74);
  const streams=r.data.weekly_series??r.data.period_series;
  assert.equal(streams.length,74);assert.equal(r.data.rows.length,0);
  assert(Buffer.byteLength(JSON.stringify(r))<=256*1024);
  const first=streams.find(x=>x.metric_code==='metric_0'),buckets=first.weeks??first.periods;
  assert.equal(buckets.reduce((n,x)=>n+x.n,0),days-1);
  assert.equal(buckets.at(-1).through,through);
  if(r.data.coverage_summary)assert.equal(r.data.coverage_summary[0].DATA,days);
 }
});
