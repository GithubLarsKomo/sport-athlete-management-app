import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchConcept2Strokes} from '../src/domain/concept2-client.mjs';
import {normalizeConcept2Strokes,normalizeRp3Stored,rowingDebrief,enrichConcept2Source} from '../src/domain/rowing-intelligence.mjs';
import {normalizeRp3Csv,normalizeRp3Json} from '../src/domain/activity-import.mjs';
const result={id:11,user_id:7,type:'rower',date_utc:'2027-01-01 10:00:00',time:100,distance:50,rest_time:0,workout_type:'JustRow',stroke_count:5};
const rows=Array.from({length:5},(_,i)=>({t:(i+1)*20,d:(i+1)*100,p:1000,spm:30,hr:140+i}));
const cfg={athleteId:'owner',accessToken:'fake',expectedUserId:'7',resultId:'11',validateResult:()=>true};
function fixture({status=200,owner=7,detail=result,strokes=rows}={}){
 const calls=[];
 return {calls,fetchImpl:async(url,init)=>{calls.push(url);assert.equal(init.redirect,'error');assert.equal(init.headers.Authorization,'Bearer fake');
 if(url.endsWith('/me'))return new Response(JSON.stringify({data:{id:owner}}));
 if(url.endsWith('/strokes'))return new Response(JSON.stringify({data:strokes}),{status});
 return new Response(JSON.stringify({data:detail}));
 }};
}
test('documented units and independent hand-calculated descriptive oracle',()=>{
 const s=normalizeConcept2Strokes(result,rows);const d=rowingDebrief(s,{detail:true});
 assert.equal(s.points[0].elapsed_s,2);assert.equal(s.points[0].distance_m,10);assert.equal(s.points[0].pace_s_500,100);
 assert.equal(d.summary.work_pace_s_500,100);assert.ok(Math.abs(d.summary.metrics.power_w.mean-350)<1e-8);
 assert.equal(d.summary.metrics.hr_bpm.mean,142);assert.equal(d.summary.metrics.distance_per_stroke_m.count,4);
 assert.equal(d.summary.metrics.distance_per_stroke_m.mean,10);assert.equal(d.quality.status,'qualified');assert.equal(d.trend.length,5);
 assert.equal(d.next_action,null);
});
test('interval resets validated against metadata; no across-reset distance delta',()=>{
 const r={...result,time:80,distance:40,rest_time:40,workout_type:'FixedTimeInterval',stroke_count:4,workout:{intervals:[{time:40,distance:20,rest_time:40},{time:40,distance:20,rest_time:0}]}};
 const data=[...rows.slice(0,2),...rows.slice(0,2)];
 const s=normalizeConcept2Strokes(r,data);assert.equal(s.alignment_qualified,true);assert.equal(s.points[2].distance_per_stroke_m,null);assert.equal(s.points[3].distance_per_stroke_m,10);
 const d=rowingDebrief(s);assert.equal(d.summary.work_pace_s_500,100);assert.equal(d.summary.rest_duration_s,4);assert.equal(d.intervals.length,2);
 const bad=normalizeConcept2Strokes(r,[...data.slice(0,2),{...data[2],d:300},data[3]]);assert.equal(bad.alignment_qualified,false);assert.ok(bad.points.every(x=>x.distance_per_stroke_m===null));
});
test('missing, zero, invalid, sparse, over-limit and machine distinctions',()=>{
 const s=normalizeConcept2Strokes(result,[{t:0,d:0,p:0,spm:0,hr:0},{t:'20',d:100,p:1000,spm:30}]);
 assert.equal(s.points[0].hr_bpm,null);assert.equal(s.points[0].power_w,null);assert.equal(s.points[1].elapsed_s,null);assert.equal(rowingDebrief(s).quality.status,'partial');
 assert.throws(()=>normalizeConcept2Strokes({...result,type:'bike'},rows),/unsupported_machine/);
 const large=normalizeConcept2Strokes(result,Array(20001).fill(rows[0]));assert.equal(large.points.length,20000);assert.equal(large.truncated,true);assert.ok(rowingDebrief(large,{detail:true}).trend.length<=120);
 assert.equal(rowingDebrief(normalizeConcept2Strokes(result,[])).quality.status,'unavailable');
});
test('authenticated same-origin profile and result binding; 404 absence distinct from failures; no retry on auth/rate limits',async()=>{
 let f=fixture();let s=await fetchConcept2Strokes({...cfg,fetchImpl:f.fetchImpl});assert.equal(s.received,5);assert.equal(f.calls.length,3);assert.ok(f.calls[2].endsWith('/api/users/me/results/11/strokes'));
 for(const status of [401,403,429]){f=fixture({status});await assert.rejects(fetchConcept2Strokes({...cfg,fetchImpl:f.fetchImpl}),status===429?/http_429/:/authorization_failed/);assert.equal(f.calls.length,3);}
 f=fixture({status:404});s=await fetchConcept2Strokes({...cfg,fetchImpl:f.fetchImpl});assert.equal(s.status,'unavailable');assert.equal(s.received,0);
 f=fixture({status:503});await assert.rejects(fetchConcept2Strokes({...cfg,fetchImpl:f.fetchImpl}),/http_503/);assert.equal(f.calls.length,4);
 f=fixture({owner:8});await assert.rejects(fetchConcept2Strokes({...cfg,fetchImpl:f.fetchImpl}),/owner_mismatch/);assert.equal(f.calls.length,1);
 f=fixture({detail:{...result,user_id:8}});await assert.rejects(fetchConcept2Strokes({...cfg,fetchImpl:f.fetchImpl}),/binding_mismatch/);assert.equal(f.calls.length,2);
 f=fixture();await assert.rejects(fetchConcept2Strokes({...cfg,validateResult:()=>false,fetchImpl:f.fetchImpl}),/source_changed/);assert.equal(f.calls.length,2);
});
test('read-only source replay and exact stored summary binding',async()=>{
 const source={id:'source-1',provider:'concept2',provider_user_id:'7',external_activity_id:'11',source_started_at:'2027-01-01T09:59:50Z',source_ended_at:'2027-01-01T10:00:00Z',summary:{duration_s:10,distance_m:50},raw_sha256:'a'.repeat(64)};
 const snapshot=JSON.stringify(source);const config={...cfg,fetchImpl:fixture().fetchImpl};
 const a=await enrichConcept2Source({source,config,athleteId:'owner'}),b=await enrichConcept2Source({source,config,athleteId:'owner'});
 assert.equal(a.source_revision,b.source_revision);assert.equal(JSON.stringify(source),snapshot);assert.equal(a.storage,'read_only_no_persistence');
 await assert.rejects(enrichConcept2Source({source,config,athleteId:'other'}),/binding_required/);
 await assert.rejects(enrichConcept2Source({source:{...source,summary:{...source.summary,distance_m:51}},config,athleteId:'owner'}),/source_changed/);
});
test('reuse RP3 legacy CSV and JSON without declaring trackpoints strokes or inferring force',()=>{
 const csv=normalizeRp3Csv('timestamp,seconds,distance,watts,spm,hr\n2027-01-01T10:00:00Z,0,0,100,24,130\n2027-01-01T10:00:02Z,2,10,120,25,132');
 const json=normalizeRp3Json({id:'s',strokes:[{elapsed_s:1,distance_m:4,power_w:80},{elapsed_s:2,distance_m:5,power_w:90}]});
 for(const incoming of [csv,json]){const s=normalizeRp3Stored({summary:incoming.summary,samples:incoming.samples,raw_sha256:incoming.rawSha256});const d=rowingDebrief(s);assert.equal(d.quality.status,'partial');assert.equal(d.kind,'trackpoint');assert.equal(d.summary.metrics.distance_per_stroke_m.count,0);assert.equal(d.summary.work_pace_s_500,null);assert.equal(d.summary.power_class,'provider_reported');assert.equal(d.drift.status,'unavailable');}
});

test('compatible references require same owner/device/method/protocol and reject duplicate history',async()=>{
 const {compareRowingReference}=await import('../src/domain/rowing-intelligence.mjs');
 const report=rowingDebrief(normalizeConcept2Strokes({...result,drag_factor:110},rows));
 const target={activity_id:'now',athlete_key:'owner',device_key:'known-device',protocol_key:'same-protocol',report};
 const valid={...target,activity_id:'prior'};
 const bad=[{...valid,activity_id:'foreign',athlete_key:'other'},{...valid,activity_id:'different',device_key:'other'},{...valid,activity_id:'different-method',report:{...report,method:'rp3'}}];
 const d=compareRowingReference(target,[valid,...bad]);assert.equal(d.cohort_size,1);assert.equal(d.reference.work_pace_s_500.mean,100);
 assert.equal(compareRowingReference({...target,device_key:null},[valid]).status,'unavailable');
 assert.equal(compareRowingReference(target,[valid,valid]).reason,'duplicate_reference_activity');
});

test('review: continuous fragments, unknown rest, qualified splits, missing strokes and revision identity',()=>{
 const split={...result,rest_time:null,workout:{splits:[{time:40,distance:20},{time:60,distance:30}]}};
 const s=normalizeConcept2Strokes(split,rows);
 assert.deepEqual(s.points.map(x=>x.interval_id),[0,0,1,1,1]);assert.equal(s.points[2].distance_per_stroke_m,null);
 const d=rowingDebrief(s);assert.equal(d.summary.rest_duration_s,null);assert.equal(d.intervals[1].metrics.sample_count,3);
 assert.equal(normalizeConcept2Strokes({...split,rest_time:10},rows).alignment_qualified,false);
 const fragment=normalizeConcept2Strokes({...result,time:12000,distance:6000,stroke_count:null},Array.from({length:40},(_,i)=>({t:11220+i*20,d:56100+i*100,p:1000,spm:30,hr:140})));
 assert.equal(rowingDebrief(fragment).quality.status,'partial');assert.equal(rowingDebrief(fragment).drift.status,'unavailable');
 const missing=normalizeConcept2Strokes({...result,stroke_count:6},rows);
 assert.ok(missing.points.every(x=>x.distance_per_stroke_m===null));assert.notEqual(missing.revision,normalizeConcept2Strokes(result,rows).revision);
 assert.notEqual(normalizeConcept2Strokes({...result,drag_factor:110},rows).revision,normalizeConcept2Strokes({...result,drag_factor:111},rows).revision);
});
