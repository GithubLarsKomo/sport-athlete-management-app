import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createOAuthFixturePilot } from '../oauth-pilot.mjs';
import { createPrivateSyntheticAppReadPort } from '../../src/mcp-private-read-port.mjs';
import { createMcpReadRepository } from '../../src/persistence/mcp-read-repository.mjs';
import { SCOPES,outputSchema,TOOLS } from '../catalog.mjs';
const issuer='https://auth.example.invalid/application/o/sport/',resource='https://mcp.example.invalid/mcp',sec=1797930000,owner='synthetic-oauth-subject';
const dates={from:'2026-12-20',through:'2026-12-21'};
const args={sport_get_status:{},sport_get_today:{},sport_get_training_week:{from:'2026-12-21'},sport_get_week_comparison:{from:'2026-12-21'},sport_list_activities:{...dates,limit:10},sport_get_checkin:{},sport_get_wellness:dates,sport_get_wellness_analytics:{days:7,through:dates.through},sport_list_performance_tests:{...dates,limit:10},sport_get_adaptation_history:{limit:10},sport_get_specialist_artifacts:{layer:'P1'},sport_get_goals:{}};
test('OAuth synthetic candidate: metadata, introspection binding, all twelve SDK calls and revoked access',async()=>{
 const state={enabled:true,mode:'synthetic',appStatus:'active',preview:false,maintenance:false};
 const valid={active:true,iss:issuer,aud:resource,client_id:'dedicated-client',sub:owner,token_type:'Bearer',exp:sec+300,scope:['sport:mcp:synthetic',...SCOPES].join(' ')};
 let payload={...valid},calls=0;
 const app=createOAuthFixturePilot({issuer,resource,introspectionEndpoint:'https://auth.example.invalid/application/o/introspect/',clientId:'dedicated-client',clientSecret:'fixture-secret',ownerSubject:owner,now:()=>sec*1000,appReadPort:createPrivateSyntheticAppReadPort({enabled:true,appState:()=>state}),fetcher:async(url,init)=>{
  calls++;assert.equal(url,'https://auth.example.invalid/application/o/introspect/');assert.equal(init.redirect,'error');assert.equal(init.body.get('token'),'test-token');assert.equal(init.body.get('token_type_hint'),'access_token');return new Response(JSON.stringify(payload),{headers:{'content-type':'application/json'}});
 }});
 const url=await app.start();
 const headers={authorization:'Bearer test-token',accept:'application/json, text/event-stream','content-type':'application/json'};
 const request=async(p)=>fetch(url,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'test',version:'1'}}})});
 const client=new Client({name:'oauth-test',version:'1'});
 try{
  const meta=await fetch(new URL('/.well-known/oauth-protected-resource/mcp',url));
  assert.equal(meta.status,200);assert.equal((await meta.json()).resource,resource);
  for(const change of [{active:false},{iss:'https://other.invalid'},{aud:'dedicated-client'},{aud:[resource]},{client_id:'other'},{sub:'other'},{token_type:'refresh_token'},{exp:sec},{exp:sec+901},{nbf:sec+1},{scope:SCOPES.join(' ')}]){
   payload={...valid,...change};assert.equal((await request()).status,401,JSON.stringify(change));
  }
  payload={...valid};
  // Native SDK over real private loopback HTTP; resource identity is configured separately.
  const transport=new StreamableHTTPClientTransport(url,{requestInit:{headers:{authorization:'Bearer test-token'}}});
  await client.connect(transport);
  assert.deepEqual((await client.listTools()).tools.map(t=>t.name).sort(),Object.keys(TOOLS).sort());
  for(const [name,input] of Object.entries(args)){
   const r=await client.callTool({name,arguments:input});assert.notEqual(r.isError,true,name);assert(outputSchema(name).safeParse(r.structuredContent).success,name);assert.equal(r.structuredContent.provenance.mode,'synthetic');
  }
  payload={...valid,scope:'sport:mcp:synthetic'};
  assert.equal((await client.callTool({name:'sport_get_today',arguments:{}})).isError,true);
  payload={...valid,active:false};assert.equal((await request()).status,401);
  payload={...valid};state.preview=true;assert.equal((await request()).status,503);
  assert(calls>12);
 }finally{await client.close();await app.close();}
});
test('private app port defaults closed; prepared SQL uses non-provisioning owner lookup and bounded read-only transaction',async()=>{
 assert.throws(()=>createPrivateSyntheticAppReadPort(),e=>e.code==='DISABLED');
 const statements=[];
 const db={transaction:async fn=>fn({query:async(sql,params)=>{statements.push([sql,params]);return sql.includes('app_principals')?[{auth_subject:'owner',role:'athlete',active:true,athlete_id:'fixture'}]:[];}})};
 const repo=createMcpReadRepository(db,{ownerSubject:'owner'});
 assert.equal(await repo.lookupExistingOwner('other'),null);assert.equal(statements.length,0);
 assert.equal((await repo.lookupExistingOwner('owner')).athleteId,'fixture');
 await repo.listPerformanceTestsInRange('owner',{from:'2026-12-20T00:00:00Z',to:'2026-12-22T00:00:00Z',limit:11});
 assert.equal(statements.filter(x=>x[0]==='SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY').length,2);
 assert.match(statements.at(-1)[0],/WHERE athlete_id=\? AND scheduled_at>=\? AND scheduled_at<\?/);
 assert.equal(statements.at(-1)[1][0],'fixture');assert.equal(statements.at(-1)[1][3],11);
 await assert.rejects(repo.listPerformanceTestsInRange('other',{from:'2026-12-20',to:'2026-12-22',limit:1}));
 await assert.rejects(repo.listPerformanceTestsInRange('owner',{from:'2026-12-20',to:'2026-12-22',limit:500}));
 assert(!statements.some(([s])=>/\b(INSERT|UPDATE|DELETE)\b/i.test(s)));
});

test('Authentik 2026.8 single-resource mode: exact URI client ID, stored access-token proof, no refresh/ID fallback',async()=>{
 const endpoint='https://auth.example.invalid/application/o/introspect/';
 const userinfo='https://auth.example.invalid/application/o/userinfo/';
 const valid={active:true,iss:issuer,aud:resource,client_id:resource,sub:owner,exp:sec+300,scope:['openid','sport:mcp:synthetic',...SCOPES].join(' ')};
 const config={issuer,resource,introspectionEndpoint:endpoint,clientId:resource,clientSecret:'fixture-secret',ownerSubject:owner,binding:'authentik-static-resource',userinfoEndpoint:userinfo,now:()=>sec*1000};
 let payload={...valid},user={sub:owner},access=true,userinfoCalls=0;
 const reply=(x,status=200)=>new Response(JSON.stringify(x),{status,headers:{'content-type':'application/json'}});
 assert.throws(()=>createOAuthFixturePilot({...config,clientId:'generic-client'}));
 assert.throws(()=>createOAuthFixturePilot({...config,userinfoEndpoint:'https://other.invalid/application/o/userinfo/'}));
 const app=createOAuthFixturePilot({...config,fetcher:async(url,init)=>{
  assert.equal(init.redirect,'error');
  if(url===endpoint){
   assert.equal(init.body.get('token'),'test-token');
   assert.equal(init.headers.authorization,'Basic '+Buffer.from(encodeURIComponent(resource)+':fixture-secret').toString('base64'));
   return reply(payload);
  }
  assert.equal(url,userinfo);assert.equal(init.method,'GET');assert.equal(init.headers.authorization,'Bearer test-token');
  userinfoCalls++;
  return access?reply(user):reply({},401);
 }});
 const url=await app.start();
 const req=()=>fetch(url,{method:'POST',headers:{authorization:'Bearer test-token',accept:'application/json, text/event-stream','content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'test',version:'1'}}})});
 const client=new Client({name:'authentik-fixture',version:'1'});
 try{
  const meta=await (await fetch(new URL('/.well-known/oauth-protected-resource/mcp',url))).json();
  assert(meta.scopes_supported.includes('openid'));
  assert.equal((await req()).status,200);
  access=false;assert.equal((await req()).status,401,'refresh or ID token with valid introspection cannot authorize');access=true;
  user={sub:'other'};assert.equal((await req()).status,401);user={sub:owner};
  for(const change of [{aud:'other'},{client_id:'other'},{iss:'https://other.invalid'},{sub:'other'},{exp:sec},{active:false},{scope:['sport:mcp:synthetic',...SCOPES].join(' ')},{token_type:'refresh_token'}]){
   payload={...valid,...change};const before=userinfoCalls;assert.equal((await req()).status,401);assert.equal(userinfoCalls,before);
  }
  payload={...valid};
  await client.connect(new StreamableHTTPClientTransport(url,{requestInit:{headers:{authorization:'Bearer test-token'}}}));
  assert.equal((await client.listTools()).tools.length,12);
  for(const [name,input] of Object.entries(args)){
   const r=await client.callTool({name,arguments:input});
   assert.notEqual(r.isError,true,name);assert(outputSchema(name).safeParse(r.structuredContent).success,name);assert.equal(r.structuredContent.provenance.mode,'synthetic');
  }
  access=false;assert.equal((await req()).status,401);
 }finally{await client.close();await app.close();}
});
