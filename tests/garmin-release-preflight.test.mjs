import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,chmod,symlink,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ledgerStatus,localManifest,validateManifest,summarizeBinding,probeTarget} from '../scripts/garmin-release-preflight.mjs';
import {readProductionGarminKey} from '../src/domain/garmin-production-key.mjs';
test('ledger prefix only, hash drift, unknown migration, malformed manifest',async()=>{
  const m=await localManifest(),actual=m.map(x=>({migration_name:x.name,sha256:x.sha}));
  assert.equal(ledgerStatus(m,actual),'CURRENT');
  assert.equal(ledgerStatus(m,actual.slice(0,-1)),'PENDING');
  assert.equal(ledgerStatus(m,[{...actual[0],sha256:'f'.repeat(64)}]),'DRIFT');
  assert.equal(ledgerStatus(m,[...actual,actual[0]]),'DRIFT');
  assert.throws(()=>validateManifest(m.slice(1)));
});
test('lag and state are minimized; missing, malformed and future checkpoint never valid',()=>{
  const now=new Date('2026-12-10T12:00:00Z'),row={sync_state:'ready',sync_state_changed_at:'2026-12-10T11:00:00Z'};
  const cp=through=>({cursor_value:JSON.stringify({version:1,first:'2026-12-01',through})});
  assert.deepEqual(summarizeBinding(row,cp('2026-12-07'),now),{state:'ready',checkpoint:'valid',closed_day_lag:1,state_age_minutes:60});
  assert.equal(summarizeBinding(row,cp('2026-12-09'),now).checkpoint,'invalid');
  assert.equal(summarizeBinding(row,cp('2026-12-32'),now).checkpoint,'invalid');
  assert.equal(summarizeBinding(row,null,now).checkpoint,'missing');
});
test('production secret requires owner-only regular file, no symlink, bounded read',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'garmin-key-'));
  try{
    const path=join(dir,'key');await writeFile(path,'synthetic-key\n',{mode:0o400});
    assert.equal(await readProductionGarminKey(path),'synthetic-key');
    await chmod(path,0o644);await assert.rejects(readProductionGarminKey(path),{message:'KEY_FILE_POLICY'});
    await chmod(path,0o400);const link=join(dir,'link');await symlink(path,link);await assert.rejects(readProductionGarminKey(link),{message:'KEY_FILE_UNAVAILABLE'});
    const large=join(dir,'large');await writeFile(large,'x'.repeat(8193),{mode:0o400});await assert.rejects(readProductionGarminKey(large),{message:'KEY_FILE_POLICY'});
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('target probe sets read-only snapshot before reads and stops on wrong target or pending migrations',async()=>{
  const manifest=await localManifest(),calls=[];
  const target={db:'sport_athlete',role:'sport_athlete_app',version:180006,replica:false,rolsuper:false,rolcreaterole:false,rolcreatedb:false,rolreplication:false,rolbypassrls:false};
  const mock=(override={})=>({begin:fn=>fn({unsafe:async query=>{
    calls.push(query);
    if(query.startsWith('SELECT current_database'))return [{...target,...override}];
    if(query.includes('FROM pg_tables'))return [{tablename:'schema_migrations'}];
    if(query.includes('FROM public.schema_migrations'))return [{migration_name:manifest[0].name,sha256:manifest[0].sha}];
    if(query.startsWith('SET '))return [];
    throw Error('unexpected query');
  }})});
  assert.deepEqual(await probeTarget(mock({rolsuper:true}),manifest,'private-id'),{status:'HOLD',reason:'TARGET_MISMATCH'});
  assert.equal(calls[0],'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
  assert.equal(calls.length,3);
  calls.length=0;
  const r=await probeTarget(mock(),manifest,'private-id');
  assert.equal(r.status,'PREPARATION_REQUIRED');assert.equal(r.reason,'MIGRATIONS_PENDING');
  assert.equal(r.applied_migrations,1);assert.doesNotMatch(JSON.stringify(r),/private-id/);
});
