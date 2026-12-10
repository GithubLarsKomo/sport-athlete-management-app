import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomInt, createHash } from 'node:crypto';
import { loadConfig } from '../src/config.mjs';
import { createDatabase } from '../src/persistence/db.mjs';
import { createRepository } from '../src/persistence/repository.mjs';
import { createActivityRepository } from '../src/persistence/activity-repository.mjs';
import { createDataExportRepository } from '../src/persistence/data-export-repository.mjs';
import { importGarminPilot } from '../src/persistence/garmin-import.mjs';

const db=createDatabase(loadConfig());
const athletes=createRepository(db);
const journal=createActivityRepository(db);
const privacy=createDataExportRepository(db);
test.after(async()=>db.close());
async function athlete() {
  const id='garmin-it-'+randomUUID();
  await athletes.ensureAthlete({subject:id,athleteId:id,email:null,displayName:'Synthetic Garmin Athlete'});
  return id;
}
const cloud=()=>String(randomInt(1000000000,2000000000));
const hash=()=>createHash('sha256').update(randomUUID()).digest('hex');
function source(id=cloud(), overrides={}) {
  const startedAt='2026-09-10T12:00:00.000Z';
  return {provider:'garmin',activityType:'indoor_rowing',externalActivityId:'fit:'+randomUUID(),
    startedAt,endedAt:'2026-09-10T12:30:00.000Z',durationS:1800,distanceM:7500,
    rawSha256:hash(),summary:{duration_s:1800,distance_m:7500,avg_hr_bpm:140},intervals:[],samples:[],
    rawPayload:{garmin_connect_activity_id:id,ingestion:'garmin_personal_api'},...overrides};
}
function options(athleteId, incoming, apply=true) {
  const referenceId=incoming.rawPayload.garmin_connect_activity_id;
  return {db,athleteId,referenceId,apply,client:{listPage:async()=>[referenceId],downloadFit:async()=>incoming}};
}
async function counts(id) {
  const tables=['activities','activity_sources','activity_import_cursors','audit_log','completed_sessions'];
  const r={};
  for(const t of tables)r[t]=Number((await db.query('SELECT COUNT(*)::int AS n FROM '+t+' WHERE athlete_id=?',[id]))[0].n);
  return r;
}
test('preview executes real import path but rolls back every write; repeat apply is idempotent',async()=>{
  const id=await athlete(), a=source(), before=await counts(id);
  const p=await importGarminPilot(options(id,a,false));
  assert.deepEqual(p,{status:'PASS',mode:'preview',disposition:'created',committed:false});
  assert.deepEqual(await counts(id),before);
  const first=await importGarminPilot(options(id,a));
  assert.deepEqual(first,{status:'PASS',mode:'apply',disposition:'created',committed:true});
  const after=await counts(id);
  assert.equal(after.activities,1);assert.equal(after.activity_sources,1);assert.equal(after.activity_import_cursors,1);
  assert.equal(after.completed_sessions,before.completed_sessions);
  const repeated=await importGarminPilot(options(id,a));
  assert.equal(repeated.disposition,'exact_duplicate');
  assert.deepEqual(await counts(id),after);
  const rows=await journal.listJournal(id);
  assert.equal(rows[0].sources[0].garmin_connect_activity_id,a.rawPayload.garmin_connect_activity_id);
  assert.equal(rows[0].completed_session_id,null);
});
test('existing identical manual FIT gains cloud identity only; preview leaves it untouched',async()=>{
  const id=await athlete(), a=source();
  await journal.ingestActivity(id,{...a,rawPayload:{filename:'manual.fit'}},id);
  const rawBefore=(await db.query('SELECT raw_payload_json FROM activity_sources WHERE athlete_id=?',[id]))[0].raw_payload_json;
  const before=await counts(id);
  const p=await importGarminPilot(options(id,a,false));
  assert.equal(p.disposition,'linked_existing');
  assert.deepEqual(await counts(id),before);
  assert.equal((await journal.listJournal(id))[0].sources[0].garmin_connect_activity_id,null);
  assert.equal((await importGarminPilot(options(id,a))).disposition,'linked_existing');
  const after=await counts(id);
  assert.equal(after.activities,1);assert.equal(after.activity_sources,1);
  assert.equal((await journal.listJournal(id))[0].sources[0].garmin_connect_activity_id,a.rawPayload.garmin_connect_activity_id);
  const raw=(await db.query('SELECT raw_payload_json FROM activity_sources WHERE athlete_id=?',[id]))[0].raw_payload_json;
  assert.deepEqual(raw,rawBefore);
  const decoded=typeof raw==='string'?JSON.parse(raw):raw;
  assert.equal(decoded.filename,'manual.fit');
  assert.equal((await importGarminPilot(options(id,a))).disposition,'exact_duplicate');
});
test('same cloud ID or native identity with changed hash rejects and rolls back',async()=>{
  const id=await athlete(), a=source();
  await importGarminPilot(options(id,a));
  const before=await counts(id);
  await assert.rejects(importGarminPilot(options(id,{...a,rawSha256:hash()})),{message:'SOURCE_REVISION_CONFLICT'});
  await assert.rejects(importGarminPilot(options(id,source(cloud(),{externalActivityId:a.externalActivityId}))),{message:'SOURCE_REVISION_CONFLICT'});
  await assert.rejects(importGarminPilot(options(id,source(cloud(),{rawSha256:a.rawSha256}))),{message:'SOURCE_REVISION_CONFLICT'});
  assert.deepEqual(await counts(id),before);
});
test('unknown account reference and inactive athlete stop without writes',async()=>{
  const id=await athlete(), a=source(), before=await counts(id);
  let downloads=0;
  const opts=options(id,a);
  opts.client={listPage:async()=>[],downloadFit:async()=>{downloads++;return a;}};
  await assert.rejects(importGarminPilot(opts),{message:'ACCOUNT_REFERENCE_NOT_FOUND'});
  assert.equal(downloads,0);
  assert.deepEqual(await counts(id),before);
  await db.query('UPDATE athletes SET active=FALSE WHERE id=?',[id]);
  await assert.rejects(importGarminPilot(options(id,a)),{message:'ATHLETE_NOT_ACTIVE'});
});
test('same cloud ID cannot be assigned to another athlete',async()=>{
  const first=await athlete(), second=await athlete(), a=source();
  await importGarminPilot(options(first,a));
  const before=await counts(second);
  await assert.rejects(importGarminPilot(options(second,a)),{message:'CLOUD_ATHLETE_CONFLICT'});
  assert.deepEqual(await counts(second),before);
});
test('distinct overlapping Garmin activities are review candidates, not auto-merged',async()=>{
  const id=await athlete();
  await importGarminPilot(options(id,source()));
  assert.equal((await importGarminPilot(options(id,source()))).disposition,'review');
  assert.equal((await counts(id)).activities,2);
});
test('one complementary Concept2 source still merges with Garmin; no automatic subjective finalization',async()=>{
  const id=await athlete(), a=source();
  await journal.ingestActivity(id,{...a,provider:'concept2',externalActivityId:'c2:'+randomUUID(),rawSha256:hash(),rawPayload:{},summary:{duration_s:1800,distance_m:7500,avg_power_w:200}},id);
  assert.equal((await importGarminPilot(options(id,a))).disposition,'auto_merged');
  const rows=await journal.listJournal(id);
  assert.equal(rows.length,1);assert.equal(rows[0].sources.length,2);
  assert.equal(rows[0].completed_session_id,null);
});
test('cloud provenance appears in athlete export and is removed with existing privacy deletion',async()=>{
  const id=await athlete(), a=source();
  await importGarminPilot(options(id,a));
  const data=await privacy.getAthleteDataExportSource(id);
  assert.equal(data.journal.activity_sources[0].garmin_connect_activity_id,a.rawPayload.garmin_connect_activity_id);
  assert.equal('raw_payload_json' in data.journal.activity_sources[0],false);
  assert.equal((await privacy.deleteAthleteData(id,'operator:test')).deleted,true);
  assert.equal((await counts(id)).activity_sources,0);
  assert.equal((await counts(id)).activity_import_cursors,0);
});
