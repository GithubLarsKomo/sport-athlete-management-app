import { normalizeGarminFit } from './activity-import.mjs';
import { extractSingleFit, GarminError, ZIP_MAX_BYTES } from './garmin-fit-archive.mjs';

const HOST = 'https://personal.connectapi.garmin.com';
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';
const LIST_PATH = '/activitylist-service/activities/search/activities';
const fail = code => { throw new GarminError(code); };
const safeId = x => {
  const s = typeof x === 'number' && Number.isSafeInteger(x) ? String(x) : x;
  if (typeof s !== 'string' || !/^[1-9][0-9]{0,19}$/.test(s)) fail('ACTIVITY_ID');
  return s;
};

async function read(fetchImpl, path, method, auth, accept, stage, maxBytes) {
  try {
    const r = await fetchImpl(HOST+path, {method, headers:{Authorization:auth,Accept:accept},
      redirect:'error', signal:AbortSignal.timeout(30000),cache:'no-store'});
    if (r.status !== 200) {
      try { await r.body?.cancel(); } catch {}
      fail(stage+'_HTTP_'+(Number.isInteger(r.status)&&r.status>=100&&r.status<=599?r.status:'UNKNOWN'));
    }
    if (!r.body) fail(stage+'_BODY');
    const chunks=[]; let bytes=0;
    for await (const chunk of r.body) {
      const buf=Buffer.from(chunk); bytes+=buf.length;
      if (bytes>maxBytes) fail(stage+'_BODY_LIMIT');
      chunks.push(buf);
    }
    return Buffer.concat(chunks);
  } catch(e) { if(e instanceof GarminError) throw e; fail(stage+'_TRANSPORT'); }
}
export async function createGarminClient(apiKey, { fetchImpl = globalThis.fetch } = {}) {
  if(typeof apiKey !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(apiKey)) fail('KEY_INVALID');
  const token=(await read(fetchImpl,TOKEN_PATH,'POST','ApiKey '+apiKey,'*/*','TOKEN',16384)).toString('utf8').trim();
  if(!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) fail('TOKEN_FORMAT');
  try {
    const { exp }=JSON.parse(Buffer.from(token.split('.')[1],'base64url').toString('utf8'));
    if(!Number.isFinite(exp)||exp<=Date.now()/1000) fail('TOKEN_EXPIRY');
  } catch(e) { if(e instanceof GarminError) throw e; fail('TOKEN_FORMAT'); }
  return {
    // Explicit, bounded offset pages. No automatic retries/cursor mutation.
    async listPage({start=0,limit=20}={}) {
      if(!Number.isSafeInteger(start)||start<0||start>10000||!Number.isInteger(limit)||limit<1||limit>100) fail('LIST_RANGE');
      const raw=await read(fetchImpl,LIST_PATH+'?start='+start+'&limit='+limit,'GET','Bearer '+token,'application/json','LIST',4*1024*1024);
      let rows; try { rows=JSON.parse(raw.toString('utf8')); } catch { fail('LIST_JSON'); }
      if(!Array.isArray(rows)||rows.length>limit) fail('LIST_SHAPE');
      const ids=rows.map(x=>safeId(x?.activityId));
      if(new Set(ids).size!==ids.length) fail('LIST_DUPLICATE_ID');
      return ids;
    },
    async downloadFit(activityId) {
      const id=safeId(activityId);
      const zip=await read(fetchImpl,'/download-service/files/activity/'+id,'GET','Bearer '+token,
        'application/zip, application/x-zip-compressed, application/octet-stream','DOWNLOAD',ZIP_MAX_BYTES);
      const fit=extractSingleFit(zip);
      let activity;
      try { activity=await normalizeGarminFit(fit.toString('base64'),'garmin-'+id+'.fit'); }
      catch { fail('FIT_DECODE'); }
      if(!activity.startedAt||!activity.rawSha256||!activity.activityType) fail('FIT_NORMALIZED');
      // Keep native FIT identity for compatibility with prior manual uploads.
      // Cloud activity ID is distinct, retained as provenance until G1b
      // validates conflict/revision semantics against existing DB constraints.
      return {...activity, rawPayload:{...activity.rawPayload, garmin_connect_activity_id:id, ingestion:'garmin_personal_api'}};
    }
  };
}
