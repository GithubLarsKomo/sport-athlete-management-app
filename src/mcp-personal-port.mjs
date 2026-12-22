import { createHash } from 'node:crypto';
import { SCOPES,TOOLS } from '../mcp/catalog.mjs';
import { createReadPort,Denial } from '../mcp/read-port.mjs';
import { validatePersonalPolicy } from '../mcp/personal-policy.mjs';
import { createPersonalRepository,lookupPersonalOwner } from './persistence/mcp-personal-repository.mjs';
const deny=code=>{throw new Denial(code);};
const digest=p=>createHash('sha256').update(JSON.stringify(p)).digest('hex');
// mode=qualification is used only by the isolated migrated PostgreSQL test harness.
// The production entry point can create mode=personal only, with explicit flags.
export function createPersonalAppPort({db,ownerSubject,readPolicy,state,clock=()=>new Date(),mode='personal'}){
 if(!['personal','qualification'].includes(mode)||!ownerSubject||typeof db?.transaction!=='function'||typeof readPolicy!=='function'||typeof state!=='function')throw Error('explicit personal boundary required');
 const active=()=>{
  const s=state();
  if(s?.enabled!==true||s?.appStatus!=='active'||s?.preview!==false||s?.maintenance!==false)deny('DISABLED');
  const p=validatePersonalPolicy(readPolicy());
  if(p.owner_subject!==ownerSubject)deny('FORBIDDEN');
  return p;
 };
 const transaction=fn=>db.transaction(async tx=>{
  await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
  await tx.query("SET LOCAL statement_timeout='5s'");
  await tx.query("SET LOCAL lock_timeout='2s'");
  return fn(tx);
 });
 return Object.freeze({
  async call(name,args){
   if(!Object.hasOwn(TOOLS,name))deny('UNKNOWN_TOOL');
   if(!TOOLS[name].input.safeParse(args).success)deny('INVALID_ARGUMENTS');
   const p=active(),hash=digest(p);
   if(name!=='sport_get_status'&&!p.approved_tools.includes(name))deny('INSUFFICIENT_SCOPE');
   const result=await transaction(async tx=>{
    const principal=await lookupPersonalOwner(tx,ownerSubject,p.athlete_id);
    if(!principal)deny('FORBIDDEN');
    const {repository,sourcePolicy}=createPersonalRepository(tx,{ownerSubject,athleteId:principal.athleteId,policy:p,clock});
    const port=createReadPort({mode,repository,sourcePolicy,clock,
     state:()=>({mode,...state(),enabled:digest(active())===hash}),
     lookupPrincipal:async sub=>sub===ownerSubject?principal:null});
    return port.call(name,args,{sub:ownerSubject,scopes:[...SCOPES]});
   });
   // A concurrent disable, policy edit or owner revocation must fail closed.
   if(digest(active())!==hash)deny('DISABLED');
   const principal=await transaction(tx=>lookupPersonalOwner(tx,ownerSubject,p.athlete_id));
   if(!principal)deny('FORBIDDEN');
   if(digest(active())!==hash)deny('DISABLED');
   return result;
  }
 });
}
