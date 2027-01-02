// G3.2i: offline candidate only. No HTTP, database, CLI import or release flag.
// The ordinary file import rejects this evidence format. Synthetic integration
// tests exercise the existing repository; real data remains owner-local.
import {createHash} from 'node:crypto';
import {normalizeRp3PairedSummary,qualifyRp3PairedBundle} from './rp3-paired-summary.mjs';
const fail=code=>{throw Error(code)};
const stable=v=>Array.isArray(v)?'['+v.map(stable).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',')+'}':JSON.stringify(v);
const hash=v=>createHash('sha256').update(stable(v)).digest('hex');
const MAX_BYTES=12*1024*1024;
// Input comes from a parsed, bounded local JSON file (not a remote response).
export async function buildRp3PairedImportCandidate(bundle,expectedOwnerId){
 const raw=JSON.stringify(bundle);
 if(typeof raw!=='string'||Buffer.byteLength(raw)>MAX_BYTES)fail('RP3_PAIRED_SIZE');
 // Snapshot the evidence so validation and projection refer to the same data.
 const evidence=JSON.parse(raw);
 const detail=normalizeRp3PairedSummary(evidence,expectedOwnerId);
 const qualified=await qualifyRp3PairedBundle(evidence,expectedOwnerId);
 if(qualified.status!=='QUALIFIED_CANDIDATE'||qualified.qualified!==1||qualified.provider_authorization_verified!==false||qualified.canonical_workout_ready!==false||qualified.cursor_advanced!==false)fail('RP3_QUALIFICATION_REQUIRED');
 if(detail.elapsed_s>86400||detail.work_distance_m>1000000||detail.rest_distance_m>1000000)fail('RP3_IMPORT_BOUNDS');
 // Observed portal interval timestamp basis: first interval begins at executed_at.
 // Remains provisional until an actual owner independently checks the timestamp.
 const startedAt=new Date(detail.executed_at*1000).toISOString();
 const endedAt=new Date(detail.executed_at*1000+Math.round(detail.elapsed_s*1000)).toISOString();
 const samples=[];
 for(const interval of evidence.strokes.workout_intervals)for(const stroke of interval.strokes){
   // No unvalidated force, power, pulse or stroke-length units projected.
   samples.push({kind:'stroke',index:stroke.stroke_number-1,interval_id:interval.id,interval_number:interval.workout_interval_number,stroke_number_in_interval:stroke.stroke_number_in_interval,elapsed_s:stroke.time,interval_distance_m:stroke.distance,distance_per_stroke_m:stroke.distance_per_stroke/100});
 }
 const incoming={provider:'rp3',externalActivityId:String(detail.id),activityType:'indoor_rowing',startedAt,endedAt,durationS:detail.work_duration_s,distanceM:detail.work_distance_m,rawSha256:hash(evidence),summary:{
  source_format:'rp3_portal_paired_v1',parser_version:1,duration_s:detail.work_duration_s,distance_m:detail.work_distance_m,rest_duration_s:detail.rest_duration_s,rest_distance_m:detail.rest_distance_m,elapsed_s:detail.elapsed_s,stroke_count:qualified.strokes,
  timestamp_basis:'candidate_portal_executed_at_first_interval',sample_kind:'stroke',distance_basis:'interval_cumulative_metres',provider_authorization_verified:false,canonical_import_allowed:false
 },intervals:detail.intervals,samples,rawPayload:evidence};
 return {status:'QUALIFIED_OFFLINE_CANDIDATE',canonical_import_allowed:false,provider_authorization_verified:false,incoming};
}
export function compareRp3PrivateOracle(candidate,oracle){
 const n=candidate?.incoming;
 if(!n||!oracle||typeof oracle!=='object'||Array.isArray(oracle))fail('RP3_ORACLE_REQUIRED');
 const eq=(a,b)=>typeof a==='number'&&Number.isFinite(a)&&typeof b==='number'&&Number.isFinite(b)&&Math.abs(a-b)<0.0005;
 const utc=s=>typeof s==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(s)&&Number.isFinite(Date.parse(s))?new Date(s).toISOString():null;
 const checks={start:utc(oracle.started_at)===n.startedAt,end:utc(oracle.ended_at)===n.endedAt,work_time:eq(oracle.work_duration_s,n.durationS),work_distance:eq(oracle.work_distance_m,n.distanceM),rest_time:eq(oracle.rest_duration_s,n.summary.rest_duration_s),rest_distance:eq(oracle.rest_distance_m,n.summary.rest_distance_m),intervals:oracle.interval_count===n.intervals.length,strokes:oracle.stroke_count===n.samples.length};
 return {status:Object.values(checks).every(Boolean)?'PASS_PRIVATE_FORMAT':'HOLD',checks,canonical_import_allowed:false,provider_authorization_verified:false};
}
