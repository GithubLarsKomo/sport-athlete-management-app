import {loadConfig} from '../src/config.mjs';
import {createDatabase} from '../src/persistence/db.mjs';
import {createGarminClient} from '../src/domain/garmin-client.mjs';
import {GarminError} from '../src/domain/garmin-fit-archive.mjs';
import {inspectGarminSchedule,runScheduledGarmin,clearGarminScheduleHold} from '../src/persistence/garmin-scheduled-sync.mjs';

let db,result;
try {
  const env=process.env, flag=env.GARMIN_SYNC_ENABLED||'false';
  if(!['true','false'].includes(flag))throw new GarminError('INVALID_ENABLE_FLAG');
  const enabled=flag==='true', args=process.argv.slice(2);
  const mode=args.length===0?'run':args.length===1&&args[0]==='--plan'?'plan':
    args.length===2&&args[0]==='--clear-hold'&&args[1].startsWith('--confirm=')?'clear':null;
  if(!mode)throw new GarminError('INVALID_ARGUMENTS');
  if(mode==='run'&&!enabled)result={status:'SKIP',reason:'DISABLED'};
  else {
    const athleteId=env.GARMIN_SYNC_ATHLETE_ID||'';
    if(!/^[A-Za-z0-9_.:@-]{1,64}$/.test(athleteId))throw new GarminError('ATHLETE_ID');
    const config={startDate:env.GARMIN_SYNC_START_DATE,profileDate:env.GARMIN_SYNC_PROFILE_DATE,
      windowDays:Number(env.GARMIN_SYNC_WINDOW_DAYS||3)};
    if(mode==='run'&&!env.GARMIN_PERSONAL_API_KEY)throw new GarminError('KEY_MISSING');
    const cfg=loadConfig();
    if(cfg.db.poolMax<2)throw new GarminError('POOL_REQUIRES_TWO_CONNECTIONS');
    db=createDatabase(cfg);
    if(mode==='clear')result=await clearGarminScheduleHold({db,athleteId,enabled,confirmed:args[1].slice('--confirm='.length)});
    else if(mode==='plan')result=await inspectGarminSchedule({db,athleteId,config});
    else result=await runScheduledGarmin({db,athleteId,config,enabled,createClient:()=>createGarminClient(env.GARMIN_PERSONAL_API_KEY)});
  }
}catch(e){result={status:'FAIL',reason:e instanceof GarminError?e.code:'UNEXPECTED'};}
finally{if(db)await db.close().catch(()=>{});}
console.log(JSON.stringify(result));
console.log('GARMIN_G2A='+result.status);
process.exitCode=['PASS','SKIP'].includes(result.status)?0:result.status==='HOLD'?2:1;
