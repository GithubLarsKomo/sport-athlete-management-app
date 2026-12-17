// A0: read-only aggregate evidence for the explicitly bound personal athlete.
// Pipe reviewed source into /app via docker exec; never pass credentials in argv.
import postgres from 'postgres';

const tables=['athletes','athlete_profiles','goals','competitions','seasons','mesocycles','microcycles','planned_sessions','daily_checkins','completed_sessions','adaptation_decisions','training_plan_revisions','audit_log','specialist_artifacts','specialist_reasoning_runs','activities','activity_sources','activity_journal_entries','activity_import_cursors','app_principals','coach_athlete_assignments','training_plan_imports','coach_session_notes','performance_test_protocols','performance_tests','garmin_personal_bindings','schema_migrations'];
const metricKeys=['duration_s','distance_m','avg_hr_bpm','max_hr_bpm','avg_power_w','max_power_w','stroke_rate_spm','drag_factor','calories','total_ascent_m'];
const sampleKeys=['elapsed_ms','heart_rate_bpm','power_w','cadence','stroke_rate_spm','speed_mps','distance_m','stroke_length_m'];
const checkKeys=['sleep_duration_min','sleep_quality_1_5','fatigue_1_5','soreness_1_5','stress_1_5','motivation_1_5','pain_0_10'];
const dateOk=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T00:00:00Z'))&&new Date(Date.parse(x+'T00:00:00Z')).toISOString().slice(0,10)===x;
function fail(code){throw Object.assign(new Error(code),{gateCode:code});}
function numberCounts(expr,keys){
  return keys.map(k=>"COUNT(*) FILTER (WHERE jsonb_typeof("+expr+"->'"+k+"')='number')::int AS "+k).join(',');
}
function arrayLength(expr){return "CASE WHEN jsonb_typeof("+expr+")='array' THEN jsonb_array_length("+expr+") ELSE 0 END";}
let sql, stage='PREFLIGHT', result;
try {
  if(process.env.NODE_ENV!=='production'||!process.env.DATABASE_URL)fail('PRODUCTION_CONFIG_REQUIRED');
  const expected=JSON.parse(process.argv[2]||'null');
  if(!Array.isArray(expected)||expected.length!==12||expected.some((x,i)=>!x||!new RegExp('^'+String(i+1).padStart(3,'0')+'_[a-z0-9_]+\\.sql$').test(x.name)||!/^[a-f0-9]{64}$/.test(x.sha)))fail('MANIFEST_INVALID');
  sql=postgres(process.env.DATABASE_URL,{max:1,connect_timeout:10,idle_timeout:5,prepare:false});
  result=await sql.begin(async tx=>{
    await tx.unsafe('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    await tx.unsafe("SET LOCAL statement_timeout='10s'");
    await tx.unsafe("SET LOCAL lock_timeout='2s'");
    await tx.unsafe("SET LOCAL idle_in_transaction_session_timeout='15s'");
    await tx.unsafe("SET LOCAL TIME ZONE 'UTC'");
    const [target]=await tx.unsafe("SELECT current_database() AS db,current_user AS role,current_setting('server_version_num')::int AS version,pg_is_in_recovery() AS replica,rolsuper,rolcreaterole,rolcreatedb,rolreplication,rolbypassrls,current_setting('transaction_read_only') AS readonly FROM pg_roles WHERE rolname=current_user");
    if(!target||target.db!=='sport_athlete'||target.role!=='sport_athlete_app'||target.version<180000||target.version>=190000||target.replica||target.rolsuper||target.rolcreaterole||target.rolcreatedb||target.rolreplication||target.rolbypassrls||target.readonly!=='on')fail('TARGET_MISMATCH');
    stage='SCHEMA';
    const present=new Set((await tx.unsafe("SELECT tablename FROM pg_tables WHERE schemaname='public'")).map(x=>x.tablename));
    if(tables.some(x=>!present.has(x))||present.size!==tables.length)fail('TABLE_INVENTORY_MISMATCH');
    const ledger=await tx.unsafe('SELECT migration_name,sha256 FROM public.schema_migrations ORDER BY migration_name');
    if(ledger.length!==expected.length||ledger.some((x,i)=>x.migration_name!==expected[i].name||x.sha256.trim()!==expected[i].sha))fail('MIGRATION_MISMATCH');
    stage='SCOPE';
    const configured=process.env.GARMIN_PERSONAL_ATHLETE_ID||'';
    if(configured&&!/^[A-Za-z0-9_.:@-]{1,64}$/.test(configured))fail('SCOPE_INVALID');
    const bound=await tx.unsafe("SELECT a.id,b.sync_state FROM public.athletes a JOIN public.garmin_personal_bindings b ON b.athlete_id=a.id WHERE a.active AND ($1::text='' OR a.id=$1) LIMIT 2",[configured]);
    if(bound.length!==1)fail('PERSONAL_SCOPE_NOT_UNIQUE');
    const id=bound[0].id;
    const q=(s,p=[id])=>tx.unsafe(s,p);
    const report={gate:'SPORT_ANALYTICS_A0',status:'PASS_AGGREGATE_CAPTURE_ONLY',as_of_utc:new Date().toISOString(),scope:'one_active_bound_personal_athlete',database:{pg_version:target.version,readonly:true,tables:tables.length,migrations:ledger.length},counts:{}};
    stage='COUNTS';
    for(const t of tables){
      if(t==='schema_migrations'){report.counts[t]=ledger.length;continue;}
      const field=t==='athletes'?'id':'athlete_id';
      const [row]=await q('SELECT count(*)::int AS n FROM public.'+t+' WHERE '+field+'=$1');
      report.counts[t]=row.n;
    }
    const [summary]=await q("SELECT count(*)::int AS n,min(started_at)::date::text AS first_utc,max(started_at)::date::text AS last_utc,count(DISTINCT started_at::date)::int AS active_utc_days,count(*) FILTER (WHERE duration_s>0)::int AS positive_duration,count(*) FILTER (WHERE distance_m>0)::int AS positive_distance,count(*) FILTER (WHERE planned_session_id IS NOT NULL)::int AS linked_plan,count(*) FILTER (WHERE completed_session_id IS NOT NULL)::int AS linked_completion,count(*) FILTER (WHERE match_state='review')::int AS review_pending,"+numberCounts('canonical_summary_json',metricKeys)+" FROM public.activities WHERE athlete_id=$1");
    report.activities=summary;
    const sports="CASE WHEN activity_type IN ('indoor_rowing','rowing','cycling','running','swimming','walking','hiking','strength_training','training','fitness_equipment','other') THEN activity_type ELSE 'other_unclassified' END";
    report.activity_types=await q("SELECT "+sports+" AS sport,count(*)::int AS n,count(*) FILTER (WHERE duration_s>0)::int AS duration_known,count(*) FILTER (WHERE distance_m>0)::int AS distance_known,count(*) FILTER (WHERE match_state='review')::int AS review_pending,"+numberCounts('canonical_summary_json',metricKeys)+" FROM public.activities WHERE athlete_id=$1 GROUP BY 1 ORDER BY 1");
    stage='SOURCE_COVERAGE';
    const sl=arrayLength('samples_json'),il=arrayLength('intervals_json');
    report.sources=await q("SELECT provider,count(*)::int AS n,count(DISTINCT activity_id)::int AS distinct_activities,min(source_started_at)::date::text AS first_utc,max(source_started_at)::date::text AS last_utc,count(*) FILTER (WHERE garmin_connect_activity_id IS NOT NULL)::int AS cloud_ids,count(*) FILTER (WHERE ("+sl+")>0)::int AS with_samples,count(*) FILTER (WHERE ("+il+")>0)::int AS with_intervals,max("+sl+")::int AS max_samples,sum("+sl+")::bigint::text AS stored_samples,count(*) FILTER (WHERE CASE WHEN jsonb_typeof(raw_payload_json->'record_count')='number' THEN (raw_payload_json->>'record_count')::numeric>("+sl+") ELSE false END)::int AS fit_records_exceed_stored,"+numberCounts('summary_json',metricKeys)+" FROM public.activity_sources WHERE athlete_id=$1 GROUP BY provider ORDER BY provider");
    // All source-row coverage above; stream field coverage below is deliberately
    // bounded to latest 12 source rows per provider (no raw streams returned).
    stage='STREAM_SAMPLE';
    const predicates=sampleKeys.map(k=>"bool_or(jsonb_typeof(s.value->'"+k+"')='number') AS "+k).join(',');
    const finalCounts=sampleKeys.map(k=>"count(*) FILTER (WHERE "+k+")::int AS "+k+"_sources").join(',');
    report.sample_probe={scope:'latest_12_source_rows_per_provider_with_nonempty_samples',rows:await q("WITH ranked AS (SELECT id,provider,samples_json,row_number() OVER(PARTITION BY provider ORDER BY imported_at DESC,id DESC) AS rn FROM public.activity_sources WHERE athlete_id=$1 AND ("+sl+")>0), picked AS (SELECT * FROM ranked WHERE rn<=12), fields AS (SELECT p.id,p.provider,count(*)::int AS n,"+predicates+" FROM picked p CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(p.samples_json)='array' THEN p.samples_json ELSE '[]'::jsonb END) s(value) GROUP BY p.id,p.provider) SELECT provider,count(*)::int AS sources,sum(n)::bigint::text AS sample_rows,"+finalCounts+" FROM fields GROUP BY provider ORDER BY provider")};
    stage='JOURNAL_PLAN_CHECKIN';
    report.planned=await q("SELECT status,count(*)::int AS n,count(*) FILTER (WHERE planned_rpe IS NOT NULL)::int AS with_rpe,min(local_date)::text AS first_day,max(local_date)::text AS last_day FROM public.planned_sessions WHERE athlete_id=$1 GROUP BY status ORDER BY status");
    report.completed=await q("SELECT completion_status,count(*)::int AS n,count(*) FILTER (WHERE planned_session_id IS NULL)::int AS unplanned,count(*) FILTER (WHERE duration_min>0 AND session_rpe BETWEEN 0 AND 10)::int AS valid_load_inputs,count(*) FILTER (WHERE abs(session_load-duration_min*session_rpe)>(0.005*(abs(duration_min)+abs(session_rpe)+1)+0.000025))::int AS load_mismatch FROM public.completed_sessions WHERE athlete_id=$1 GROUP BY completion_status ORDER BY completion_status");
    [report.journal]=await q("SELECT count(*)::int AS n,count(*) FILTER (WHERE finalized_at IS NOT NULL)::int AS finalized,count(*) FILTER (WHERE session_rpe IS NOT NULL)::int AS with_rpe,count(*) FILTER (WHERE expectation_match IS NOT NULL)::int AS with_expectation,count(*) FILTER (WHERE pain_0_10 IS NOT NULL)::int AS with_pain,count(*) FILTER (WHERE authored_by_subject IS NOT NULL)::int AS with_author FROM public.activity_journal_entries WHERE athlete_id=$1");
    [report.checkins]=await q("SELECT count(*)::int AS n,min(local_date)::text AS first_day,max(local_date)::text AS last_day,count(*) FILTER (WHERE ("+arrayLength("payload_json->'objective_metrics'")+")>0)::int AS with_objective_metrics,count(*) FILTER (WHERE ("+arrayLength("payload_json->'body_measurements'")+")>0)::int AS with_body_measurements,"+numberCounts('payload_json',checkKeys)+" FROM public.daily_checkins WHERE athlete_id=$1");
    stage='DIAGNOSTICS';
    report.tests=await q("SELECT modality,status,count(*)::int AS n,count(*) FILTER (WHERE retest_of_test_id IS NOT NULL)::int AS retests,count(*) FILTER (WHERE result_json IS NOT NULL)::int AS results,count(*) FILTER (WHERE ("+arrayLength("result_json->'stages'")+")>0)::int AS staged_results,count(*) FILTER (WHERE ("+arrayLength('interpretation_refs_json')+")>0)::int AS interpretations FROM public.performance_tests WHERE athlete_id=$1 GROUP BY modality,status ORDER BY modality,status");
    stage='INTEGRITY';
    const [integrity]=await q("SELECT (SELECT count(*)::int FROM public.activity_sources s LEFT JOIN public.activities a ON a.id=s.activity_id AND a.athlete_id=s.athlete_id WHERE s.athlete_id=$1 AND a.id IS NULL) AS source_scope_mismatch,(SELECT count(*)::int FROM public.activities a LEFT JOIN public.completed_sessions c ON c.id=a.completed_session_id AND c.athlete_id=a.athlete_id WHERE a.athlete_id=$1 AND a.completed_session_id IS NOT NULL AND c.id IS NULL) AS completion_scope_mismatch,(SELECT count(*)::int FROM public.activities a LEFT JOIN public.planned_sessions p ON p.id=a.planned_session_id AND p.athlete_id=a.athlete_id WHERE a.athlete_id=$1 AND a.planned_session_id IS NOT NULL AND p.id IS NULL) AS plan_scope_mismatch,(SELECT count(*)::int FROM (SELECT completed_session_id FROM public.activities WHERE athlete_id=$1 AND completed_session_id IS NOT NULL GROUP BY completed_session_id HAVING count(*)>1) q) AS multiple_activity_links,(SELECT count(*)::int FROM public.completed_sessions c WHERE c.athlete_id=$1 AND c.completion_status<>'not_started' AND NOT EXISTS(SELECT 1 FROM public.activities a WHERE a.athlete_id=c.athlete_id AND a.completed_session_id=c.id)) AS completion_without_activity,(SELECT count(*)::int FROM public.activities a WHERE a.athlete_id=$1 AND NOT EXISTS(SELECT 1 FROM public.activity_sources s WHERE s.athlete_id=a.athlete_id AND s.activity_id=a.id)) AS activity_without_source");
    report.integrity=integrity;
    if(integrity.source_scope_mismatch||integrity.completion_scope_mismatch||integrity.plan_scope_mismatch||integrity.multiple_activity_links||integrity.activity_without_source)report.status='HOLD_INTEGRITY_REVIEW';
    stage='SYNC';
    const [cp]=await q("SELECT cursor_value FROM public.activity_import_cursors WHERE athlete_id=$1 AND provider='garmin' AND cursor_key='history_window_v1'");
    let cursor=null;try{cursor=cp?JSON.parse(cp.cursor_value):null;}catch{}
    const valid=cursor?.version===1&&dateOk(cursor.first)&&dateOk(cursor.through)&&cursor.first<=cursor.through&&Date.parse(cursor.through)<=Date.parse(new Date().toISOString().slice(0,10))-2*86400000;
    report.garmin={sync_state:bound[0].sync_state,checkpoint:valid?{first:cursor.first,through:cursor.through}:null,checkpoint_status:valid?'valid':cp?'invalid':'missing',passive_health_adapter:'not_in_schema_001_012'};
    if(cp&&!valid)report.status='HOLD_INTEGRITY_REVIEW';
    return report;
  });
} catch(e) {
  result={gate:'SPORT_ANALYTICS_A0',status:'HOLD',stage,reason:e?.gateCode||'QUERY_OR_RUNTIME_FAILED'};
} finally {
  if(sql)await sql.end({timeout:5}).catch(()=>{});
}
console.log(JSON.stringify(result,null,2));
console.log('SPORT_ANALYTICS_A0='+result.status);
process.exitCode=result.status==='PASS_AGGREGATE_CAPTURE_ONLY'?0:1;
