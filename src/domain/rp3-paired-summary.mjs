// G3.2h: map a previously owner-paired portal bundle to the G3.2g qualification contract.
// Scope: the observed explicit timed-work/stroke-free-rest plan. No network or DB.
import {qualifyRp3Transport} from './rp3-transport-qualification.mjs';
const fail=code=>{throw Error(code)};
const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const id=v=>Number.isSafeInteger(v)&&v>0;
const nn=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0;
const zero=p=>p.elapsed_time_millis===0&&p.traveled_distance_millimeters===0&&p.stroke_count===0;
function planKinds(plan){
  if(!obj(plan)||!Array.isArray(plan.intervals)||plan.intervals.length>1000)fail('RP3_PLAN_REQUIRED');
  const kinds=[];
  for(const g of plan.intervals){
    if(!obj(g)||!id(g.repetitions)||!Array.isArray(g.parts)||!g.parts.length||g.parts.length*g.repetitions+kinds.length>1000)fail('RP3_PLAN_GROUP');
    const group=g.parts.map(p=>{
      if(!obj(p))fail('RP3_PLAN_KIND');
      const typename=Object.hasOwn({DurationPart:1,RestPart:1},p.__typename)?({DurationPart:'work',RestPart:'rest'})[p.__typename]:null;
      const type=typeof p.type==='string'?p.type.toLowerCase():null;
      const kind=type==='duration'?'work':type==='rest'?'rest':null;
      if((p.__typename!=null&&!typename)||(p.type!=null&&!kind)||(kind&&typename&&kind!==typename)||!(kind||typename))fail('RP3_PLAN_KIND');
      return kind||typename;
    });
    for(let i=0;i<g.repetitions;i++)kinds.push(...group);
  }
  return kinds;
}
export function normalizeRp3PairedSummary(bundle,expectedOwnerId){
  if(!id(expectedOwnerId)||!obj(bundle)||bundle.schema!=='rp3-private-paired-evidence-v1'||bundle.account_binding!=='observed_me_list_detail_match'||bundle.canonical_import_allowed!==false)fail('RP3_PAIRED_ENVELOPE');
  const d=bundle.detail,r=bundle.strokes;
  if(!obj(d)||!obj(r)||!id(d.id)||d.id!==r.id||d.user_id!==expectedOwnerId||r.upload_status!=='finished'||!id(r.executed_at)||!id(r.total_number_strokes)||r.total_number_strokes>20000)fail('RP3_PAIRED_IDENTITY');
  const ts=d.executed_at??d.executed_at_iso8601;
  const seconds=typeof ts==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(ts)?Date.parse(ts)/1000:ts;
  if(seconds!==r.executed_at||(d.total_number_strokes!=null&&d.total_number_strokes!==r.total_number_strokes))fail('RP3_PAIRED_TIMESTAMP');
  const parts=d.workout_part_results, intervals=r.workout_intervals;
  if(!Array.isArray(parts)||!Array.isArray(intervals)||!parts.length||parts.length>1000||parts.length!==intervals.length||parts.some(p=>!obj(p)||!nn(p.elapsed_time_millis)||!nn(p.traveled_distance_millimeters)||!Number.isSafeInteger(p.stroke_count)||p.stroke_count<0))fail('RP3_RESULT_FIELDS');
  const kinds=planKinds(d.training_plan);
  if(zero(parts.at(-1))){
    if(kinds.length===parts.length-1)kinds.push('terminal');
    else if(kinds.length===parts.length){
      if(kinds.at(-1)!=='rest')fail('RP3_WORK_REST_PROFILE');
      kinds[kinds.length-1]='terminal';
    }
  }
  if(kinds.length!==parts.length)fail('RP3_PLAN_ALIGNMENT');
  const totals={work_duration_s:0,work_distance_m:0,rest_duration_s:0,rest_distance_m:0,elapsed_s:0};
  const seen=new Set();let count=0;
  const mapped=parts.map((p,i)=>{
    const v=intervals[i],kind=kinds[i];
    if(!obj(v)||!id(v.id)||seen.has(v.id)||v.workout_interval_number!==i||!Array.isArray(v.strokes)||p.stroke_count!==v.strokes.length||(p.workout_interval_id!=null&&p.workout_interval_id!==v.id)||(p.workout_interval_number!=null&&p.workout_interval_number!==i))fail('RP3_RESULT_ALIGNMENT');
    seen.add(v.id);
    // Unix timestamps in this qualified profile have whole-second interval boundaries.
    if(v.executed_at-r.executed_at!==totals.elapsed_s)fail('RP3_RESULT_TIMELINE');
    if(kind==='terminal'){if(i!==parts.length-1||!zero(p))fail('RP3_TERMINAL_RESULT')}
    else if(p.elapsed_time_millis<=0||(kind==='work'&&p.stroke_count===0)||(kind==='rest'&&p.stroke_count!==0))fail('RP3_WORK_REST_PROFILE');
    const duration_s=p.elapsed_time_millis/1000,distance_m=p.traveled_distance_millimeters/1000;
    if(kind!=='terminal'){totals[kind+'_duration_s']+=duration_s;totals[kind+'_distance_m']+=distance_m}
    totals.elapsed_s+=duration_s;count+=p.stroke_count;
    return {id:v.id,number:i,kind,duration_s,distance_m};
  });
  if(count!==r.total_number_strokes||!nn(totals.elapsed_s)||!nn(totals.work_distance_m)||!nn(totals.rest_distance_m)||totals.work_duration_s<=0||totals.work_distance_m<=0)fail('RP3_RESULT_TOTALS');
  return {id:d.id,user_id:d.user_id,status:'finished',executed_at:r.executed_at,...totals,intervals:mapped};
}
// A local bundle is not provider-authenticated just because its JSON says it is.
// Reuse the strict stroke checks but keep the result a read-only candidate.
export async function qualifyRp3PairedBundle(bundle,expectedOwnerId){
  const detail=normalizeRp3PairedSummary(bundle,expectedOwnerId);
  const bytes=Buffer.from(JSON.stringify(bundle.strokes));
  return qualifyRp3Transport({expectedOwnerId,maxWorkouts:1,transport:{
    getIdentity:async()=>({id:expectedOwnerId}),
    listPage:async()=>({items:[{id:detail.id,user_id:detail.user_id}],nextCursor:null}),
    getWorkout:async()=>detail,getStrokes:async()=>bytes
  }});
}
