import { createFixtureTransport } from './fixture-transport.mjs';
import { createFixtureDependencies,OWNER } from './fixtures.mjs';
import { SCOPES } from './catalog.mjs';
import { createReadPort,Denial } from './read-port.mjs';

// Introspection only: no trusting caller headers, ID tokens, or decoded JWT claims.
// The production Authentik capability must be proved with actual issued access tokens.
const deny=()=>{throw new Denial('UNAUTHORIZED');};
const httpsUrl=v=>{const u=new URL(v);if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash)throw Error('HTTPS config required');return u;};
export function createOAuthFixturePilot({issuer,resource,introspectionEndpoint,clientId,clientSecret,ownerSubject,fetcher=fetch,now=()=>Date.now(),listenPort=0,appReadPort}){
 const iss=httpsUrl(issuer),aud=httpsUrl(resource),endpoint=httpsUrl(introspectionEndpoint);
 if(endpoint.origin!==iss.origin||aud.pathname!=='/mcp'||typeof clientId!=='string'||!clientId||typeof clientSecret!=='string'||!clientSecret||!ownerSubject)throw Error('Dedicated provider and resource required');
 const fixture=createFixtureDependencies();
 const port=appReadPort??createReadPort(fixture);
 const claims=async req=>{
  const header=req.headers.authorization;
  if(typeof header!=='string'||header.length>4096||!/^Bearer [A-Za-z0-9._~+\/-]+=*$/.test(header))deny();
  let response,p;
  try{
   response=await fetcher(endpoint.href,{method:'POST',redirect:'error',signal:AbortSignal.timeout(2500),headers:{'content-type':'application/x-www-form-urlencoded','accept':'application/json','authorization':'Basic '+Buffer.from(encodeURIComponent(clientId)+':'+encodeURIComponent(clientSecret)).toString('base64')},body:new URLSearchParams({token:header.slice(7),token_type_hint:'access_token'})});
   if(!response.ok)deny();
   const reader=response.body.getReader(),parts=[];let size=0;
   try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>8192)deny();parts.push(Buffer.from(value));}}finally{await reader.cancel().catch(()=>{});}
   p=JSON.parse(Buffer.concat(parts).toString('utf8'));
  }catch{deny();}
  // Exact resource binding is intentionally stricter than a generic client ID audience.
  // If Authentik cannot emit this contract, keep OAuth release HOLD, not a fallback.
  const sec=Math.floor(now()/1000);
  if(p?.active!==true||p.iss!==issuer||p.aud!==resource||p.client_id!==clientId||p.sub!==ownerSubject||String(p.token_type).toLowerCase()!=='bearer'||!Number.isInteger(p.exp)||p.exp<=sec||p.exp>sec+900||(p.nbf!==undefined&&(!Number.isInteger(p.nbf)||p.nbf>sec))||typeof p.scope!=='string'||p.scope.length>1024)deny();
  const scopes=new Set(p.scope.split(/ +/));
  if(!scopes.has('sport:mcp:synthetic'))deny();
  // Authentik owner subject maps only to the invented fixture principal.
  return {sub:OWNER,scopes:SCOPES.filter(s=>scopes.has(s))};
 };
 return createFixtureTransport({claims,port,hostName:aud.host,listenPort,resource,issuer});
}
