import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema,ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { listTools,outputSchema } from './catalog.mjs';
import { safePersonalError } from './personal-bridge.mjs';
import { Denial } from './read-port.mjs';
export async function servePersonalStdio({client,mode='personal'}){
 if(!['personal','qualification'].includes(mode))throw Error('invalid private facade mode');
 const sdk=new Server({name:'sport-journal-personal',version:'1.0.0'},{capabilities:{tools:{}}});
 sdk.setRequestHandler(ListToolsRequestSchema,async()=>({tools:listTools({mode})}));
 sdk.setRequestHandler(CallToolRequestSchema,async req=>{
  try{
   const r=outputSchema(req.params.name,{mode}).safeParse(await client.call(req.params.name,req.params.arguments??{}));
   if(!r.success)throw new Denial('SOURCE_SCHEMA_INVALID');
   return {structuredContent:r.data,content:[{type:'text',text:JSON.stringify(r.data)}]};
  }catch(e){return {isError:true,content:[{type:'text',text:safePersonalError(e)}]};}
 });
 await sdk.connect(new StdioServerTransport());
 return sdk;
}
