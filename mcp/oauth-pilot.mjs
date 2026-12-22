import { createFixtureTransport } from './fixture-transport.mjs';
import { createFixtureDependencies,OWNER } from './fixtures.mjs';
import { SCOPES } from './catalog.mjs';
import { createReadPort,Denial } from './read-port.mjs';

// Explicit issuer contracts; no trusting caller headers, ID tokens, or decoded JWT claims.
// Authentik 2026.8.7 introspects refresh tokens as well and omits token_type.
// Its AccessToken-only userinfo endpoint supplies independent token-kind evidence.
// The production Authentik capability must be proved with actual issued access tokens.
const deny=()=>{throw new Denial('UNAUTHORIZED');};
const httpsUrl=v=>{const u=new URL(v);if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash)throw Error('HTTPS config required');return u;};
export function createOAuthFixturePilot({issuer,resource,introspectionEndpoint,clientId,clientSecret,ownerSubject,fetcher=fetch,now=()=>Date.now(),listenPort=0,appReadPort,binding='resource-indicator',userinfoEndpoint}){
 const iss=httpsUrl(issuer),aud=httpsUrl(resource),endpoint=httpsUrl(introspectionEndpoint);
 if(endpoint.origin!==iss.origin||aud.pathname!=='/mcp'||typeof clientId!=='string'||!clientId||typeof clientSecret!=='string'||!clientSecret||!ownerSubject)throw Error('Dedicated provider and resource required');
 const staticBinding=binding==='authentik-static-resource';
 if(!staticBinding&&binding!=='resource-indicator')throw Error('Unknown OAuth binding');
 const userinfo=staticBinding?httpsUrl(userinfoEndpoint):null;
 if(staticBinding&&(clientId!==resource||userinfo.origin!==iss.origin||userinfo.pathname!=='/application/o/userinfo/'||endpoint.pathname!=='/application/o/introspect/'))throw Error('Dedicated Authentik static resource binding required');
 if(!staticBinding&&userinfoEndpoint!==undefined)throw Error('Unexpected userinfo endpoint');
 const extraScopes=staticBinding?['openid']:[];
 async function boundedJson(response){
  if(!response.ok||!response.body||!/^application\/json(?:;|$)/i.test(response.headers.get('content-type')||''))deny();
  const reader=response.body.getReader(),parts=[];let size=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>8192)deny();parts.push(Buffer.from(value));}}finally{await reader.cancel().catch(()=>{});}
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
 }
 const fixture=createFixtureDependencies();
 const port=appReadPort??createReadPort(fixture);
 const claims=async req=>{
  const header=req.headers.authorization;
  if(typeof header!=='string'||header.length>4096||!/^Bearer [A-Za-z0-9._~+\/-]+=*$/.test(header))deny();
  let response,p;
  try{
   response=await fetcher(endpoint.href,{method:'POST',redirect:'error',signal:AbortSignal.timeout(2500),headers:{'content-type':'application/x-www-form-urlencoded','accept':'application/json','authorization':'Basic '+Buffer.from(encodeURIComponent(clientId)+':'+encodeURIComponent(clientSecret)).toString('base64')},body:new URLSearchParams({token:header.slice(7),token_type_hint:'access_token'})});
   p=await boundedJson(response);
  }catch{deny();}
  // Exact resource binding is intentionally stricter than a generic client ID audience.
  // If Authentik cannot emit this contract, keep OAuth release HOLD, not a fallback.
  const sec=Math.floor(now()/1000);
  if(p?.active!==true||p.iss!==issuer||p.aud!==resource||p.client_id!==clientId||p.sub!==ownerSubject||(!staticBinding&&String(p.token_type).toLowerCase()!=='bearer')||(staticBinding&&p.token_type!==undefined&&String(p.token_type).toLowerCase()!=='bearer')||!Number.isInteger(p.exp)||p.exp<=sec||p.exp>sec+900||(p.nbf!==undefined&&(!Number.isInteger(p.nbf)||p.nbf>sec))||typeof p.scope!=='string'||p.scope.length>1024)deny();
  const scopes=new Set(p.scope.split(/ +/));
  if(!scopes.has('sport:mcp:synthetic')||extraScopes.some(s=>!scopes.has(s)))deny();
  if(staticBinding){
   try{
    // Authentik's userinfo lookup is against stored AccessToken records only.
    const u=await boundedJson(await fetcher(userinfo.href,{method:'GET',redirect:'error',signal:AbortSignal.timeout(2500),headers:{authorization:header,accept:'application/json'}}));
    if(u?.sub!==ownerSubject||u.sub!==p.sub)deny();
   }catch{deny();}
  }
  // Authentik owner subject maps only to the invented fixture principal.
  return {sub:OWNER,scopes:SCOPES.filter(s=>scopes.has(s))};
 };
 return createFixtureTransport({claims,port,listenPort,resource,issuer,extraScopes,privateDiscovery:staticBinding});
}
