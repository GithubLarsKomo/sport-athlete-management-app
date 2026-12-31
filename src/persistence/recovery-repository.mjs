const columns="session_uuid,started_at,local_date::text,timezone,active_seconds,breaths_per_minute,inhale_fraction,ritual,mode,created_at";
const project=r=>({...r,source:'autonomic_balance',outcome:'completed',started_at:new Date(r.started_at).toISOString(),created_at:new Date(r.created_at).toISOString(),active_seconds:Number(r.active_seconds),breaths_per_minute:Number(r.breaths_per_minute),inhale_fraction:Number(r.inhale_fraction)});
async function owner(conn,subject,lock=false){
 const rows=await conn.query("SELECT a.id FROM athletes a JOIN app_principals p ON p.athlete_id=a.id WHERE p.auth_subject=? AND a.auth_subject=? AND p.role='athlete' AND p.active=TRUE AND a.active=TRUE"+(lock?" FOR SHARE OF a,p":""),[subject,subject]);
 return rows.length===1?rows[0].id:null;
}
export async function listRecoverySessions(conn,athleteId,{from,through,limit}){
 const params=[athleteId,from,through];
 const [summary]=await conn.query("SELECT count(*)::int AS session_count,COALESCE(sum(active_seconds),0)::bigint AS active_seconds FROM autonomic_recovery_sessions WHERE athlete_id=? AND local_date BETWEEN ?::date AND ?::date",params);
 const rows=await conn.query("SELECT "+columns+" FROM autonomic_recovery_sessions WHERE athlete_id=? AND local_date BETWEEN ?::date AND ?::date ORDER BY started_at DESC,session_uuid LIMIT ?",[...params,limit+1]);
 return {schema_version:1,source:'autonomic_balance',from,through,session_count:Number(summary.session_count),active_seconds:Number(summary.active_seconds),rows:rows.slice(0,limit).map(project),truncated:rows.length>limit};
}
export function createRecoveryRepository(db){return {
 async recoveryOwnerReady(subject){const id=await owner(db,subject);if(!id)return false;await db.query("SELECT 1 FROM autonomic_recovery_sessions WHERE athlete_id=? LIMIT 1",[id]);return true},
 async saveRecoverySession(subject,normalized){
  return db.transaction(async conn=>{
   const id=await owner(conn,subject,true);if(!id)return null;
   const p=normalized.payload;
   const inserted=await conn.query("INSERT INTO autonomic_recovery_sessions(athlete_id,session_uuid,schema_version,started_at,local_date,timezone,active_seconds,breaths_per_minute,inhale_fraction,ritual,mode,content_hash) VALUES (?,?,1,?::timestamptz,?::date,?,?,?,?,?,?,?) ON CONFLICT(athlete_id,session_uuid) DO NOTHING RETURNING session_uuid",[id,p.session_uuid,p.started_at,normalized.localDate,p.timezone,p.active_seconds,p.breaths_per_minute,p.inhale_fraction,p.ritual,p.mode,normalized.hash]);
   if(!inserted.length){const [prior]=await conn.query("SELECT content_hash FROM autonomic_recovery_sessions WHERE athlete_id=? AND session_uuid=?",[id,p.session_uuid]);if(prior?.content_hash!==normalized.hash)return {conflict:true};}
   else await conn.query("INSERT INTO audit_log(athlete_id,actor_subject,event_type,entity_type,entity_id,details_json) VALUES (?,?,'journal.recovery_recorded','autonomic_recovery_session',?,?::text::jsonb)",[id,subject,p.session_uuid,JSON.stringify({source:'autonomic_balance',schema_version:1})]);
   return {schema_version:1,session_uuid:p.session_uuid,status:'recorded',idempotent:!inserted.length};
  });
 },
 listRecoverySessions:(id,range)=>listRecoverySessions(db,id,range)
};}

/** Bounded descriptive projection; caller owns read-only transaction and authorization.
 * Berlin start dates deliberately independent of the capture timezone.
 */
export async function summarizeRecoveryBerlin(conn,athleteId,{from,through}){
 const days=(await conn.query(
  "SELECT to_char(started_at AT TIME ZONE 'Europe/Berlin','YYYY-MM-DD') AS local_date,count(*)::int AS session_count,COALESCE(sum(active_seconds),0)::bigint AS active_seconds,count(*) FILTER (WHERE ritual='evening')::int AS evening_count FROM autonomic_recovery_sessions WHERE athlete_id=? AND started_at>= (?::date::timestamp AT TIME ZONE 'Europe/Berlin') AND started_at< ((?::date+1)::timestamp AT TIME ZONE 'Europe/Berlin') GROUP BY 1 ORDER BY 1",
  [athleteId,from,through]
 )).map(r=>({local_date:r.local_date,session_count:Number(r.session_count),active_seconds:Number(r.active_seconds),evening_count:Number(r.evening_count)}));
 return {source:'autonomic_balance',session_count:days.reduce((a,r)=>a+r.session_count,0),active_seconds:days.reduce((a,r)=>a+r.active_seconds,0),evening_count:days.reduce((a,r)=>a+r.evening_count,0),days};
}
