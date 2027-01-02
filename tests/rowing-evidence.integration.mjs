import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {loadConfig} from '../src/config.mjs';
import {createDatabase} from '../src/persistence/db.mjs';
import {createRepository} from '../src/persistence/repository.mjs';
import {createActivityRepository} from '../src/persistence/activity-repository.mjs';
import {normalizeRp3Csv,normalizeConcept2Result} from '../src/domain/activity-import.mjs';
const db=createDatabase(loadConfig()),repo=Object.assign(createRepository(db),createActivityRepository(db));
test.after(()=>db.close());
test('existing PG source projection is bounded, athlete-scoped and import replay does not duplicate or change raw identity',async()=>{
 const owner='rowing-it-'+randomUUID(),other='rowing-it-'+randomUUID();
 for(const athleteId of [owner,other])await repo.ensureAthlete({subject:athleteId,athleteId,email:null,displayName:'Synthetic fixture'});
 const incoming=normalizeRp3Csv('timestamp,seconds,distance,watts,spm,hr\n2027-01-01T10:00:00Z,0,0,100,24,130\n2027-01-01T10:00:02Z,2,10,120,25,132');
 const created=await repo.ingestActivity(owner,incoming,owner),id=created.activity.id;
 const before=await repo.getRowingEvidence(owner,id);
 assert.equal(before.sources.length,1);assert.equal(before.sources[0].raw_sha256,incoming.rawSha256);assert.equal(before.sources[0].samples.length,2);
 assert.equal(Object.hasOwn(before.sources[0],'raw_payload_json'),false);
 assert.equal(await repo.getRowingEvidence(other,id),null);assert.equal((await repo.getRowingCoverage(other)).length,0);
 const coverage=await repo.getRowingCoverage(owner);assert.equal(coverage[0].sources,1);assert.equal(coverage[0].with_stored_samples,1);assert.equal(coverage[0].with_power,1);assert.equal(coverage[0].with_rate,1);assert.equal(coverage[0].with_hr,1);
 const replay=await repo.ingestActivity(owner,incoming,owner);assert.equal(replay.disposition,'exact_duplicate');assert.equal(replay.activity.id,id);
 assert.deepEqual(await repo.getRowingEvidence(owner,id),before);
});

test('rower coverage excludes BikeErg and projects only the stored C2 account identity',async()=>{
 const owner='rowing-it-'+randomUUID();await repo.ensureAthlete({subject:owner,athleteId:owner,email:null,displayName:'Synthetic fixture'});
 const row={id:100001,user_id:7,type:'rower',date_utc:'2027-01-01 10:00:00',time:600,distance:300,rest_time:0,workout_type:'JustRow'};
 const c2=await repo.ingestActivity(owner,normalizeConcept2Result(row),owner);
 await repo.ingestActivity(owner,normalizeConcept2Result({...row,id:100002,type:'bike',date_utc:'2027-01-01 12:00:00'}),owner);
 const evidence=await repo.getRowingEvidence(owner,c2.activity.id);
 assert.equal(evidence.sources[0].provider_user_id,'7');assert.equal(Object.hasOwn(evidence.sources[0],'raw_payload_json'),false);
 const coverage=await repo.getRowingCoverage(owner);assert.equal(coverage.length,1);assert.equal(coverage[0].provider,'concept2');assert.equal(coverage[0].sources,1);
});
