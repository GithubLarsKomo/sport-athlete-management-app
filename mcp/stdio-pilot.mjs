import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema,ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { SCOPES,listTools } from './catalog.mjs';
import { createReadPort,Denial } from './read-port.mjs';
import { createFixtureDependencies,OWNER } from './fixtures.mjs';

// Separate, private, synthetic-only tunnel pilot. No live repository imports,
// no network listener, no authentication header forwarding, no live mode.
if(process.env.SPORT_MCP_TUNNEL_PILOT!=='true')throw Error('Explicit synthetic pilot required');
if(Object.keys(process.env).some(k=>/^(DATABASE_URL|AUTH_PROXY_SHARED_SECRET|CONTROL_PLANE_API_KEY|GARMIN_.*|CONCEPT2_ACCESS_TOKEN)$/.test(k)))throw Error('Unexpected credential environment');
const deps=createFixtureDependencies();
const port=createReadPort(deps);
const actor=Object.freeze({sub:OWNER,scopes:Object.freeze([...SCOPES])});
const sdk=new Server({name:'sport-journal-synthetic-tunnel',version:'0.2.0'},{capabilities:{tools:{}}});
sdk.setRequestHandler(ListToolsRequestSchema,async()=>({tools:listTools()}));
const safe=new Set(['UNKNOWN_TOOL','INVALID_ARGUMENTS','DISABLED','FORBIDDEN','INSUFFICIENT_SCOPE','SOURCE_NOT_APPROVED','SOURCE_LIMIT','SOURCE_SCHEMA_INVALID','RESPONSE_LIMIT','ARTIFACT_CLASS_DISABLED']);
sdk.setRequestHandler(CallToolRequestSchema,async request=>{
  try{
    const data=await port.call(request.params.name,request.params.arguments??{},actor);
    return {content:[{type:'text',text:JSON.stringify(data)}],structuredContent:data};
  }catch(e){return {isError:true,content:[{type:'text',text:e instanceof Denial&&safe.has(e.code)?e.code:'INTERNAL_ERROR'}]};}
});
await sdk.connect(new StdioServerTransport());
