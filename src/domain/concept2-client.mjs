const ACCEPT = 'application/vnd.c2logbook.v1+json';
const PAGE_SIZE=250, MAX_PAGES=50, MAX_BYTES=32*1024*1024;
const apiError=(message,statusCode=502)=>Object.assign(new Error(message),{statusCode});
const positiveId=x=>/^[1-9]\d*$/.test(String(x??''));
function rootUrl(baseUrl){
  const u=new URL(baseUrl||'https://log.concept2.com');
  if(u.protocol!=='https:'||u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw apiError('concept2_invalid_origin');
  return u;
}
async function requestJson(url,{accessToken,timeoutMs,fetchImpl,budget}){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
    const response=await fetchImpl(url.toString(),{signal:controller.signal,redirect:'error',headers:{
      Accept:ACCEPT,Authorization:'Bearer '+accessToken,'User-Agent':'sport-athlete-management-app/0.1'
    }});
    if(response.status===401||response.status===403)throw apiError('concept2_authorization_failed');
    if(!response.ok)throw apiError('concept2_http_'+response.status);
    if(!response.body)throw apiError('concept2_invalid_response');
    const chunks=[];
    for await(const chunk of response.body){
      budget.used+=chunk.byteLength;
      if(budget.used>MAX_BYTES)throw apiError('concept2_response_limit');
      chunks.push(Buffer.from(chunk));
    }
    try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw apiError('concept2_invalid_response');}
  }catch(e){
    if(e.statusCode)throw e;
    throw apiError(controller.signal.aborted?'concept2_timeout':'concept2_unreachable');
  }finally{clearTimeout(timer);}
}
export async function fetchConcept2Results({baseUrl='https://log.concept2.com',accessToken,updatedAfter=null,expectedUserId=null,timeoutMs=10000,fetchImpl=fetch}){
  if(!accessToken)throw apiError('concept2_not_configured',503);
  const root=rootUrl(baseUrl);
  const budget={used:0};
  const request=u=>requestJson(u,{accessToken,timeoutMs,fetchImpl,budget});
  if(expectedUserId!==null){
    if(!positiveId(expectedUserId))throw apiError('concept2_invalid_owner');
    const profile=await request(new URL('/api/users/me',root));
    if(String(profile?.data?.id)!==String(expectedUserId))throw apiError('concept2_owner_mismatch');
  }
  const first=new URL('/api/users/me/results',root);
  first.searchParams.set('number',String(PAGE_SIZE));
  if(updatedAfter)first.searchParams.set('updated_after',updatedAfter);
  const results=[],ids=new Set();
  let next=first,page=1,total=null,totalPages=null;
  while(next&&page<=MAX_PAGES){
    const body=await request(next);
    if(!Array.isArray(body?.data)||body.data.length>PAGE_SIZE)throw apiError('concept2_invalid_response');
    for(const result of body.data){
      if(!positiveId(result?.id)||ids.has(String(result.id)))throw apiError('concept2_pagination_conflict');
      if(expectedUserId!==null&&String(result.user_id)!==String(expectedUserId))throw apiError('concept2_owner_mismatch');
      ids.add(String(result.id));results.push(result);
    }
    const p=body.meta?.pagination;
    if(p){
      if(!Number.isInteger(p.total)||p.total<0||!Number.isInteger(p.total_pages)||p.total_pages<0||p.current_page!==page)throw apiError('concept2_pagination_invalid');
      if(total!==null&&(total!==p.total||totalPages!==p.total_pages))throw apiError('concept2_pagination_conflict');
      total=p.total;totalPages=p.total_pages;
    }else if(page!==1||body.data.length===PAGE_SIZE)throw apiError('concept2_pagination_invalid');
    const link=p?.links?.next;
    if(!link){
      if(total!==null&&(results.length!==total||page<totalPages))throw apiError('concept2_pagination_incomplete');
      next=null;break;
    }
    if(typeof link!=='string')throw apiError('concept2_pagination_invalid');
    const u=new URL(link,root);
    // The documented API can return http links. Upgrade only the same origin.
    if(u.protocol==='http:')u.protocol='https:';
    const ownerPath=expectedUserId===null?/^\/api\/users\/(?:me|[1-9]\d*)\/results$/:null;
    const validPath=ownerPath?ownerPath.test(u.pathname):
      ['/api/users/me/results','/api/users/'+expectedUserId+'/results'].includes(u.pathname);
    if(u.origin!==root.origin||u.username||u.password||u.hash||!validPath||u.searchParams.get('page')!==String(page+1))
      throw apiError('concept2_pagination_origin_or_page');
    // Build the request ourselves: no provider URL may alter the owner or filter.
    next=new URL(first);next.searchParams.set('page',String(++page));
  }
  if(next)throw apiError('concept2_pagination_limit');
  return results;
}

// Explicit single-result enrichment only. Reuses the existing HTTPS/redirect,
// token, timeout and aggregate response-byte boundary; never changes sync cursor.
export async function fetchConcept2Strokes({baseUrl='https://log.concept2.com',accessToken,expectedUserId,resultId,validateResult,timeoutMs=10000,fetchImpl=fetch}){
  if(!accessToken||!positiveId(expectedUserId)||!positiveId(resultId)||typeof validateResult!=='function')throw apiError('concept2_stroke_binding_required',403);
  const root=rootUrl(baseUrl),budget={used:0};
  if(!['https://log.concept2.com','https://log-dev.concept2.com'].includes(root.origin))throw apiError('concept2_stroke_origin_not_approved',403);
  async function get(path){
    const u=new URL(path,root);
    for(let attempt=0;;attempt++){
      try{return await requestJson(u,{accessToken,timeoutMs,fetchImpl,budget});}
      catch(e){
        // Retry at most once only for a transient upstream 5xx. No auth/429 retry.
        if(attempt||!/^concept2_http_50[0234]$/.test(e.message))throw e;
      }
    }
  }
  const profile=await get('/api/users/me');
  if(String(profile?.data?.id)!==String(expectedUserId))throw apiError('concept2_owner_mismatch',403);
  const path='/api/users/me/results/'+String(resultId);
  const result=(await get(path))?.data;
  if(String(result?.id)!==String(resultId)||String(result?.user_id)!==String(expectedUserId))throw apiError('concept2_result_binding_mismatch',409);
  if(!['rower','dynamic','slides'].includes(result.type))throw apiError('concept2_unsupported_stroke_machine',422);
  if(!validateResult(result))throw apiError('concept2_source_changed',409);
  let body;
  try{body=await get(path+'/strokes');}catch(e){if(e.message==='concept2_http_404')return {status:'unavailable',reason:'provider_no_strokes',result,rows:[],received:0,truncated:false};throw e;}
  if(!Array.isArray(body?.data))throw apiError('concept2_invalid_stroke_response');
  const received=body.data.length;
  return {status:received?'data':'unavailable',reason:received?null:'provider_empty_strokes',result,rows:body.data.slice(0,20000),received,truncated:received>20000};
}
