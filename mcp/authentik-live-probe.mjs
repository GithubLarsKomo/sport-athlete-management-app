// Real IdP qualification. The authorization code and all tokens stay local.
import { readFile,writeFile,unlink,stat } from 'node:fs/promises';
import { createHash,randomBytes } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SCOPES,outputSchema,TOOLS } from './catalog.mjs';
class QualificationError extends Error {}
async function main(){
const [phase,configPath,statePath]=process.argv.slice(2);
const fail=(msg)=>{throw new QualificationError(msg);};
const cfg=JSON.parse(await readFile(configPath,'utf8'));
if(cfg.mode!=='synthetic'||cfg.binding!=='authentik-static-resource'||cfg.clientId!==cfg.resource||((await stat(configPath)).mode&0o077)!==0)fail('private synthetic config required');
const origin=new URL(cfg.issuer).origin,redirect='http://127.0.0.1:4319/callback',scopes=['openid','offline_access','sport:mcp:synthetic',...SCOPES];
const auth='Basic '+Buffer.from(encodeURIComponent(cfg.clientId)+':'+encodeURIComponent(cfg.clientSecret)).toString('base64');
const local=new URL('http://127.0.0.1:'+cfg.listenPort+'/mcp');
async function request(url,options={}){
 const r=await fetch(url,{...options,redirect:'error',signal:AbortSignal.timeout(10000)});
 return r;
}
async function json(url,options){
 const r=await request(url,options);if(!r.ok)fail('provider request failed: HTTP '+r.status);
 const reader=r.body.getReader(),parts=[];let total=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>65536)fail('oversize response');parts.push(Buffer.from(value));}}finally{await reader.cancel().catch(()=>{});}
 return JSON.parse(Buffer.concat(parts).toString('utf8'));
}
const meta=await json(cfg.issuer+'.well-known/openid-configuration');
const expected={authorization_endpoint:'/application/o/authorize/',token_endpoint:'/application/o/token/',userinfo_endpoint:'/application/o/userinfo/',revocation_endpoint:'/application/o/revoke/'};
if(meta.issuer!==cfg.issuer||!meta.code_challenge_methods_supported?.includes('S256'))fail('issuer or S256 mismatch');
for(const [key,p] of Object.entries(expected))if(meta[key]!==origin+p)fail('unexpected discovery endpoint '+key);
if(meta.introspection_endpoint!==cfg.introspectionEndpoint||meta.userinfo_endpoint!==cfg.userinfoEndpoint)fail('unexpected provider endpoint');
if(!scopes.every(s=>meta.scopes_supported?.includes(s)))fail('required scope missing');
console.log('SPORT_AUTHENTIK_DISCOVERY=PASS');
const probe=await request(local,{method:'POST',headers:{accept:'application/json, text/event-stream','content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'qualification',version:'1'}}})});
if(probe.status!==401||!probe.headers.get('www-authenticate')?.includes('resource_metadata='))fail('unauthenticated MCP not closed');
console.log('SPORT_MCP_UNAUTHENTICATED=PASS');
if(phase==='begin'){
 const state=randomBytes(32).toString('base64url'),verifier=randomBytes(48).toString('base64url');
 const u=new URL(meta.authorization_endpoint);
 for(const [k,v] of Object.entries({response_type:'code',client_id:cfg.clientId,redirect_uri:redirect,scope:scopes.join(' '),resource:cfg.resource,state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'}))u.searchParams.set(k,v);
 await writeFile(statePath,JSON.stringify({state,verifier,created:Date.now()}),{mode:0o600,flag:'wx'});
 console.log('Open the following authorization URL in your browser. The redirect to localhost may not load; copy its complete URL ONLY into the local hidden console prompt:');
 console.log(u.href);
}else if(phase==='exchange'){
 const {state,verifier,created}=JSON.parse(await readFile(statePath,'utf8'));await unlink(statePath);
 if(Date.now()-created>600000)fail('authorization attempt expired');
 let input='';for await(const chunk of process.stdin){input+=chunk;if(input.length>8192)fail('callback too long');}
 let cb;try{cb=new URL(input.trim());}catch{fail('invalid callback');}
 if(cb.origin+cb.pathname!==redirect||cb.searchParams.get('state')!==state||cb.searchParams.getAll('code').length!==1||cb.searchParams.has('error')||(cb.searchParams.has('iss')&&cb.searchParams.get('iss')!==cfg.issuer))fail('callback state/issuer mismatch');
 const form={grant_type:'authorization_code',code:cb.searchParams.get('code'),redirect_uri:redirect,code_verifier:verifier,resource:cfg.resource};
 const token=await json(meta.token_endpoint,{method:'POST',headers:{authorization:auth,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(form)});
 if(token.token_type?.toLowerCase()!=='bearer'||!token.access_token||!token.id_token||!token.refresh_token||token.access_token===token.id_token||token.access_token===token.refresh_token)fail('distinct token classes required');
 console.log('SPORT_AUTHENTIK_CODE_PKCE=PASS');
 const initialize=async t=>request(local,{method:'POST',headers:{authorization:'Bearer '+t,accept:'application/json, text/event-stream','content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'qualification',version:'1'}}})});
 const client=new Client({name:'real-authentik-fixture',version:'1'});
 const dates={from:'2026-12-20',through:'2026-12-21'};
 const args={sport_get_status:{},sport_get_today:{},sport_get_training_week:{from:'2026-12-21'},sport_get_week_comparison:{from:'2026-12-21'},sport_list_activities:{...dates,limit:10},sport_get_checkin:{},sport_get_wellness:dates,sport_get_wellness_analytics:{days:7,through:dates.through},sport_list_performance_tests:{...dates,limit:10},sport_get_adaptation_history:{limit:10},sport_get_specialist_artifacts:{layer:'P1'},sport_get_goals:{}};
 async function revoke(t,hint){const r=await request(meta.revocation_endpoint,{method:'POST',headers:{authorization:auth,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:t,token_type_hint:hint})});if(!r.ok)fail('revocation request failed');}
 try{
  if((await initialize(token.access_token)).status!==200)fail('real access-token rejected');
  if((await initialize(token.id_token)).status!==401||(await initialize(token.refresh_token)).status!==401||(await initialize('invalid-token')).status!==401)fail('invalid token class accepted');
  console.log('SPORT_AUTHENTIK_REAL_RESOURCE_AND_TOKEN_KIND=PASS');
  await client.connect(new StreamableHTTPClientTransport(local,{requestInit:{headers:{authorization:'Bearer '+token.access_token}}}));
  const listed=(await client.listTools()).tools.map(t=>t.name).sort();
  if(JSON.stringify(listed)!==JSON.stringify(Object.keys(TOOLS).sort()))fail('unexpected catalog');
  for(const [name,input] of Object.entries(args)){
   const r=await client.callTool({name,arguments:input});
   if(r.isError||!outputSchema(name).safeParse(r.structuredContent).success||r.structuredContent.provenance.mode!=='synthetic'||(name==='sport_get_status'&&r.structuredContent.data.live_data!==false))fail('invalid tool result '+name);
   console.log('SPORT_AUTHENTIK_TOOL='+name+':PASS');
  }
  console.log('SPORT_AUTHENTIK_LOCAL_SDK=PASS_12_OF_12');
 }finally{
  await client.close().catch(()=>{});
  // Revoke only the locally issued qualification tokens; never another user's connector session.
  await revoke(token.access_token,'access_token');
  await revoke(token.refresh_token,'refresh_token');
 }
 if((await initialize(token.access_token)).status!==401)fail('revoked token accepted');
 console.log('SPORT_AUTHENTIK_REAL_REVOCATION=PASS');
 await writeFile(statePath+'.passed','PASS_STATIC_RESOURCE_SYNTHETIC_ONLY\n',{mode:0o600});
 console.log('SPORT_AUTHENTIK_LOCAL_ACCEPTANCE=PASS_STATIC_RESOURCE_SYNTHETIC_ONLY');
 console.log('RFC8707_DYNAMIC_RESOURCE=NOT_QUALIFIED; CHATGPT_EXTERNAL=NOT_RUN');
}else fail('unknown phase');

}
main().catch(e=>{console.error('SPORT_AUTHENTIK_LOCAL_ACCEPTANCE=HOLD '+(e instanceof QualificationError?e.message:e instanceof Error?e.name:'Error'));process.exitCode=1;});
