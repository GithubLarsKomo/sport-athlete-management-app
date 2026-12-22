import test from 'node:test';
import assert from 'node:assert/strict';
import {compareRecovery} from '../site/app/recovery-series.js';
import {shift,sourceKey} from '../site/app/wellness-series.js';
const through='2020-03-01';
const row=(date,v,extra={})=>({local_date:date,metric_code:'overnight_hrv',unit:'ms',family:'hrv_summary',variant:'default',source_field:'lastNightAvg',n:1,lo:v,hi:v,...extra});
const data=rows=>({from:shift(through,-6),through,context_from:shift(through,-34),rows,coverage:[]});
const primary=Array.from({length:28},(_,i)=>row(shift(through,i-28),50));
const hrv=m=>m.cards.find(c=>c.id==='overnight_hrv');
test('personal band excludes target day; nonoverlapping weekly means',()=>{
 const rows=[...primary,row(through,64),row(shift(through,1),999)];
 const m=compareRecovery(data(rows)),c=hrv(m);
 assert.equal(m.cards.length,7);assert.equal(c.current,64);assert.deepEqual(c.reference,{mean:50,sd:0,n:28});
 assert.equal(c.lower,50);assert.equal(c.upper,50);assert.equal(c.state,'above');
 assert.equal(c.recent.mean,52);assert.equal(c.prior.mean,50);assert.equal(c.delta,2);
 assert.equal(c.points.length,14);assert.equal(m.referenceThrough,'2020-02-29');assert.equal(m.counts.dated,1);
 assert.equal(m.counts.above,1);assert.equal(m.counts.missing,6);assert.equal(m.counts.comparable,1);
});
test('exact preferred source, no per-day fallback, explicit alternate source',()=>{
 const alt={family:'sleep_detail',source_field:'avgOvernightHrv'};
 const other=[...Array.from({length:28},(_,i)=>row(shift(through,i-28),60,alt)),row(through,61,alt)];
 const rows=[...primary,row(through,50,{n:2,hi:80}),...other,row(through,30,{unit:'bpm'})];
 let c=hrv(compareRecovery(data(rows)));
 assert.equal(c.source.family,'hrv_summary');assert.equal(c.current,null);assert.equal(c.currentCount,2);assert.equal(c.state,'ambiguous');
 assert.equal(c.alternatives.length,2);
 c=hrv(compareRecovery(data(rows),{overnight_hrv:sourceKey(other[0])}));
 assert.equal(c.source.family,'sleep_detail');assert.equal(c.current,61);assert.equal(c.reference.mean,60);
 const missing=hrv(compareRecovery(data([...primary,...other])));
 assert.equal(missing.state,'missing');assert.equal(missing.current,null);
});
test('prefer source with reference support; do not infer reference or trend from sparse data',()=>{
 const alt={family:'sleep_detail',source_field:'avgOvernightHrv'};
 const other=Array.from({length:14},(_,i)=>row(shift(through,-i-1),60,alt));
 const c=hrv(compareRecovery(data([row(through,50),...other])));
 assert.equal(c.source.family,'sleep_detail');assert.equal(c.reference.n,14);assert.equal(c.current,null);
 const sparse=hrv(compareRecovery(data([row(through,51),row(shift(through,-1),50)])));
 assert.equal(sparse.state,'no_reference');assert.equal(sparse.delta,null);assert.equal(sparse.recent.n,2);assert.equal(sparse.recent.mean,null);
});
test('zero is not missing; unknown units and variants do not cross streams',()=>{
 const stress={metric_code:'avg_stress',unit:'score',family:'daily_summary',source_field:'stress.avgLevel'};
 const rows=[row(through,0,stress),row(through,99,{...stress,variant:'cycling'}),row(through,88,{...stress,unit:'bpm'})];
 const c=compareRecovery(data(rows)).cards.find(c=>c.id==='avg_stress');
 assert.equal(c.current,0);assert.equal(c.alternatives.length,1);assert.equal(c.state,'no_reference');
 const none=compareRecovery(data([]));
 assert.equal(none.counts.missing,7);assert.equal(none.counts.dated,0);
});
test('body battery maximum stays distinct from latest and average respiration stays daytime',()=>{
 const rows=[
 row(through,80,{metric_code:'battery_high',unit:'score',family:'daily_summary',source_field:'bodyBattery.maxValue'}),
 row(through,42,{metric_code:'battery_last',unit:'score',family:'daily_summary',source_field:'bodyBattery.latestValue'}),
 row(through,15,{metric_code:'avg_respiration',unit:'breaths/min',family:'daily_summary',source_field:'respiration.avgValue'}),
 row(through,12,{metric_code:'avg_respiration',unit:'breaths/min',family:'sleep_summary',source_field:'averageRespirationValue'})
 ];
 const m=compareRecovery(data(rows));
 assert.equal(m.cards.find(c=>c.id==='battery_high').current,80);
 assert.equal(m.cards.find(c=>c.id==='avg_respiration').current,15);
});
