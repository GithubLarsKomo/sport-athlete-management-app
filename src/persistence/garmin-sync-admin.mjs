import {GarminError} from '../domain/garmin-fit-archive.mjs';
import {assertActive} from './garmin-import.mjs';
import {planRecentWindow} from './garmin-recent-sync.mjs';
const fail=code=>{throw new GarminError(code);};

// All changes require an idle operation lock. Never re-arm directly from HOLD
// or RUNNING; expected state and exact checkpoint are checked inside the lock.
export async function controlGarminSync({db,athleteId,action,expectedState,checkpoint,confirmed=false,reconciled=false,workersStopped=false}){
  if(confirmed!==true||!['arm','disarm','recover'].includes(action))fail('CONTROL_NOT_CONFIRMED');
  await assertActive(db,athleteId);
  const locked=await db.withGarminExclusive(athleteId,async conn=>{
    await assertActive(conn,athleteId,true);
    const rows=await conn.query('SELECT sync_state FROM garmin_personal_bindings WHERE athlete_id=? FOR UPDATE',[athleteId]);
    if(rows.length!==1)fail('ACCOUNT_NOT_BOUND');
    const current=rows[0].sync_state;
    if(current!==expectedState)fail('CONTROL_STATE_CHANGED');
    const cursor=await conn.query("SELECT cursor_value FROM activity_import_cursors WHERE athlete_id=? AND provider='garmin' AND cursor_key='history_window_v1'",[athleteId]);
    let cp=null;
    if(cursor.length){try{cp=JSON.parse(cursor[0].cursor_value);}catch{fail('CURSOR_INVALID');}}
    if(cp!==null)planRecentWindow(cp,new Date().toISOString().slice(0,10));
    const actual=cp===null?'none':cp.first+':'+cp.through;
    if(actual!==checkpoint)fail('CONTROL_CHECKPOINT_CHANGED');
    if(action==='arm'&&(current!=='disabled'||!cp))fail('ARM_PRECONDITION');
    if(action==='disarm'&&!['ready','disabled'].includes(current))fail('DISARM_PRECONDITION');
    if(action==='recover'&&(!['hold','running'].includes(current)||reconciled!==true||workersStopped!==true))fail('RECOVERY_PRECONDITION');
    const next=action==='arm'?'ready':'disabled';
    await conn.query('UPDATE garmin_personal_bindings SET sync_state=?,sync_claim=NULL,sync_hold_reason=NULL,sync_state_changed_at=CURRENT_TIMESTAMP WHERE athlete_id=?',[next,athleteId]);
    await conn.query("INSERT INTO audit_log (athlete_id,actor_subject,event_type,entity_type,entity_id,details_json) VALUES (?,?,'activity.garmin_sync_control','athlete',?,?::text::jsonb)",[athleteId,'operator:garmin-personal-api',athleteId,JSON.stringify({action,previous:current,next,reconciled:action==='recover'})]);
    return {status:'PASS',state:next};
  });
  if(!locked.acquired)fail('SYNC_RUNNING');
  return locked.value;
}
