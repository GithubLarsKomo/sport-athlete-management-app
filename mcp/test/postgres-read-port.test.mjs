import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../src/persistence/db.mjs';
import { createMcpReadRepository } from '../../src/persistence/mcp-read-repository.mjs';
// Only the dedicated CI-created database is accepted. Never use an existing app DB.
const url=process.env.MCP_FIXTURE_DATABASE_URL;
test('PostgreSQL fixture: owner-only range, actual read-only transaction, no mutation', {skip:!url}, async()=>{
 assert.equal(url,'postgresql://mcp_fixture:mcp_fixture_ci@127.0.0.1:5432/mcp_fixture');
 const db=createDatabase({db:{url,poolMax:1}});
 try{
  await db.query("CREATE TABLE app_principals(auth_subject text PRIMARY KEY, role text, athlete_id text, active boolean)");
  await db.query("CREATE TABLE performance_tests(id text PRIMARY KEY, athlete_id text, protocol_id text, protocol_version int, modality text, status text, scheduled_at timestamptz, performed_at timestamptz, protocol_snapshot_json jsonb, result_json jsonb, created_at timestamptz)");
  await db.query("INSERT INTO app_principals VALUES ('owner','athlete','a',true),('other','athlete','b',true),('coach','coach',NULL,true)");
  await db.query("INSERT INTO performance_tests VALUES ('a1','a','synthetic-inside',1,'rowerg','completed','2026-12-21T10:00:00Z',NULL,'{}','{}',now()),('a2','a','synthetic-outside',1,'rowerg','completed','2026-12-22T00:00:00Z',NULL,'{}','{}',now()),('b1','b','synthetic-other',1,'rowerg','completed','2026-12-21T10:00:00Z',NULL,'{}','{}',now())");
  const checked={transaction:fn=>db.transaction(conn=>fn({query:async(sql,params)=>{
   const result=await conn.query(sql,params);
   if(sql.startsWith('SET TRANSACTION')){
    const r=await conn.query('SHOW transaction_read_only');
    assert.equal(r[0].transaction_read_only,'on');
   }
   return result;
  }}))};
  const repo=createMcpReadRepository(checked,{ownerSubject:'owner'});
  assert.equal((await repo.lookupExistingOwner('owner')).athleteId,'a');
  assert.equal(await repo.lookupExistingOwner('other'),null);
  const range={from:'2026-12-21T00:00:00Z',to:'2026-12-22T00:00:00Z',limit:10};
  assert.deepEqual((await repo.listPerformanceTestsInRange('owner',range)).map(x=>x.protocol_id),['synthetic-inside']);
  await assert.rejects(repo.listPerformanceTestsInRange('other',range));
  await db.query("UPDATE app_principals SET active=false WHERE auth_subject='owner'");
  assert.equal(await repo.lookupExistingOwner('owner'),null);
  await assert.rejects(repo.listPerformanceTestsInRange('owner',range));
  assert.equal(Number((await db.query('SELECT count(*) AS n FROM performance_tests'))[0].n),3);
 }finally{await db.close();}
});
