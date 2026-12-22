import {loadConfig} from '../src/config.mjs';
import {createDatabase} from '../src/persistence/db.mjs';
import {createGarminClient} from '../src/domain/garmin-client.mjs';
import {readProductionGarminKey} from '../src/domain/garmin-production-key.mjs';
import {runWellnessImport} from '../src/persistence/garmin-wellness-history.mjs';
import {assertWellnessTarget} from './garmin-wellness-target.mjs';
import {setTimeout as sleep} from 'node:timers/promises';
let db,result;
try{
  const args=new Map();
  for(const arg of process.argv.slice(2)){
    const m=/^--(from|through|families|confirm)=(.+)$/.exec(arg);
    if(!m||args.has(m[1]))throw Error();
    args.set(m[1],m[2]);
  }
  const owner=process.env.AUTH_OWNER_SUBJECT,confirm=args.get('confirm');
  const mode=confirm==='INSPECT'?'inspect':confirm==='ENRICH'?'enrich':null;
  if(process.env.GARMIN_WELLNESS_ENRICHMENT_ENABLED!=='true'||process.env.NODE_ENV!=='production'||process.env.SAM_PERSONAL_DEPLOYMENT!=='true'||process.env.SAM_PERSONAL_PREVIEW!=='false'||!owner||
    (process.env.GARMIN_PERSONAL_ATHLETE_ID&&process.env.GARMIN_PERSONAL_ATHLETE_ID!==owner)||
    ['GARMIN_MANUAL_IMPORT_ENABLED','GARMIN_SYNC_CONTROL_ENABLED','GARMIN_WELLNESS_IMPORT_ENABLED'].some(k=>process.env[k]==='true')||
    !mode||args.size!==4)result={status:'BLOCKED',reason:'WELLNESS_ENRICHMENT_GUARD'};
  else{
    const config=loadConfig();
    await assertWellnessTarget(config,owner,{});
    db=createDatabase(config);
    const clientFactory=async()=>createGarminClient(await readProductionGarminKey(),{fetchImpl:async(input,init)=>{await sleep(1000);return fetch(input,init);}});
    result=await runWellnessImport({db,athleteId:owner,mode,start:args.get('from'),target:args.get('through'),families:args.get('families').split(','),enabled:true,weightGramsConfirmed:process.env.GARMIN_WEIGHT_GRAMS_CONFIRMED==='true',clientFactory});
  }
}catch{result={status:'HOLD',reason:'WELLNESS_ENRICHMENT_UNEXPECTED'};}
finally{if(db)await db.close().catch(()=>{});}
console.log(JSON.stringify(result));
console.log('GARMIN_WELLNESS_ENRICHMENT='+result.status);
process.exitCode=result.status==='PASS'?0:result.status==='BLOCKED'?2:1;
