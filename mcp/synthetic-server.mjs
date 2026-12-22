import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { importSPKI,jwtVerify } from 'jose';
import { SCOPES } from './catalog.mjs';
import { createReadPort,Denial } from './read-port.mjs';
import { createFixtureDependencies } from './fixtures.mjs';

export const ISSUER='https://sport-mcp-synthetic.invalid';
export const AUDIENCE='urn:sport-journal:mcp:synthetic';
import { createFixtureTransport } from './fixture-transport.mjs';
const stop=code=>{throw new Denial(code);};
export function createSyntheticServer({enabled=false,publicKey,deps=createFixtureDependencies(),revoked=new Set(),authClock=()=>new Date()}={}){
  if(enabled!==true||process.env.NODE_ENV==='production'||!publicKey)throw Error('Synthetic MCP requires explicit non-production enablement and public key');
  const port=createReadPort(deps);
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
  return createFixtureTransport({claims,port});
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  if(process.env.SPORT_MCP_SYNTHETIC!=='true'||process.env.NODE_ENV==='production'||!process.env.SPORT_MCP_SYNTHETIC_PUBLIC_KEY_FILE)throw Error('Explicit synthetic mode and local public-key file required');
  const publicKey=await importSPKI(await readFile(process.env.SPORT_MCP_SYNTHETIC_PUBLIC_KEY_FILE,'utf8'),'EdDSA');
  const app=createSyntheticServer({enabled:true,publicKey});
  console.log('SYNTHETIC_ONLY '+String(await app.start()));
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>app.close());
}
