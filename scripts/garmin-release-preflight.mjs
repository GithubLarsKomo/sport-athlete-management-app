// Standalone: also usable as reviewed source piped into an older running
// application container (docker exec -i -w /app ... node --input-type=module -).
import postgres from 'postgres';
import {createHash} from 'node:crypto';
import {readdir,readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

const migrationsDir=new URL('../migrations/postgresql/',import.meta.url);
const tableNames=['athletes','athlete_profiles','goals','competitions','seasons','mesocycles','microcycles','planned_sessions','daily_checkins','completed_sessions','adaptation_decisions','training_plan_revisions','audit_log','specialist_artifacts','specialist_reasoning_runs','activities','activity_sources','activity_journal_entries','activity_import_cursors','app_principals','coach_athlete_assignments','training_plan_imports','coach_session_notes','performance_test_protocols','performance_tests','garmin_personal_bindings','garmin_wellness_observations','garmin_wellness_coverage','garmin_wellness_sync','journal_period_reviews','autonomic_recovery_sessions','schema_migrations'];
const dateOk=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T00:00:00Z'))&&new Date(Date.parse(x+'T00:00:00Z')).toISOString().slice(0,10)===x;
export function validateManifest(m){
  if(!Array.isArray(m)||m.length<12||m.some((x,i)=>!x||!new RegExp('^'+String(i+1).padStart(3,'0')+'_[a-z0-9_]+\\.sql$').test(x.name)||!/^[a-f0-9]{64}$/.test(x.sha)))throw Error('MANIFEST_INVALID');
  return m;
}
export async function localManifest(){
  const files=(await readdir(migrationsDir)).filter(n=>/^\d+.*\.sql$/.test(n)).sort();
  return validateManifest(await Promise.all(files.map(async name=>({name,sha:createHash('sha256').update((await readFile(new URL(name,migrationsDir),'utf8')).replace(/\r\n/g,'\n')).digest('hex')}))));
}
export function ledgerStatus(expected,actual){
  if(actual.length>expected.length||actual.some((row,i)=>row.migration_name!==expected[i].name||row.sha256.trim()!==expected[i].sha))return 'DRIFT';
  return actual.length===expected.length?'CURRENT':'PENDING';
}
export function summarizeBinding(row,checkpoint,now=new Date()){
  if(!row)return {state:'unbound',checkpoint:'missing'};
  const state=row.sync_state;
  if(!['disabled','ready','running','hold'].includes(state))return {state:'invalid',checkpoint:'unknown'};
  if(!checkpoint)return {state,checkpoint:'missing'};
  let cp;try{cp=JSON.parse(checkpoint.cursor_value);}catch{return {state,checkpoint:'invalid'};}
  if(cp?.version!==1||!dateOk(cp.first)||!dateOk(cp.through)||cp.first>cp.through)return {state,checkpoint:'invalid'};
  const d=86400000,today=now.toISOString().slice(0,10),lag=(Date.parse(today)-2*d-Date.parse(cp.through))/d;
  const age=Math.floor((now.getTime()-new Date(row.sync_state_changed_at).getTime())/60000);
  if(lag<0||!Number.isFinite(age)||age<0)return {state,checkpoint:'invalid'};
  return {state,checkpoint:'valid',closed_day_lag:lag,state_age_minutes:age};
}
export async function probeTarget(sql,expected,athleteId){
  return sql.begin(async tx=>{
    await tx.unsafe('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    await tx.unsafe("SET LOCAL statement_timeout='10s'");
    const [target]=await tx.unsafe("SELECT current_database() AS db,current_user AS role,current_setting('server_version_num')::int AS version,pg_is_in_recovery() AS replica,rolsuper,rolcreaterole,rolcreatedb,rolreplication,rolbypassrls FROM pg_roles WHERE rolname=current_user");
    if(!target||target.db!=='sport_athlete'||target.role!=='sport_athlete_app'||target.version<180000||target.version>=190000||target.replica||target.rolsuper||target.rolcreaterole||target.rolcreatedb||target.rolreplication||target.rolbypassrls)return {status:'HOLD',reason:'TARGET_MISMATCH'};
    const tables=await tx.unsafe("SELECT tablename FROM pg_tables WHERE schemaname='public'");
    const present=new Set(tables.map(t=>t.tablename));
    if(!present.has('schema_migrations'))return {status:'HOLD',reason:'MIGRATION_LEDGER_MISSING'};
    const ledger=await tx.unsafe('SELECT migration_name,sha256 FROM public.schema_migrations ORDER BY migration_name');
    const migration=ledgerStatus(expected,ledger);
    if(migration==='DRIFT')return {status:'HOLD',reason:'MIGRATION_DRIFT'};
    const inventory={expected_tables:tableNames.length,missing_tables:tableNames.filter(t=>!present.has(t)).length,unreviewed_tables:[...present].filter(t=>!tableNames.includes(t)).length};
    if(migration==='PENDING')return {status:'PREPARATION_REQUIRED',reason:'MIGRATIONS_PENDING',applied_migrations:ledger.length,...inventory};
    if(inventory.missing_tables||inventory.unreviewed_tables)return {status:'HOLD',reason:'TABLE_INVENTORY_MISMATCH',...inventory};
    if(!athleteId)return {status:'PREPARATION_REQUIRED',reason:'ATHLETE_NOT_CONFIGURED',...inventory};
    if(!/^[A-Za-z0-9_.:@-]{1,64}$/.test(athleteId))return {status:'HOLD',reason:'ATHLETE_INVALID'};
    const rows=await tx.unsafe('SELECT id FROM public.athletes WHERE id=$1 AND active=TRUE',[athleteId]);
    if(rows.length!==1)return {status:'HOLD',reason:'ATHLETE_NOT_ACTIVE'};
    const [binding]=await tx.unsafe('SELECT sync_state,sync_state_changed_at FROM public.garmin_personal_bindings WHERE athlete_id=$1',[athleteId]);
    const [cp]=await tx.unsafe("SELECT cursor_value FROM public.activity_import_cursors WHERE athlete_id=$1 AND provider='garmin' AND cursor_key='history_window_v1'",[athleteId]);
    const summary=summarizeBinding(binding,cp);
    if(['hold','running','invalid'].includes(summary.state)||summary.checkpoint==='invalid'||(summary.state==='ready'&&summary.checkpoint!=='valid'))return {status:'HOLD',reason:'SYNC_STATE_REVIEW',...summary,...inventory};
    if(summary.state==='unbound'||summary.checkpoint!=='valid')return {status:'PREPARATION_REQUIRED',reason:'MANUAL_BOOTSTRAP_REQUIRED',...summary,...inventory};
    return {status:'PASS',...summary,...inventory};
  });
}
async function main(){
  let sql,result;
  try{
    if(process.env.NODE_ENV!=='production'||!process.env.DATABASE_URL)throw Error('PRODUCTION_CONFIG_REQUIRED');
    const flags=['GARMIN_SCHEDULED_SYNC_ENABLED','GARMIN_PRODUCTION_RELEASE_ENABLED','GARMIN_SYNC_CONTROL_ENABLED'];
    const armed=flags.some(k=>process.env[k]==='true');
    const mode=process.env.GARMIN_MONITOR_MODE==='true';
    if(armed&&!mode)result={status:'HOLD',reason:'ACTIVATION_FLAGS_SET'};
    else{
      const expected=process.argv[2]?validateManifest(JSON.parse(process.argv[2])):await localManifest();
      sql=postgres(process.env.DATABASE_URL,{max:1,connect_timeout:10,idle_timeout:5,prepare:false});
      result=await probeTarget(sql,expected,process.env.GARMIN_PERSONAL_ATHLETE_ID);
      if(!mode&&result.state==='ready')result={...result,status:'HOLD',reason:'UNEXPECTED_READY_STATE'};
      if(mode&&(result.status!=='PASS'||result.state!=='ready'||result.closed_day_lag>1))result={...result,status:'HOLD',reason:'MONITOR_REVIEW_REQUIRED'};
    }
  }catch{result={status:'HOLD',reason:'PREFLIGHT_UNVERIFIED'};}
  finally{if(sql)await sql.end({timeout:5}).catch(()=>{});}
  console.log(JSON.stringify(result));
  console.log('GARMIN_G2A3_TARGET='+result.status);
  process.exitCode=result.status==='PASS'?0:result.status==='PREPARATION_REQUIRED'?2:1;
}
if(process.argv[1]==='-'||process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main();
