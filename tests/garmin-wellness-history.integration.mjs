import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {loadConfig} from '../src/config.mjs';
import {createDatabase} from '../src/persistence/db.mjs';
import {createRepository} from '../src/persistence/repository.mjs';
import {createDataExportRepository} from '../src/persistence/data-export-repository.mjs';
import {createWellnessRepository} from '../src/persistence/wellness-repository.mjs';
import {bindGarminAccount,syncGarminWindow} from '../src/persistence/garmin-window-sync.mjs';
import {controlGarminSync} from '../src/persistence/garmin-sync-admin.mjs';
import {runWellnessImport,resumeWellnessHold} from '../src/persistence/garmin-wellness-history.mjs';
import {wellnessDays,WELLNESS_FAMILIES} from '../src/domain/garmin-wellness-history.mjs';
const db=createDatabase(loadConfig()),repo=createRepository(db),privacy=createDataExportRepository(db),wellness=createWellnessRepository(db);
test.after(async()=>db.close());
test('real PG: contiguous history, replay, shared lock, provider HOLD, export and deletion',{skip:process.env.JSONB_CI_LEGACY_SCHEMA==='1'},async()=>{
  const athleteId='wellness-history-'+randomUUID(),fp=createHash('sha256').update(athleteId).digest('hex');
  const first='2020-01-01',today='2020-01-05';
  await repo.ensureAthlete({subject:athleteId,athleteId,email:null,displayName:'Synthetic history'});
  const activityClient={accountFingerprint:async()=>fp,listPage:async()=>['12345'],listWindowPage:async()=>[]};
  const client={accountFingerprint:async()=>fp,readWellnessDaily:async({from,to})=>{
    const days=wellnessDays(from,to);
    return {status:'PASS',observations:days.map(date=>({date,family:'daily_summary',variant:'default',field:'restingHeartRate',metric:'resting_hr',unit:'bpm',values:[50]})),
      coverage:days.flatMap(date=>WELLNESS_FAMILIES.map(family=>({date,family,status:family==='daily_summary'?'DATA':'NO_CONTENT'})))};
  }};
  const run=opts=>runWellnessImport({db,athleteId,mode:'history',start:first,target:'2020-01-03',today,enabled:true,clientFactory:async()=>client,...opts});
  try{
    await bindGarminAccount({db,client:activityClient,athleteId,profileDate:first,referenceId:'12345'});
    await syncGarminWindow({db,client:activityClient,athleteId,profileDate:first,from:first,to:first,apply:true});
    const lock=await db.withGarminExclusive(athleteId,async()=>{
      assert.equal((await run({clientFactory:()=>assert.fail('provider called under competing lock')})).reason,'WELLNESS_LOCK_BUSY');
    });
    assert.equal(lock.acquired,true);
    const r=await run({clientFactory:async()=>({...client,readWellnessDaily:async window=>{
      // Resolve/update the athlete through a separate connection during import.
      // A prior implementation would block here while holding the athlete row.
      await db.transaction(async tx=>{
        await tx.query("SET LOCAL lock_timeout='1s'");
        await tx.query('UPDATE athletes SET updated_at=CURRENT_TIMESTAMP WHERE id=?',[athleteId]);
      });
      return client.readWellnessDaily(window);
    }})});assert.equal(r.status,'PASS');assert.equal(r.scalar_values,3);assert.equal(r.complete,true);
    assert.equal(r.coverage_by_family.daily_summary.data,3);
    assert.equal((await run({clientFactory:()=>assert.fail('no-op must not contact provider')})).windows,0);
    const before=await wellness.listWellness(athleteId,{from:first,through:'2020-01-03'});
    assert.equal(before.observations.length,3);assert.equal(before.coverage.length,30);
    assert.equal(before.sync.through_date,'2020-01-03');
    const analytics=await wellness.listWellnessAnalytics(athleteId,{days:'365',through:'2020-01-03'});
    assert.equal(analytics.rows.length,3);assert.equal(analytics.coverage.length,30);
    assert.equal(analytics.rows[0].n,1);assert.equal(analytics.rows[0].lo,50);
    assert.equal(analytics.rows[0].hi,50);
    assert.equal(analytics.from,'2019-01-04');assert.equal(analytics.context_from,'2018-12-07');
    assert.equal(await wellness.listWellnessAnalytics(athleteId,{days:'366'}),null);
    assert.equal(await wellness.listWellnessAnalytics(athleteId,{days:'7',through:'2020-02-30'}),null);
    const exp=await privacy.getAthleteDataExportSource(athleteId);
    assert.equal(exp.journal.garmin_wellness_observations.length,3);
    const coach=await privacy.getAthleteDataExportSource(athleteId,{includeWellness:false});
    assert.deepEqual(coach.journal.garmin_wellness_observations,[]);
    const supplementClient={accountFingerprint:async()=>fp,readWellnessDaily:async({from,to,families})=>{
      assert.deepEqual(families,['daily_summary']);
      return {status:'PASS',observations:[
        {date:from,family:'daily_summary',variant:'default',field:'restingHeartRate',metric:'resting_hr',unit:'bpm',values:[99]},
        {date:from,family:'daily_summary',variant:'default',field:'movement.steps.value',metric:'steps',unit:'count',values:[123]}
      ],coverage:wellnessDays(from,to).map(date=>({date,family:'daily_summary',status:'DATA'}))};
    }};
    const supplement=(mode,opts={})=>runWellnessImport({db,athleteId,mode,start:first,target:first,today,enabled:true,families:['daily_summary'],clientFactory:async()=>supplementClient,...opts});
    const preview=await supplement('inspect');
    assert.equal(preview.status,'PASS');assert.equal(preview.would_add_fields,1);assert.equal(preview.preserved_fields,1);
    assert.deepEqual(await wellness.listWellness(athleteId,{from:first,through:'2020-01-03'}),before);
    const enriched=await supplement('enrich');assert.equal(enriched.status,'PASS');assert.equal(enriched.added_fields,1);assert.equal(enriched.preserved_fields,1);
    const enrichedData=await wellness.listWellness(athleteId,{from:first,through:'2020-01-03'});
    assert.deepEqual(enrichedData.sync,before.sync);assert.deepEqual(enrichedData.coverage,before.coverage);
    assert.equal(enrichedData.observations.find(r=>r.local_date===first&&r.source_field==='restingHeartRate').value,50);
    assert.equal(enrichedData.observations.find(r=>r.source_field==='movement.steps.value').value,123);
    assert.equal((await supplement('enrich')).added_fields,0);
    const failed=await supplement('enrich',{clientFactory:async()=>({...supplementClient,readWellnessDaily:async()=>({status:'HOLD',reason:'WELLNESS_TRANSPORT'})})});
    assert.equal(failed.reason,'WELLNESS_TRANSPORT');
    assert.deepEqual(await wellness.listWellness(athleteId,{from:first,through:'2020-01-03'}),enrichedData);
    assert.equal((await supplement('inspect',{target:'2020-01-04',clientFactory:()=>assert.fail('beyond checkpoint')})).reason,'WELLNESS_ENRICHMENT_RANGE');
    const denied=await run({target:'2020-01-04',today:'2020-01-06',clientFactory:async()=>({accountFingerprint:async()=>'f'.repeat(64),readWellnessDaily:()=>assert.fail('wrong account')})});
    assert.equal(denied.reason,'WELLNESS_ACCOUNT_MISMATCH');
    assert.equal((await run({target:'2020-01-04',today:'2020-01-06',clientFactory:()=>assert.fail('HOLD must not contact provider')})).reason,'WELLNESS_HOLD');
    assert.equal((await resumeWellnessHold({db,athleteId,reason:'WELLNESS_ACCOUNT_MISMATCH',confirmed:true})).status,'PASS');
    await controlGarminSync({db,athleteId,action:'arm',expectedState:'disabled',checkpoint:first+':'+first,confirmed:true});
    const daily=await run({mode:'daily',today:'2020-01-06'});
    assert.equal(daily.status,'PASS');assert.equal(daily.changed_fields,1);
    const after=await wellness.listWellness(athleteId,{from:first,through:'2020-01-04'});
    assert.equal(after.observations.length,5);assert.equal(after.sync.through_date,'2020-01-04');
    const supplementMonth=await run({mode:'enrich',start:'2020-01-02',target:'2020-01-03',families:['daily_summary'],clientFactory:async()=>({...client,readWellnessDaily:async({from,to})=>({status:'PASS',observations:[
      {date:from,family:'daily_summary',variant:'default',field:'movement.steps.value',metric:'steps',unit:'count',values:[123,125]},
      {date:to,family:'daily_summary',variant:'default',field:'movement.steps.value',metric:'steps',unit:'count',values:[125]}
    ],coverage:wellnessDays(from,to).map(date=>({date,family:'daily_summary',status:'DATA'}))})})});
    assert.equal(supplementMonth.status,'PASS');
    const long=await wellness.listWellnessLongitudinal(athleteId,{years:'3'});
    assert.equal(long.from,'2018-01-01');assert.equal(long.through,'2020-01-04');
    const hr=long.rows.find(r=>r.metric_code==='resting_hr'),steps=long.rows.find(r=>r.metric_code==='steps');
    assert.equal(hr.month,'2020-01');assert.equal(hr.valid_days,4);assert.equal(hr.mean,50);assert.equal(hr.sd,0);
    assert.equal(steps.valid_days,2);assert.equal(steps.ambiguous_days,1);assert.equal(steps.mean,124);assert.equal(steps.sd,1);
    assert.equal(await wellness.listWellnessLongitudinal(athleteId,{years:'7'}),null);
    const foreign=await wellness.listWellnessLongitudinal('unbound-synthetic-other',{years:'1',through:'2020-01-04'});assert.equal(foreign.rows.length,0);
  }finally{await privacy.deleteAthleteData(athleteId,'operator:test');}
  for(const table of ['garmin_wellness_observations','garmin_wellness_coverage','garmin_wellness_sync']){
    const [r]=await db.query('SELECT count(*)::int AS n FROM '+table+' WHERE athlete_id=?',[athleteId]);assert.equal(r.n,0);
  }
});
