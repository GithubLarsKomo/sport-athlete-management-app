import {readJson,sendJson} from '../http.mjs';
import {gatewayAuthorized,normalizeRecovery} from './recovery-sync.mjs';
export async function handleRecoverySync(req,res,url,config,repository){
 if(!config.recoverySync?.enabled)return sendJson(res,503,{error:'recovery_sync_disabled'});
 if(!gatewayAuthorized(req,config))return sendJson(res,403,{error:'recovery_gateway_denied'});
 if(url.search||!['GET','POST'].includes(req.method))return sendJson(res,405,{error:'recovery_method'});
 const subject=config.recoverySync.ownerSubject;
 try{
  if(req.method==='GET'){
   if(!await repository.recoveryOwnerReady(subject))return sendJson(res,403,{error:'recovery_owner_required'});
   return sendJson(res,200,{schema_version:1,status:'ready'});
  }
  if(req.headers.origin!==config.recoverySync.clientOrigin||(req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin')||!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))return sendJson(res,403,{error:'recovery_origin_denied'});
  const normalized=normalizeRecovery(await readJson(req,4096));
  if(!normalized)return sendJson(res,400,{error:'invalid_recovery_session'});
  const result=await repository.saveRecoverySession(subject,normalized);
  if(!result)return sendJson(res,403,{error:'recovery_owner_required'});
  if(result.conflict)return sendJson(res,409,{error:'recovery_idempotency_conflict'});
  return sendJson(res,result.idempotent?200:201,result);
 }catch(error){return sendJson(res,error.statusCode||503,{error:error.statusCode?'invalid_recovery_request':'recovery_unavailable'})}
}
