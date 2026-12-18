import {validateWellnessRange} from '../domain/garmin-wellness-probe.mjs';

const blocked=reason=>({status:'BLOCKED',reason});
const hold=reason=>({status:'HOLD',reason});

// Use the exact shared activity/manual/control operation lock, but on a
// transaction explicitly READ ONLY before any SELECT. No durable claim/state
// change is made; this is a short operator capability inspection, not a job.
export async function runWellnessCapability({sql,athleteId,from,to,enabled=false,clientFactory}){
  if(enabled!==true)return blocked('WELLNESS_DISABLED');
  if(typeof athleteId!=='string'||!/^[A-Za-z0-9_.:@-]{1,64}$/.test(athleteId))return blocked('WELLNESS_OWNER');
  try{validateWellnessRange(from,to);}catch{return blocked('WELLNESS_RANGE');}
  try{
    return await sql.begin(async tx=>{
      await tx.unsafe('SET TRANSACTION READ ONLY');
      await tx.unsafe("SET LOCAL statement_timeout='10s'");
      const [lock]=await tx.unsafe("SELECT pg_try_advisory_xact_lock(hashtext('sam:garmin:operation:v2'),hashtext($1)) AS acquired",[athleteId]);
      if(lock?.acquired!==true)return blocked('WELLNESS_LOCK_BUSY');
      async function state(){
        const rows=await tx.unsafe(
          "SELECT b.profile_fingerprint,b.sync_state,b.sync_claim,b.sync_hold_reason,b.sync_state_changed_at,c.cursor_value FROM garmin_personal_bindings b JOIN athletes a ON a.id=b.athlete_id AND a.active=TRUE JOIN activity_import_cursors c ON c.athlete_id=b.athlete_id AND c.provider='garmin' AND c.cursor_key='history_window_v1' WHERE b.athlete_id=$1",
          [athleteId]);
        return rows.length===1?rows[0]:null;
      }
      const before=await state();
      if(!before)return blocked('WELLNESS_BINDING_REQUIRED');
      if(!['disabled','ready'].includes(before.sync_state)||before.sync_claim!==null||before.sync_hold_reason!==null)return blocked('WELLNESS_ACTIVITY_STATE');
      let cp;
      try{
        cp=JSON.parse(before.cursor_value);
        if(cp?.version!==1||cp.first>cp.through)throw Error();
        validateWellnessRange(cp.first,cp.first);
        validateWellnessRange(cp.through,cp.through);
      }catch{return blocked('WELLNESS_CHECKPOINT');}
      const fingerprint=typeof before.profile_fingerprint==='string'?before.profile_fingerprint.trim():'';
      if(!/^[a-f0-9]{64}$/.test(fingerprint))return blocked('WELLNESS_BINDING_INVALID');
      let result;
      try{
        const client=await clientFactory();
        if(await client.accountFingerprint(cp.through)!==fingerprint)return hold('WELLNESS_ACCOUNT_MISMATCH');
        result=await client.probeWellness({from,to});
      }catch{return hold('WELLNESS_PROVIDER_PREFLIGHT');}
      const after=await state();
      if(JSON.stringify(before)!==JSON.stringify(after))return hold('WELLNESS_ACTIVITY_STATE_CHANGED');
      return {...result,account_identity:'PASS',activity_state_unchanged:true,read_only:true};
    });
  }catch{return hold('WELLNESS_DB_OR_LOCK_UNVERIFIED');}
}
