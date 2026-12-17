import {loadConfig} from '../src/config.mjs';
import {createDatabase} from '../src/persistence/db.mjs';
import {createGarminClient} from '../src/domain/garmin-client.mjs';
import {readProductionGarminKey} from '../src/domain/garmin-production-key.mjs';
import {runHistoryBatch,validateHistoryScope} from '../src/persistence/garmin-history-batch.mjs';
import {setTimeout as sleep} from 'node:timers/promises';

let db,result,key,client;
try{
  const args=new Map();
  for(const arg of process.argv.slice(2)){
    const m=/^--(first|through|profile-date|max-windows|confirm-history)=(.+)$/.exec(arg);
    if(!m||args.has(m[1]))throw Error('ARGS');
    args.set(m[1],m[2]);
  }
  const athleteId=process.env.AUTH_OWNER_SUBJECT;
  if(process.env.NODE_ENV!=='production'||process.env.SAM_PERSONAL_DEPLOYMENT!=='true'||
     process.env.SAM_PERSONAL_PREVIEW!=='false'||process.env.AUTH_MODE!=='proxy'||
     process.env.APP_STATUS!=='active'||process.env.GARMIN_MANUAL_IMPORT_ENABLED!=='true'||
     ['GARMIN_SCHEDULED_SYNC_ENABLED','GARMIN_PRODUCTION_RELEASE_ENABLED','GARMIN_SYNC_CONTROL_ENABLED'].some(k=>process.env[k]!=='false')||
     !/^[A-Za-z0-9_.:@-]{1,64}$/.test(athleteId||'')||
     (process.env.GARMIN_PERSONAL_ATHLETE_ID&&process.env.GARMIN_PERSONAL_ATHLETE_ID!==athleteId)||
     args.get('confirm-history')!=='APPLY'||!/^[1-9][0-9]{0,2}$/.test(args.get('max-windows')||''))throw Error('SCOPE');
  const scope={first:args.get('first'),through:args.get('through'),profileDate:args.get('profile-date'),maxWindows:Number(args.get('max-windows')),utcToday:new Date().toISOString().slice(0,10)};
  validateHistoryScope(scope);
  db=createDatabase(loadConfig());
  result=await runHistoryBatch({db,athleteId,...scope,
    clientFactory:async index=>{
      if(key===undefined)key=await readProductionGarminKey();
      // Proactive bounded renewal, never retry failed requests.
      if(index%10===0||!client)client=await createGarminClient(key,{fetchImpl:async(input,init)=>{
        await sleep(1000);
        return fetch(input,init);
      }});
      return client;
    },
    onProgress:step=>console.log(JSON.stringify({event:'WINDOW_COMMITTED',...step}))
  });
}catch{result={status:'HOLD',reason:'BATCH_SCOPE_OR_RUNTIME'};}
finally{key=undefined;client=undefined;if(db)await db.close().catch(()=>{});}
console.log(JSON.stringify(result));
console.log('GARMIN_HISTORY_BATCH='+(result.status==='PASS'?(result.complete?'COMPLETE':'PARTIAL'):result.status));
process.exitCode=result.status==='PASS'?0:1;
