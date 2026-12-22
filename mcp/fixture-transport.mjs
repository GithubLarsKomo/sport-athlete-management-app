import { createServer } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema,ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { listTools,SCOPES,TOOLS } from './catalog.mjs';
import { Denial } from './read-port.mjs';
const allowedHeaders=new Set(['authorization','content-type','accept','mcp-protocol-version','host','origin','connection','content-length','transfer-encoding','accept-language','accept-encoding','user-agent','sec-fetch-mode','cache-control','pragma']);
const SAFE_ERRORS=new Set(['UNKNOWN_TOOL','INVALID_ARGUMENTS','DISABLED','FORBIDDEN','INSUFFICIENT_SCOPE','SOURCE_NOT_APPROVED','SOURCE_LIMIT','SOURCE_SCHEMA_INVALID','RESPONSE_LIMIT','ARTIFACT_CLASS_DISABLED','TIMEOUT','UNAUTHORIZED']);
const safeCode=e=>e instanceof Denial&&SAFE_ERRORS.has(e.code)?e.code:'INTERNAL_ERROR';
const stop=code=>{throw new Denial(code);};
function respond(res,status,code,challenge='Bearer'){
  if(res.headersSent){res.destroy();return;}
  res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff',...(status===401?{'www-authenticate':challenge}:{})});
  res.end(JSON.stringify({error:code}));
}
function toolError(code){return {isError:true,content:[{type:'text',text:code}]};}
// Inspect already valid JSON before passing it to SDK validation. Limit nesting and
// reject duplicate object keys (including escaped equivalents) rather than last-key-wins.
function checkJsonShape(raw){
  const tokens=raw.match(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\]:,]|[^{}\[\]:,"\s]+/g)||[];
  if(tokens.length>4096)stop('INVALID_ARGUMENTS');
  const stack=[];
  for(let i=0;i<tokens.length;i++){
    const token=tokens[i];
    if(token==='{')stack.push(new Set());
    else if(token==='[')stack.push(null);
    else if(token==='}'||token===']')stack.pop();
    else if(token.startsWith('"')&&tokens[i+1]===':'){
      const key=JSON.parse(token),frame=stack.at(-1);
      if(!frame||frame.has(key))stop('INVALID_ARGUMENTS');
      frame.add(key);
    }
    if(stack.length>16)stop('INVALID_ARGUMENTS');
  }
}
async function boundedBody(req){
  if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type']||''))stop('INVALID_ARGUMENTS');
  const chunks=[];let total=0;
  for await(const chunk of req){total+=chunk.length;if(total>16384)stop('INVALID_ARGUMENTS');chunks.push(chunk);}
  try{
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
    const body=JSON.parse(raw);checkJsonShape(raw);
    if(!body||typeof body!=='object'||Array.isArray(body))stop('INVALID_ARGUMENTS');
    return body;
  }catch{stop('INVALID_ARGUMENTS');}
}
export function createFixtureTransport({claims,port,hostName=null,bindAddress='127.0.0.1',listenPort=0,resource=null,issuer=null,extraScopes=[],privateDiscovery=false}){
  let inFlight=0;
  const remote=resource!==null;
  const metadataUrl=remote?new URL('/.well-known/oauth-protected-resource/mcp',resource).href:null;
  const challenge=remote?'Bearer resource_metadata="'+metadataUrl+'", scope="'+['sport:mcp:synthetic',...extraScopes,...SCOPES].join(' ')+'"':'Bearer';
  const reply=(res,status,code)=>{
    const local=privateDiscovery&&remote&&http.listening?'http://127.0.0.1:'+http.address().port+'/.well-known/oauth-protected-resource/mcp':null;
    return respond(res,status,code,local?challenge.replace(metadataUrl,local):challenge);
  };
  const remoteHeaders=new Set([...allowedHeaders,'x-forwarded-for','x-forwarded-host','x-forwarded-port','x-forwarded-proto','x-real-ip','traceparent','tracestate']);
  const http=createServer({maxHeaderSize:8192,requestTimeout:10000,headersTimeout:5000},async(req,res)=>{
    res.setHeader('cache-control','no-store');res.setHeader('x-content-type-options','nosniff');
    const addr=http.address();
    const host=hostName??(addr&&typeof addr==='object'?'127.0.0.1:'+addr.port:'');
    if(req.headers.host!==host||req.headers.origin!==undefined||Object.keys(req.headers).some(h=>!(remote?remoteHeaders:allowedHeaders).has(h))||req.rawHeaders.filter((h,i)=>i%2===0&&h.toLowerCase()==='authorization').length>1){
      reply(res,400,'INVALID_REQUEST_HEADERS');return;
    }
    if(remote&&req.method==='GET'&&['/.well-known/oauth-protected-resource','/.well-known/oauth-protected-resource/mcp'].includes(req.url)){
      res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({resource,authorization_servers:[issuer],scopes_supported:['sport:mcp:synthetic',...extraScopes,...SCOPES],bearer_methods_supported:['header']}));return;
    }
    if(req.url!=='/mcp'){reply(res,404,'NOT_FOUND');return;}
    if(req.method!=='POST'){res.setHeader('allow','POST');reply(res,405,'METHOD_NOT_ALLOWED');return;}
    if(inFlight>=8){reply(res,429,'BUSY');return;}
    inFlight++;
    let sdk,transport;
    const deadline=setTimeout(()=>res.destroy(),10000);
    try{
      let current;
      try{current=await claims(req);await port.authorize(current,null);}catch(e){const c=safeCode(e);reply(res,c==='DISABLED'?503:c==='FORBIDDEN'?403:401,c);return;}
      const body=await boundedBody(req);
      // A fresh server and transport per request: no session IDs or cross-request context.
      sdk=new Server({name:'sport-journal-synthetic',version:'0.1.0'},{capabilities:{tools:{}}});
      sdk.setRequestHandler(ListToolsRequestSchema,async()=>{
        await port.authorize(await claims(req),null);
        return {tools:remote?listTools().map(t=>({...t,_meta:{securitySchemes:[{type:'oauth2',scopes:['sport:mcp:synthetic',...extraScopes,...(TOOLS[t.name].scope?[TOOLS[t.name].scope]:[])]}]}})):listTools()};
      });
      sdk.setRequestHandler(CallToolRequestSchema,async request=>{
        try{
          const actor=await claims(req);
          const data=await port.call(request.params.name,request.params.arguments??{},actor);
          await port.authorize(await claims(req),null);
          return {content:[{type:'text',text:JSON.stringify(data)}],structuredContent:data};
        }catch(e){return toolError(safeCode(e));}
      });
      transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
      await sdk.connect(transport);
      await transport.handleRequest(req,res,body);
    }catch(e){reply(res,400,safeCode(e));}
    finally{
      clearTimeout(deadline);
      if(sdk)await sdk.close().catch(()=>{});
      inFlight--;
    }
  });
  // The caller chooses loopback or the explicitly isolated synthetic container interface.
  return Object.freeze({
    async start(){
      await new Promise((resolve,reject)=>{http.once('error',reject);http.listen(listenPort,bindAddress,()=>{http.off('error',reject);resolve();});});
      return new URL('http://127.0.0.1:'+http.address().port+'/mcp');
    },
    async close(){http.closeAllConnections();if(http.listening)await new Promise((resolve,reject)=>http.close(e=>e?reject(e):resolve()));}
  });
}
