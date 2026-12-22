import { createHash } from 'node:crypto';
import { normalizeGarminFit } from './activity-import.mjs';
import { normalizeGarminTcx } from './garmin-tcx.mjs';
import { extractSingleActivity, GarminError, ZIP_MAX_BYTES } from './garmin-fit-archive.mjs';

import { probeWellnessWindow, wellnessEndpointSpecs, validateWellnessRange } from './garmin-wellness-probe.mjs';
import { normalizeWellnessDaily, wellnessDays, WELLNESS_FAMILIES } from './garmin-wellness-history.mjs';

const HOST = 'https://personal.connectapi.garmin.com';
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';
const LIST_PATH = '/activitylist-service/activities/search/activities';
export function validDate(value) {
  if(typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const n=Date.parse(value+'T00:00:00Z');
  return Number.isFinite(n) && new Date(n).toISOString().slice(0,10)===value;
}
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
    async probeWellness({from,to}){
      return probeWellnessWindow({from,to,readJson:async path=>{
        const bytes=await read(fetchImpl,path,'GET','Bearer '+token,'application/json','WELLNESS',4*1024*1024);
        try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
        catch{fail('WELLNESS_JSON');}
        finally{bytes.fill(0);}
      }});
    },
    async readWellnessDaily({from,to,families=WELLNESS_FAMILIES,weightGramsConfirmed=false}){
      validateWellnessRange(from,to);
      if(!Array.isArray(families)||!families.length||new Set(families).size!==families.length||families.some(f=>!WELLNESS_FAMILIES.includes(f)))fail('WELLNESS_FAMILY');
      const observations=[],coverage=[],pendingWeight=new Set();
      let invalid=0,undated=0;
      for(const [family,spec] of Object.entries(wellnessEndpointSpecs)){
        if(!families.includes(family))continue;
        const windows=spec.range?[[from,to]]:wellnessDays(from,to).map(date=>[date,date]);
        for(const [a,b] of windows){
          let bytes;
          try{
            bytes=await read(fetchImpl,spec.path(a,b),'GET','Bearer '+token,'application/json','WELLNESS',4*1024*1024);
            let payload;try{payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{fail('WELLNESS_JSON');}
            const normalized=normalizeWellnessDaily(family,payload,a,b,{weightGramsConfirmed});
            for(const field of normalized.pending_weight_fields)pendingWeight.add(field);
            observations.push(...normalized.observations);coverage.push(...normalized.coverage);
            invalid+=normalized.invalid;undated+=normalized.undated;
          }catch(e){
            if(e instanceof GarminError&&['WELLNESS_HTTP_204','WELLNESS_HTTP_404'].includes(e.code)){
              for(const date of wellnessDays(a,b))coverage.push({date,family,status:e.code==='WELLNESS_HTTP_204'?'NO_CONTENT':'NOT_FOUND'});
            }else return {status:'HOLD',reason:e instanceof GarminError?e.code:'WELLNESS_UNEXPECTED'};
          }finally{if(bytes)bytes.fill(0);}
        }
      }
      return {status:'PASS',observations,coverage,invalid,undated,pending_weight_fields:[...pendingWeight].sort()};
    },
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
    async accountFingerprint(date) {
      if(!validDate(date)) fail('PROFILE_DATE');
      const raw=await read(fetchImpl,'/usersummary-service/usersummary/daily?calendarDate='+date,'GET','Bearer '+token,'application/json','PROFILE',1024*1024);
      let value; try { value=JSON.parse(raw.toString('utf8')); } catch { fail('PROFILE_JSON'); }
      // Only this provider account identifier is used; never persist the daily summary.
      const id=safeId(value?.userProfileId);
      if(value?.calendarDate!==date) fail('PROFILE_DATE_MISMATCH');
      return createHash('sha256').update('garmin-personal-profile:v1:'+id).digest('hex');
    },
    async listWindowPage({from,to,start=0,limit=20}) {
      if(!validDate(from)||!validDate(to)||from>to||Date.parse(to)-Date.parse(from)>6*86400000||
         !Number.isInteger(start)||start<0||start>40||!Number.isInteger(limit)||limit<1||limit>20) fail('WINDOW_RANGE');
      const query=new URLSearchParams({start:String(start),limit:String(limit),startDate:from,endDate:to});
      const raw=await read(fetchImpl,LIST_PATH+'?'+query,'GET','Bearer '+token,'application/json','LIST',4*1024*1024);
      let rows; try { rows=JSON.parse(raw.toString('utf8')); } catch { fail('LIST_JSON'); }
      if(!Array.isArray(rows)||rows.length>limit) fail('LIST_SHAPE');
      const normalized=rows.map(row=>{
        const date=typeof row?.startTimeLocal==='string'?row.startTimeLocal.slice(0,10):'';
        if(!validDate(date)||date<from||date>to) fail('LIST_WINDOW_MISMATCH');
        return {id:safeId(row?.activityId),date};
      });
      if(new Set(normalized.map(x=>x.id)).size!==normalized.length) fail('LIST_DUPLICATE_ID');
      return normalized;
    },
    async downloadFit(activityId) {
      const id=safeId(activityId);
      const zip=await read(fetchImpl,'/download-service/files/activity/'+id,'GET','Bearer '+token,
        'application/zip, application/x-zip-compressed, application/octet-stream','DOWNLOAD',ZIP_MAX_BYTES);
      const {format,bytes}=extractSingleActivity(zip);
      let activity;
      if(format==='fit'){
        try { activity=await normalizeGarminFit(bytes.toString('base64'),'garmin-'+id+'.fit'); }
        catch { fail('FIT_DECODE'); }
      }else{
        activity=normalizeGarminTcx(bytes,'garmin-'+id+'.tcx');
      }
      if(!activity.startedAt||!activity.rawSha256||!activity.activityType) fail(format==='fit'?'FIT_NORMALIZED':'TCX_NORMALIZED');
      // Keep native FIT identity for compatibility with prior manual uploads.
      // Cloud activity ID is distinct, retained as provenance until G1b
      // validates conflict/revision semantics against existing DB constraints.
      return {...activity, rawPayload:{...activity.rawPayload, garmin_connect_activity_id:id, ingestion:'garmin_personal_api'}};
    }
  };
}
