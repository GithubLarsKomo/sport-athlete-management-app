import {randomUUID} from 'node:crypto';
import {validDate} from '../domain/garmin-client.mjs';
import {GarminError} from '../domain/garmin-fit-archive.mjs';
import {assertActive} from './garmin-import.mjs';
import {syncGarminWindow} from './garmin-window-sync.mjs';

const day=86400000;
const shift=(date,n)=>new Date(Date.parse(date+'T00:00:00Z')+n*day).toISOString().slice(0,10);
const min=(a,b)=>a<b?a:b;
const max=(a,b)=>a>b?a:b;
const fail=code=>{throw new GarminError(code);};

// One bounded window per run. Never infer the historical start or skip a gap.
// Two days of overlap including the previous checkpoint; maximum seven days.
export function planRecentWindow(checkpoint, utcToday) {
  if(!validDate(utcToday)) fail('SYNC_CLOCK_INVALID');
  if(checkpoint?.version!==1||!validDate(checkpoint.first)||!validDate(checkpoint.through)||
     checkpoint.first>checkpoint.through) fail('SYNC_CHECKPOINT_REQUIRED');
  const latest=shift(utcToday,-2);
  if(checkpoint.through>latest) fail('SYNC_CHECKPOINT_FUTURE');
  const from=max(checkpoint.first,shift(checkpoint.through,-1));
  return {from,to:min(latest,shift(from,6))};
}
function reason(e) {
  // Only a bounded, machine-generated error identifier is retained.
  return e instanceof GarminError&&/^[A-Z][A-Z0-9_]{0,63}$/.test(e.code)?e.code:'SYNC_UNEXPECTED';
}
async function claim(db,athleteId,utcToday) {
  return db.transaction(async conn=>{
    await assertActive(conn,athleteId,true);
    const rows=await conn.query('SELECT sync_state FROM garmin_personal_bindings WHERE athlete_id=? FOR UPDATE',[athleteId]);
    if(rows.length!==1) return {status:'BLOCKED',reason:'ACCOUNT_NOT_BOUND'};
    const state=rows[0].sync_state;
    if(state!=='ready') return {status:'BLOCKED',reason:state==='running'?'SYNC_RUNNING':state==='hold'?'SYNC_HOLD':'SYNC_DISABLED'};
    const cursor=await conn.query("SELECT cursor_value FROM activity_import_cursors WHERE athlete_id=? AND provider='garmin' AND cursor_key='history_window_v1'",[athleteId]);
    let window;
    try {
      let checkpoint;
      try {checkpoint=JSON.parse(cursor[0]?.cursor_value);} catch {fail('SYNC_CHECKPOINT_REQUIRED');}
      window=planRecentWindow(checkpoint,utcToday);
    } catch(e) {
      const code=reason(e);
      await conn.query("UPDATE garmin_personal_bindings SET sync_state='hold',sync_hold_reason=?,sync_state_changed_at=CURRENT_TIMESTAMP WHERE athlete_id=?",[code,athleteId]);
      return {status:'HOLD',reason:code};
    }
    const token=randomUUID();
    await conn.query("UPDATE garmin_personal_bindings SET sync_state='running',sync_claim=?,sync_state_changed_at=CURRENT_TIMESTAMP WHERE athlete_id=?",[token,athleteId]);
    return {status:'CLAIMED',token,...window};
  });
}
async function finish(db,athleteId,token,holdReason) {
  const rows=await db.query("UPDATE garmin_personal_bindings SET sync_state=?,sync_claim=NULL,sync_hold_reason=?,sync_state_changed_at=CURRENT_TIMESTAMP WHERE athlete_id=? AND sync_state='running' AND sync_claim=? RETURNING athlete_id",
    [holdReason?'hold':'ready',holdReason,athleteId,token]);
  if(rows.length!==1) fail('SYNC_CLAIM_LOST');
}

// G2a.2 uses the same exclusive operation lock as manual imports and controls.
// The factory is lazy: no token exchange, key read, or provider call before claim.
export async function runRecentSync({db,athleteId,enabled=false,clientFactory,utcToday=new Date().toISOString().slice(0,10)}) {
  if(enabled!==true) return {status:'BLOCKED',reason:'SYNC_DISABLED'};
  if(typeof athleteId!=='string'||!/^[A-Za-z0-9_.:@-]{1,64}$/.test(athleteId))return {status:'BLOCKED',reason:'ATHLETE_ID'};
  try {
    const locked=await db.withGarminExclusive(athleteId,()=>runClaimedSync({db,athleteId,clientFactory,utcToday}));
    return locked.acquired?locked.value:{status:'BLOCKED',reason:'SYNC_RUNNING'};
  }catch{return {status:'HOLD',reason:'SYNC_LOCK_OUTCOME_UNKNOWN'};}
}
async function runClaimedSync({db,athleteId,clientFactory,utcToday}) {
  let claimed;
  try {claimed=await claim(db,athleteId,utcToday);}
  catch(e) {return {status:'BLOCKED',reason:reason(e)};}
  if(claimed.status!=='CLAIMED') return claimed;
  const {token,from,to}=claimed;
  let result;
  try {
    const client=await clientFactory();
    result=await syncGarminWindow({db,client,athleteId,profileDate:to,from,to,apply:true,syncClaim:token});
    if(result.status!=='PASS'||result.committed!==true) fail('SYNC_NOT_COMMITTED');
  } catch(e) {
    const code=reason(e);
    try {await finish(db,athleteId,token,code);}
    catch {return {status:'HOLD',reason:'SYNC_FINALIZATION_UNKNOWN'};}
    return {status:'HOLD',reason:code};
  }
  // If the process crashes or finalization fails after import, RUNNING remains
  // a durable fail-closed barrier. A human must reconcile before any re-arm.
  try {await finish(db,athleteId,token,null);}
  catch {return {status:'HOLD',reason:'SYNC_FINALIZATION_UNKNOWN'};}
  return result;
}
