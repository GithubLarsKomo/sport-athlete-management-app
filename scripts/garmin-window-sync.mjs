import {loadConfig} from '../src/config.mjs';
import {createDatabase} from '../src/persistence/db.mjs';
import {createGarminClient,validDate} from '../src/domain/garmin-client.mjs';
import {bindGarminAccount,syncGarminWindow,} from '../src/persistence/garmin-window-sync.mjs';
import {GarminError} from '../src/domain/garmin-fit-archive.mjs';

let db,result;
try {
  const args=new Map();
  for(const arg of process.argv.slice(2)){
    const m=/^--(athlete|reference|profile-date|from|to|confirm)=(.+)$/.exec(arg);
    const k=m?.[1]||(['--bind','--apply'].includes(arg)?arg.slice(2):null);
    if(!k||args.has(k))throw new GarminError('INVALID_ARGUMENTS');
    args.set(k,m?.[2]??true);
  }
  const athleteId=args.get('athlete'),profileDate=args.get('profile-date'),bind=args.has('bind'),apply=args.has('apply');
  if(!/^[A-Za-z0-9_.:@-]{1,64}$/.test(athleteId||'')||!validDate(profileDate)||
     (bind&&(apply||args.has('from')||args.has('to')||!/^[1-9][0-9]{0,19}$/.test(args.get('reference')||'')))||
     (!bind&&(args.has('reference')||!validDate(args.get('from'))||!validDate(args.get('to'))))||
     ((bind||apply)?args.get('confirm')!==athleteId||process.env.GARMIN_MANUAL_IMPORT_ENABLED!=='true':args.has('confirm')))throw new GarminError('IMPORT_SCOPE_NOT_CONFIRMED');
  if(process.stdin.isTTY)throw new GarminError('KEY_STDIN_REQUIRED');
  const chunks=[];let n=0;
  for await(const chunk of process.stdin){n+=chunk.length;if(n>8192)throw new GarminError('KEY_INPUT_LIMIT');chunks.push(chunk);}
  db=createDatabase(loadConfig());
  const rows=await db.query('SELECT id FROM athletes WHERE id=? AND active=TRUE',[athleteId]);
  if(rows.length!==1)throw new GarminError('ATHLETE_NOT_ACTIVE');
  await db.query('SELECT profile_fingerprint FROM garmin_personal_bindings LIMIT 0');
  const client=await createGarminClient(Buffer.concat(chunks).toString('utf8').trim());
  result=bind?await bindGarminAccount({db,client,athleteId,referenceId:args.get('reference'),profileDate}):
    await syncGarminWindow({db,client,athleteId,profileDate,from:args.get('from'),to:args.get('to'),apply});
}catch(e){result={status:'FAIL',reason:e instanceof GarminError?e.code:'UNEXPECTED'};}
finally{if(db)await db.close().catch(()=>{});}
console.log(JSON.stringify(result));
console.log('GARMIN_G1C='+result.status);
process.exitCode=result.status==='PASS'?0:1;
