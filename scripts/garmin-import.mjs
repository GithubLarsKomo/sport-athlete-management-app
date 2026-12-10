import { loadConfig } from '../src/config.mjs';
import { createDatabase } from '../src/persistence/db.mjs';
import { createGarminClient } from '../src/domain/garmin-client.mjs';
import { importGarminPilot } from '../src/persistence/garmin-import.mjs';
import { GarminError } from '../src/domain/garmin-fit-archive.mjs';

let db, result;
try {
  const values = new Map();
  for(const arg of process.argv.slice(2)) {
    const m=/^--(athlete|activity|confirm)=(.+)$/.exec(arg);
    const k=m?.[1] || (arg==='--apply'?'apply':null);
    if(!k || values.has(k)) throw new GarminError('INVALID_ARGUMENTS');
    values.set(k,m?.[2] ?? true);
  }
  const athleteId=values.get('athlete'), referenceId=values.get('activity'), apply=values.has('apply');
  if (!/^[A-Za-z0-9_.:@-]{1,64}$/.test(athleteId||'') || !/^[1-9][0-9]{0,19}$/.test(referenceId||'') ||
      (apply ? values.get('confirm')!==athleteId || process.env.GARMIN_MANUAL_IMPORT_ENABLED!=='true' : values.has('confirm'))) throw new GarminError('IMPORT_SCOPE_NOT_CONFIRMED');
  if(process.stdin.isTTY) throw new GarminError('KEY_STDIN_REQUIRED');
  const chunks=[]; let n=0;
  for await (const chunk of process.stdin) {
    n+=chunk.length;
    if(n>8192) throw new GarminError('KEY_INPUT_LIMIT');
    chunks.push(chunk);
  }
  db=createDatabase(loadConfig());
  // Require a migrated, active destination before authenticating to Garmin.
  const rows=await db.query('SELECT id FROM athletes WHERE id=? AND active=TRUE',[athleteId]);
  if(rows.length!==1) throw new GarminError('ATHLETE_NOT_ACTIVE');
  await db.query('SELECT garmin_connect_activity_id FROM activity_sources LIMIT 0');
  const client=await createGarminClient(Buffer.concat(chunks).toString('utf8').trim());
  result=await importGarminPilot({db,client,athleteId,referenceId,apply});
} catch(e) { result={status:'FAIL',reason:e instanceof GarminError?e.code:'UNEXPECTED'}; }
finally { if(db) await db.close().catch(()=>{}); }
console.log(JSON.stringify(result));
console.log('GARMIN_G1B='+result.status);
process.exitCode=result.status==='PASS'?0:1;
