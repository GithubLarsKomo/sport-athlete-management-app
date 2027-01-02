// G0 integration boundary: consume the existing personal-repository authorized
// activity rows and the actual #79 summarizer; never implement another grouping
// or source-policy mechanism. Offline contract until both #79 and explicit
// rowing-source release are available. No network, DB or LLM.
const num=v=>v==null?null:typeof v==='number'?v:typeof v==='string'&&/^\d+(?:\.\d+)?$/.test(v)?Number(v):NaN;
export function buildRowingReviewEvidence({rows,reports,range,summarizeTrainingVolume,sourcePolicy,assertDebrief}){
 if(!Array.isArray(rows)||rows.length>400||!Array.isArray(reports)||reports.length>50||typeof summarizeTrainingVolume!=='function'||typeof assertDebrief!=='function'||['assertRow','assertProviders','assertCanonical'].some(k=>typeof sourcePolicy?.[k]!=='function'))throw Error('ROWING_REVIEW_BOUNDARY');
 const byId=new Map(),projected=[];
 for(const x of rows){
   // Same interfaces as createPersonalRepository / existing read-port.
   sourcePolicy.assertRow(x);sourcePolicy.assertProviders(x.sources);sourcePolicy.assertCanonical(x.canonical_source);
   if(typeof x.id!=='string'||byId.has(x.id))throw Error('ROWING_REVIEW_IDENTITY');
   byId.set(x.id,x);
   projected.push({started_at:new Date(x.started_at).toISOString(),activity_type:x.activity_type,duration_s:num(x.duration_s),distance_m:num(x.distance_m),source:x.canonical_source});
 }
 const volume=summarizeTrainingVolume(projected,range);
 const selected=[],seen=new Set();
 for(const x of reports){
   // Explicit additional owner/source authorization required for derived stroke
   // evidence; ordinary activity approval cannot implicitly grant it.
   assertDebrief(x);
   const raw=byId.get(x.activity_id),d=x.report;
   if(!raw||raw.activity_type!=='indoor_rowing'||!d||d.provider!==raw.canonical_source||d.quality?.status!=='qualified'||typeof d.source_revision!=='string'||seen.has(x.activity_id))throw Error('ROWING_REVIEW_SOURCE_MISMATCH');
   seen.add(x.activity_id);
   selected.push({activity_id:x.activity_id,source_revision:d.source_revision,provider:d.provider,quality:d.quality.status,work_pace_s_500:d.summary.work_pace_s_500,work_duration_s:d.summary.work_duration_s,work_distance_m:d.summary.work_distance_m});
 }
 return {schema_version:1,volume,rowing:volume.ambiguity_detected?[]:selected,limitations:['descriptive_only','no_new_reasoning','source_policy_required','no_raw_strokes','unmerged_g0_contract_requires_release',...(volume.ambiguity_detected?['rowing_suppressed_due_to_overlap']:[]),...(volume.grouped_away_rows?['individual_debriefs_not_additive_session_totals']:[])]};
}
