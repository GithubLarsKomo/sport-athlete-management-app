// Read-only bounded A0.2a diagnostic; no personal values leave the container.
import postgres from 'postgres';

const expected = {
  athlete_profiles:{payload_json:'object'},
  seasons:{payload_json:'object'},mesocycles:{payload_json:'object'},microcycles:{payload_json:'object'},
  planned_sessions:{payload_json:'object'},daily_checkins:{payload_json:'object'},completed_sessions:{payload_json:'object'},
  adaptation_decisions:{input_snapshot_json:'object',previous_plan_json:'object|null',decision_json:'object',revised_plan_json:'object|null'},
  training_plan_revisions:{revision_json:'object'},audit_log:{details_json:'object'},
  specialist_artifacts:{payload_json:'object',provenance_json:'object|null'},
  specialist_reasoning_runs:{selected_types_json:'array',result_json:'array|null'},
  activities:{canonical_summary_json:'object'},
  activity_sources:{summary_json:'object',intervals_json:'array',samples_json:'array',raw_payload_json:'object'},
  activity_journal_entries:{deviations_json:'array'},
  training_plan_imports:{producer_json:'object',source_refs_json:'array',bundle_json:'object'},
  performance_test_protocols:{definition_json:'object'},
  performance_tests:{protocol_snapshot_json:'object',warm_up_json:'object',environment_json:'object',expected_targets_json:'object',result_json:'object|null',interpretation_refs_json:'array'}
};
const metrics=['duration_s','distance_m','avg_hr_bpm','max_hr_bpm','avg_power_w','max_power_w','stroke_rate_spm','drag_factor','calories','total_ascent_m'];
const points=['elapsed_ms','heart_rate_bpm','power_w','cadence','stroke_rate_spm','speed_mps','distance_m','stroke_length_m'];
const allowedSports=new Set(['indoor_rowing','rowing','cycling','running','swimming','walking','hiking','strength_training','training','fitness_equipment','other']);
const countObj=keys=>Object.fromEntries(keys.map(k=>[k,0]));
const shape=x=>x===null?'null':Array.isArray(x)?'array':typeof x;
const increment=(obj,key)=>{obj[key]=(obj[key]||0)+1;};
const fail=code=>{throw Object.assign(Error(code),{gateCode:code});};
const finite=v=>typeof v==='number'&&Number.isFinite(v);
function decode(v,outer,want,counts){
  counts.inspected++;
  increment(counts.outer,outer);
  let d=v;
  if(outer==='string'){
    try{d=JSON.parse(v);}catch{counts.invalid_json++;return undefined;}
  }
  const actual=shape(d);
  increment(counts.decoded,actual);
  if(!want.split('|').includes(actual)){counts.wrong_shape++;return undefined;}
  return d;
}
function coverage(){
  const r={n:0,metrics:countObj(metrics),positive_duration:0,positive_distance:0};
  return r;
}
function cover(r,s){
  r.n++;
  if(!s||shape(s)!=='object')return;
  for(const k of metrics)if(finite(s[k]))r.metrics[k]++;
  if(finite(s.duration_s)&&s.duration_s>0)r.positive_duration++;
  if(finite(s.distance_m)&&s.distance_m>0)r.positive_distance++;
}
function streamCoverage(){
  return {n:0,with_samples:0,with_intervals:0,stored_samples:0,stored_intervals:0,max_samples:0,fit_records_exceed_stored:0,field_sources:countObj(points),field_points:countObj(points)};
}
let sql,stage='PREFLIGHT',result;
try{
  if(process.env.NODE_ENV!=='production'||!process.env.DATABASE_URL)fail('PRODUCTION_CONFIG_REQUIRED');
  const manifest=JSON.parse(process.argv[2]||'null');
  if(!Array.isArray(manifest)||manifest.length!==12||manifest.some((x,i)=>!x||!new RegExp('^'+String(i+1).padStart(3,'0')+'_[a-z0-9_]+\\.sql$').test(x.name)||!/^[a-f0-9]{64}$/.test(x.sha)))fail('MANIFEST_INVALID');
  sql=postgres(process.env.DATABASE_URL,{max:1,connect_timeout:10,idle_timeout:5,prepare:true});
  result=await sql.begin(async tx=>{
    await tx.unsafe('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    await tx.unsafe("SET LOCAL statement_timeout='15s'");
    await tx.unsafe("SET LOCAL lock_timeout='2s'");
    await tx.unsafe("SET LOCAL idle_in_transaction_session_timeout='30s'");
    const [target]=await tx.unsafe("SELECT current_database() AS db,current_user AS role,current_setting('server_version_num')::int AS version,pg_is_in_recovery() AS replica,rolsuper,rolcreaterole,rolcreatedb,rolreplication,rolbypassrls,current_setting('transaction_read_only') AS ro FROM pg_roles WHERE rolname=current_user");
    if(!target||target.db!=='sport_athlete'||target.role!=='sport_athlete_app'||target.version<180000||target.version>=190000||target.replica||target.rolsuper||target.rolcreaterole||target.rolcreatedb||target.rolreplication||target.rolbypassrls||target.ro!=='on')fail('TARGET_MISMATCH');
    stage='SCHEMA';
    const ledger=await tx.unsafe('SELECT migration_name,sha256 FROM public.schema_migrations ORDER BY migration_name');
    if(ledger.length!==manifest.length||ledger.some((x,i)=>x.migration_name!==manifest[i].name||x.sha256.trim()!==manifest[i].sha))fail('MIGRATION_MISMATCH');
    const actual=await tx.unsafe("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='public' AND udt_name='jsonb' ORDER BY table_name,column_name");
    const keys=Object.entries(expected).flatMap(([t,cs])=>Object.keys(cs).map(c=>t+'.'+c)).sort();
    if(JSON.stringify(actual.map(x=>x.table_name+'.'+x.column_name).sort())!==JSON.stringify(keys))fail('JSONB_COLUMN_INVENTORY_MISMATCH');
    stage='SCOPE';
    const configured=process.env.GARMIN_PERSONAL_ATHLETE_ID||'';
    if(configured&&!/^[A-Za-z0-9_.:@-]{1,64}$/.test(configured))fail('SCOPE_INVALID');
    const bound=await tx.unsafe("SELECT a.id,b.sync_state,b.sync_hold_reason FROM public.athletes a JOIN public.garmin_personal_bindings b ON b.athlete_id=a.id WHERE a.active AND ($1::text='' OR a.id=$1) LIMIT 2",[configured]);
    if(bound.length!==1)fail('PERSONAL_SCOPE_NOT_UNIQUE');
    if(bound[0].sync_state==='running')fail('SYNC_RUNNING');
    const id=bound[0].id;
    const q=(s,p=[id])=>tx.unsafe(s,p);
    stage='DRIVER_REPRO';
    const probe={duration_s:3600,tag:'synthetic'};
    const arr=[{elapsed_ms:0}];
    const [driver]=await tx.unsafe("SELECT jsonb_typeof($1::jsonb) AS legacy_object,jsonb_typeof($2::jsonb) AS explicit_object,jsonb_typeof($3::text::jsonb) AS explicit_text_cast,jsonb_typeof($4::jsonb) AS legacy_array,jsonb_typeof($5::jsonb) AS explicit_array,(($6::text)::jsonb=$2::jsonb) AS text_cursor_unchanged",[JSON.stringify(probe),tx.json(probe),JSON.stringify(probe),JSON.stringify(arr),tx.json(arr),JSON.stringify(probe)]);
    const report={gate:'SPORT_ANALYTICS_A02A',status:'PASS_READONLY_CAPTURE',as_of_utc:new Date().toISOString(),scope:'one_active_bound_personal_athlete',database:{readonly:true,version:target.version,migrations:ledger.length,jsonb_columns:keys.length},driver,storage:[],decoded:{},canonical:coverage(),sports:{},sources:{},streams:{},integrity:{duration_summary_mismatch:0,distance_summary_mismatch:0,summary_duration_missing:0,summary_distance_missing:0},sync_state:bound[0].sync_state};
    const reason=bound[0].sync_hold_reason||'';
    report.sync_hold_reason=/^[A-Z0-9_]{1,64}$/.test(reason)?reason:null;
    stage='ALL_COLUMN_SHAPES';
    for(const [table,cols] of Object.entries(expected)){
      for(const [col,want] of Object.entries(cols)){
        const rows=await q("SELECT COALESCE(jsonb_typeof("+col+"),'sql_null') AS kind,count(*)::int AS n FROM public."+table+" WHERE athlete_id=$1 GROUP BY 1 ORDER BY 1");
        report.storage.push({field:table+'.'+col,expected:want,types:rows});
      }
    }
    const fieldsFor=table=>Object.entries(expected[table]);
    const maxRows=10000;
    const totals={};
    const deadline=Date.now()+180000;
    for(const table of ['activities','activity_sources','audit_log']){
      stage='DECODE_'+table.toUpperCase();
      const [n]=await q('SELECT count(*)::int AS n FROM public.'+table+' WHERE athlete_id=$1');
      if(n.n>maxRows)fail('ROW_BUDGET_EXCEEDED');
      totals[table]=n.n;
      const fields=fieldsFor(table);
      for(const [col] of fields)report.decoded[table+'.'+col]={inspected:0,outer:{},decoded:{},invalid_json:0,wrong_shape:0};
      let after=null,seen=0;
      const cursorCast=table==='audit_log'?'bigint':'varchar';
      const extra=table==='activities'?',activity_type,duration_s,distance_m':table==='activity_sources'?',provider':'';
      const projections=fields.map(([c])=>"jsonb_typeof("+c+") AS "+c+"_type,"+c).join(',');
      for(;;){
        if(Date.now()>deadline)fail('SCAN_TIME_BUDGET_EXCEEDED');
        const rows=await q('SELECT id::text AS page_id'+extra+','+projections+' FROM public.'+table+' WHERE athlete_id=$1 AND ($2::'+cursorCast+' IS NULL OR id>$2::'+cursorCast+') ORDER BY id LIMIT 16',[id,after]);
        if(!rows.length)break;
        for(const row of rows){
          const d={};
          for(const [col,want] of fields)d[col]=decode(row[col],row[col+'_type']||'sql_null',want,report.decoded[table+'.'+col]);
          if(table==='activities'){
            const sport=allowedSports.has(row.activity_type)?row.activity_type:'other_unclassified';
            const s=d.canonical_summary_json;
            cover(report.canonical,s);
            report.sports[sport]??=coverage();cover(report.sports[sport],s);
            if(!finite(s?.duration_s))report.integrity.summary_duration_missing++;
            else if(row.duration_s==null||Math.abs(Number(row.duration_s)-s.duration_s)>0.001)report.integrity.duration_summary_mismatch++;
            if(!finite(s?.distance_m))report.integrity.summary_distance_missing++;
            else if(row.distance_m==null||Math.abs(Number(row.distance_m)-s.distance_m)>0.001)report.integrity.distance_summary_mismatch++;
          }
          if(table==='activity_sources'){
            const provider=['garmin','concept2','rp3','manual'].includes(row.provider)?row.provider:'other';
            report.sources[provider]??=coverage();cover(report.sources[provider],d.summary_json);
            report.streams[provider]??=streamCoverage();const r=report.streams[provider];r.n++;
            const samples=Array.isArray(d.samples_json)?d.samples_json:[],intervals=Array.isArray(d.intervals_json)?d.intervals_json:[];
            if(samples.length>25000||intervals.length>5000)fail('STREAM_BUDGET_EXCEEDED');
            if(samples.length)r.with_samples++;
            if(intervals.length)r.with_intervals++;
            r.stored_samples+=samples.length;r.stored_intervals+=intervals.length;
            if(r.stored_samples>50000000||r.stored_intervals>5000000)fail('TOTAL_STREAM_BUDGET_EXCEEDED');r.max_samples=Math.max(r.max_samples,samples.length);
            if(finite(d.raw_payload_json?.record_count)&&d.raw_payload_json.record_count>samples.length)r.fit_records_exceed_stored++;
            const found=new Set();
            for(const p of samples)if(p&&shape(p)==='object')for(const k of points)if(finite(p[k])){r.field_points[k]++;found.add(k);}
            for(const k of found)r.field_sources[k]++;
          }
          seen++;
        }
        after=rows.at(-1).page_id;
        if(seen>n.n)fail('PAGE_COUNT_MISMATCH');
      }
      if(seen!==n.n)fail('PAGE_COUNT_MISMATCH');
    }
    report.scanned_rows=totals;
    const unscanned=report.storage.filter(x=>!Object.hasOwn(report.decoded,x.field)&&x.types.some(t=>t.n>0));
    report.nonempty_other_fields=unscanned.map(x=>x.field);
    if(Object.values(report.decoded).some(x=>x.invalid_json||x.wrong_shape)||unscanned.length)report.status='HOLD_SHAPE_REVIEW';
    if(driver.legacy_object!=='string'||driver.legacy_array!=='string'||driver.explicit_object!=='object'||driver.explicit_array!=='array'||driver.explicit_text_cast!=='object'||driver.text_cursor_unchanged!==true)report.status='HOLD_DRIVER_REVIEW';
    return report;
  });
}catch(e){
  const code=String(e?.code||'');
  result={gate:'SPORT_ANALYTICS_A02A',status:'HOLD',stage,reason:e?.gateCode||'QUERY_OR_RUNTIME_FAILED',sqlstate:/^[0-9A-Z]{5}$/.test(code)?code:null};
}finally{if(sql)await sql.end({timeout:5}).catch(()=>{});}
console.log(JSON.stringify(result,null,2));
console.log('SPORT_ANALYTICS_A02A='+result.status);
process.exitCode=result.status==='PASS_READONLY_CAPTURE'?0:1;
