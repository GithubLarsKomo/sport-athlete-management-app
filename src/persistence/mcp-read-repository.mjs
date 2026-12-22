// Prepared primitives for MCP.5 only; intentionally not registered in server.mjs.
// No provisioning, mutation, arbitrary target athlete, or MCP response serialization.
export function createMcpReadRepository(db,{ownerSubject}={}){
 if(typeof ownerSubject!=='string'||!ownerSubject||typeof db?.transaction!=='function')throw Error('explicit owner and DB transaction required');
 const read=fn=>db.transaction(async conn=>{
  await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await conn.query("SET LOCAL statement_timeout = '5s'");
  return fn(conn);
 });
 const lookup=async(conn,subject)=>{
  const rows=await conn.query('SELECT auth_subject, role, athlete_id, active FROM app_principals WHERE auth_subject=? LIMIT 1',[subject]);
  const r=rows[0];return r?.active===true&&r.role==='athlete'&&r.auth_subject===subject&&r.athlete_id?{subject:r.auth_subject,role:r.role,athleteId:r.athlete_id,active:true,owner:true}:null;
 };
 return Object.freeze({
  async lookupExistingOwner(subject){
   if(subject!==ownerSubject)return null;
   return read(conn=>lookup(conn,subject));
  },
  async listPerformanceTestsInRange(subject,{from,to,limit}){
   if(subject!==ownerSubject)throw Error('owner required');
   const f=new Date(from),t=new Date(to);
   if(typeof from!=='string'||typeof to!=='string'||!Number.isFinite(+f)||!Number.isFinite(+t)||+t<=+f||+t-+f>367*86400000||!Number.isInteger(limit)||limit<1||limit>51)throw Error('invalid bounded read');
   return read(async conn=>{
    const principal=await lookup(conn,subject);
    if(!principal)throw Error('active owner required');
    return conn.query('SELECT protocol_id, protocol_version, modality, status, scheduled_at, performed_at, protocol_snapshot_json, result_json FROM performance_tests WHERE athlete_id=? AND scheduled_at>=? AND scheduled_at<? ORDER BY scheduled_at DESC, created_at DESC, id DESC LIMIT ?',[principal.athleteId,f,t,limit]);
   });
  }
 });
}
