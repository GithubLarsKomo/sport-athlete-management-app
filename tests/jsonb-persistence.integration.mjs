import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {loadConfig} from '../src/config.mjs';
import {createDatabase} from '../src/persistence/db.mjs';
import {createActivityRepository} from '../src/persistence/activity-repository.mjs';

const db=createDatabase(loadConfig());
const repository=createActivityRepository(db);
test.after(async()=>db.close());

test('explicit text casts preserve JSONB shapes, SQL NULL, JSON null and serialized TEXT',async()=>{
  const object={duration_s:1800,label:'synthetic',nested:{values:[1,null,2]}};
  const array=[{elapsed_ms:0,heart_rate_bpm:120},{elapsed_ms:1000,heart_rate_bpm:122}];
  const text=JSON.stringify({version:1,first:'2021-01-01',through:'2021-01-07'});
  const [row]=await db.query(`SELECT jsonb_typeof(?::text::jsonb) AS object_kind,
      ?::text::jsonb AS object_value,
      jsonb_typeof(?::text::jsonb) AS array_kind,
      jsonb_array_length(?::text::jsonb) AS array_length,
      ?::text::jsonb AS array_value,
      (?::text::jsonb IS NULL) AS sql_null,
      jsonb_typeof(?::text::jsonb) AS json_null,
      ?::text AS cursor_text`,
    [JSON.stringify(object),JSON.stringify(object),JSON.stringify(array),JSON.stringify(array),JSON.stringify(array),null,'null',text]);
  assert.equal(row.object_kind,'object');
  assert.deepEqual(row.object_value,object);
  assert.equal(row.array_kind,'array');
  assert.equal(row.array_length,2);
  assert.deepEqual(row.array_value,array);
  assert.equal(row.sql_null,true);
  assert.equal(row.json_null,'null');
  assert.equal(row.cursor_text,text);
});

test('legacy and native JSONB journal evidence have identical logical API fields',{skip:process.env.JSONB_CI_LEGACY_SCHEMA!=='1'?'legacy fixture requires explicit 012 phase':false},async()=>{
  const [ledger]=await db.query('SELECT count(*)::int AS n FROM schema_migrations');
  assert.equal(ledger.n,12,'LEGACY_FIXTURE_REQUIRES_012');
  const athlete='jsonb-it-'+randomUUID(),activity=randomUUID(),source=randomUUID();
  const summary={duration_s:1800,distance_m:7500,avg_hr_bpm:140};
  const samples=[{elapsed_ms:0,heart_rate_bpm:140}];
  const intervals=[{duration_s:1800}];
  const deviations=['other'];
  const rollback=new Error('JSONB_FIXTURE_ROLLBACK');
  await assert.rejects(db.transaction(async tx=>{
    await tx.query('INSERT INTO athletes(id,auth_subject) VALUES (?,?)',[athlete,athlete]);
    await tx.query("INSERT INTO activities(id,athlete_id,activity_type,started_at,duration_s,distance_m,canonical_source,canonical_summary_json) VALUES (?,?,'rowing',CURRENT_TIMESTAMP,1800,7500,'garmin',to_jsonb(?::text))",[activity,athlete,JSON.stringify(summary)]);
    await tx.query("INSERT INTO activity_sources(id,activity_id,athlete_id,provider,raw_sha256,summary_json,intervals_json,samples_json,raw_payload_json) VALUES (?,?,?,'garmin',?,to_jsonb(?::text),to_jsonb(?::text),to_jsonb(?::text),to_jsonb(?::text))",[source,activity,athlete,'a'.repeat(64),JSON.stringify(summary),JSON.stringify(intervals),JSON.stringify(samples),JSON.stringify({synthetic:true})]);
    await tx.query("INSERT INTO activity_journal_entries(activity_id,athlete_id,deviations_json) VALUES (?,?,to_jsonb(?::text))",[activity,athlete,JSON.stringify(deviations)]);
    const [legacyShape]=await tx.query("SELECT jsonb_typeof(canonical_summary_json) AS kind FROM activities WHERE id=?",[activity]);
    assert.equal(legacyShape.kind,'string');
    const before=await repository.getJournalActivity(athlete,activity,tx);
    assert.deepEqual(before.canonical_summary,summary);
    assert.deepEqual(before.sources[0].samples,samples);
    assert.deepEqual(before.sources[0].intervals,intervals);
    assert.deepEqual(before.journal.deviations,deviations);
    // Simulate native writer on this disposable fixture, not a production migration.
    await tx.query("UPDATE activities SET canonical_summary_json=?::text::jsonb WHERE id=?",[JSON.stringify(summary),activity]);
    await tx.query("UPDATE activity_sources SET summary_json=?::text::jsonb,intervals_json=?::text::jsonb,samples_json=?::text::jsonb,raw_payload_json=?::text::jsonb WHERE id=?",[JSON.stringify(summary),JSON.stringify(intervals),JSON.stringify(samples),JSON.stringify({synthetic:true}),source]);
    await tx.query("UPDATE activity_journal_entries SET deviations_json=?::text::jsonb WHERE activity_id=?",[JSON.stringify(deviations),activity]);
    const [native]=await tx.query("SELECT jsonb_typeof(a.canonical_summary_json) AS object_kind,jsonb_array_length(s.samples_json) AS samples,jsonb_array_length(j.deviations_json) AS deviations FROM activities a JOIN activity_sources s ON s.activity_id=a.id JOIN activity_journal_entries j ON j.activity_id=a.id WHERE a.id=?",[activity]);
    assert.deepEqual({...native},{object_kind:'object',samples:1,deviations:1});
    const after=await repository.getJournalActivity(athlete,activity,tx);
    assert.deepEqual(after.canonical_summary,before.canonical_summary);
    assert.deepEqual(after.sources[0].summary,before.sources[0].summary);
    assert.deepEqual(after.sources[0].samples,before.sources[0].samples);
    assert.deepEqual(after.sources[0].intervals,before.sources[0].intervals);
    assert.deepEqual(after.journal,before.journal);
    throw rollback;
  }),error=>error===rollback);
  const [remaining]=await db.query('SELECT count(*)::int AS n FROM athletes WHERE id=?',[athlete]);
  assert.equal(remaining.n,0);
});
