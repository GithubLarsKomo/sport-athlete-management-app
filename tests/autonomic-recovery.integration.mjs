import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {loadConfig} from '../src/config.mjs';
import {createDatabase} from '../src/persistence/db.mjs';
import {createRecoveryRepository} from '../src/persistence/recovery-repository.mjs';
import {normalizeRecovery} from '../src/domain/recovery-sync.mjs';
const db=createDatabase(loadConfig()),repo=createRecoveryRepository(db);
test.after(async()=>db.close());
test('owner-bound completed recovery, replay, conflict, isolation and no training mutation',{skip:process.env.JSONB_CI_LEGACY_SCHEMA==='1'},async()=>{
 const owner='ab-it-'+randomUUID(),other='ab-it-'+randomUUID(),id=randomUUID();
 const p={schema_version:1,session_uuid:id,source:'autonomic_balance',started_at:'2026-01-01T22:30:00.000Z',timezone:'Europe/Berlin',active_seconds:180,breaths_per_minute:6,inhale_fraction:.4,ritual:'evening',mode:'breathing',outcome:'completed'};
 try{
  await db.query('INSERT INTO athletes(id,auth_subject) VALUES (?,?),(?,?)',[owner,owner,other,other]);
  await db.query("INSERT INTO app_principals(auth_subject,role,athlete_id) VALUES (?,'athlete',?),(?,'athlete',?)",[owner,owner,other,other]);
  assert.equal(await repo.recoveryOwnerReady(owner),true);
  assert.equal(await repo.saveRecoverySession('unknown',normalizeRecovery(p)),null);
  const first=await repo.saveRecoverySession(owner,normalizeRecovery(p));assert.equal(first.idempotent,false);
  const replay=await repo.saveRecoverySession(owner,normalizeRecovery(p));assert.equal(replay.idempotent,true);
  assert.deepEqual(await repo.saveRecoverySession(owner,normalizeRecovery({...p,active_seconds:300})),{conflict:true});
  const args={from:'2026-01-01',through:'2026-01-07',limit:50};
  const rows=await repo.listRecoverySessions(owner,args);assert.equal(rows.session_count,1);assert.equal(rows.active_seconds,180);assert.equal(rows.rows[0].session_uuid,id);
  assert.equal((await repo.listRecoverySessions(other,args)).session_count,0);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM completed_sessions WHERE athlete_id=?',[owner]))[0].n,0);
  await db.query('UPDATE app_principals SET active=FALSE WHERE auth_subject=?',[owner]);assert.equal(await repo.recoveryOwnerReady(owner),false);assert.equal(await repo.saveRecoverySession(owner,normalizeRecovery(p)),null);
 }finally{await db.query('DELETE FROM app_principals WHERE auth_subject IN (?,?)',[owner,other]);await db.query('DELETE FROM athletes WHERE id IN (?,?)',[owner,other]);}
});
