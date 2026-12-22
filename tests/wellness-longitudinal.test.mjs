import test from 'node:test';
import assert from 'node:assert/strict';
import {sourceKey} from '../site/app/wellness-series.js';
import {monthlySources,monthlySeries,seasonalComparison} from '../site/app/wellness-longitudinal-series.js';
import {createWellnessRepository} from '../src/persistence/wellness-repository.mjs';
const source={metric_code:'resting_hr',unit:'bpm',family:'daily_summary',variant:'default',source_field:'restingHeartRate'};
const row=(month,valid_days,mean,extra={})=>({...source,month,valid_days,ambiguous_days:0,mean,sd:0,...extra});
const data=rows=>({from:'2019-01-01',through:'2021-02-20',rows});
test('calendar months, leap day, exact source and incomplete month',()=>{
 const rows=[row('2019-02',21,50),row('2020-02',21,55),row('2021-01',24,52,{ambiguous_days:3}),row('2021-02',20,49),row('2020-02',29,80,{family:'heart_rate'}),row('2021-01',31,0,{unit:'score'})];
 const model=data(rows),points=monthlySeries(model,sourceKey(source));
 assert.equal(points.length,26);assert.equal(monthlySources(model).length,3);
 const feb=seasonalComparison(points,2);assert.equal(feb[0].days,28);assert.equal(feb[0].eligible,true);
 assert.equal(feb[1].days,29);assert.equal(feb[1].eligible,false);assert.equal(feb[1].state,'sparse');assert.equal(feb[1].delta,null);
 assert.equal(feb[2].elapsed,20);assert.equal(feb[2].state,'partial');assert.equal(feb[2].delta,null);
 const jan=points.find(p=>p.month==='2021-01');assert.equal(jan.valid,24);assert.equal(jan.ambiguous,3);assert.equal(jan.missing,4);assert.equal(jan.eligible,true);
 assert.equal(points[0].mean,null);assert.equal(points[0].missing,31);
});
test('same calendar month only, no skipped-year bridge, zero is real',()=>{
 const points=monthlySeries(data([row('2019-01',31,0),row('2020-01',24,2),row('2021-01',23,4),row('2019-02',28,50),row('2021-02',20,60)]),sourceKey(source));
 const jan=seasonalComparison(points,1);assert.equal(jan[0].mean,0);assert.equal(jan[1].delta,2);assert.equal(jan[2].delta,null);
 const feb=seasonalComparison(points,2);assert.equal(feb[1].mean,null);assert.equal(feb[2].delta,null);
});
test('all ambiguous and no rows never produce representative means',()=>{
 const points=monthlySeries(data([row('2019-01',0,null,{ambiguous_days:31,sd:null})]),sourceKey(source));
 assert.equal(points[0].mean,null);assert.equal(points[0].ambiguous,31);assert.equal(points[0].eligible,false);assert.equal(points[0].missing,0);
 assert.deepEqual(monthlySources(data([])),[]);
});
test('longitudinal query bounded and read-only; exact owner predicate; range validation',async()=>{
 const calls=[];const rows=[row('2020-02',29,50)];
 const repo=createWellnessRepository({transaction:async fn=>fn({query:async(sql,params)=>{calls.push({sql,params});if(sql.includes('garmin_wellness_sync'))return [{through_date:'2020-03-01',state:'ready'}];if(sql.includes('WITH daily'))return rows;return [];}})});
 for(const q of [{years:'7'},{years:''},{years:'6',through:'2020-02-30'},{years:'1',through:'9999-12-31'}])assert.equal(await repo.listWellnessLongitudinal('owner',q),null);
 assert.equal(calls.length,0);
 const d=await repo.listWellnessLongitudinal('owner',{years:'6'});
 assert.equal(d.from,'2015-01-01');assert.equal(d.through,'2020-03-01');assert.deepEqual(d.rows,rows);
 assert.match(calls[0].sql,/READ ONLY/);assert.match(calls[1].sql,/10s/);
 const sql=calls.at(-1);assert.deepEqual(sql.params,['owner','2015-01-01','2020-03-01']);assert.match(sql.sql,/WHERE athlete_id=\?/);assert.match(sql.sql,/avg\(sample\) FILTER \(WHERE n=1\)/);assert.match(sql.sql,/LIMIT 20001/);
});
