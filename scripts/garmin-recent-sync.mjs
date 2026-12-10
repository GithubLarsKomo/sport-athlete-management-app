import {loadConfig} from '../src/config.mjs';
import {createDatabase} from '../src/persistence/db.mjs';
import {createGarminClient} from '../src/domain/garmin-client.mjs';
import {readProductionGarminKey} from '../src/domain/garmin-production-key.mjs';
import {readGarminKey} from '../src/persistence/garmin-manual-control.mjs';
import {runRecentSync} from '../src/persistence/garmin-recent-sync.mjs';
let db,result;
try{
  const athleteId=process.env.GARMIN_PERSONAL_ATHLETE_ID;
  if(process.argv.length!==2||process.env.GARMIN_SCHEDULED_SYNC_ENABLED!=='true')result={status:'BLOCKED',reason:'SYNC_DISABLED'};
  else if(process.env.NODE_ENV==='production'&&process.env.GARMIN_PRODUCTION_RELEASE_ENABLED!=='true')result={status:'BLOCKED',reason:'PRODUCTION_RELEASE_DISABLED'};
  else if(!/^[A-Za-z0-9_.:@-]{1,64}$/.test(athleteId||''))result={status:'BLOCKED',reason:'ATHLETE_ID'};
  else{
    db=createDatabase(loadConfig());
    result=await runRecentSync({db,athleteId,enabled:true,clientFactory:async()=>createGarminClient(await (process.env.NODE_ENV==='production'?readProductionGarminKey():readGarminKey()))});
  }
}catch{result={status:'HOLD',reason:'SYNC_UNEXPECTED'};}
finally{if(db)await db.close().catch(()=>{});}
console.log(JSON.stringify(result));
console.log('GARMIN_G2A_JOB='+result.status);
process.exitCode=result.status==='PASS'?0:result.status==='BLOCKED'?2:1;
