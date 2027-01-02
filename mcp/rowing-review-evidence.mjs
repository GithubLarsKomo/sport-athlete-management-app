// G0 integration boundary: consume the approved raw activity projection and
// actual #79 summarizer, not a second training-volume/grouping implementation.
// This is an offline contract until #79 lands and a source-policy release
// explicitly covers rowing evidence. No network, database or LLM.
export function buildRowingReviewEvidence({rows,reports,range,summarizeTrainingVolume,sourcePolicy}){
 if(!Array.isArray(rows)||rows.length>400||!Array.isArray(reports)||reports.length>50||typeof summarizeTrainingVolume!=='function'||typeof sourcePolicy?.assertActivity!=='function'||typeof sourcePolicy?.assertDebrief!=='function')throw Error('ROWING_REVIEW_BOUNDARY');
 const byId=new Map();
 for(const x of rows){sourcePolicy.assertActivity(x);if(typeof x.activity_id!=='string'||byId.has(x.activity_id))throw Error('ROWING_REVIEW_IDENTITY');byId.set(x.activity_id,x);}
 // G0 itself owns overlap and grouping behavior, including unresolved overlap.
 const volume=summarizeTrainingVolume(rows.map(({activity_id,...r})=>r),range);
 const selected=[],seen=new Set();
 for(const x of reports){
   sourcePolicy.assertDebrief(x);
   const raw=byId.get(x.activity_id),d=x.report;
   if(!raw||raw.activity_type!=='indoor_rowing'||!d||d.provider!==raw.source||d.quality?.status!=='qualified'||typeof d.source_revision!=='string'||seen.has(x.activity_id))throw Error('ROWING_REVIEW_SOURCE_MISMATCH');
   seen.add(x.activity_id);
   selected.push({activity_id:x.activity_id,source_revision:d.source_revision,provider:d.provider,quality:d.quality.status,work_pace_s_500:d.summary.work_pace_s_500,work_duration_s:d.summary.work_duration_s,work_distance_m:d.summary.work_distance_m});
 }
 return {schema_version:1,volume,rowing:volume.ambiguity_detected?[]:selected,limitations:['descriptive_only','no_new_reasoning','source_policy_required','no_raw_strokes','unmerged_g0_contract_requires_release',...(volume.ambiguity_detected?['rowing_suppressed_due_to_overlap']:[])]};
}
