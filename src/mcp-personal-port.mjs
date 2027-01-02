import { createHash } from 'node:crypto';
import { SCOPES,REVIEW_TOOLS,RECOVERY_TOOLS,toolsForMode,PORT_MODES,outputSchema,localDate } from '../mcp/catalog.mjs';
import {listPeriodReviews,savePeriodReview,ReviewError} from './persistence/journal-review-repository.mjs';
import {summarizeRecoveryBerlin} from './persistence/recovery-repository.mjs';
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
  async call(name,args,{authorizeWrite}={}){
   const available=toolsForMode(mode);
   if(!Object.hasOwn(available,name))deny('UNKNOWN_TOOL');
   const parsed=available[name].input.safeParse(args);
   if(!parsed.success)deny('INVALID_ARGUMENTS');
   args=parsed.data;
   const p=active(),hash=digest(p);
   if(Object.hasOwn(RECOVERY_TOOLS,name)){
    if(p.recovery_access!=='read')deny('INSUFFICIENT_SCOPE');
    const now=clock(),today=localDate(now);
    if(args.through>today)deny('INVALID_ARGUMENTS');
    const check=()=>{if(digest(active())!==hash)deny('DISABLED')};
    const data=await transaction(async tx=>{
     if(!await lookupPersonalOwner(tx,ownerSubject,p.athlete_id))deny('FORBIDDEN');
     return summarizeRecoveryBerlin(tx,p.athlete_id,args);
    });
    check();if(!await transaction(tx=>lookupPersonalOwner(tx,ownerSubject,p.athlete_id)))deny('FORBIDDEN');check();
    const profile=PORT_MODES[mode];
    return outputSchema(name,{mode}).parse({schema_version:1,as_of:now.toISOString(),range:{from:args.from,through:args.through},data,coverage:{status:data.session_count===0?'empty':args.through===today?'partial':'data',truncated:false},provenance:{mode:profile.mode,source:profile.source,source_as_of:null},limitations:[profile.limitation,'source_policy_applied','descriptive_only','recorded_sessions_only','no_source_checkpoint']});
   }
   if(Object.hasOwn(REVIEW_TOOLS,name)){
    const writing=name==='sport_save_review';
    const check=()=>{
     if(digest(active())!==hash)deny('DISABLED');
     if(p.review_access==='none'||(writing&&(p.review_access!=='write'||state().reviewWriteEnabled!==true)))deny('INSUFFICIENT_SCOPE');
     if(writing&&(typeof authorizeWrite!=='function'||authorizeWrite()!==true))deny('UNAUTHORIZED');
    };
    check();
    const profile=PORT_MODES[mode],now=clock();
    const envelope=(data,range,truncated=false)=>outputSchema(name,{mode}).parse({
      schema_version:1,as_of:now.toISOString(),range,data,coverage:{status:truncated?'partial':Array.isArray(data)&&data.length===0?'empty':'data',truncated},
      provenance:{mode:profile.mode,source:profile.source,source_as_of:null},
      limitations:[profile.limitation,'ai_assisted_review',...(truncated?['bounded_result']:[])]
    });
    try{
     if(writing){
      // A transport failure after COMMIT is ambiguous; identical idempotent retry
      // is the only recovery mechanism. No arbitrary write operation is exposed.
      return await db.transaction(async tx=>{
       await tx.query("SET LOCAL statement_timeout='5s'");
       await tx.query("SET LOCAL lock_timeout='2s'");
       if(!await lookupPersonalOwner(tx,ownerSubject,p.athlete_id,{lock:true}))deny('FORBIDDEN');
       check();
       const record=await savePeriodReview(tx,{athleteId:p.athlete_id,ownerSubject,input:args,today:localDate(now),now,authorize:async()=>check()});
       const result=envelope(record,null);check();return result;
      });
     }
     const result=await transaction(async tx=>{
      if(!await lookupPersonalOwner(tx,ownerSubject,p.athlete_id))deny('FORBIDDEN');
      const {rows,truncated}=await listPeriodReviews(tx,p.athlete_id,args);
      return envelope(rows,{from:args.from,through:args.through},truncated);
     });
     check();if(!await transaction(tx=>lookupPersonalOwner(tx,ownerSubject,p.athlete_id)))deny('FORBIDDEN');check();return result;
    }catch(e){if(e instanceof ReviewError)deny(e.code);throw e;}
   }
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
