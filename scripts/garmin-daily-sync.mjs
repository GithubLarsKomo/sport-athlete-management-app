// Single Coolify task; activity and wellness use the same existing lock.
import {loadConfig} from '../src/config.mjs';
import {createDatabase} from '../src/persistence/db.mjs';
import {createGarminClient} from '../src/domain/garmin-client.mjs';
import {readProductionGarminKey} from '../src/domain/garmin-production-key.mjs';
import {runRecentSync} from '../src/persistence/garmin-recent-sync.mjs';
import {runWellnessImport} from '../src/persistence/garmin-wellness-history.mjs';
import {setTimeout as sleep} from 'node:timers/promises';
import {assertWellnessTarget} from './garmin-wellness-target.mjs';
let db,result;
try{
  const owner=process.env.AUTH_OWNER_SUBJECT;
  const configOk=process.argv.length===2&&process.env.NODE_ENV==='production'&&process.env.SAM_PERSONAL_DEPLOYMENT==='true'&&process.env.SAM_PERSONAL_PREVIEW==='false'&&owner&&process.env.GARMIN_PERSONAL_ATHLETE_ID===owner&&
    ['GARMIN_SCHEDULED_SYNC_ENABLED','GARMIN_PRODUCTION_RELEASE_ENABLED','GARMIN_WELLNESS_SCHEDULED_SYNC_ENABLED'].every(k=>process.env[k]==='true')&&
    ['GARMIN_MANUAL_IMPORT_ENABLED','GARMIN_SYNC_CONTROL_ENABLED'].every(k=>process.env[k]==='false')&&process.env.GARMIN_WELLNESS_IMPORT_ENABLED!=='true';
  if(!configOk)result={status:'BLOCKED',reason:'GARMIN_DAILY_GUARD'};
  else{
    const config=loadConfig();
    await assertWellnessTarget(config,owner,{daily:true});
    db=createDatabase(config);
    // Avoid starting activity imports when wellness history is uninitialized
    // or an operator has not resolved a prior wellness HOLD.
    const [state]=await db.query("SELECT state,through_date FROM garmin_wellness_sync WHERE athlete_id=?",[owner]);
    if(state?.state!=='ready'||state.through_date==null)result={status:'BLOCKED',reason:'WELLNESS_BOOTSTRAP_OR_HOLD'};
    else{
      const clientFactory=async()=>createGarminClient(await readProductionGarminKey(),{fetchImpl:async(input,init)=>{await sleep(1000);return fetch(input,init);}});
      const activity=await runRecentSync({db,athleteId:owner,enabled:true,clientFactory});
      if(activity.status!=='PASS')result={status:activity.status,phase:'activity',activity};
      else{
        const wellness=await runWellnessImport({db,athleteId:owner,mode:'daily',enabled:true,weightGramsConfirmed:process.env.GARMIN_WEIGHT_GRAMS_CONFIRMED==='true',clientFactory});
        result={status:wellness.status,phase:'wellness',activity,wellness};
      }
    }
  }
}catch{result={status:'HOLD',reason:'GARMIN_DAILY_UNEXPECTED'};}
finally{if(db)await db.close().catch(()=>{});}
console.log(JSON.stringify(result));
console.log('GARMIN_DAILY_SYNC='+result.status);
process.exitCode=result.status==='PASS'?0:result.status==='BLOCKED'?2:1;
