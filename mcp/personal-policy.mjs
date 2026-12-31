import { z } from 'zod';
import { readFileSync,lstatSync } from 'node:fs';
import { TOOLS } from './catalog.mjs';
import { Denial } from './read-port.mjs';
const tag=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,95}$/);
const unit=z.string().min(1).max(40);
const unique=(schema,max)=>z.array(schema).max(max).refine(a=>new Set(a.map(x=>JSON.stringify(x))).size===a.length,'duplicates');
const keys=Object.keys(TOOLS).filter(x=>x!=='sport_get_status');
const policySchema=z.strictObject({
 version:z.literal(1),enabled:z.literal(true),release_id:tag,
 owner_subject:z.string().min(1).max(191),athlete_id:z.string().min(1).max(64),
 // References to the operator's reviewed, local consent/source-rights decision.
 approval_ref:tag,
 approved_tools:unique(z.enum(keys),11).refine(a=>a.length>0),
 local_classes:unique(z.enum(['local_plan','local_goal','owner_checkin']),3),
 activity_providers:unique(z.enum(['manual','garmin','concept2','rp3']),4),
 wellness_series:unique(z.strictObject({family:tag,variant:tag,source_field:tag,metric_code:tag,unit}),80),
 wellness_coverage_families:unique(tag,40),
 reviewed_digests:unique(z.string().regex(/^[a-f0-9]{64}$/),10000),
 // Independent local release of AI-written journal records. Existing v1 policies stay read-only.
 review_access:z.enum(['none','read','write']).default('none'),
 // Separate opt-in to minimized Autonomic Balance summaries; no changes to other source classes.
 recovery_access:z.enum(['none','read']).default('none')
});
export function validatePersonalPolicy(value){
 const p=policySchema.safeParse(value);
 if(!p.success)throw new Denial('DISABLED');
 return p.data;
}
// App and facade must receive separately provisioned files. Never read arbitrary
// paths supplied through MCP or fall back to an existing browser/provider secret.
export function readPrivateFile(path,maxBytes){
 try{
  const s=lstatSync(path);
  if(!s.isFile()||s.isSymbolicLink()||(s.mode&0o027)!==0||s.size<1||s.size>maxBytes)throw Error('private file');
  const bytes=readFileSync(path);
  if(bytes.length>maxBytes)throw Error('private file bound');
  return bytes.toString('utf8');
 }catch{throw new Denial('DISABLED');}
}
export function readPersonalPolicy(path){
 try{return validatePersonalPolicy(JSON.parse(readPrivateFile(path,1024*1024)));}catch{throw new Denial('DISABLED');}
}
export function readServiceToken(path){
 const s=readPrivateFile(path,128).trim();
 if(!/^[a-f0-9]{64}$/.test(s))throw new Denial('DISABLED');
 return s;
}
