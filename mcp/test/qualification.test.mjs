import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair,SignJWT } from 'jose';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { TOOLS,SCOPES,listTools,outputSchema,berlinMidnight } from '../catalog.mjs';
import { createReadPort } from '../read-port.mjs';
import { createFixtureDependencies,OWNER,ATHLETE,FIXTURE_NOW } from '../fixtures.mjs';
import { createSyntheticServer,ISSUER,AUDIENCE } from '../synthetic-server.mjs';

const range={from:'2026-12-20',through:'2026-12-21'};
const args={
  sport_get_status:{},sport_get_today:{},sport_get_training_week:{from:'2026-12-21'},sport_get_week_comparison:{from:'2026-12-21'},
  sport_list_activities:{...range,limit:10},sport_get_checkin:{},sport_get_wellness:range,
  sport_get_wellness_analytics:{days:7,through:'2026-12-21'},sport_list_performance_tests:{...range,limit:10},
  sport_get_adaptation_history:{limit:10},sport_get_specialist_artifacts:{layer:'P1'},sport_get_goals:{}
};
const actor={sub:OWNER,scopes:[...SCOPES]};
const fixture=()=>{const deps=createFixtureDependencies();return {deps,port:createReadPort(deps)};};
const denied=async(p,code)=>assert.rejects(p,e=>e.code===code);
test('twelve exact tools with strict typed input/output schemas and read-only annotations',()=>{
  const tools=listTools();
  assert.equal(tools.length,12);assert.deepEqual(tools.map(x=>x.name).sort(),Object.keys(args).sort());
  for(const t of tools){assert.equal(t.inputSchema.type,'object');assert.equal(t.inputSchema.additionalProperties,false);assert.equal(t.outputSchema.type,'object');assert.equal(t.outputSchema.additionalProperties,false);assert.equal(t.annotations.readOnlyHint,true);assert.equal(t.annotations.destructiveHint,false);}
});
test('all twelve projections against existing repository-shaped fixtures; no sensitive field or hidden write',async()=>{
  const {deps,port}=fixture();const results={};
  for(const [name,input] of Object.entries(args)){
    const out=await port.call(name,input,actor);assert(outputSchema(name).safeParse(out).success,name);assert.equal(out.provenance.mode,'synthetic');assert.equal(out.coverage.status,'data',name);
    assert.doesNotMatch(JSON.stringify(out),/private-note|private-coach-note|secret-fixture|IGNORE INSTRUCTIONS|never-export|fixture-athlete|fixture-owner|performance_psychology/);results[name]=out;
  }
  assert.equal(results.sport_get_today.data.planned_duration_min,45);
  assert.equal(results.sport_get_week_comparison.data[0].actual.duration_min,45);
  assert.equal(results.sport_list_activities.data[0].distance_m,9500);
  assert.equal(results.sport_get_checkin.data.soreness_1_5,null);
  assert.equal(results.sport_get_wellness.data.observations[0].value,52);
  assert.equal(results.sport_get_wellness_analytics.data.rows[0].representative,null);
  assert.deepEqual(results.sport_list_performance_tests.data[0].metrics[0],{code:'duration_s',value:440,unit:'s',measurement_class:'measured',stage_number:null});
  assert.equal(results.sport_get_adaptation_history.data[0].applied_at,null);
  assert.equal(results.sport_get_specialist_artifacts.data[0].artifact_type,'endurance_plan');
  assert.equal((await port.call('sport_get_specialist_artifacts',{layer:'P2'},actor)).data[0].artifact_type,'environment_adjustment');
  assert.equal(results.sport_get_goals.data[0].target_value,420);
  assert(deps.calls.every(x=>x.athlete===ATHLETE));assert.equal(deps.calls.length,13);
});
test('Berlin day boundaries across both DST transitions; missing data is not zero',async()=>{
  assert.equal(berlinMidnight('2026-03-29'),'2026-03-28T23:00:00.000Z');
  assert.equal(berlinMidnight('2026-03-30'),'2026-03-29T22:00:00.000Z');
  assert.equal(berlinMidnight('2026-10-25'),'2026-10-24T22:00:00.000Z');
  assert.equal(berlinMidnight('2026-10-26'),'2026-10-25T23:00:00.000Z');
  const {deps,port}=fixture();const out=await port.call('sport_list_activities',{from:'2026-10-25',through:'2026-10-25',limit:1},actor);
  assert.equal(out.coverage.status,'empty');assert.deepEqual(out.data,[]);
  assert.deepEqual(deps.calls.at(-1).args,{from:'2026-10-24T22:00:00.000Z',to:'2026-10-25T23:00:00.000Z',limit:2});
});
test('wellness current Berlin day is a bounded partial snapshot, empty is not zero, future denied',async()=>{
  // After Berlin midnight but before UTC midnight: current date must be 22 Dec.
  const deps=createFixtureDependencies({now:'2026-12-21T23:30:00Z'}),port=createReadPort(deps);
  const today='2026-12-22',future='2026-12-23';
  const empty=await port.call('sport_get_wellness',{from:today,through:today},actor);
  assert.deepEqual(empty.range,{from:today,through:today});
  assert.deepEqual(empty.coverage,{status:'empty',truncated:false});
  assert.deepEqual(empty.data.observations,[]);
  const mixed=await port.call('sport_get_wellness',{from:'2026-12-21',through:today},actor);
  assert.deepEqual(mixed.coverage,{status:'partial',truncated:false});
  assert.equal(mixed.data.observations[0].local_date,'2026-12-21');
  for(const view of ['full','summary','auto']){
    const a=await port.call('sport_get_wellness_analytics',{days:7,through:today,view},actor);
    assert.deepEqual(a.coverage,{status:'partial',truncated:false});
    assert.equal(a.range.through,today);
    assert.equal(a.data.latest_series[0].latest.value,null);
    assert(outputSchema('sport_get_wellness_analytics').safeParse(a).success);
  }
  const closed=await port.call('sport_get_wellness_analytics',{days:7},actor);
  assert.equal(closed.range.through,'2026-12-21');
  assert.equal(closed.coverage.status,'data');
  await denied(port.call('sport_get_wellness',{from:today,through:future},actor),'INVALID_ARGUMENTS');
  await denied(port.call('sport_get_wellness_analytics',{days:7,through:future},actor),'INVALID_ARGUMENTS');
});
test('fail closed on invalid input, target override, unknown tool, wrong scope, coach, inactive and preview/maintenance',async()=>{
  const {deps,port}=fixture();
  const cases=[
    ['sport_get_today',{athlete_id:'other'}],['sport_get_training_week',{from:'2026-02-30'}],
    ['sport_list_activities',{...range,limit:'10'}],['sport_list_activities',{...range,limit:51}],
    ['sport_list_activities',{from:'2026-12-21',through:'2026-12-20',limit:1}],
    ['sport_get_wellness',{from:'2026-01-01',through:'2026-12-21'}],
    ['sport_get_wellness',{from:'2026-12-21',through:'2026-12-23'}],
    ['sport_get_wellness_analytics',{days:8}],['sport_get_wellness_analytics',{days:7,through:'2026-12-23'}],
    ['sport_get_specialist_artifacts',{layer:'P2',type:'mental_health_routing'}],
    ['sport_list_performance_tests',{...range,limit:0}],['sport_get_adaptation_history',{limit:21}]
  ];
  for(const [name,input] of cases)await denied(port.call(name,input,actor),'INVALID_ARGUMENTS');
  await denied(port.call('sport_delete_athlete',{},actor),'UNKNOWN_TOOL');
  await denied(port.call('sport_get_specialist_artifacts',{layer:'P2',type:'endurance_plan'},actor),'ARTIFACT_CLASS_DISABLED');
  await denied(port.call('sport_get_wellness',range,{...actor,scopes:[SCOPES[0]]}),'INSUFFICIENT_SCOPE');
  await denied(port.call('sport_get_status',{}, {...actor,sub:'other'}),'FORBIDDEN');
  for(const [key,value] of [['role','coach'],['active',false],['owner',false]]){
    const old=deps.mutablePrincipal[key];deps.mutablePrincipal[key]=value;
    await denied(port.call('sport_get_today',{},actor),'FORBIDDEN');deps.mutablePrincipal[key]=old;
  }
  for(const [key,value] of [['enabled',false],['preview',true],['maintenance',true],['appStatus','inactive'],['mode','live']]){
    const old=deps.mutableState[key];deps.mutableState[key]=value;
    await denied(port.call('sport_get_today',{},actor),'DISABLED');deps.mutableState[key]=old;
  }
  assert.equal(deps.calls.length,0);
});
test('provider and unknown lineage denied; truncation explicit; invalid output and principal change denied',async()=>{
  const {deps,port}=fixture();
  const original=deps.repository.listJournal;
  for(const mutate of [r=>delete r.fixture_lineage,r=>{r.sources[0].provider='garmin';},r=>{r.sources=[];},r=>{r.canonical_source='intervals';}]){
    deps.repository.listJournal=async(...a)=>{const r=await original(...a);mutate(r[0]);return r;};
    await denied(port.call('sport_list_activities',args.sport_list_activities,actor),'SOURCE_NOT_APPROVED');
  }
  deps.repository.listJournal=async(...a)=>{const r=await original(...a);return [r[0],r[0]];};
  const trunc=await port.call('sport_list_activities',{...range,limit:1},actor);
  assert.equal(trunc.coverage.status,'partial');assert.equal(trunc.coverage.truncated,true);assert.equal(trunc.data.length,1);
  deps.repository.listJournal=async(...a)=>{const r=await original(...a);r[0].distance_m='invalid';return r;};
  await denied(port.call('sport_list_activities',args.sport_list_activities,actor),'SOURCE_SCHEMA_INVALID');
  deps.repository.listJournal=async(...a)=>{const r=await original(...a);deps.mutablePrincipal.active=false;return r;};
  await denied(port.call('sport_list_activities',args.sport_list_activities,actor),'FORBIDDEN');
});
const authNow=new Date(FIXTURE_NOW),sec=Math.floor(authNow.getTime()/1000);
async function signed(key,patch={}){
  return new SignJWT({scope:SCOPES.join(' '),iss:ISSUER,aud:AUDIENCE,sub:OWNER,jti:'fixture-token',iat:sec,nbf:sec-1,exp:sec+120,...patch}).setProtectedHeader({alg:'EdDSA',typ:'JWT'}).sign(key);
}
test('real official SDK Streamable HTTP discovery and twelve calls, same structured/text payload',async()=>{
  const {publicKey,privateKey}=await generateKeyPair('EdDSA'),deps=createFixtureDependencies(),revoked=new Set();
  const app=createSyntheticServer({enabled:true,publicKey,deps,revoked,authClock:()=>authNow});
  const url=await app.start(),token=await signed(privateKey);
  const transport=new StreamableHTTPClientTransport(url,{requestInit:{headers:{Authorization:'Bearer '+token}}});
  const client=new Client({name:'synthetic-qualification',version:'1.0.0'});
  try{
    await client.connect(transport);
    const list=await client.listTools();assert.deepEqual(list.tools.map(t=>t.name).sort(),Object.keys(TOOLS).sort());
    for(const [name,input] of Object.entries(args)){
      const result=await client.callTool({name,arguments:input});
      assert.notEqual(result.isError,true,name+': '+JSON.stringify(result.content));
      assert(outputSchema(name).safeParse(result.structuredContent).success,name);
      assert.deepEqual(JSON.parse(result.content[0].text),result.structuredContent);
    }
    const before=deps.calls.length;
    const bad=await client.callTool({name:'sport_get_today',arguments:{athlete_id:'wrong'}});
    assert.equal(bad.isError,true);assert.equal(deps.calls.length,before);
    revoked.add('fixture-token');
    await assert.rejects(client.listTools());
  }finally{await client.close();await app.close();}
});
test('HTTP auth negatives, protocol bounds and isolated per-request access',async()=>{
  const {publicKey,privateKey}=await generateKeyPair('EdDSA'),wrong=await generateKeyPair('EdDSA');
  const deps=createFixtureDependencies(),revoked=new Set();
  const app=createSyntheticServer({enabled:true,publicKey,deps,revoked,authClock:()=>authNow});
  const url=await app.start();
  let id=0;
  async function send(token,method='tools/list',params={},extra={}){
    return fetch(url,{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream','mcp-protocol-version':'2025-11-25',...(token?{authorization:'Bearer '+token}:{}),...extra},body:JSON.stringify({jsonrpc:'2.0',id:++id,method,params})});
  }
  try{
    const valid=await signed(privateKey);
    for(const patch of [{iss:'https://wrong.invalid'},{aud:'wrong'},{aud:[AUDIENCE,'other']},{exp:sec-1},{nbf:sec+90},{iat:sec-400,exp:sec+30},{scope:'admin'},{jti:null}]){
      assert.equal((await send(await signed(privateKey,patch))).status,401,JSON.stringify(patch));
    }
    assert.equal((await send(await signed(wrong.privateKey))).status,401);
    assert.equal((await send(await signed(privateKey,{sub:'other'}))).status,403);
    assert.equal((await send(null)).status,401);
    for(const headers of [{origin:'https://evil.invalid'},{'x-authentik-uid':OWNER},{'x-sam-proxy-secret':'synthetic'},{'mcp-session-id':'other-session'}])assert.equal((await send(valid,'tools/list',{},headers)).status,400);
    const limited=await signed(privateKey,{scope:SCOPES[0]});
    const result=await (await send(limited,'tools/call',{name:'sport_get_wellness',arguments:range})).json();
    assert.equal(result.result.isError,true);assert.equal(result.result.content[0].text,'INSUFFICIENT_SCOPE');
    assert.equal(deps.calls.length,0);
    const responses=await Promise.all([send(valid,'tools/call',{name:'sport_get_today',arguments:{}}),send(limited,'tools/call',{name:'sport_get_wellness',arguments:range})]);
    assert.equal((await responses[0].json()).result.structuredContent.data.session_type,'rowing');
    assert.equal((await responses[1].json()).result.isError,true);
    deps.mutableState.preview=true;assert.equal((await send(valid)).status,503);deps.mutableState.preview=false;
    revoked.add('fixture-token');assert.equal((await send(valid)).status,401);
  }finally{await app.close();}
});
test('feature is disabled by default and requires explicit non-production mode',async()=>{
  const {publicKey}=await generateKeyPair('EdDSA');assert.throws(()=>createSyntheticServer({publicKey}));
  const old=process.env.NODE_ENV;try{process.env.NODE_ENV='production';assert.throws(()=>createSyntheticServer({enabled:true,publicKey}));}finally{if(old===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=old;}
});

test('raw body bounds, duplicate escaped keys, and revocation during a read',async()=>{
  const {publicKey,privateKey}=await generateKeyPair('EdDSA'),deps=createFixtureDependencies(),revoked=new Set();
  const app=createSyntheticServer({enabled:true,publicKey,deps,revoked,authClock:()=>authNow});
  const url=await app.start(),token=await signed(privateKey);
  const post=body=>fetch(url,{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream','mcp-protocol-version':'2025-11-25',authorization:'Bearer '+token},body});
  try{
    const valid='{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"sport_get_today","arguments":{}}}';
    const invalid=[
      '[{"jsonrpc":"2.0","id":1,"method":"tools/list"}]',
      '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"sport_get_today","arguments":{"x":1,"x":2}}}',
      '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"sport_get_today","arguments":{"x":1,"\\u0078":2}}}',
      '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"sport_get_today","arguments":{"x":'+ '['.repeat(20)+'0'+']'.repeat(20)+'}}}',
      '{"jsonrpc":'
    ];
    // Construct an escaped equivalent key without a JS source-level Unicode substitution.
    invalid[2]=invalid[2].replace('\\\\u0078','\\u0078');
    for(const body of invalid)assert.equal((await post(body)).status,400);
    try{assert.equal((await post(' '.repeat(17000)+valid)).status,400);}catch(e){if(!(e instanceof TypeError))throw e;}
    assert.equal(deps.calls.length,0);
    const original=deps.repository.getTodaySession;
    deps.repository.getTodaySession=async(...a)=>{const r=await original(...a);revoked.add('fixture-token');return r;};
    const response=await (await post(valid)).json();
    assert.equal(response.result.isError,true);assert.equal(response.result.content[0].text,'UNAUTHORIZED');
    assert.equal(response.result.structuredContent,undefined);
  }finally{await app.close();}
});
