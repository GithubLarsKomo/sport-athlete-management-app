// Shared typed projections. The personal application boundary must supply an independent approved-source policy.
// This module has no database, network, or provider imports.
import { TOOLS,PORT_MODES,outputSchema,localDate,shiftDate,berlinMidnight,toolCount } from './catalog.mjs';
import { sources,buildSeries,sourceKey } from '../site/app/wellness-series.js';
import { groupActivitySessionsDetailed, weeklyWellness, periodWellness, summarizeCoverage } from './analytics.mjs';
import { validatePerformanceTestResult } from '../src/domain/performance-tests.mjs';
export class Denial extends Error {
  constructor(code){super(code);this.code=code;}
}
const deny=code=>{throw new Denial(code);};
const num=v=>v==null?null:typeof v==='number'?v:typeof v==='string'&&/^-?\d+(?:\.\d+)?$/.test(v)?Number(v):NaN;
const integer=v=>num(v);
const iso=v=>v==null?null:new Date(v).toISOString();
const day=v=>v==null?null:v instanceof Date?v.toISOString().slice(0,10):v;
const plan=r=>r==null?null:{local_date:day(r.local_date),session_type:r.session_type,planned_duration_min:num(r.planned_duration_min),planned_rpe:num(r.planned_rpe),status:r.status,version:integer(r.version)};
const actual=r=>r==null?null:{duration_min:num(r.duration_min),completion_status:r.completion_status??null,started_at:iso(r.started_at)};
const checkin=r=>r==null?null:Object.fromEntries(['local_date','sleep_duration_min','sleep_quality_1_5','fatigue_1_5','soreness_1_5','stress_1_5','motivation_1_5','pain_0_10'].map(k=>[k,k==='local_date'?day(r[k]):num(r[k])]));
const source=r=>({local_date:day(r.local_date),family:r.family,variant:r.variant,source_field:r.source_field,metric_code:r.metric_code,unit:r.unit});
const cov=r=>({local_date:day(r.local_date),family:r.family,status:r.status});
const safeList=(v,max=4001)=>{if(!Array.isArray(v)||v.length>max)deny('SOURCE_LIMIT');return v;};
function performanceMetrics(r,requireApproved){
  if(r.result===null)return [];
  if(validatePerformanceTestResult(r.result,r.protocol).length)deny('SOURCE_SCHEMA_INVALID');
  const entries=[];
  const add=(map,stage)=>{for(const [code,x] of Object.entries(map??{})){requireApproved(x);entries.push({code,value:x.value,unit:x.unit,measurement_class:x.measurement_class,stage_number:stage});}};
  add(r.result.metrics,null);for(const stage of r.result.stages??[])add(stage.metrics,stage.stage_number);
  return safeList(entries,120);
}
// Every returned object comes from a separately authorized fixture source. No provider lineage is ever assumed.
function fixtureLineage(r){
  if(r?.fixture_lineage!=='synthetic-approved')deny('SOURCE_NOT_APPROVED');
}
function sourceProviders(s){
  if(!Array.isArray(s)||!s.length||s.some(x=>x.provider!=='synthetic-approved'))deny('SOURCE_NOT_APPROVED');
}
function wrapRows(rows,limit,map,requireApproved){
  safeList(rows,Math.max(4001,limit+1));
  return {data:rows.slice(0,limit).map(r=>{requireApproved(r);return map(r);}),truncated:rows.length>limit};
}
function isoRange(from,through){return {from,through};}
function requireDay(value,range){if(typeof value!=='string'||value<range.from||value>range.through)deny('SOURCE_SCHEMA_INVALID');}
function requireInstant(value,range){if(value==null)deny('SOURCE_SCHEMA_INVALID');requireDay(localDate(value),range);}
function hasData(data){return data!==null&&(!Array.isArray(data)||data.length>0)&&(!(data.observations||data.rows)||(data.observations??data.rows).length>0);}
export function createReadPort({repository,lookupPrincipal,state,clock=()=>new Date(),mode='synthetic',sourcePolicy}){
  const profile=PORT_MODES[mode];
  if(!profile||(mode!=='synthetic'&&(!sourcePolicy||typeof sourcePolicy.assertRow!=='function'||typeof sourcePolicy.assertProviders!=='function'||typeof sourcePolicy.assertCanonical!=='function'))||(mode==='synthetic'&&sourcePolicy!==undefined))throw Error('explicit mode and source policy required');
  const requireApproved=mode==='synthetic'?fixtureLineage:sourcePolicy.assertRow;
  const requireProviders=mode==='synthetic'?sourceProviders:sourcePolicy.assertProviders;
  const requireCanonical=mode==='synthetic'?(source=>{if(source!=='synthetic-approved')deny('SOURCE_NOT_APPROVED');}):sourcePolicy.assertCanonical;
  const wrap=(rows,limit,map)=>wrapRows(rows,limit,map,requireApproved);
  if(!repository||typeof lookupPrincipal!=='function'||typeof state!=='function')throw Error('fixture dependencies required');
  async function authorize(claims,scope){
    const status=state();
    if(status?.mode!==mode||status?.enabled!==true||status?.appStatus!=='active'||status?.preview!==false||status?.maintenance!==false)deny('DISABLED');
    const principal=await lookupPrincipal(claims.sub);
    if(!principal||principal.active!==true||principal.role!=='athlete'||principal.subject!==claims.sub||principal.owner!==true||!principal.athleteId)deny('FORBIDDEN');
    if(scope&&!claims.scopes.includes(scope))deny('INSUFFICIENT_SCOPE');
    return principal.athleteId;
  }
  async function call(name,args,claims){
    if(!Object.hasOwn(TOOLS,name))deny('UNKNOWN_TOOL');
    const t=TOOLS[name],parsed=t.input.safeParse(args);
    if(!parsed.success)deny('INVALID_ARGUMENTS');
    args=parsed.data;
    const athlete=await authorize(claims,t.scope);
    const now=clock(),today=localDate(now);
    let range=null,data=null,truncated=false,sourceAsOf=null,ambiguousSessions=false;
    const limitations=[profile.limitation,'free_text_excluded',...(mode==='synthetic'?[]:['source_policy_applied'])];
    const setRows=(rows,limit,map)=>{({data,truncated}=wrap(rows,limit,map));};
    switch(name){
      case 'sport_get_status':data={mode,live_data:profile.live,tool_count:toolCount(mode)};break;
      case 'sport_get_today':{
        range=isoRange(today,today);
        const r=await repository.getTodaySession(athlete,today);if(r){requireApproved(r);requireDay(day(r.local_date),range);}data=plan(r);break;
      }
      case 'sport_get_training_week':{
        range=isoRange(args.from,shiftDate(args.from,6));
        setRows(await repository.getWeekSessions(athlete,args.from),100,r=>{requireDay(day(r.local_date),range);return plan(r);});break;
      }
      case 'sport_get_week_comparison':{
        range=isoRange(args.from,shiftDate(args.from,6));
        const r=await repository.getWeekComparison(athlete,args.from);
        requireApproved(r);const rows=[...safeList(r.sessions,200),...safeList(r.unplanned,200)];
        setRows(rows,100,x=>{
          if(x.actual){requireApproved(x.actual);if(x.actual.activity_id)requireProviders(x.actual.provenance?.activity_sources);}
          if(x.plan){if(mode!=='synthetic')requireApproved(x.plan);requireDay(day(x.plan.local_date),range);}else if(x.actual)requireInstant(x.actual.started_at,range);else deny('SOURCE_SCHEMA_INVALID');
          return {plan:plan(x.plan),actual:actual(x.actual)};
        });break;
      }
      case 'sport_list_activities':{
        range=isoRange(args.from,args.through);
        const grouped=args.view==='sessions';
        const rows=await repository.listJournal(athlete,{from:berlinMidnight(args.from),to:berlinMidnight(shiftDate(args.through,1)),limit:grouped?401:args.limit+1});
        const project=r=>{requireInstant(r.started_at,range);requireProviders(r.sources);requireCanonical(r.canonical_source);return {started_at:iso(r.started_at),activity_type:r.activity_type,duration_s:num(r.duration_s),distance_m:num(r.distance_m),source:r.canonical_source};};
        if(!grouped)setRows(rows,args.limit,project);
        else{
          const all=wrap(rows,400,project);if(all.truncated)deny('SOURCE_LIMIT');
          for(const row of all.data)if(!t.data.element.safeParse(row).success)deny('SOURCE_SCHEMA_INVALID');
          const groupedResult=groupActivitySessionsDetailed(all.data);
          const {sessions}=groupedResult;ambiguousSessions=groupedResult.ambiguous;
          data=sessions.slice(0,args.limit);truncated=sessions.length>args.limit;
          limitations.push('analytic_grouping');
        }break;
      }
      case 'sport_get_checkin':{
        range=isoRange(today,today);const r=await repository.getTodayCheckin(athlete,today);if(r){requireApproved(r);requireDay(day(r.local_date),range);}data=checkin(r);break;
      }
      case 'sport_get_wellness':{
        if(args.through>today)deny('INVALID_ARGUMENTS');
        range=isoRange(args.from,args.through);
        const r=await repository.listWellness(athlete,args);requireApproved(r);
        const obs=wrap(r.observations,500,x=>{requireDay(day(x.local_date),range);return {...source(x),value:num(x.value),imported_at:iso(x.imported_at)};});
        const c=wrap(r.coverage,500,x=>{requireDay(day(x.local_date),range);return cov(x);});data={observations:obs.data,coverage:c.data};truncated=obs.truncated||c.truncated;
        sourceAsOf=iso(r.sync?.updated_at);break;
      }
      case 'sport_get_wellness_analytics':{
        if(args.through&&args.through>today)deny('INVALID_ARGUMENTS');
        const r=await repository.listWellnessAnalytics(athlete,{days:String(args.days),through:args.through??null,...(args.metric_codes?{metric_codes:args.metric_codes}:{})});requireApproved(r);
        range=isoRange(r.from,r.through);
        if(r.through>today||(args.through&&r.through!==args.through)||r.from!==shiftDate(r.through,1-args.days)||r.context_from!==shiftDate(r.from,-28))deny('SOURCE_SCHEMA_INVALID');
        const context=isoRange(r.context_from,r.through);
        const seen=new Set(),coverageSeen=new Set();
        // Bound by 80 authorized exact streams across target and reference windows.
        const rows=wrap(r.rows,80*(args.days+28),x=>{
          requireDay(day(x.local_date),context);const lo=num(x.lo),hi=num(x.hi),n=integer(x.n);
          if(!Number.isInteger(n)||n<1||!Number.isFinite(lo)||!Number.isFinite(hi)||lo>hi||(n===1&&lo!==hi))deny('SOURCE_SCHEMA_INVALID');
          const row={...source(x),n,lo,hi,representative:n===1&&lo===hi?lo:null};
          const key=sourceKey(row)+'|'+row.local_date;if(seen.has(key))deny('SOURCE_SCHEMA_INVALID');seen.add(key);return row;
        });
        const c=wrap(r.coverage,40*args.days,x=>{requireDay(day(x.local_date),range);const row=cov(x),key=row.family+'|'+row.local_date;if(coverageSeen.has(key))deny('SOURCE_SCHEMA_INVALID');coverageSeen.add(key);return row;});
        if(rows.truncated||c.truncated)deny('SOURCE_LIMIT');
        // Validate even rows that will be omitted by a compact view.
        for(const row of rows.data)if(!t.data.shape.rows.element.safeParse(row).success)deny('SOURCE_SCHEMA_INVALID');
        const selected=rows.data.filter(x=>!args.metric_codes||args.metric_codes.includes(x.metric_code));
        const analytics={...range,rows:selected,coverage:c.data};
        const streams=sources(analytics.rows,range.from,range.through);
        if(streams.length>80)deny('SOURCE_LIMIT');
        const latest_series=streams.map(({key,...stream})=>({...stream,latest:buildSeries(analytics,key).at(-1)}));
        data={context_from:r.context_from,rows:selected,coverage:c.data,latest_series};
        sourceAsOf=iso(r.sync?.updated_at);limitations.push('descriptive_only');break;
      }
      case 'sport_list_performance_tests':{
        range=isoRange(args.from,args.through);
        // Explicit range-aware repository contract. Existing live listPerformanceTests lacks a range filter;
        // the production adapter must implement and qualify this port before enabling the tool.
        const rows=await repository.listPerformanceTestsInRange(athlete,{from:berlinMidnight(args.from),to:berlinMidnight(shiftDate(args.through,1)),limit:args.limit+1});
        setRows(rows,args.limit,r=>{requireInstant(r.scheduled_at,range);return {protocol_id:r.protocol_id,protocol_version:integer(r.protocol_version),modality:r.modality,status:r.status,scheduled_at:iso(r.scheduled_at),performed_at:iso(r.performed_at),metrics:performanceMetrics(r,requireApproved)};});break;
      }
      case 'sport_get_adaptation_history':{
        const rows=safeList(await repository.getAdaptationHistory(athlete,args.limit+1));
        truncated=rows.length>args.limit;data=[];
        for(const r of rows.slice(0,args.limit)){
          requireApproved(r);
          if(typeof r.adaptation_decision_id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/.test(r.adaptation_decision_id))deny('SOURCE_SCHEMA_INVALID');
          const record=await repository.getAdaptationById(athlete,r.adaptation_decision_id);
          requireApproved(record);
          data.push({decision_id:r.adaptation_decision_id,generated_at:iso(r.generated_at),decision_level:r.decision_level,action:r.action,safety_state:r.safety_state,applied_at:iso(record.applied_at)});
        }break;
      }
      case 'sport_get_specialist_artifacts':{
        const allowed=new Set(args.layer==='P1'?['endurance_plan','strength_power_plan','recovery_state']:['environment_adjustment','training_music_profile']);
        if(args.type&&!allowed.has(args.type))deny('ARTIFACT_CLASS_DISABLED');
        const rows=safeList(await repository.getLatestSpecialistArtifacts(athlete,args),200).filter(r=>allowed.has(r.artifact_type)&&(!args.type||r.artifact_type===args.type));
        setRows(rows,20,r=>({artifact_type:r.artifact_type,artifact_version:integer(r.artifact_version),generated_at:iso(r.generated_at)}));limitations.push('metadata_only');break;
      }
      case 'sport_get_goals':setRows(await repository.getGoals(athlete),100,r=>({goal_type:r.goal_type,target_value:num(r.target_value),target_unit:r.target_unit??null,target_date:day(r.target_date),priority:integer(r.priority),status:r.status}));break;
      default:deny('UNKNOWN_TOOL');
    }
    // Re-evaluate the release/owner scope before response. No user-controlled identifiers are forwarded.
    if(await authorize(claims,t.scope)!==athlete)deny('FORBIDDEN');
    if(truncated)limitations.push('bounded_result');
    if(!sourceAsOf&&name!=='sport_get_status')limitations.push('no_source_checkpoint');
    // Current Berlin day is an as-of snapshot, never a completed day. Keep empty distinct from zero and partial distinct from truncation.
    const currentWellnessDay=(name==='sport_get_wellness'||name==='sport_get_wellness_analytics')&&range?.through===today;
    const result={schema_version:1,as_of:now.toISOString(),range,data,coverage:{status:truncated?'partial':hasData(data)?(currentWellnessDay||ambiguousSessions?'partial':'data'):'empty',truncated},provenance:{mode:profile.mode,source:profile.source,source_as_of:sourceAsOf},limitations};
    const schema=outputSchema(name,{mode});
    const wellness=name==='sport_get_wellness_analytics';
    const auto=wellness&&(args.view??'auto')==='auto';
    const compact=(level=0)=>{
      const fallback=args.view!=='summary';
      const coverageCompact=level>=1||data.coverage.length>4000;
      const projected={...data,rows:[],...(level>=2?{period_series:periodWellness(data.rows,range.from,range.through)}:{weekly_series:weeklyWellness(data.rows,range.from,range.through)})};
      if(coverageCompact){projected.coverage_summary=summarizeCoverage(data.coverage,data.rows,range.from,range.through);projected.coverage=[];}
      return {...result,data:projected,coverage:fallback?{status:'partial',truncated:true}:result.coverage,limitations:[...result.limitations,'summary_only',...(fallback?['bounded_result']:[]),...(coverageCompact?['coverage_summary_only']:[]),...(level>=2?['period_summary_only']:[])]};
    };
    if(wellness&&args.view==='full'&&(data.rows.length>4000||data.coverage.length>4000))deny('SOURCE_LIMIT');
    let compacted=wellness&&(args.view==='summary'||(auto&&(data.rows.length>4000||data.coverage.length>4000)));
    let parsedResult=schema.safeParse(compacted?compact():result);
    if(!parsedResult.success)deny('SOURCE_SCHEMA_INVALID');
    const oversized=()=>Buffer.byteLength(JSON.stringify(parsedResult.data),'utf8')>256*1024;
    if(auto&&!compacted&&oversized()){
      parsedResult=schema.safeParse(compact());if(!parsedResult.success)deny('SOURCE_SCHEMA_INVALID');compacted=true;
    }
    if(compacted&&oversized()){
      parsedResult=schema.safeParse(compact(1));if(!parsedResult.success)deny('SOURCE_SCHEMA_INVALID');
    }
    if(compacted&&oversized()){
      parsedResult=schema.safeParse(compact(2));if(!parsedResult.success)deny('SOURCE_SCHEMA_INVALID');
    }
    if(oversized())deny('RESPONSE_LIMIT');
    return parsedResult.data;
  }
  return Object.freeze({authorize,call});
}
