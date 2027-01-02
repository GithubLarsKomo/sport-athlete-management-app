import {createHash,timingSafeEqual} from 'node:crypto';
const fields=['schema_version','session_uuid','source','started_at','timezone','active_seconds','breaths_per_minute','inhale_fraction','ritual','mode','outcome'];
export function normalizeRecovery(input,now=Date.now()){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==fields.length||fields.some(k=>!Object.hasOwn(input,k)))return null;
 const x=input;
 if(x.schema_version!==1||x.source!=='autonomic_balance'||x.outcome!=='completed'||typeof x.session_uuid!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x.session_uuid))return null;
 if(typeof x.started_at!=='string'||!Number.isFinite(Date.parse(x.started_at))||new Date(x.started_at).toISOString()!==x.started_at||Date.parse(x.started_at)>now+300000)return null;
 if(typeof x.timezone!=='string'||!x.timezone||x.timezone.length>64||!['day','evening'].includes(x.ritual)||!['breathing','live'].includes(x.mode)||![180,300,600].includes(x.active_seconds)||!Number.isFinite(x.breaths_per_minute)||x.breaths_per_minute<4.5||x.breaths_per_minute>8||![.4,.5,.6].includes(x.inhale_fraction))return null;
 let localDate;
 try{const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:x.timezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(x.started_at)).map(v=>[v.type,v.value]));localDate=p.year+'-'+p.month+'-'+p.day;if(!/^\d{4}-\d{2}-\d{2}$/.test(localDate))return null}catch{return null}
 const payload=Object.fromEntries(fields.map(k=>[k,x[k]]));
 return {payload,localDate,hash:createHash('sha256').update(JSON.stringify(payload)).digest('hex')};
}
export function gatewayAuthorized(req,config){
 const c=config.recoverySync;if(!c?.enabled||!c.secret||!c.ownerSubject)return false;
 const a=Buffer.from(typeof req.headers['x-ab-recovery-secret']==='string'?req.headers['x-ab-recovery-secret']:''),b=Buffer.from(c.secret);
 return a.length===b.length&&a.length>0&&timingSafeEqual(a,b)&&req.headers['x-ab-owner-subject']===c.ownerSubject&&!req.headers['x-sam-target-athlete'];
}
const validDate=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
export function recoveryRange(params){
 if([...params.keys()].some(k=>!['from','through','limit'].includes(k)||params.getAll(k).length!==1))return null;
 const from=params.get('from'),through=params.get('through'),limit=Number(params.get('limit')??50);
 if(!validDate(from)||!validDate(through)||Date.parse(through)<Date.parse(from)||Date.parse(through)-Date.parse(from)>89*86400000||!Number.isInteger(limit)||limit<1||limit>100)return null;
 return {from,through,limit};
}
