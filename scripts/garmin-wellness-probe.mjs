import postgres from 'postgres';
import {setTimeout as sleep} from 'node:timers/promises';
import {createGarminClient} from '../src/domain/garmin-client.mjs';
import {readProductionGarminKey} from '../src/domain/garmin-production-key.mjs';
import {validateWellnessRange} from '../src/domain/garmin-wellness-probe.mjs';
import {runWellnessCapability} from '../src/persistence/garmin-wellness-capability.mjs';
import {localManifest,probeTarget} from './garmin-release-preflight.mjs';

let sql,result;
try{
  const owner=process.env.AUTH_OWNER_SUBJECT;
  const args=new Map();
  for(const arg of process.argv.slice(2)){
    const match=/^--(from|through|confirm)=(.+)$/.exec(arg);
    if(!match||args.has(match[1]))throw Error();
    args.set(match[1],match[2]);
  }
  if(process.env.GARMIN_WELLNESS_PROBE_ENABLED!=='true'||args.get('confirm')!=='PROBE'||
     process.env.NODE_ENV!=='production'||process.env.SAM_PERSONAL_DEPLOYMENT!=='true'||
     process.env.SAM_PERSONAL_PREVIEW!=='false'||!process.env.DATABASE_URL||
     !/^[A-Za-z0-9_.:@-]{1,64}$/.test(owner||'')||
     ['GARMIN_MANUAL_IMPORT_ENABLED','GARMIN_SCHEDULED_SYNC_ENABLED','GARMIN_PRODUCTION_RELEASE_ENABLED','GARMIN_SYNC_CONTROL_ENABLED'].some(k=>process.env[k]!=='false')){
    result={status:'BLOCKED',reason:'WELLNESS_PRODUCTION_GUARD'};
  }else{
    const from=args.get('from'),to=args.get('through');
    validateWellnessRange(from,to);
    sql=postgres(process.env.DATABASE_URL,{max:1,connect_timeout:10,idle_timeout:5,prepare:false,
      connection:{default_transaction_read_only:'on'}});
    const target=await probeTarget(sql,await localManifest(),owner);
    if(target.status!=='PASS'||!['disabled','ready'].includes(target.state)){
      result={status:'BLOCKED',reason:'WELLNESS_TARGET_NOT_READY'};
    }else{
      result=await runWellnessCapability({sql,athleteId:owner,from,to,enabled:true,
        clientFactory:async()=>createGarminClient(await readProductionGarminKey(),{
          fetchImpl:async(input,init)=>{await sleep(1000);return fetch(input,init);}
        })});
    }
  }
}catch{result={status:'HOLD',reason:'WELLNESS_PREFLIGHT_UNVERIFIED'};}
finally{if(sql)await sql.end({timeout:5}).catch(()=>{});}
console.log(JSON.stringify(result));
console.log('GARMIN_WELLNESS_CAPABILITY='+result.status);
process.exitCode=result.status==='PASS'?0:result.status==='BLOCKED'?2:1;
