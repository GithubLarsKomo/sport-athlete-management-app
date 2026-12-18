import {validDate} from '../domain/garmin-client.mjs';
import {GarminError} from '../domain/garmin-fit-archive.mjs';
import {runManualGarmin} from './garmin-manual-control.mjs';
import {enumerateWindow,syncGarminWindow} from './garmin-window-sync.mjs';

const fail=code=>{throw new GarminError(code);};
const shift=(date,n)=>new Date(Date.parse(date+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const min=(a,b)=>a<b?a:b;
const safeReason=e=>e instanceof GarminError&&/^[A-Z][A-Z0-9_]{0,63}$/.test(e.code)?e.code:'BATCH_UNEXPECTED';

export function validateHistoryScope({first,through,profileDate,maxWindows,utcToday}) {
  if(![first,through,profileDate,utcToday].every(validDate)||first>through||
      through>shift(utcToday,-2)||profileDate>utcToday||
      !Number.isInteger(maxWindows)||maxWindows<1||maxWindows>400)fail('BATCH_SCOPE');
}
export function nextHistoryWindow(checkpoint,first,through) {
  if(checkpoint?.version!==1||checkpoint.first!==first||!validDate(checkpoint.through)||
      checkpoint.through<first||checkpoint.through>through)fail('BATCH_CHECKPOINT');
  if(checkpoint.through===through)return null;
  const from=shift(checkpoint.through,1);
  return {from,to:min(through,shift(from,6))};
}
// Only a proven capacity overflow permits shortening; transport/auth/shape errors
// never trigger retries. A single day over capacity is a hard stop.
export async function sizeHistoryWindow(client,{from,to},list=enumerateWindow) {
  if(!validDate(from)||!validDate(to)||from>to||Date.parse(to)-Date.parse(from)>6*86400000)fail('BATCH_WINDOW');
  while(true){
    try {
      const rows=await list(client,from,to);
      if(!Array.isArray(rows)||rows.length>20)fail('WINDOW_ACTIVITY_LIMIT');
      return {from,to,listed:rows.length};
    }catch(e){
      if(!(e instanceof GarminError)||e.code!=='WINDOW_ACTIVITY_LIMIT'||from===to)throw e;
      to=shift(from,Math.floor((Date.parse(to)-Date.parse(from))/86400000/2));
    }
  }
}

async function checkpoint(conn,athleteId){
  const rows=await conn.query("SELECT cursor_value FROM activity_import_cursors WHERE athlete_id=? AND provider='garmin' AND cursor_key='history_window_v1'",[athleteId]);
  if(rows.length!==1)fail('BATCH_CHECKPOINT');
  try{return JSON.parse(rows[0].cursor_value);}catch{fail('BATCH_CHECKPOINT');}
}

// Each call to runManual owns one existing exclusive lock and savepoint;
// progress is published only after that call returns (outer commit completed).
// Never wrap the whole history in a single transaction.
export async function runHistoryBatch({db,athleteId,first,through,profileDate,maxWindows,clientFactory,
  utcToday=new Date().toISOString().slice(0,10),onProgress=()=>{},manual=runManualGarmin,
  list=enumerateWindow,sync=syncGarminWindow}){
  let windows=0,listed=0,review=0,last=null;
  try {
    validateHistoryScope({first,through,profileDate,maxWindows,utcToday});
    if(!/^[A-Za-z0-9_.:@-]{1,64}$/.test(athleteId||''))fail('ATHLETE_ID');
    while(windows<maxWindows){
      const step=await manual({db,athleteId,operation:async conn=>{
        const cp=await checkpoint(conn,athleteId);
        if(last!==null&&cp.through!==last)fail('BATCH_CHECKPOINT_CHANGED');
        const window=nextHistoryWindow(cp,first,through);
        const binding=await conn.query('SELECT profile_fingerprint,sync_state FROM garmin_personal_bindings WHERE athlete_id=?',[athleteId]);
        if(binding.length!==1||binding[0].sync_state!=='disabled')fail('BATCH_BINDING');
        if(!window)return {status:'PASS',done:true,through:cp.through};
        const client=await clientFactory(windows);
        if(await client.accountFingerprint(profileDate)!==binding[0].profile_fingerprint.trim())fail('ACCOUNT_MISMATCH');
        const sized=await sizeHistoryWindow(client,window,list);
        const result=await sync({db:conn,client,athleteId,profileDate,from:sized.from,to:sized.to,apply:true});
        // A semantic review is a valid persisted source, not a failed import.
        // Identity, integrity, count and cursor failures still roll back the
        // entire window inside the manual savepoint and persist HOLD.
        if(result.status!=='PASS'||result.mode!=='apply'||result.committed!==true||
           result.checkpoint_advanced!==true||result.listed!==sized.listed||
           !['created','linked_existing','exact_duplicate','auto_merged','review'].every(k=>Number.isSafeInteger(result[k])&&result[k]>=0)||
           result.created+result.linked_existing+result.exact_duplicate+result.auto_merged+result.review!==result.listed)fail('BATCH_WINDOW_RESULT');
        const after=await checkpoint(conn,athleteId);
        if(after.version!==1||after.first!==first||after.through!==sized.to)fail('BATCH_CHECKPOINT_WRITE');
        return {status:'PASS',done:false,from:sized.from,through:sized.to,listed:result.listed,
          created:result.created,linked_existing:result.linked_existing,exact_duplicate:result.exact_duplicate,auto_merged:result.auto_merged,review:result.review};
      }});
      if(step.status!=='PASS')return {status:'HOLD',reason:step.reason||'BATCH_WINDOW_FAILED',windows,listed,review,through:last};
      last=step.through;
      if(step.done)return {status:'PASS',complete:true,windows,listed,review,through:last};
      windows++;listed+=step.listed;review+=step.review;
      onProgress({...step,windows,listed_total:listed,review_total:review});
      if(last===through)return {status:'PASS',complete:true,windows,listed,review,through:last};
    }
    return {status:'PASS',complete:false,windows,listed,review,through:last};
  }catch(e){return {status:'HOLD',reason:safeReason(e),windows,listed,review,through:last};}
}
