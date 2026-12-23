// Personal MCP: actual Sport Journal PostgreSQL sources, inside the application's
// existing read-only transaction. No generic SQL or repository is exposed to MCP.
import { createHash } from 'node:crypto';
import { Denial } from '../../mcp/read-port.mjs';
import { shiftDate,localDate } from '../../mcp/catalog.mjs';
import { createActivityRepository } from './activity-repository.mjs';
const deny=(code='SOURCE_NOT_APPROVED')=>{throw new Denial(code);};
const json=x=>x==null?null:typeof x==='object'?x:JSON.parse(x);
const iso=x=>x==null?null:new Date(x).toISOString();
const canonical=x=>x instanceof Date?x.toISOString():Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):typeof x==='bigint'?x.toString():x;
// Local review evidence only. Never return hashes, raw records or identifiers as proof to MCP.
export function reviewedDigest(kind,row){
 return createHash('sha256').update(JSON.stringify([kind,canonical(row)])).digest('hex');
}
export const ACTIVITY_PROVIDERS=Object.freeze(['manual','garmin','concept2','rp3']);
export const ARTIFACT_TYPES=Object.freeze(['endurance_plan','strength_power_plan','recovery_state','environment_adjustment','training_music_profile']);
const COMPLETION_FIELDS='id,athlete_id,started_at,completed_at,duration_min,completion_status,payload_json';
const PLAN_FIELDS='id,athlete_id,local_date::text,session_type,planned_duration_min,planned_rpe,status,version';
const ASSESSMENT_FIELDS='id,athlete_id,protocol_id,protocol_version,protocol_snapshot_json,modality,status,scheduled_at,performed_at,device,result_json,performed_by_subject';
const DECISION_FIELDS='id,athlete_id,decision_json,input_snapshot_json,applied_at';
const ARTIFACT_FIELDS='id,athlete_id,artifact_type,artifact_version,generated_at,payload_json,provenance_json,reasoning_run_id';
export async function lookupPersonalOwner(conn,subject,expectedAthlete,{lock=false}={}){
 const [p]=await conn.query('SELECT p.auth_subject,p.role,p.athlete_id,p.active,a.active AS athlete_active,a.auth_subject AS athlete_subject FROM app_principals p JOIN athletes a ON a.id=p.athlete_id WHERE p.auth_subject=? LIMIT 1'+(lock?' FOR SHARE OF p,a':''),[subject]);
 if(!p||p.auth_subject!==subject||p.athlete_subject!==subject||p.role!=='athlete'||p.active!==true||p.athlete_active!==true||p.athlete_id!==expectedAthlete)return null;
 return {subject,role:'athlete',athleteId:expectedAthlete,active:true,owner:true};
}
export function createPersonalRepository(conn,{ownerSubject,athleteId,policy,clock}){
 const marked=new WeakSet();
 const mark=r=>{if(!r||typeof r!=='object')deny('SOURCE_SCHEMA_INVALID');marked.add(r);return r;};
 const own=a=>{if(a!==athleteId)deny('FORBIDDEN');};
 const approvedProviders=new Set(policy.activity_providers);
 const localClasses=new Set(policy.local_classes);
 const reviews=new Set(policy.reviewed_digests);
 const families=new Set(policy.wellness_coverage_families);
 const series=new Set(policy.wellness_series.map(x=>JSON.stringify([x.family,x.variant,x.source_field,x.metric_code,x.unit])));
 const local=kind=>{if(!localClasses.has(kind))deny();};
 const reviewed=(kind,r)=>{if(!reviews.has(reviewedDigest(kind,r)))deny();};
 const provider=p=>{if(!ACTIVITY_PROVIDERS.includes(p)||!approvedProviders.has(p))deny();};
 const providers=ss=>{if(!Array.isArray(ss)||ss.length<1||ss.length>100)deny();for(const s of ss)provider(s.provider);};
 const activityApproval=(r,ss)=>{providers(ss);provider(r.canonical_source);if(!ss.some(s=>s.provider===r.canonical_source))deny();};
 const rowLimit=(rows,max)=>{if(rows.length>max)deny('SOURCE_LIMIT');return rows;};
 const wellnessApproval=x=>{provider('garmin');if(!series.has(JSON.stringify([x.family,x.variant,x.source_field,x.metric_code,x.unit])))deny();return mark(x);};
 const coverageApproval=x=>{provider('garmin');if(!families.has(x.family))deny();return mark(x);};
 const sourcePolicy=Object.freeze({assertRow:r=>{if(!r||!marked.has(r))deny();},assertProviders:providers,assertCanonical:provider});
 const query=(sql,p=[])=>conn.query(sql,p);
 async function sourceIntegrity(){
  const [bad]=await query('SELECT 1 AS bad FROM activity_sources s JOIN activities a ON a.id=s.activity_id WHERE a.athlete_id=? AND s.athlete_id<>a.athlete_id LIMIT 1',[athleteId]);
  if(bad)deny();
 }
 async function listSources(id){
  return rowLimit(await query('SELECT provider FROM activity_sources WHERE athlete_id=? AND activity_id=? ORDER BY provider LIMIT 101',[athleteId,id]),100);
 }
 const plans=async(from,to)=>rowLimit(await query('SELECT '+PLAN_FIELDS+' FROM planned_sessions WHERE athlete_id=? AND local_date BETWEEN ? AND ? ORDER BY local_date,planned_start,id LIMIT 201',[athleteId,from,to]),200);
 const assessments=async({from,to,limit})=>query('SELECT '+ASSESSMENT_FIELDS+' FROM performance_tests WHERE athlete_id=? AND scheduled_at>=?::timestamptz AND scheduled_at<?::timestamptz ORDER BY scheduled_at DESC,created_at DESC,id DESC LIMIT ?',[athleteId,from,to,limit]);
 const decisions=async limit=>query('SELECT '+DECISION_FIELDS+' FROM adaptation_decisions WHERE athlete_id=? ORDER BY created_at DESC,id DESC LIMIT ?',[athleteId,limit]);
 const artifacts=async({layer,type})=>{
  const allowed=layer==='P1'?ARTIFACT_TYPES.slice(0,3):ARTIFACT_TYPES.slice(3);
  const types=type?allowed.filter(x=>x===type):allowed;
  if(!types.length)deny('ARTIFACT_CLASS_DISABLED');
  return query('SELECT DISTINCT ON (artifact_type) '+ARTIFACT_FIELDS+' FROM specialist_artifacts WHERE athlete_id=? AND artifact_type IN ('+types.map(()=>'?').join(',')+') ORDER BY artifact_type,artifact_version DESC',[athleteId,...types]);
 };
 const repository={
  async getTodaySession(a,d){own(a);local('local_plan');const [r]=await query('SELECT '+PLAN_FIELDS+" FROM planned_sessions WHERE athlete_id=? AND local_date=? AND status IN ('planned','modified') ORDER BY planned_start,id LIMIT 1",[a,d]);return r?mark(r):null;},
  async getWeekSessions(a,d){own(a);local('local_plan');return (await plans(d,shiftDate(d,6))).map(mark);},
  async getWeekComparison(a,d){
   own(a);local('local_plan');await sourceIntegrity();
   const end=shiftDate(d,6);await plans(d,end);
   const unplanned=await query("SELECT id FROM completed_sessions WHERE athlete_id=? AND planned_session_id IS NULL AND (started_at AT TIME ZONE 'Europe/Berlin')::date BETWEEN ?::date AND ?::date LIMIT 201",[a,d,end]);rowLimit(unplanned,200);
   // Reuse existing canonical linking semantics; internal raw fields never cross the port.
   const result=await createActivityRepository(conn).getWeekComparison(a,d);
   for(const x of [...rowLimit(result.sessions,200),...rowLimit(result.unplanned,200)]){
    if(x.plan)mark(x.plan);
    if(x.actual){
     const y=x.actual;
     if(y.activity_id){
      const [activity]=await query('SELECT id,canonical_source,completed_session_id,planned_session_id FROM activities WHERE athlete_id=? AND id=?',[a,y.activity_id]);
      if(!activity)deny();
      activityApproval(activity,await listSources(activity.id));
      if(y.provenance?.canonical_source!==activity.canonical_source)deny();
      // A completion can have independent derived or external inputs; require exact
      // review of its stored record rather than treating activity approval as enough.
     }
     if(y.completed_session_id){
      const [completion]=await query('SELECT '+COMPLETION_FIELDS+' FROM completed_sessions WHERE athlete_id=? AND id=?',[a,y.completed_session_id]);
      if(!completion)deny();
      reviewed('completion',completion);
     }else if(!y.activity_id)deny();
     mark(y);
    }
    mark(x);
   }
   return mark(result);
  },
  async listJournal(a,{from,to,limit}){
   own(a);await sourceIntegrity();
   const rows=await query('SELECT id,started_at,activity_type,duration_s,distance_m,canonical_source FROM activities WHERE athlete_id=? AND started_at>=?::timestamptz AND started_at<?::timestamptz ORDER BY started_at DESC,id DESC LIMIT ?',[a,from,to,limit]);
   for(const r of rows){r.sources=await listSources(r.id);activityApproval(r,r.sources);mark(r);}return rows;
  },
  async getTodayCheckin(a,d){
   own(a);local('owner_checkin');
   const [r]=await query('SELECT payload_json FROM daily_checkins WHERE athlete_id=? AND local_date=?',[a,d]);if(!r)return null;
   const [audit]=await query("SELECT actor_subject FROM audit_log WHERE athlete_id=? AND event_type='checkin.saved' AND entity_type='daily_checkin' AND entity_id=? ORDER BY created_at DESC,id DESC LIMIT 1",[a,d]);
   if(audit?.actor_subject!==ownerSubject)deny();return mark(json(r.payload_json));
  },
  async listWellness(a,{from,through}){
   own(a);provider('garmin');if(through>localDate(clock()))deny('INVALID_ARGUMENTS');
   const [sync]=await query('SELECT updated_at FROM garmin_wellness_sync WHERE athlete_id=?',[a]);
   const observations=await query('SELECT local_date::text,family,variant,source_field,metric_code,unit,value,imported_at FROM garmin_wellness_observations WHERE athlete_id=? AND local_date BETWEEN ? AND ? ORDER BY local_date DESC,family,variant,source_field,value LIMIT 501',[a,from,through]);
   const coverage=await query('SELECT local_date::text,family,status FROM garmin_wellness_coverage WHERE athlete_id=? AND local_date BETWEEN ? AND ? ORDER BY local_date DESC,family LIMIT 501',[a,from,through]);
   return mark({from,through,sync:sync??null,observations:observations.map(wellnessApproval),coverage:coverage.map(coverageApproval)});
  },
  async listWellnessAnalytics(a,{days,through,metric_codes}){
   own(a);provider('garmin');
   const [sync]=await query('SELECT through_date::text,updated_at FROM garmin_wellness_sync WHERE athlete_id=?',[a]);
   const today=localDate(clock());
   // Preserve the completed-day default; explicitly requested today is a partial snapshot.
   through=through??(sync?.through_date===today?shiftDate(today,-1):sync?.through_date)??shiftDate(today,-1);
   if(through>today)deny('INVALID_ARGUMENTS');
   const from=shiftDate(through,1-Number(days)),context_from=shiftDate(from,-28);
   // Match canonical grouped source identities; share the existing buildSeries projection.
   const rowLimit=80*(Number(days)+28)+1;
   const filter=metric_codes?.length?' AND metric_code IN ('+metric_codes.map(()=>'?').join(',')+')':'';
   const rows=await query('SELECT local_date::text,family,variant,source_field,metric_code,unit,count(*)::int AS n,min(value) AS lo,max(value) AS hi FROM garmin_wellness_observations WHERE athlete_id=? AND local_date BETWEEN ? AND ?'+filter+' GROUP BY local_date,family,variant,source_field,metric_code,unit ORDER BY metric_code,family,variant,source_field,unit,local_date LIMIT ?',[a,context_from,through,...(metric_codes??[]),rowLimit]);
   const coverage=await query('SELECT local_date::text,family,status FROM garmin_wellness_coverage WHERE athlete_id=? AND local_date BETWEEN ? AND ? ORDER BY local_date,family LIMIT ?',[a,from,through,40*Number(days)+1]);
   return mark({from,through,context_from,sync:sync??null,rows:rows.map(wellnessApproval),coverage:coverage.map(coverageApproval)});
  },
  async listPerformanceTestsInRange(a,p){
   own(a);return (await assessments(p)).map(r=>{
    reviewed('assessment',r);
    const result=json(r.result_json);
    // Persisted result_json holds metrics/stages; reconstruct domain validation context.
    const normalized=result===null?null:{...result,performed_at:iso(r.performed_at),device:r.device};
    if(normalized){
     for(const m of Object.values(normalized.metrics??{}))mark(m);
     for(const stage of normalized.stages??[])for(const m of Object.values(stage.metrics??{}))mark(m);
    }
    return mark({...r,protocol:json(r.protocol_snapshot_json),result:normalized});
   });
  },
  async getAdaptationHistory(a,n){
   own(a);return (await decisions(n)).map(r=>{reviewed('decision',r);const d=json(r.decision_json);if(d?.adaptation_decision_id!==r.id)deny('SOURCE_SCHEMA_INVALID');return mark(d);});
  },
  async getAdaptationById(a,id){
   own(a);const [r]=await query('SELECT '+DECISION_FIELDS+' FROM adaptation_decisions WHERE athlete_id=? AND id=?',[a,id]);if(!r)return null;reviewed('decision',r);return mark({applied_at:r.applied_at});
  },
  async getLatestSpecialistArtifacts(a,args){
   own(a);return (await artifacts(args)).map(r=>{reviewed('specialist',r);return mark(r);});
  },
  async getGoals(a){
   own(a);local('local_goal');
   return rowLimit(await query("SELECT goal_type,target_value,target_unit,target_date::text,priority,status FROM goals WHERE athlete_id=? ORDER BY (status='active') DESC,priority,target_date,id LIMIT 101",[a]),101).map(mark);
  }
 };
 return Object.freeze({repository:Object.freeze(repository),sourcePolicy});
}

// Operator-only inventory; no access via the app's public HTTP or MCP interface.
// A digest is NOT approval. Review source rights and records locally before using it.
export async function listPersonalReviewCandidates(conn,{subject,athleteId}){
 if(!await lookupPersonalOwner(conn,subject,athleteId))deny('FORBIDDEN');
 const queries=[
  ['completion','SELECT '+COMPLETION_FIELDS+' FROM completed_sessions WHERE athlete_id=? ORDER BY started_at DESC,id DESC LIMIT 201'],
  ['assessment','SELECT '+ASSESSMENT_FIELDS+' FROM performance_tests WHERE athlete_id=? ORDER BY scheduled_at DESC,id DESC LIMIT 201'],
  ['decision','SELECT '+DECISION_FIELDS+' FROM adaptation_decisions WHERE athlete_id=? ORDER BY created_at DESC,id DESC LIMIT 201'],
  ['specialist','SELECT '+ARTIFACT_FIELDS+' FROM specialist_artifacts WHERE athlete_id=? AND artifact_type IN (?,?,?,?,?) ORDER BY generated_at DESC,id DESC LIMIT 201']
 ];
 const candidates={};
 for(const [kind,sql] of queries){
  const rows=await conn.query(sql,[athleteId,...(kind==='specialist'?ARTIFACT_TYPES:[])]);
  candidates[kind]={truncated:rows.length>200,rows:rows.slice(0,200).map(r=>({record_id:r.id,digest:reviewedDigest(kind,r)}))};
 }
 const activity_providers=await conn.query('SELECT provider,count(*)::int AS records FROM activity_sources WHERE athlete_id=? GROUP BY provider ORDER BY provider',[athleteId]);
 const wellness_series=await conn.query('SELECT family,variant,source_field,metric_code,unit,count(*)::int AS records FROM garmin_wellness_observations WHERE athlete_id=? GROUP BY family,variant,source_field,metric_code,unit ORDER BY family,variant,source_field,metric_code,unit LIMIT 81',[athleteId]);
 const wellness_coverage_families=await conn.query('SELECT family,count(*)::int AS records FROM garmin_wellness_coverage WHERE athlete_id=? GROUP BY family ORDER BY family LIMIT 41',[athleteId]);
 return {owner_subject:subject,athlete_id:athleteId,candidates,activity_providers,wellness_series,wellness_coverage_families};
}
