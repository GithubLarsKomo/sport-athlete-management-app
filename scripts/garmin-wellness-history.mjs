import {loadConfig} from '../src/config.mjs';
import {createDatabase} from '../src/persistence/db.mjs';
import {createGarminClient} from '../src/domain/garmin-client.mjs';
import {readProductionGarminKey} from '../src/domain/garmin-production-key.mjs';
import {runWellnessImport,resumeWellnessHold} from '../src/persistence/garmin-wellness-history.mjs';
import {setTimeout as sleep} from 'node:timers/promises';
import {assertWellnessTarget} from './garmin-wellness-target.mjs';
let db,result;
try{
  const args=new Map();
  for(const arg of process.argv.slice(2)){
    const m=/^--(start|through|windows|confirm|resume-hold)=(.+)$/.exec(arg);
    if(!m||args.has(m[1]))throw Error();
    args.set(m[1],m[2]);
  }
  const owner=process.env.AUTH_OWNER_SUBJECT;
  const windows=Number(args.get('windows')??'1');
  if(process.env.GARMIN_WELLNESS_IMPORT_ENABLED!=='true'||process.env.NODE_ENV!=='production'||process.env.SAM_PERSONAL_DEPLOYMENT!=='true'||process.env.SAM_PERSONAL_PREVIEW!=='false'||!owner||
     ['GARMIN_MANUAL_IMPORT_ENABLED','GARMIN_SCHEDULED_SYNC_ENABLED','GARMIN_PRODUCTION_RELEASE_ENABLED','GARMIN_SYNC_CONTROL_ENABLED'].some(k=>process.env[k]!=='false')||
     process.env.GARMIN_WELLNESS_SCHEDULED_SYNC_ENABLED==='true'||!Number.isInteger(windows)||windows<1||windows>4){
    result={status:'BLOCKED',reason:'WELLNESS_HISTORY_GUARD'};
  }else if(args.get('confirm')==='RESUME'&&args.size===2&&args.has('resume-hold')){
    const config=loadConfig();
    await assertWellnessTarget(config,owner,{});
    db=createDatabase(config);
    result=await resumeWellnessHold({db,athleteId:owner,reason:args.get('resume-hold'),confirmed:true});
  }else if(args.get('confirm')==='IMPORT'&&args.has('start')&&args.has('through')&&!args.has('resume-hold')){
    const config=loadConfig();
    await assertWellnessTarget(config,owner,{});
    db=createDatabase(config);
    const clientFactory=async()=>createGarminClient(await readProductionGarminKey(),{fetchImpl:async(input,init)=>{await sleep(1000);return fetch(input,init);}});
    for(let i=0;i<windows;i++){
      result=await runWellnessImport({db,athleteId:owner,mode:'history',start:args.get('start'),target:args.get('through'),enabled:true,clientFactory});
      console.log(JSON.stringify(result));
      if(result.status!=='PASS'||result.complete)break;
    }
  }else result={status:'BLOCKED',reason:'WELLNESS_EXPLICIT_CONFIRMATION'};
}catch{result={status:'HOLD',reason:'WELLNESS_HISTORY_UNEXPECTED'};}
finally{if(db)await db.close().catch(()=>{});}
console.log(JSON.stringify(result));
console.log('GARMIN_WELLNESS_HISTORY='+result.status);
process.exitCode=result.status==='PASS'?0:result.status==='BLOCKED'?2:1;
