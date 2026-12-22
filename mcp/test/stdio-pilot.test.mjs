import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { TOOLS,outputSchema } from '../catalog.mjs';
const script=fileURLToPath(new URL('../stdio-pilot.mjs',import.meta.url));
const range={from:'2026-12-20',through:'2026-12-21'};
const args={sport_get_status:{},sport_get_today:{},sport_get_training_week:{from:'2026-12-21'},sport_get_week_comparison:{from:'2026-12-21'},sport_list_activities:{...range,limit:10},sport_get_checkin:{},sport_get_wellness:range,sport_get_wellness_analytics:{days:7,through:'2026-12-21'},sport_list_performance_tests:{...range,limit:10},sport_get_adaptation_history:{limit:10},sport_get_specialist_artifacts:{layer:'P1'},sport_get_goals:{}};
async function connect(env={SPORT_MCP_TUNNEL_PILOT:'true'}){
 const client=new Client({name:'stdio-qualification',version:'1'});
 const transport=new StdioClientTransport({command:process.execPath,args:[script],env,stderr:'pipe'});
 try{await client.connect(transport);return client;}catch(e){await client.close();throw e;}
}
test('stdio pilot: real SDK discovery, 12 calls, exact synthetic envelopes, independent reconnect',async()=>{
 for(let i=0;i<2;i++){
  const client=await connect();
  try{
   assert.deepEqual((await client.listTools()).tools.map(x=>x.name).sort(),Object.keys(TOOLS).sort());
   for(const [name,input] of Object.entries(args)){
    const r=await client.callTool({name,arguments:input});
    assert.notEqual(r.isError,true,name);
    assert(outputSchema(name).safeParse(r.structuredContent).success,name);
    assert.equal(r.structuredContent.provenance.mode,'synthetic');
    assert.deepEqual(JSON.parse(r.content[0].text),r.structuredContent);
   }
   for(const [name,input] of [['sport_get_today',{athlete_id:'other'}],['sport_delete_athlete',{}],['sport_get_specialist_artifacts',{layer:'P2',type:'mental_health_routing'}]]){
    assert.equal((await client.callTool({name,arguments:input})).isError,true);
   }
  }finally{await client.close();}
 }
});
test('stdio pilot cannot start without explicit enablement or with credential environment',async()=>{
 await assert.rejects(connect({SPORT_MCP_TUNNEL_PILOT:'false'}));
 await assert.rejects(connect({SPORT_MCP_TUNNEL_PILOT:'true',DATABASE_URL:'synthetic-sentinel'}));
 await assert.rejects(connect({SPORT_MCP_TUNNEL_PILOT:'true',CONTROL_PLANE_API_KEY:'synthetic-sentinel'}));
});

test('host launcher strips tunnel key and database credentials before SDK child start',async()=>{
 const client=new Client({name:'launcher-qualification',version:'1'});
 const launcher=fileURLToPath(new URL('../launch-stdio-pilot.sh',import.meta.url));
 const transport=new StdioClientTransport({command:'bash',args:[launcher,process.execPath],env:{CONTROL_PLANE_API_KEY:'synthetic-sentinel',DATABASE_URL:'synthetic-sentinel',GARMIN_PRODUCTION_RELEASE_ENABLED:'true'},stderr:'pipe'});
 try{
  await client.connect(transport);
  const r=await client.callTool({name:'sport_get_status',arguments:{}});
  assert.equal(r.isError,undefined);
  assert.equal(r.structuredContent.data.live_data,false);
  assert.equal((await client.listTools()).tools.length,12);
 }finally{await client.close();}
});
