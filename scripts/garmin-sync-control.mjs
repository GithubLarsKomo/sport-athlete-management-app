import {loadConfig} from '../src/config.mjs';
import {createDatabase} from '../src/persistence/db.mjs';
import {GarminError} from '../src/domain/garmin-fit-archive.mjs';
import {controlGarminSync} from '../src/persistence/garmin-sync-admin.mjs';
let db,result;
try{
  const args=new Map();
  for(const arg of process.argv.slice(2)){
    const m=/^--(action|expect|checkpoint|confirm)=(.+)$/.exec(arg);
    const key=m?.[1]||(['--reconciled','--workers-stopped'].includes(arg)?arg.slice(2):null);
    if(!key||args.has(key))throw new GarminError('INVALID_ARGUMENTS');
    args.set(key,m?.[2]??true);
  }
  const athleteId=process.env.GARMIN_PERSONAL_ATHLETE_ID;
  if(process.env.GARMIN_SYNC_CONTROL_ENABLED!=='true'||!athleteId||args.get('confirm')!==athleteId)throw new GarminError('CONTROL_NOT_CONFIRMED');
  db=createDatabase(loadConfig());
  result=await controlGarminSync({db,athleteId,action:args.get('action'),expectedState:args.get('expect'),checkpoint:args.get('checkpoint'),confirmed:true,reconciled:args.has('reconciled'),workersStopped:args.has('workers-stopped')});
}catch(e){result={status:'FAIL',reason:e instanceof GarminError?e.code:'CONTROL_UNEXPECTED'};}
finally{if(db)await db.close().catch(()=>{});}
console.log(JSON.stringify(result));
console.log('GARMIN_G2A_CONTROL='+result.status);
process.exitCode=result.status==='PASS'?0:1;
