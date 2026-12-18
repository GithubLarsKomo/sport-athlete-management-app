import { validDate } from '../domain/garmin-client.mjs';
import { GarminError } from '../domain/garmin-fit-archive.mjs';
import { assertActive, persistGarminActivity, validateGarminIncoming } from './garmin-import.mjs';

const fail=code=>{throw new GarminError(code);};
const isId=x=>typeof x==='string'&&/^[1-9][0-9]{0,19}$/.test(x);
const validHash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const plusDay=x=>new Date(Date.parse(x+'T00:00:00Z')+86400000).toISOString().slice(0,10);
const today=()=>new Date().toISOString().slice(0,10);
const cursorKey='history_window_v1';
const actor='operator:garmin-personal-api';

function validateProfileDate(date) {
  if(!validDate(date)||date>today()) fail('PROFILE_DATE');
}
async function fingerprint(client,date) {
  validateProfileDate(date);
  const value=await client.accountFingerprint(date);
  if(!validHash(value)) fail('PROFILE_IDENTITY');
  return value;
}
async function assertBound(db,athleteId,fp) {
  const rows=await db.query('SELECT profile_fingerprint FROM garmin_personal_bindings WHERE athlete_id=?',[athleteId]);
  if(rows.length!==1) fail('ACCOUNT_NOT_BOUND');
  if(rows[0].profile_fingerprint.trim()!==fp) fail('ACCOUNT_MISMATCH');
}
// Fence stale scheduled workers at both read and commit, and require
// explicit disarming before any manual operation on a bound athlete.
async function assertOperation(db,athleteId,syncClaim=null) {
  const rows=await db.query('SELECT sync_state,sync_claim FROM garmin_personal_bindings WHERE athlete_id=?',[athleteId]);
  if(syncClaim!==null){
    if(rows.length!==1||rows[0].sync_state!=='running'||rows[0].sync_claim!==syncClaim)fail('SYNC_CLAIM_LOST');
  }else if(rows.length&&rows[0].sync_state!=='disabled')fail('SYNC_MANUAL_BLOCKED');
}
function translate(e) {
  if(e instanceof GarminError) throw e;
  fail(e?.code==='23505'?'CONCURRENT_IDENTITY_CONFLICT':'DB_SYNC_FAILED');
}
export async function bindGarminAccount({db,client,athleteId,referenceId,profileDate}) {
  if(!isId(referenceId)) fail('REFERENCE_ID');
  await assertActive(db,athleteId);
  await assertOperation(db,athleteId);
  const fp=await fingerprint(client,profileDate);
  const list=await client.listPage({start:0,limit:20});
  if(!list.includes(referenceId)) fail('ACCOUNT_REFERENCE_NOT_FOUND');
  try {
    return await db.transaction(async conn=>{
      await assertActive(conn,athleteId,true);
      await assertOperation(conn,athleteId);
      const old=await conn.query('SELECT profile_fingerprint FROM garmin_personal_bindings WHERE athlete_id=?',[athleteId]);
      if(old.length) {
        if(old[0].profile_fingerprint.trim()!==fp) fail('ACCOUNT_MISMATCH');
        return {status:'PASS',mode:'bind',disposition:'already_bound'};
      }
      const other=await conn.query('SELECT athlete_id FROM garmin_personal_bindings WHERE profile_fingerprint=?',[fp]);
      if(other.length) fail('PROFILE_ALREADY_BOUND');
      const anchor=await conn.query('SELECT athlete_id FROM activity_sources WHERE garmin_connect_activity_id=?',[referenceId]);
      if(anchor.length&&anchor[0].athlete_id!==athleteId) fail('CLOUD_ATHLETE_CONFLICT');
      const existing=await conn.query('SELECT 1 FROM activity_sources WHERE athlete_id=? AND garmin_connect_activity_id IS NOT NULL LIMIT 1',[athleteId]);
      if(existing.length&&!anchor.length) fail('EXISTING_ACCOUNT_ANCHOR_REQUIRED');
      await conn.query('INSERT INTO garmin_personal_bindings (athlete_id,profile_fingerprint) VALUES (?,?)',[athleteId,fp]);
      await conn.query("INSERT INTO audit_log (athlete_id,actor_subject,event_type,entity_type,entity_id,details_json) VALUES (?,?,'activity.garmin_account_bound','athlete',?,?::text::jsonb)",[athleteId,actor,athleteId,JSON.stringify({provider:'garmin',method:'profile_fingerprint_v1',operator_reference_verified:true})]);
      return {status:'PASS',mode:'bind',disposition:'bound'};
    });
  } catch(e){translate(e);}
}

export async function enumerateWindow(client,from,to) {
  const result=[], seen=new Set();
  for(let start=0;start<=20;start+=10) {
    const rows=await client.listWindowPage({from,to,start,limit:10});
    if(!Array.isArray(rows)||rows.length>10) fail('LIST_SHAPE');
    for(const row of rows) {
      if(!isId(row?.id)||!validDate(row.date)||row.date<from||row.date>to) fail('LIST_WINDOW_MISMATCH');
      if(seen.has(row.id)) fail('LIST_PAGINATION_UNSTABLE');
      seen.add(row.id);result.push(row);
      if(result.length>20) fail('WINDOW_ACTIVITY_LIMIT');
    }
    if(rows.length<10) return result.sort((a,b)=>a.date.localeCompare(b.date)||a.id.localeCompare(b.id));
  }
  fail('WINDOW_ACTIVITY_LIMIT');
}

function validateWindow(from,to) {
  // Conservatively exclude yesterday in UTC too, so no local-zone current day
  // is marked complete. Recent/open-day sync is a separate scheduling gate.
  if(!validDate(from)||!validDate(to)||from>to||
     Date.parse(to)-Date.parse(from)>6*86400000||plusDay(to)>=today()) fail('WINDOW_RANGE');
}
async function state(db,athleteId) {
  const rows=await db.query("SELECT cursor_value FROM activity_import_cursors WHERE athlete_id=? AND provider='garmin' AND cursor_key=?",[athleteId,cursorKey]);
  if(!rows.length) return null;
  let v;try{v=JSON.parse(rows[0].cursor_value);}catch{fail('CURSOR_INVALID');}
  if(v?.version!==1||!validDate(v.first)||!validDate(v.through)||v.first>v.through) fail('CURSOR_INVALID');
  return v;
}
function nextState(old,from,to) {
  if(old&&(from<old.first||from>plusDay(old.through))) fail('WINDOW_NOT_CONTIGUOUS');
  return {version:1,first:old?.first||from,through:old&&old.through>to?old.through:to};
}
class Rollback extends Error {constructor(result){super('PREVIEW_ROLLBACK');this.result=result;}}

export async function syncGarminWindow({db,client,athleteId,profileDate,from,to,apply=false,syncClaim=null}) {
  if(typeof apply!=='boolean') fail('IMPORT_MODE');
  validateWindow(from,to);
  await assertActive(db,athleteId);
  await assertOperation(db,athleteId,syncClaim);
  const fp=await fingerprint(client,profileDate);
  await assertBound(db,athleteId,fp);
  nextState(await state(db,athleteId),from,to);
  const list=await enumerateWindow(client,from,to);
  const incoming=[];
  // Network I/O is outside the database transaction; no partial commits.
  for(const entry of list) {
    const data=await client.downloadFit(entry.id);
    validateGarminIncoming(data,entry.id);
    incoming.push({entry,data});
  }
  const check=await enumerateWindow(client,from,to);
  if(JSON.stringify(list)!==JSON.stringify(check)) fail('WINDOW_CHANGED');
  try {
    return await db.transaction(async conn=>{
      await assertActive(conn,athleteId,true);
      await assertOperation(conn,athleteId,syncClaim);
      await assertBound(conn,athleteId,fp);
      const old=await state(conn,athleteId);
      const next=nextState(old,from,to);
      const counts={created:0,linked_existing:0,exact_duplicate:0,auto_merged:0,review:0};
      for(const {entry,data} of incoming) {
        const d=await persistGarminActivity(conn,athleteId,data,entry.id);
        counts[d]++;
      }
      await conn.query("INSERT INTO activity_import_cursors (athlete_id,provider,cursor_key,cursor_value) VALUES (?,'garmin',?,?) ON CONFLICT (athlete_id,provider,cursor_key) DO UPDATE SET cursor_value=EXCLUDED.cursor_value, updated_at=CURRENT_TIMESTAMP",[athleteId,cursorKey,JSON.stringify(next)]);
      const result={status:'PASS',mode:apply?'apply':'preview',listed:list.length,...counts,committed:apply,
        checkpoint_advanced:apply&&(!old||next.through>old.through)};
      if(!apply) throw new Rollback(result);
      return result;
    });
  }catch(e){if(e instanceof Rollback)return e.result;translate(e);}
}
