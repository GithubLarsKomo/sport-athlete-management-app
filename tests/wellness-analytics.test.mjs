import test from 'node:test';
import assert from 'node:assert/strict';
import {sources,sourceKey,buildSeries,coverageSummary,shift} from '../site/app/wellness-series.js';
import {createWellnessRepository} from '../src/persistence/wellness-repository.mjs';
const base={metric_code:'resting_hr',unit:'bpm',family:'heart_rate',variant:'default',source_field:'restingHeartRate'};
const row=(date,v,extra={})=>({...base,local_date:date,n:1,lo:v,hi:v,...extra});
test('exact source identity; missing and multivalued days stay gaps, zero is real',()=>{
 const rows=[row('2020-01-01',0),row('2020-01-02',40,{n:2,hi:60}),row('2020-01-03',55,{family:'daily_summary'}),row('2020-01-04',50)];
 const data={from:'2020-01-01',through:'2020-01-04',rows,coverage:[]};
 assert.equal(sources(rows,data.from,data.through).length,2);
 const p=buildSeries(data,sourceKey(base));assert.deepEqual(p.map(x=>x.value),[0,null,null,50]);assert.equal(p[1].n,2);assert.equal(p[1].hi,60);assert.equal(p[3].rolling,null);
});
test('calendar windows: 7-day includes current, reference excludes current and needs 14 days',()=>{
 const from='2020-02-01',rows=Array.from({length:28},(_,i)=>row(shift(from,i-28),50));rows.push(row(from,70));
 const p=buildSeries({from,through:from,rows,coverage:[{family:'heart_rate',local_date:from,status:'NO_CONTENT'}]},sourceKey(base))[0];
 assert.equal(p.reference.mean,50);assert.equal(p.reference.sd,0);assert.equal(p.reference.n,28);assert.equal(p.rolling.mean,370/7);assert.equal(p.coverage,'NO_CONTENT');
 const short=buildSeries({from,through:from,rows:rows.slice(-13),coverage:[]},sourceKey(base))[0];assert.equal(short.reference,null);
});
test('coverage distinguishes not queried from missing measurement',()=>{
 const c=coverageSummary({from:'2020-01-01',through:'2020-01-03',coverage:[{family:'heart_rate',local_date:'2020-01-01',status:'NO_DATED_DATA'}]}).find(x=>x.family==='heart_rate');
 assert.equal(c.NOT_QUERIED,2);assert.equal(c.NO_DATED_DATA,1);assert.equal(c.DATA,0);
});
test('analytics rejects invalid ranges before database access',async()=>{
 const repo=createWellnessRepository({transaction(){assert.fail('unexpected DB access');}});
 for(const q of [{days:'366'},{days:'7',through:'2020-02-30'},{days:''},{days:'365',through:'9999-12-31'}])assert.equal(await repo.listWellnessAnalytics('owner',q),null);
});

test('historical supplement availability stays separate from latest regular coverage',()=>{
 const data={from:'2020-01-01',through:'2020-01-03',rows:[row('2020-01-01',50,{family:'stress'}),row('2020-01-01',51,{family:'stress'}),row('2019-12-31',52,{family:'stress'})],coverage:[{family:'stress',local_date:'2020-01-01',status:'NO_DATED_DATA'}]};
 const c=coverageSummary(data).find(x=>x.family==='stress');
 assert.equal(c.stored_days,1);assert.equal(c.DATA,0);assert.equal(c.NO_DATED_DATA,1);assert.equal(c.NOT_QUERIED,2);
});
