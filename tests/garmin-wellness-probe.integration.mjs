import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import postgres from 'postgres';
import {loadConfig} from '../src/config.mjs';
import {createDatabase} from '../src/persistence/db.mjs';
import {createRepository} from '../src/persistence/repository.mjs';
import {createDataExportRepository} from '../src/persistence/data-export-repository.mjs';
import {bindGarminAccount,syncGarminWindow} from '../src/persistence/garmin-window-sync.mjs';
import {controlGarminSync} from '../src/persistence/garmin-sync-admin.mjs';
import {runWellnessCapability} from '../src/persistence/garmin-wellness-capability.mjs';

const config=loadConfig(),db=createDatabase(config),repo=createRepository(db),privacy=createDataExportRepository(db);
const sql=postgres(config.db.url,{max:1,connect_timeout:10,connection:{default_transaction_read_only:'on'}});
test.after(async()=>{await sql.end({timeout:5});await db.close();});
const from='2020-01-01',to='2020-01-07';
test('real PG: same lock excludes activity paths in both directions; read-only transaction and no persistent changes',async()=>{
  const athleteId='wellness-'+randomUUID(),fp=createHash('sha256').update(athleteId).digest('hex');
  await repo.ensureAthlete({subject:athleteId,athleteId,email:null,displayName:'Synthetic wellness'});
  const client={accountFingerprint:async()=>fp,listPage:async()=>['12345'],listWindowPage:async()=>[]};
  try{
    await bindGarminAccount({db,client,athleteId,profileDate:from,referenceId:'12345'});
    await syncGarminWindow({db,client,athleteId,profileDate:from,from,to:from,apply:true});
    await controlGarminSync({db,athleteId,action:'arm',expectedState:'disabled',checkpoint:from+':'+from,confirmed:true});
    const before=await privacy.getAthleteDataExportSource(athleteId);
    const run=clientFactory=>runWellnessCapability({sql,athleteId,from,to,enabled:true,clientFactory});
    const competing=await db.withGarminExclusive(athleteId,async()=>{
      const r=await run(()=>assert.fail('provider must not be called'));
      assert.equal(r.reason,'WELLNESS_LOCK_BUSY');
    });
    assert.equal(competing.acquired,true);
    let enter,release;
    const entered=new Promise(r=>enter=r),paused=new Promise(r=>release=r);
    const first=run(async()=>({
      accountFingerprint:async()=>fp,
      probeWellness:async()=>{enter();await paused;return {status:'PASS',families:[]};}
    }));
    try{
      const outcome=await Promise.race([entered.then(()=>null),first]);
      assert.equal(outcome,null,'wellness must hold the actual lock');
      const lock=await db.withGarminExclusive(athleteId,()=>assert.fail('competing activity lock'));
      assert.equal(lock.acquired,false);
      await assert.rejects(controlGarminSync({db,athleteId,action:'disarm',expectedState:'ready',checkpoint:from+':'+from,confirmed:true}),{code:'SYNC_RUNNING'});
    }finally{release();}
    const r=await first;
    assert.equal(r.status,'PASS');assert.equal(r.read_only,true);
    assert.deepEqual(await privacy.getAthleteDataExportSource(athleteId),before);
    const mismatch=await run(async()=>({accountFingerprint:async()=>'f'.repeat(64),probeWellness:()=>assert.fail('mismatch')}));
    assert.equal(mismatch.reason,'WELLNESS_ACCOUNT_MISMATCH');
    assert.deepEqual(await privacy.getAthleteDataExportSource(athleteId),before);
    await sql.begin(async tx=>{
      const [row]=await tx.unsafe('SHOW transaction_read_only');
      assert.equal(row.transaction_read_only,'on');
    });
  }finally{await privacy.deleteAthleteData(athleteId,'operator:test');}
});
