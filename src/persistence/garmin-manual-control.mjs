import {GarminError} from '../domain/garmin-fit-archive.mjs';
import {assertActive} from './garmin-import.mjs';
const fail=code=>{throw new GarminError(code);};
const reason=e=>e instanceof GarminError&&/^[A-Z][A-Z0-9_]{0,63}$/.test(e.code)?e.code:'SYNC_UNEXPECTED';

// CLI boundary: lock and state check before secret input or token exchange.
// Manual writes use savepoints inside the lock transaction; losing the
// connection rolls back writes. A bound manual failure leaves durable HOLD.
export async function runManualGarmin({db,athleteId,legacy=false,operation}){
  await assertActive(db,athleteId);
  const locked=await db.withGarminExclusive(athleteId,async conn=>{
    await assertActive(conn,athleteId,true);
    const rows=await conn.query('SELECT sync_state FROM garmin_personal_bindings WHERE athlete_id=? FOR UPDATE',[athleteId]);
    if(rows.length&&rows[0].sync_state!=='disabled')fail('SYNC_MANUAL_BLOCKED');
    if(legacy&&rows.length)fail('USE_BOUND_WINDOW_IMPORT');
    try{return await conn.transaction(operation);}
    catch(e){
      const code=reason(e);
      if(rows.length)await conn.query("UPDATE garmin_personal_bindings SET sync_state='hold',sync_hold_reason=?,sync_state_changed_at=CURRENT_TIMESTAMP WHERE athlete_id=? AND sync_state='disabled'",[code,athleteId]);
      return {status:'FAIL',reason:code};
    }
  });
  if(!locked.acquired)fail('SYNC_RUNNING');
  return locked.value;
}

export async function readGarminKey(input=process.stdin){
  if(input.isTTY)fail('KEY_STDIN_REQUIRED');
  const chunks=[];let n=0;
  for await(const chunk of input){n+=chunk.length;if(n>8192)fail('KEY_INPUT_LIMIT');chunks.push(Buffer.from(chunk));}
  return Buffer.concat(chunks).toString('utf8').trim();
}
