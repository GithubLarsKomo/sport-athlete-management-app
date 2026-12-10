import {validDate} from '../domain/garmin-client.mjs';
import {GarminError} from '../domain/garmin-fit-archive.mjs';
import {assertActive} from './garmin-import.mjs';
import {readGarminHistoryCheckpoint,syncGarminWindow} from './garmin-window-sync.mjs';

const lockKey='sport-journal:garmin-personal-scheduled-v1';
const holdKey='scheduled_hold_v1';
const fail=code=>{throw new GarminError(code);};
const shift=(day,n)=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const currentDay=()=>new Date().toISOString().slice(0,10);
const safeReason=e=>e instanceof GarminError&&/^[A-Z][A-Z0-9_]{0,79}$/.test(e.code)?e.code:'SYNC_UNEXPECTED';
const min=(a,b)=>a<b?a:b;
const max=(a,b)=>a>b?a:b;

export function planGarminWindow({startDate,windowDays=3,checkpoint=null,today=currentDay()}) {
  if(!validDate(startDate)||!validDate(today)||!Number.isInteger(windowDays)||windowDays<1||windowDays>7) fail('SCHEDULE_CONFIG');
  const cutoff=shift(today,-2);
  if(startDate>cutoff) fail('START_NOT_CLOSED');
  if(checkpoint&&(checkpoint.version!==1||!validDate(checkpoint.first)||!validDate(checkpoint.through)||
    checkpoint.first!==startDate||checkpoint.through<checkpoint.first||checkpoint.through>cutoff))fail('CHECKPOINT_SCOPE');
  if(!checkpoint||checkpoint.through<cutoff) {
    const from=checkpoint?shift(checkpoint.through,1):startDate;
    return {from,to:min(shift(from,windowDays-1),cutoff),phase:'catch_up'};
  }
  return {from:max(startDate,shift(cutoff,1-windowDays)),to:cutoff,phase:'reconcile'};
}
async function preflight(db,athleteId) {
  await assertActive(db,athleteId);
  const rows=await db.query('SELECT 1 FROM garmin_personal_bindings WHERE athlete_id=?',[athleteId]);
  if(rows.length!==1)fail('ACCOUNT_NOT_BOUND');
}
async function readHold(db,athleteId) {
  const rows=await db.query("SELECT cursor_value FROM activity_import_cursors WHERE athlete_id=? AND provider='garmin' AND cursor_key=?",[athleteId,holdKey]);
  if(!rows.length)return null;
  let v;try{v=JSON.parse(rows[0].cursor_value);}catch{return 'HOLD_INVALID';}
  return v?.version===1&&typeof v.reason==='string'&&/^[A-Z][A-Z0-9_]{0,79}$/.test(v.reason)?v.reason:'HOLD_INVALID';
}
async function writeHold(db,athleteId,reason) {
  await db.transaction(async conn=>{
    await assertActive(conn,athleteId,true);
    await preflight(conn,athleteId);
    await conn.query("INSERT INTO activity_import_cursors (athlete_id,provider,cursor_key,cursor_value) VALUES (?,'garmin',?,?) ON CONFLICT (athlete_id,provider,cursor_key) DO UPDATE SET cursor_value=EXCLUDED.cursor_value,updated_at=CURRENT_TIMESTAMP",
      [athleteId,holdKey,JSON.stringify({version:1,reason,at:new Date().toISOString()})]);
  });
}
function validateConfig(config) {
  if(!validDate(config.profileDate)||config.profileDate>currentDay())fail('PROFILE_DATE');
}
export async function inspectGarminSchedule({db,athleteId,config}) {
  validateConfig(config);
  await preflight(db,athleteId);
  const hold=await readHold(db,athleteId);
  if(hold)return {status:'HOLD',reason:hold};
  return {status:'PASS',mode:'plan',...planGarminWindow({...config,checkpoint:await readGarminHistoryCheckpoint(db,athleteId)})};
}
export async function runScheduledGarmin({db,athleteId,config,enabled=false,createClient}) {
  if(enabled!==true)return {status:'SKIP',reason:'DISABLED'};
  const locked=await db.withAdvisoryLock(lockKey,async()=>{
    const plan=await inspectGarminSchedule({db,athleteId,config});
    if(plan.status!=='PASS')return plan;
    try {
      const client=await createClient();
      const result=await syncGarminWindow({db,client,athleteId,profileDate:config.profileDate,
        from:plan.from,to:plan.to,apply:true});
      return {...result,mode:'scheduled',phase:plan.phase};
    } catch(e) {
      // No automatic retries (including HTTP 429). A subsequent scheduled run
      // does not contact Garmin until the operator explicitly clears the hold.
      const reason=safeReason(e);
      try {await writeHold(db,athleteId,reason);}
      catch {return {status:'FAIL',reason:'HOLD_WRITE_FAILED',operator_stop_required:true};}
      return {status:'FAIL',reason,hold:true};
    }
  });
  return locked.acquired?locked.result:{status:'SKIP',reason:'ALREADY_RUNNING'};
}
export async function clearGarminScheduleHold({db,athleteId,enabled,confirmed}) {
  if(enabled!==false||confirmed!==athleteId)fail('CLEAR_REQUIRES_DISABLED_CONFIRMATION');
  const locked=await db.withAdvisoryLock(lockKey,()=>db.transaction(async conn=>{
    await assertActive(conn,athleteId,true);
    await preflight(conn,athleteId);
    await conn.query("DELETE FROM activity_import_cursors WHERE athlete_id=? AND provider='garmin' AND cursor_key=?",[athleteId,holdKey]);
    return {status:'PASS',mode:'clear_hold'};
  }));
  return locked.acquired?locked.result:{status:'SKIP',reason:'ALREADY_RUNNING'};
}
