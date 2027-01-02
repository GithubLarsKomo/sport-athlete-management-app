// Explicit operator-only, bounded read-only acceptance; never run on CI or
// production automatically. Output counts/booleans and fixed error codes only.
import {readFile,stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {loadConfig} from '../src/config.mjs';
import {createDatabase} from '../src/persistence/db.mjs';
import {createActivityRepository} from '../src/persistence/activity-repository.mjs';
import {enrichConcept2Source,validRowingActivityId} from '../src/domain/rowing-intelligence.mjs';
import {assertIsolatedRowingTarget} from '../src/domain/rowing-acceptance-guard.mjs';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const guard=()=>{throw Error('ROWING_ACCEPTANCE_GUARD')};
let db,out={status:'HOLD',cases:[]};
try{
 const config=loadConfig(),owner=config.auth.ownerSubject,file=process.argv[2];
 if(process.argv.length!==3||!file||process.env.ROWING_ACCEPTANCE_SCOPE!=='isolated-private'||process.env.ROWING_ACCEPTANCE_CONFIRM!=='READ_ONLY'||!config.personal?.enabled||config.personal.preview||!owner||config.concept2.athleteId!==owner||!config.concept2.strokeReadEnabled||!config.concept2.accessToken||!config.concept2.expectedUserId||config.concept2.baseUrl!=='https://log.concept2.com')guard();
 const size=(await stat(file)).size;if(size<1||size>65536)guard();
 const expected=JSON.parse(await readFile(file,'utf8'));
 if(!Array.isArray(expected)||!expected.length||expected.length>2||new Set(expected.map(x=>x.activity_id)).size!==expected.length||expected.some(x=>!validRowingActivityId(x.activity_id)||!['data','unavailable'].includes(x.expected_status)||!Number.isFinite(x.work_duration_s)||x.work_duration_s<=0||!Number.isFinite(x.work_distance_m)||x.work_distance_m<=0||!Number.isInteger(x.intervals_count)||x.intervals_count<1||x.intervals_count>100))guard();
 db=createDatabase(config);
 const [target]=await db.query("SELECT current_database() AS db,current_user AS role,pg_is_in_recovery() AS replica");
 if(target?.db!=='sport_athlete_rowing_acceptance'||target.role!=='sport_athlete_rowing_reader'||target.replica!==false)guard();
 const [marker]=await db.query("SELECT current_setting('default_transaction_read_only') AS readonly, shobj_description(oid,'pg_database') AS marker FROM pg_database WHERE datname=current_database()");
 assertIsolatedRowingTarget(target,marker);
 const repo=createActivityRepository(db);
 const counts=async()=>hash(await db.query("SELECT (SELECT COUNT(*) FROM activities WHERE athlete_id=?) AS activities,(SELECT COUNT(*) FROM activity_sources WHERE athlete_id=?) AS sources,(SELECT cursor_value FROM activity_import_cursors WHERE athlete_id=? AND provider='concept2' AND cursor_key='updated_after') AS cursor",[owner,owner,owner]));
 const before=await counts();
 out.coverage=await repo.getRowingCoverage(owner);
 for(const [index,x] of expected.entries()){
   const evidence=await repo.getRowingEvidence(owner,x.activity_id);
   if(!evidence||evidence.activity_type!=='indoor_rowing'||evidence.match_state==='review'||evidence.truncated)guard();
   const sources=evidence.sources.filter(s=>s.provider==='concept2');if(sources.length!==1)guard();
   const a=await enrichConcept2Source({source:sources[0],config:config.concept2,athleteId:owner});
   const b=await enrichConcept2Source({source:sources[0],config:config.concept2,athleteId:owner});
   const match=a.enrichment_status===x.expected_status&&Number.isFinite(a.summary.work_duration_s)&&Math.abs(a.summary.work_duration_s-x.work_duration_s)<0.001&&Number.isFinite(a.summary.work_distance_m)&&Math.abs(a.summary.work_distance_m-x.work_distance_m)<0.001&&a.intervals.length===x.intervals_count;
   const replay=a.source_revision===b.source_revision&&a.provider_payload_digest===b.provider_payload_digest&&hash(evidence)===hash(await repo.getRowingEvidence(owner,x.activity_id));
   const qualified=x.expected_status==='unavailable'?a.quality.status==='unavailable':a.quality.status==='qualified';
   out.cases.push({case:index+1,status:a.enrichment_status,quality:a.quality.status,provider_aggregate_match:match,replay_unchanged:replay,qualified});
 }
 out.no_activity_source_cursor_change=before===await counts();
 const withStrokes=out.cases.some(x=>x.status==='data'),withoutStrokes=out.cases.some(x=>x.status==='unavailable');
 out.with_strokes_tested=withStrokes;out.without_strokes_tested=withoutStrokes;
 out.status=withStrokes&&out.no_activity_source_cursor_change&&out.cases.every(x=>x.provider_aggregate_match&&x.replay_unchanged&&x.qualified)?'PASS_C2_PRIVATE_SCOPE':'HOLD';
}catch(e){out.reason=/^(?:concept2_[a-z0-9_]+|ROWING_ACCEPTANCE_GUARD)$/.test(String(e?.message))?e.message:'ROWING_ACCEPTANCE_UNEXPECTED';}
finally{if(db)await db.close().catch(()=>{});}
console.log(JSON.stringify(out));console.log('ROWING_ACCEPTANCE='+out.status);process.exitCode=out.status==='PASS_C2_PRIVATE_SCOPE'?0:1;
