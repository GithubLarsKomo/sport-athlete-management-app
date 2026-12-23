import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {loadConfig} from '../src/config.mjs';
import {createDatabase} from '../src/persistence/db.mjs';
import {createRepository} from '../src/persistence/repository.mjs';
import {createActivityRepository} from '../src/persistence/activity-repository.mjs';
const db=createDatabase(loadConfig());
const athleteId='c2-it-'+randomUUID();
const repo=Object.assign(createRepository(db),createActivityRepository(db));
const config={athleteId,accessToken:'synthetic',expectedUserId:'7'};
const row={id:123,user_id:7,type:'rower',date_utc:'2026-12-20 07:00:00',time:35999,distance:15000};
test.after(async()=>db.close());
test('Concept2 shared transaction: probe, bootstrap, exact replay, conflict and busy lock',async()=>{
  await repo.ensureAthlete({subject:athleteId,athleteId,email:null,displayName:'Synthetic C2'});
  const opts={athleteId,config,fetchResults:async()=>[row],now:()=>new Date('2026-12-23T12:00:00Z')};
  const snapshot=async()=>{
    const [n]=await db.query("SELECT COUNT(*)::int AS n FROM activity_sources WHERE athlete_id=? AND provider='concept2'",[athleteId]);
    return {n:n.n,cursor:await repo.getImportCursor(athleteId,'concept2')};
  };
  assert.deepEqual(await snapshot(),{n:0,cursor:null});
  assert.equal((await repo.syncConcept2({...opts,mode:'probe'})).status,'PASS');
  assert.deepEqual(await snapshot(),{n:0,cursor:null});
  const first=await repo.syncConcept2({...opts,mode:'bootstrap'});
  assert.equal(first.status,'PASS');assert.equal(first.dispositions.created,1);
  const saved=await snapshot();assert.equal(saved.n,1);
  const second=await repo.syncConcept2({...opts,mode:'daily'});
  assert.equal(second.status,'PASS');assert.equal(second.dispositions.exact_duplicate,1);
  assert.deepEqual(await snapshot(),saved);
  const conflict=await repo.syncConcept2({...opts,mode:'daily',fetchResults:async()=>[{...row,distance:15001}]});
  assert.equal(conflict.status,'HOLD');assert.deepEqual(await snapshot(),saved);
  await db.withConcept2Exclusive(athleteId,async()=>{
    await assert.rejects(repo.syncConcept2({...opts,mode:'daily'}),/sync_busy/);
  });
  assert.deepEqual(await snapshot(),saved);
});
