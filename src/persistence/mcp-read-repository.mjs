// Prepared primitives for MCP.5 only; intentionally not registered in server.mjs.
// No provision, mutation, unrestricted repository or MCP response serialization.
export function createMcpReadRepository(db,{ownerSubject}={}){
 if(typeof ownerSubject!=='string'||!ownerSubject||typeof db?.transaction!=='function')throw Error('explicit owner and DB transaction required');
 const read=fn=>db.transaction(async conn=>{
  await conn.query('SET TRANSACTION READ ONLY');
  await conn.query("SET LOCAL statement_timeout = '5s'");
  return fn(conn);
 });
 return Object.freeze({
  async lookupExistingOwner(subject){
   if(subject!==ownerSubject)return null;
   return read(async conn=>{
    const rows=await conn.query('SELECT auth_subject, role, athlete_id, active FROM app_principals WHERE auth_subject=? LIMIT 1',[subject]);
    const r=rows[0];return r?.active===true&&r.role==='athlete'&&r.auth_subject===subject&&r.athlete_id?{subject:r.auth_subject,role:r.role,athleteId:r.athlete_id,active:true,owner:true}:null;
   });
  },
  async listPerformanceTestsInRange(athleteId,{from,to,limit}){
   const f=new Date(from),t=new Date(to);
   if(typeof athleteId!=='string'||!athleteId||!Number.isFinite(+f)||!Number.isFinite(+t)||+t<=+f||+t-+f>367*86400000||!Number.isInteger(limit)||limit<1||limit>51)throw Error('invalid bounded read');
   return read(async conn=>conn.query('SELECT protocol_id, protocol_version, modality, status, scheduled_at, performed_at, protocol_snapshot_json, result_json FROM performance_tests WHERE athlete_id=? AND scheduled_at>=? AND scheduled_at<? ORDER BY scheduled_at DESC, created_at DESC, id DESC LIMIT ?',[athleteId,f,t,limit]));
  }
 });
}
