import {createHash} from 'node:crypto';
import {normalizeConcept2Result} from './activity-import.mjs';
import {fetchConcept2Strokes} from './concept2-client.mjs';
export const ROWING_SCHEMA=1,MAX_STROKES=20000,MAX_TREND=120;
const finite=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0;
const positive=x=>finite(x)&&x>0;
const int=x=>Number.isSafeInteger(x)&&x>=0;
const n=x=>finite(x)?x:null;
const p=x=>positive(x)?x:null;
const tenths=x=>int(x)?x/10:null;
const validId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(x);
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const avg=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
const stat=a=>{const mean=avg(a),sd=mean===null?null:Math.sqrt(avg(a.map(x=>(x-mean)**2)));return {count:a.length,mean,sd,cv:positive(mean)?sd/mean:null};};
const close=(a,b,t)=>finite(a)&&finite(b)&&Math.abs(a-b)<=t;
const pace=(t,d)=>positive(t)&&positive(d)?500*t/d:null;
const watts=s=>positive(s)?2.8/(s/500)**3:null;
const numeric=x=>typeof x==='string'&&/^\d+(?:\.\d+)?$/.test(x)?Number(x):x;
const metric=(x,max)=>finite(x)&&x<=max?x:null;
const noRaw=['no_force_curve','no_physiological_or_technical_causation','no_plan_mutation'];
function segment(id,kind,duration_s,distance_m,rest_duration_s=null,rest_distance_m=null){
 return {id,kind,duration_s,distance_m,rest_duration_s,rest_distance_m};
}
// Work/rest totals derive from the provider result, not a sum of arbitrary samples.
function c2Segments(result){
 const t=tenths(result.time),d=n(result.distance),rest=tenths(result.rest_time);
 const isInterval=/interval/i.test(result.workout_type||'');
 const items=isInterval?result.workout?.intervals:result.workout?.splits;
 if(!positive(t)||!positive(d))return {segments:[],qualified:false,isInterval};
 if(!isInterval&&(!Array.isArray(items)||!items.length))return {segments:[segment(0,'work',t,d,rest,n(result.rest_distance))],qualified:rest===null||rest===0,isInterval};
 if(!Array.isArray(items)||!items.length||items.length>1000)return {segments:[],qualified:false,isInterval};
 const segments=items.map((x,i)=>segment(i,'work',tenths(x?.time),n(x?.distance),isInterval?tenths(x?.rest_time):rest===0?0:null,isInterval?n(x?.rest_distance):rest===0&&result.rest_distance===0?0:null));
 const sum=k=>segments.reduce((s,x)=>s+(x[k]??0),0);
 const qualified=segments.every(x=>positive(x.duration_s)&&positive(x.distance_m)&&(!isInterval||finite(x.rest_duration_s)))&&close(sum('duration_s'),t,.11)&&close(sum('distance_m'),d,1)&&(isInterval?(finite(rest)&&close(sum('rest_duration_s'),rest,.11)):(rest===null||rest===0));
 return {segments,qualified,isInterval};
}
export function normalizeConcept2Strokes(result,rows,{received=rows?.length,truncated=false}={}){
 if(!['rower','dynamic','slides'].includes(result?.type))throw Error('unsupported_machine');
 if(!Array.isArray(rows)||!int(received)||received<rows.length)throw Error('invalid_strokes');
 truncated=truncated||rows.length>MAX_STROKES||received>MAX_STROKES;
 const metadata=c2Segments(result),flags=new Set(),fieldCoverage=Object.fromEntries(['t','d','p','spm','hr'].map(k=>[k,{present:0,missing:0,zero:0,invalid:0}]));
 if(!metadata.qualified)flags.add('interval_metadata_unqualified');
 if(truncated)flags.add('truncated');
 let groups=0,previous=null;
 const points=rows.slice(0,MAX_STROKES).map((raw,index)=>{
   const x=raw&&typeof raw==='object'&&!Array.isArray(raw)?raw:{};
   const t=tenths(x.t),d=tenths(x.d),q=tenths(x.p),rate=int(x.spm)?metric(x.spm,255):null,hr=int(x.hr)&&x.hr>0?metric(x.hr,255):null;
   for(const [k,c] of Object.entries(fieldCoverage)){const v=x[k];if(v==null)c.missing++;else if(!int(v)||((k==='hr'||k==='spm')&&v>255))c.invalid++;else if(v===0)c.zero++;else c.present++;}
   const bad=['t','d','p','spm','hr'].some(k=>x[k]!=null&&(!int(x[k])||((k==='hr'||k==='spm')&&x[k]>255)));
   if(bad||t===null||d===null||!raw||typeof raw!=='object'||Array.isArray(raw))flags.add('invalid_or_missing_sample');
   let reset=false;
   if(previous){
     const dt=t!==null&&previous.elapsed_s!==null?t-previous.elapsed_s:null,dd=d!==null&&previous.distance_m!==null?d-previous.distance_m:null;
     if(dt!==null&&dt<0||dd!==null&&dd<0){
       reset=true;groups++;
       if(!metadata.isInterval||dt===null||dd===null||dt>0||dd>0)flags.add('ambiguous_reset');
     }
   }
   const anchor=t===0&&d===0;
   const point={index,interval_id:groups,kind:anchor?'anchor':'stroke',phase:'unknown',elapsed_s:t,distance_m:d,pace_s_500:p(q),rate_spm:rate,hr_bpm:hr,power_w:p(q)!==null?watts(q):null,power_class:p(q)!==null?'provider_derived_c2_pace':null,distance_per_stroke_m:null,reset};
   // Disallow a delta from an anchor, a reset, a missing value or a long gap.
   if(previous&&!reset&&previous.kind==='stroke'&&point.kind==='stroke'&&t!==null&&d!==null&&previous.elapsed_s!==null&&previous.distance_m!==null){
     const dt=t-previous.elapsed_s,dd=d-previous.distance_m;
     const expected=positive(rate)?60/rate:null;
     if(dt>0&&dd>0&&expected!==null&&dt<=Math.min(10,expected*1.6)&&dt>=expected*.45)point.distance_per_stroke_m=dd;
     else flags.add('unqualified_adjacent_stroke');
   }
   previous=point;return point;
 });
 // Interval resets must be reconciled with independently reported durations/distances.
 // Continuous workouts (including splits) use one continuous timeline.
 let aligned=metadata.qualified&&!flags.has('ambiguous_reset')&&!truncated;
 if(metadata.isInterval){
   aligned=aligned&&groups+1===metadata.segments.length;
   for(const s of metadata.segments){
     const g=points.filter(x=>x.interval_id===s.id),last=g.at(-1),first=g[0];
     if(!first||!last||!finite(first.elapsed_s)||!finite(first.distance_m)||first.elapsed_s>10||first.distance_m>30||!close(last.elapsed_s,s.duration_s,5)||!close(last.distance_m,s.distance_m,25)||g.some(x=>x.elapsed_s===null||x.distance_m===null||x.elapsed_s>s.duration_s+.2||x.distance_m>s.distance_m+2))aligned=false;
   }
 }else{
   const last=points.at(-1),first=points[0];
   aligned=aligned&&groups===0&&!!first&&finite(first.elapsed_s)&&finite(first.distance_m)&&first.elapsed_s<=10&&first.distance_m<=30&&!!last&&close(last.elapsed_s,tenths(result.time),5)&&close(last.distance_m,n(result.distance),25)&&points.every(x=>x.elapsed_s!==null&&x.distance_m!==null&&x.elapsed_s<=tenths(result.time)+.2&&x.distance_m<=result.distance+2);
 }
 if(!aligned&&points.length)flags.add('sample_segment_alignment_unqualified');
 if(Object.values(fieldCoverage).some(c=>c.invalid))flags.add('invalid_optional_metric');
 const strokes=points.filter(x=>x.kind==='stroke');
 if(int(result.stroke_count)&&result.stroke_count!==strokes.length)flags.add('stroke_count_disagreement');
 if(aligned){
   for(const x of points)x.phase='work';
   if(!metadata.isInterval&&metadata.segments.length>1){
     let time=0,distance=0;const boundaries=metadata.segments.map(s=>({id:s.id,time:time+=s.duration_s,distance:distance+=s.distance_m}));
     for(const x of points){
       const byTime=boundaries.find(b=>x.elapsed_s<=b.time+1e-8),byDistance=boundaries.find(b=>x.distance_m<=b.distance+1e-8);
       x.interval_id=byTime&&byDistance&&byTime.id===byDistance.id?byTime.id:null;
       if(x.interval_id===null)flags.add('split_boundary_ambiguous');
     }
     for(let i=1;i<points.length;i++)if(points[i].interval_id===null||points[i-1].interval_id!==points[i].interval_id)points[i].distance_per_stroke_m=null;
   }
 }else for(const x of points){x.interval_id=null;x.distance_per_stroke_m=null;}
 // Provider count disagreement cannot locate the missing stroke; no delta
 // can be asserted as a single-stroke measurement in this case.
 if(flags.has('stroke_count_disagreement'))for(const x of points)x.distance_per_stroke_m=null;
 const series={schema_version:ROWING_SCHEMA,provider:'concept2',method:'c2_logbook_strokes_v1',machine:result.type,protocol:typeof result.workout_type==='string'?result.workout_type:null,drag_factor:n(result.drag_factor),kind:'stroke',classification:'provider_reported',points,segments:metadata.segments,segments_qualified:metadata.qualified,alignment_qualified:aligned,received,truncated,field_coverage:fieldCoverage,flags:[...flags],reported_stroke_count:int(result.stroke_count)?result.stroke_count:null};
 return {...series,revision:digest(series)};
}
// The legacy file importer does not certify CSV rows as strokes, or native JSON
// distance semantics. Retain safe SI-named fields only; no adjacent-stroke math.
export function normalizeRp3Stored(source){
 const samples=Array.isArray(source.samples)?source.samples:[],format=source.summary?.source_format;
 const count=n(source.summary?.row_count)??n(source.summary?.stroke_count)??samples.length;
 const truncated=source.samples_truncated===true||samples.length>MAX_STROKES||count>samples.length;
 const points=samples.slice(0,MAX_STROKES).map((x,index)=>({
 index,interval_id:null,kind:'trackpoint',phase:'unknown',elapsed_s:n(x?.elapsed_s),distance_m:null,pace_s_500:null,
 rate_spm:metric(x?.stroke_rate_spm,255),hr_bpm:positive(x?.heart_rate_bpm)?metric(x.heart_rate_bpm,255):null,power_w:metric(x?.power_w,100000),
 power_class:metric(x?.power_w,100000)!==null?'provider_reported':null,distance_per_stroke_m:null,reset:false
 }));
 return {schema_version:ROWING_SCHEMA,provider:'rp3',method:'rp3_legacy_'+(['csv','json','tcx'].includes(format)?format:'unknown'),machine:null,protocol:null,drag_factor:null,kind:'trackpoint',classification:'provider_reported_unqualified',points,segments:[],segments_qualified:false,alignment_qualified:false,received:Math.max(count,samples.length),truncated,flags:['legacy_sample_kind_and_distance_semantics_unqualified','rp3_paired_mapper_live_hold',...(truncated?['truncated']:[])],revision:digest([source.raw_sha256,points,truncated])};
}
function trends(points){
 const step=Math.max(1,Math.ceil(points.length/MAX_TREND));
 return points.filter((_,i)=>i%step===0).map(x=>({index:x.index,interval_id:x.interval_id,phase:x.phase,elapsed_s:x.elapsed_s,pace_s_500:x.pace_s_500,power_w:x.power_w,rate_spm:x.rate_spm,hr_bpm:x.hr_bpm}));
}
function summarizePoints(points){
 const values=k=>points.map(x=>x[k]).filter(finite);
 return {sample_count:points.length,basis:'arithmetic_mean_of_available_non_anchor_samples',pace_s_500:stat(values('pace_s_500')),power_w:stat(values('power_w')),rate_spm:stat(values('rate_spm')),hr_bpm:stat(values('hr_bpm')),distance_per_stroke_m:stat(values('distance_per_stroke_m'))};
}
export function rowingDebrief(series,{detail=false}={}){
 const points=series.points.filter(x=>x.kind!=='anchor'),work=series.segments.filter(s=>s.kind==='work');
 const sum=k=>series.segments_qualified&&work.length?work.reduce((a,x)=>a+(x[k]??0),0):null;
 const t=sum('duration_s'),d=sum('distance_m');
 const workPoints=points.filter(x=>x.phase==='work');
 const metrics=summarizePoints(series.alignment_qualified?workPoints:points);
 // No drift inference from sparse, mixed or unqualified segments. A factual
 // within-segment comparison only when both halves are sufficiently sampled,
 // rates/pace comparable and every row has HR.
 let drift={status:'unavailable',reason:'requires_qualified_comparable_steady_segment'};
 if(series.alignment_qualified&&!series.flags.length&&work.length===1&&workPoints.length>=40){
   const half=Math.floor(workPoints.length/2),a=workPoints.slice(0,half),b=workPoints.slice(half);
   const x=summarizePoints(a),y=summarizePoints(b);
   const comparable=k=>x[k].count===a.length&&y[k].count===b.length&&positive(x[k].mean)&&positive(y[k].mean)&&x[k].sd/x[k].mean<=.05&&y[k].sd/y[k].mean<=.05&&Math.abs(x[k].mean-y[k].mean)/x[k].mean<=.05;
   if(comparable('pace_s_500')&&comparable('rate_spm')&&x.hr_bpm.count===a.length&&y.hr_bpm.count===b.length)drift={status:'descriptive',basis:'stroke_sample_halves_similar_rate_and_pace',first_mean_hr:x.hr_bpm.mean,last_mean_hr:y.hr_bpm.mean,delta_hr_bpm:y.hr_bpm.mean-x.hr_bpm.mean,counts:[a.length,b.length]};
 }
 return {schema_version:ROWING_SCHEMA,provider:series.provider,method:series.method,machine:series.machine,protocol:series.protocol,drag_factor:series.drag_factor,source_revision:series.revision,kind:series.kind,quality:{status:!points.length?'unavailable':series.flags.length||!series.alignment_qualified?'partial':'qualified',received:series.received,retained:series.points.length,truncated:series.truncated,flags:series.flags,classification:series.classification,field_coverage:series.field_coverage??null},summary:{work_duration_s:t,work_distance_m:d,work_pace_s_500:pace(t,d),rest_duration_s:series.segments_qualified?(series.method==='rp3_paired_offline_v1'?series.segments.filter(x=>x.kind==='rest').reduce((a,x)=>a+x.duration_s,0):work.every(x=>finite(x.rest_duration_s))?sum('rest_duration_s'):null):null,metrics,work_sample_count:workPoints.length,power_class:series.provider==='concept2'?'provider_derived_c2_pace':series.method==='rp3_paired_offline_v1'?'provider_reported_units_not_released':'provider_reported'},intervals:series.segments_qualified?series.segments.slice(0,100).map(s=>({...s,pace_s_500:pace(s.duration_s,s.distance_m),...(series.alignment_qualified&&work.length===1&&s.kind==='work'?{metrics}:series.alignment_qualified&&series.method==='c2_logbook_strokes_v1'&&work.length>1&&!series.flags.includes('split_boundary_ambiguous')?{metrics:summarizePoints(workPoints.filter(x=>x.interval_id===s.id))}:{})})):[],intervals_truncated:series.segments_qualified&&series.segments.length>100,drift,comparison:{status:'unavailable',cohort_size:0,reason:'qualified_same_athlete_device_protocol_history_not_supplied'},observations:[...(series.flags.length?['sample_quality_limited']:[]),...(metrics.hr_bpm.count===0?['heart_rate_unavailable']:[])],next_action:null,limitations:[...noRaw,'coaching_requires_existing_skillz_reasoning'],...(detail?{trend:trends(series.points),trend_basis:'bounded_index_subsample_not_interpolation'}:{})};
}
// Read-only per-activity enrichment. Existing source summary and UTC evidence
// must match the provider detail before the large stroke request is made.
export async function enrichConcept2Source({source,config,athleteId,fetchStrokes=fetchConcept2Strokes,detail=false}){
 if(config?.athleteId!==athleteId||!config.accessToken||!config.expectedUserId)throw Object.assign(Error('concept2_stroke_binding_required'),{statusCode:403});
 if(source?.provider!=='concept2'||!/^[1-9]\d*$/.test(String(source.provider_user_id??''))||String(source.provider_user_id)!==String(config.expectedUserId))throw Object.assign(Error('concept2_stored_owner_unqualified'),{statusCode:409});
 const response=await fetchStrokes({...config,resultId:source.external_activity_id,validateResult:result=>{
   try{
     const incoming=normalizeConcept2Result(result);
     const summary=source.summary||{};
     const stable=['duration_s','distance_m','rest_duration_s','rest_distance_m','drag_factor','stroke_count','workout_type'].every(k=>summary[k]==null||numeric(summary[k])===numeric(incoming.summary[k]));
     return incoming.activityType==='indoor_rowing'&&incoming.externalActivityId===String(source.external_activity_id)&&incoming.startedAt===new Date(source.source_started_at).toISOString()&&incoming.endedAt===new Date(source.source_ended_at).toISOString()&&finite(incoming.distanceM)&&incoming.distanceM===numeric(summary.distance_m)&&incoming.durationS===numeric(summary.duration_s)&&stable;
   }catch{return false;}
 }});
 const series=normalizeConcept2Strokes(response.result,response.rows,{received:response.received,truncated:response.truncated});
 if(response.status!=='data'){series.flags.push(response.reason);const {revision,...evidence}=series;series.revision=digest(evidence);}
 return {...rowingDebrief(series,{detail}),source_id:source.id,source_raw_sha256:source.raw_sha256,provider_payload_digest:digest(response.rows),enrichment_status:response.status,storage:'read_only_no_persistence'};
}
export function localRowingDebrief(source,{detail=false}={}){
 if(source.provider==='rp3')return {...rowingDebrief(normalizeRp3Stored(source),{detail}),source_id:source.id,source_raw_sha256:source.raw_sha256};
 return {schema_version:ROWING_SCHEMA,provider:source.provider,source_id:source.id,source_raw_sha256:source.raw_sha256,quality:{status:'unavailable',flags:['concept2_explicit_enrichment_required']},next_action:null};
}
export function validRowingActivityId(x){return validId(x);}

/**
 * Isolated offline adapter to the exact #76 qualification contract.
 * Do not activate in the application until the canonical mapper is merged,
 * its revision reviewed and actual provider authorization accepted.
 * Native pulse/power/force field unit semantics are deliberately not promoted
 * by an offline qualification result. No curve or raw bundle leaves here.
 */
export async function normalizeRp3PairedOffline(bundle,ownerId,adapter){
 if(typeof adapter?.qualifyRp3PairedBundle!=='function'||typeof adapter?.normalizeRp3PairedSummary!=='function')throw Error('RP3_PINNED_MAPPER_REQUIRED');
 if(!bundle||Buffer.byteLength(JSON.stringify(bundle))>12*1024*1024)throw Error('RP3_BUNDLE_LIMIT');
 const q=await adapter.qualifyRp3PairedBundle(bundle,ownerId);
 if(q?.status!=='QUALIFIED_CANDIDATE'||q.provider_authorization_verified!==false||q.canonical_workout_ready!==false||q.cursor_advanced!==false)throw Error('RP3_UNQUALIFIED');
 const summary=adapter.normalizeRp3PairedSummary(bundle,ownerId);
 const points=[],segments=[];let offset=0,aligned=true;
 for(const i of summary.intervals){
   const raw=bundle.strokes.workout_intervals[i.number],strokes=raw.strokes;
   segments.push(segment(i.number,i.kind,i.duration_s,i.distance_m));
   let previous=null;
   for(const s of strokes){
     const x={index:s.stroke_number-1,interval_id:i.number,kind:'stroke',phase:i.kind,elapsed_s:s.time-offset,distance_m:s.distance,pace_s_500:null,rate_spm:null,hr_bpm:null,power_w:null,power_class:null,distance_per_stroke_m:null,reset:previous===null};
     // The canonical qualifier verified distance increment = distance_per_stroke/100.
     if(previous&&s.stroke_number===previous.stroke_number+1&&s.stroke_number_in_interval===previous.stroke_number_in_interval+1&&s.time>previous.time&&s.distance>previous.distance&&close(s.distance-previous.distance,s.distance_per_stroke/100,1e-6))x.distance_per_stroke_m=s.distance-previous.distance;
     points.push(x);previous=s;
   }
   if(i.kind==='work'&&(!previous||!close(previous.distance,i.distance_m,1)||!close(previous.time-offset,i.duration_s,5)))aligned=false;
   offset+=i.duration_s;
 }
 if(points.length!==q.strokes||points.length>MAX_STROKES)throw Error('RP3_STROKE_COUNT');
 return {schema_version:ROWING_SCHEMA,provider:'rp3',method:'rp3_paired_offline_v1',machine:null,protocol:'timed_work_stroke_free_rest',drag_factor:null,kind:'stroke',classification:'offline_paired_candidate_not_provider_authorized',points,segments,segments_qualified:true,alignment_qualified:aligned,received:points.length,truncated:false,flags:['rp3_live_authorization_hold','rp3_native_metric_units_not_released',...(!aligned?['sample_segment_alignment_unqualified']:[])],revision:digest([summary.intervals,points])};
}
// Comparison consumes only already authorized, qualified reference reports;
// identity/device keys are supplied by the existing journal/read-port owner,
// never a client-provided claim. No source-policy bypass or new DB query here.
export function compareRowingReference(target,history){
 if(!Array.isArray(history)||history.length>100)throw Error('rowing_reference_limit');
 const absent=(reason,examined=history.length)=>({status:'unavailable',cohort_size:0,examined,reason});
 const ok=x=>x?.report?.quality?.status==='qualified'&&typeof x.athlete_key==='string'&&x.athlete_key.length>0&&typeof x.activity_id==='string'&&typeof x.device_key==='string'&&x.device_key.length>0&&typeof x.protocol_key==='string'&&x.protocol_key.length>0&&positive(x.report.summary?.work_pace_s_500)&&positive(x.report.summary?.work_duration_s)&&positive(x.report.summary?.work_distance_m)&&positive(x.report.summary?.metrics?.rate_spm?.mean);
 if(!ok(target))return absent('target_identity_device_protocol_or_coverage_missing');
 const t=target.report,m=t.summary;
 const relative=(a,b,tolerance)=>positive(a)&&positive(b)&&Math.abs(a-b)/a<=tolerance;
 const selected=[],seen=new Set();
 for(const x of history){
   if(!ok(x)||x.activity_id===target.activity_id||x.athlete_key!==target.athlete_key||x.device_key!==target.device_key||x.protocol_key!==target.protocol_key||x.report.provider!==t.provider||x.report.method!==t.method||x.report.machine!==t.machine||x.report.protocol!==t.protocol)continue;
   if(seen.has(x.activity_id))return absent('duplicate_reference_activity');
   seen.add(x.activity_id);
   const v=x.report.summary;
   if(!relative(m.work_duration_s,v.work_duration_s,.1)||!relative(m.work_pace_s_500,v.work_pace_s_500,.05)||Math.abs(m.metrics.rate_spm.mean-v.metrics.rate_spm.mean)>2||!relative(m.work_distance_m,v.work_distance_m,.1))continue;
   if(t.drag_factor!==null||x.report.drag_factor!==null){if(!positive(t.drag_factor)||!positive(x.report.drag_factor)||Math.abs(t.drag_factor-x.report.drag_factor)>5)continue;}
   selected.push(x.report);
 }
 if(!selected.length)return absent('no_compatible_reference');
 const fields=['work_pace_s_500','work_duration_s','work_distance_m'];
 return {status:'descriptive',cohort_size:selected.length,examined:history.length,basis:'same_athlete_device_method_protocol_within_duration_distance_10pct_pace_5pct_rate_2spm_drag_5',reference:Object.fromEntries(fields.map(k=>[k,stat(selected.map(x=>x.summary[k]))])),limitations:['descriptive_cohort_not_training_effect','coverage_limited_to_supplied_authorized_reports']};
}
