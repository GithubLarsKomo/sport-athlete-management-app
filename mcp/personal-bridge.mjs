import { createServer,request } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { chmod, lstat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { toolsForMode,outputSchema } from './catalog.mjs';
import { Denial } from './read-port.mjs';
const safeCodes=new Set(['UNKNOWN_TOOL','INVALID_ARGUMENTS','DISABLED','FORBIDDEN','INSUFFICIENT_SCOPE','SOURCE_NOT_APPROVED','SOURCE_LIMIT','SOURCE_SCHEMA_INVALID','RESPONSE_LIMIT','ARTIFACT_CLASS_DISABLED','TIMEOUT','UNAUTHORIZED','INTERNAL_ERROR','REVISION_CONFLICT','IDEMPOTENCY_CONFLICT']);
export const safePersonalError=e=>e instanceof Denial&&safeCodes.has(e.code)?e.code:'INTERNAL_ERROR';
const deny=code=>{throw new Denial(code);};
const tokenValid=t=>typeof t==='string'&&/^[a-f0-9]{64}$/.test(t);
const equal=(a,b)=>tokenValid(a)&&tokenValid(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
async function boundedJSON(stream,max){
 let size=0;const chunks=[];
 for await(const x of stream){size+=x.length;if(size>max)deny('RESPONSE_LIMIT');chunks.push(x);}
 try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{deny('INVALID_ARGUMENTS');}
}
function validCall(body,mode){
 const tools=toolsForMode(mode);
 return body&&typeof body==='object'&&!Array.isArray(body)&&Object.keys(body).length===2&&Object.hasOwn(body,'name')&&Object.hasOwn(body,'args')&&typeof body.name==='string'&&Object.hasOwn(tools,body.name)&&tools[body.name].input.safeParse(body.args).success;
}
// Unix domain socket only; this handler is never mounted on the public app listener.
export function createPersonalBridge({socketPath,port,readToken,mode='personal'}){
 if(!socketPath?.startsWith('/')||!['personal','qualification'].includes(mode)||typeof readToken!=='function')throw Error('private Unix socket required');
 let inFlight=0;
 const reply=(res,status,value)=>{if(res.destroyed||res.headersSent)return;res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(value));};
 const server=createServer({maxHeaderSize:4096,requestTimeout:10000,headersTimeout:3000},async(req,res)=>{
  if(req.method!=='POST'||req.url!=='/read'){reply(res,404,{error:'INVALID_ARGUMENTS'});return;}
  if(req.headers.host!=='sport-mcp-local'||req.headers.origin!==undefined||req.rawHeaders.filter((h,i)=>i%2===0&&h.toLowerCase()==='authorization').length!==1){reply(res,400,{error:'INVALID_ARGUMENTS'});return;}
  const t=typeof req.headers.authorization==='string'&&req.headers.authorization.startsWith('Bearer ')?req.headers.authorization.slice(7):'';
  try{if(!equal(t,readToken()))deny('UNAUTHORIZED');}catch(e){reply(res,401,{error:'UNAUTHORIZED'});return;}
  if(req.headers['content-type']!=='application/json'||!/^\d+$/.test(req.headers['content-length']||'')||Number(req.headers['content-length'])>16384||req.headers['transfer-encoding']){reply(res,400,{error:'INVALID_ARGUMENTS'});return;}
  if(inFlight>=2){reply(res,503,{error:'SOURCE_LIMIT'});return;}
  inFlight++;
  const timer=setTimeout(()=>res.destroy(),15000);
  try{
   const body=await boundedJSON(req,16384);
   if(!validCall(body,mode))deny('INVALID_ARGUMENTS');
   const result=outputSchema(body.name,{mode}).safeParse(await port.call(body.name,body.args,{authorizeWrite:()=>equal(t,readToken())}));
   if(!result.success)deny('SOURCE_SCHEMA_INVALID');
   if(!equal(t,readToken()))deny('UNAUTHORIZED');
   if(Buffer.byteLength(JSON.stringify(result.data))>256*1024)deny('RESPONSE_LIMIT');
   reply(res,200,result.data);
  }catch(e){const code=safePersonalError(e);reply(res,code==='UNAUTHORIZED'?401:code==='DISABLED'?503:code==='FORBIDDEN'||code==='INSUFFICIENT_SCOPE'||code==='SOURCE_NOT_APPROVED'?403:400,{error:code});}
  finally{clearTimeout(timer);inFlight--;}
 });
 return Object.freeze({
  async start(){
   const dir=await lstat(dirname(socketPath));
   if(!dir.isDirectory()||dir.isSymbolicLink()||(dir.mode&0o007)!==0)throw Error('private socket directory required');
   // Never unlink an existing path, active service, symlink or stale socket automatically.
   try{const existing=await lstat(socketPath);if(!existing.isSocket()||existing.isSymbolicLink())throw Error('unsafe existing socket path');throw Object.assign(Error('socket occupied'),{code:'SOCKET_OCCUPIED'});}catch(e){if(e.code!=='ENOENT')throw e;}
   await new Promise((ok,fail)=>{server.once('error',fail);server.listen(socketPath,()=>{server.off('error',fail);ok();});});
   try{await chmod(socketPath,0o660);}catch(e){await new Promise(ok=>server.close(ok));throw e;}
  },
  async close(){server.closeAllConnections();if(server.listening)await new Promise((ok,fail)=>server.close(e=>e?fail(e):ok()));}
 });
}
export function createPersonalBridgeClient({socketPath,readToken,mode='personal'}){
 if(!socketPath?.startsWith('/')||!['personal','qualification'].includes(mode)||typeof readToken!=='function')throw Error('private Unix socket required');
 return Object.freeze({
  async call(name,args){
   if(!validCall({name,args},mode))deny('INVALID_ARGUMENTS');
   const token=readToken();if(!tokenValid(token))deny('DISABLED');
   const data=JSON.stringify({name,args});if(Buffer.byteLength(data)>16384)deny('INVALID_ARGUMENTS');
   const result=await new Promise((resolve,reject)=>{
    const req=request({socketPath,path:'/read',method:'POST',agent:false,headers:{host:'sport-mcp-local',authorization:'Bearer '+token,'content-type':'application/json','content-length':Buffer.byteLength(data)}},async res=>{
     try{
      const payload=await boundedJSON(res,256*1024);
      if(res.statusCode!==200)deny(safeCodes.has(payload?.error)?payload.error:'INTERNAL_ERROR');
      const parsed=outputSchema(name,{mode}).safeParse(payload);if(!parsed.success)deny('SOURCE_SCHEMA_INVALID');
      resolve(parsed.data);
     }catch(e){reject(e);}
    });
    const timer=setTimeout(()=>req.destroy(new Denial('TIMEOUT')),16000);
    req.once('close',()=>clearTimeout(timer));
    req.once('error',e=>reject(e instanceof Denial?e:new Denial('DISABLED')));
    req.end(data);
   });
   if(!equal(token,readToken()))deny('UNAUTHORIZED');
   return result;
  }
 });
}
