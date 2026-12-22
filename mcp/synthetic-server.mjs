import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { importSPKI,jwtVerify } from 'jose';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema,ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { listTools,SCOPES } from './catalog.mjs';
import { createReadPort,Denial } from './read-port.mjs';
import { createFixtureDependencies } from './fixtures.mjs';

export const ISSUER='https://sport-mcp-synthetic.invalid';
export const AUDIENCE='urn:sport-journal:mcp:synthetic';
const allowedHeaders=new Set(['authorization','content-type','accept','mcp-protocol-version','host','origin','connection','content-length','transfer-encoding','accept-language','accept-encoding','user-agent','sec-fetch-mode','cache-control','pragma']);
const SAFE_ERRORS=new Set(['UNKNOWN_TOOL','INVALID_ARGUMENTS','DISABLED','FORBIDDEN','INSUFFICIENT_SCOPE','SOURCE_NOT_APPROVED','SOURCE_LIMIT','SOURCE_SCHEMA_INVALID','RESPONSE_LIMIT','ARTIFACT_CLASS_DISABLED','TIMEOUT','UNAUTHORIZED']);
const safeCode=e=>e instanceof Denial&&SAFE_ERRORS.has(e.code)?e.code:'INTERNAL_ERROR';
const stop=code=>{throw new Denial(code);};
function respond(res,status,code){
  if(res.headersSent){res.destroy();return;}
  res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff',...(status===401?{'www-authenticate':'Bearer'}:{})});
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
export function createSyntheticServer({enabled=false,publicKey,deps=createFixtureDependencies(),revoked=new Set(),authClock=()=>new Date()}={}){
  if(enabled!==true||process.env.NODE_ENV==='production'||!publicKey)throw Error('Synthetic MCP requires explicit non-production enablement and public key');
  const port=createReadPort(deps);
  let inFlight=0;
  async function claims(req){
    const value=req.headers.authorization;
    if(typeof value!=='string'||value.length>4096||!/^Bearer [A-Za-z0-9._-]+$/.test(value))stop('UNAUTHORIZED');
    try{
      const {payload:p}=await jwtVerify(value.slice(7),publicKey,{algorithms:['EdDSA'],typ:'JWT',issuer:ISSUER,audience:AUDIENCE,requiredClaims:['sub','jti','iat','exp','nbf','scope'],currentDate:authClock(),maxTokenAge:'5m'});
      if(p.aud!==AUDIENCE||typeof p.sub!=='string'||typeof p.jti!=='string'||typeof p.scope!=='string'||p.scope.length>256||p.exp-p.iat>300||revoked.has(p.jti))stop('UNAUTHORIZED');
      const scopes=p.scope.split(' ').filter(Boolean);
      if(new Set(scopes).size!==scopes.length||scopes.some(s=>!SCOPES.includes(s)))stop('UNAUTHORIZED');
      return {sub:p.sub,scopes};
    }catch{stop('UNAUTHORIZED');}
  }
  const http=createServer({maxHeaderSize:8192,requestTimeout:10000,headersTimeout:5000},async(req,res)=>{
    res.setHeader('cache-control','no-store');res.setHeader('x-content-type-options','nosniff');
    if(req.url!=='/mcp'){respond(res,404,'NOT_FOUND');return;}
    const addr=http.address();
    const host=addr&&typeof addr==='object'?'127.0.0.1:'+addr.port:'';
    if(req.headers.host!==host||req.headers.origin!==undefined||Object.keys(req.headers).some(h=>!allowedHeaders.has(h))||req.rawHeaders.filter((h,i)=>i%2===0&&h.toLowerCase()==='authorization').length>1){
      respond(res,400,'INVALID_REQUEST_HEADERS');return;
    }
    if(req.method!=='POST'){res.setHeader('allow','POST');respond(res,405,'METHOD_NOT_ALLOWED');return;}
    let current;
    try{current=await claims(req);await port.authorize(current,null);}catch(e){const c=safeCode(e);respond(res,c==='DISABLED'?503:c==='FORBIDDEN'?403:401,c);return;}
    if(inFlight>=8){respond(res,429,'BUSY');return;}
    inFlight++;
    let sdk,transport;
    const deadline=setTimeout(()=>res.destroy(),10000);
    try{
      const body=await boundedBody(req);
      // A fresh server and transport per request: no session IDs or cross-request context.
      sdk=new Server({name:'sport-journal-synthetic',version:'0.1.0'},{capabilities:{tools:{}}});
      sdk.setRequestHandler(ListToolsRequestSchema,async()=>{
        await port.authorize(await claims(req),null);
        return {tools:listTools()};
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
    }catch(e){respond(res,400,safeCode(e));}
    finally{
      clearTimeout(deadline);
      if(sdk)await sdk.close().catch(()=>{});
      inFlight--;
    }
  });
  // This factory cannot bind on a public interface through its exported start method.
  return Object.freeze({
    async start(){
      await new Promise((resolve,reject)=>{http.once('error',reject);http.listen(0,'127.0.0.1',()=>{http.off('error',reject);resolve();});});
      return new URL('http://127.0.0.1:'+http.address().port+'/mcp');
    },
    async close(){http.closeAllConnections();if(http.listening)await new Promise((resolve,reject)=>http.close(e=>e?reject(e):resolve()));}
  });
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  if(process.env.SPORT_MCP_SYNTHETIC!=='true'||process.env.NODE_ENV==='production'||!process.env.SPORT_MCP_SYNTHETIC_PUBLIC_KEY_FILE)throw Error('Explicit synthetic mode and local public-key file required');
  const publicKey=await importSPKI(await readFile(process.env.SPORT_MCP_SYNTHETIC_PUBLIC_KEY_FILE,'utf8'),'EdDSA');
  const app=createSyntheticServer({enabled:true,publicKey});
  console.log('SYNTHETIC_ONLY '+String(await app.start()));
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>app.close());
}
