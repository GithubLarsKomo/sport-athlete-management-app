import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {buildRp3PairedImportCandidate,compareRp3PrivateOracle} from '../src/domain/rp3-paired-import-candidate.mjs';
import {pairedFixture,privateOracle} from './fixtures/rp3-paired-synthetic.mjs';
const exec=promisify(execFile);
test('native offline projection preserves work/rest, exact stroke identity, raw hash and unsupported units',async()=>{
 const b=pairedFixture(),c=await buildRp3PairedImportCandidate(b,1),n=c.incoming;
 assert.equal(c.canonical_import_allowed,false);assert.equal(c.provider_authorization_verified,false);
 assert.equal(n.durationS,4);assert.equal(n.distanceM,10);assert.equal(Date.parse(n.endedAt)-Date.parse(n.startedAt),6000);
 assert.deepEqual(n.samples.map(s=>s.interval_distance_m),[5,10]);assert.deepEqual(n.samples.map(s=>s.interval_id),[4,4]);assert.deepEqual(n.samples.map(s=>s.interval_number),[0,0]);assert.ok(n.samples.every(s=>n.intervals.some(i=>i.id===s.interval_id&&i.number===s.interval_number)));assert.equal(n.samples[1].distance_per_stroke_m,5);
 assert.equal(Object.hasOwn(n.samples[0],'power_w'),false);assert.equal(Object.hasOwn(n.samples[0],'curve_data'),false);
 assert.deepEqual(n.rawPayload,b);assert.equal(n.rawSha256,(await buildRp3PairedImportCandidate({strokes:b.strokes,...b},1)).incoming.rawSha256);
 assert.equal(compareRp3PrivateOracle(c,privateOracle(b)).status,'PASS_PRIVATE_FORMAT');
 assert.equal(compareRp3PrivateOracle(c,{...privateOracle(b),work_distance_m:11}).status,'HOLD');
 await assert.rejects(buildRp3PairedImportCandidate(b,2),/RP3_PAIRED_IDENTITY/);
});
test('operator runner emits booleans only and fails closed on bad oracle and symlink',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'rp3-fixture-'));
 try{const b=pairedFixture(),file=join(dir,'private.json'),oracle=join(dir,'oracle.json'),link=join(dir,'link.json');
 await writeFile(file,JSON.stringify(b));await writeFile(oracle,JSON.stringify(privateOracle(b)));await symlink(file,link);
 const opts={env:{...process.env,RP3_PRIVATE_ACCEPTANCE_CONFIRM:'LOCAL_READ_ONLY',RP3_EXPECTED_OWNER_ID:'1'}};
 const a=await exec(process.execPath,['scripts/rp3-paired-private-acceptance.mjs',file,oracle],opts);
 const report=JSON.parse(a.stdout.split('\n')[0]);assert.equal(report.status,'PASS_PRIVATE_FORMAT');assert.equal(report.canonical_import_allowed,false);assert.equal(Object.values(report.checks).every(Boolean),true);assert.ok(!a.stdout.includes('curve_data'));assert.ok(!a.stdout.includes('work_distance_m'));
 await assert.rejects(exec(process.execPath,['scripts/rp3-paired-private-acceptance.mjs',link,oracle],opts),e=>e.stdout.includes('RP3_PAIRED_PRIVATE_ACCEPTANCE=HOLD'));
 await writeFile(oracle,JSON.stringify({...privateOracle(b),stroke_count:9}));
 await assert.rejects(exec(process.execPath,['scripts/rp3-paired-private-acceptance.mjs',file,oracle],opts),e=>e.stdout.includes('RP3_PAIRED_PRIVATE_ACCEPTANCE=HOLD'));
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('malformed oracle calendar dates cannot qualify by rolling into March',async()=>{
 const b=pairedFixture(),at=Date.parse('2027-03-02T10:00:00Z')/1000;
 b.detail.executed_at_iso8601=new Date(at*1000).toISOString();b.strokes.executed_at=at;
 b.strokes.workout_intervals.forEach((v,i)=>{v.executed_at=at+[0,4,6][i];});
 const c=await buildRp3PairedImportCandidate(b,1),o=privateOracle(b);
 assert.equal(compareRp3PrivateOracle(c,o).status,'PASS_PRIVATE_FORMAT');
 for(const bad of [{...o,started_at:'2027-02-30T10:00:00.000Z'},{...o,ended_at:'2027-02-30T10:00:06Z'}]){
   assert.equal(compareRp3PrivateOracle(c,bad).status,'HOLD');
 }
 b.detail.workout_part_results[0].traveled_distance_millimeters=9999;
 await assert.rejects(buildRp3PairedImportCandidate(b,1),/RP3_STROKE_DISTANCE_EXCEEDS_INTERVAL/);
});
