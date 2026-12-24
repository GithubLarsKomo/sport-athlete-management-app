// MCP.6: derived analytical views only; never mutate source activities.
import { sourceKey, sources, shift } from '../site/app/wellness-series.js';

// All matches use the same Berlin start date: daily partitions and wider
// windows produce identical group membership. Never infer identity from overlap alone
// across providers. Garmin parent/segment grouping retains its legacy semantics.
const berlinDay=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit'});
const ergSources=new Set(['concept2','rp3']);
const eligible=n=>Number.isFinite(n.start)&&Number.isFinite(n.r.duration_s)&&n.r.duration_s>0&&Number.isFinite(n.end);
const rowing=n=>eligible(n)&&(n.r.source==='garmin'?['indoor_rowing','fitnessequipment'].includes(n.r.activity_type):ergSources.has(n.r.source)&&n.r.activity_type==='indoor_rowing');
const overlap=(a,b)=>Math.max(0,Math.min(a.end,b.end)-Math.max(a.start,b.start));
const sameDay=(a,b)=>a.day===b.day;
const positiveDistance=n=>Number.isFinite(n.r.distance_m)&&n.r.distance_m>0;
const corroborated=(g,e)=>sameDay(g,e)&&g.r.duration_s>=30&&e.r.duration_s>=30&&
  Math.abs(g.start-e.start)<=2000&&Math.abs(g.r.duration_s-e.r.duration_s)<=2&&
  positiveDistance(g)&&positiveDistance(e)&&
  Math.abs(g.r.distance_m-e.r.distance_m)<=Math.min(10,Math.max(2,0.001*Math.max(g.r.distance_m,e.r.distance_m)))&&
  overlap(g,e)>=0.95*Math.min(g.r.duration_s,e.r.duration_s)*1000;

export function groupActivitySessionsDetailed(rows) {
  const nodes=rows.map((r,i)=>{
    const start=Date.parse(r.started_at),end=start+r.duration_s*1000;
    return {r,i,start,end,day:Number.isFinite(start)?berlinDay.format(start):null};
  });
  const garmin=nodes.filter(n=>rowing(n)&&n.r.source==='garmin');
  const ergs=nodes.filter(n=>rowing(n)&&ergSources.has(n.r.source));
  const parents=garmin.filter(n=>n.r.activity_type==='indoor_rowing');
  const parentBySegment=new Map(),excluded=new Set(),counts=new Map();
  let ambiguous=false;
  const suppress=(child,parent)=>{
    excluded.add(child);
    counts.set(parent,(counts.get(parent)??0)+1);
  };
  for(const s of garmin.filter(n=>n.r.activity_type==='fitnessequipment')){
    const matches=parents.filter(p=>sameDay(p,s)&&p.r.duration_s>=1.25*s.r.duration_s&&overlap(p,s)>=0.95*s.r.duration_s*1000);
    if(matches.length>1)ambiguous=true;
    if(matches.length!==1)continue;
    const p=matches[0];
    parentBySegment.set(s.i,p.i);suppress(s.i,p.i);
  }
  // Build the complete bipartite graph before suppressing any erg row.
  // Mutual uniqueness prevents many-to-one, greedy, and transitive matches.
  const byErg=new Map(),byGarmin=new Map();
  for(const e of ergs)for(const g of garmin)if(corroborated(g,e)){
    if(!byErg.has(e.i))byErg.set(e.i,[]);
    if(!byGarmin.has(g.i))byGarmin.set(g.i,[]);
    byErg.get(e.i).push(g.i);byGarmin.get(g.i).push(e.i);
  }
  for(const e of ergs){
    const matches=byErg.get(e.i)??[];
    if(matches.length!==1||(byGarmin.get(matches[0])??[]).length!==1)continue;
    const g=matches[0];
    suppress(e.i,parentBySegment.get(g)??g);
  }
  // Unresolved substantial overlap is not silently discarded or a complete
  // volume estimate. Different erg devices are never directly deduplicated.
  const retained=nodes.filter(n=>!excluded.has(n.i)&&rowing(n));
  for(let i=0;i<retained.length;i++)for(let j=i+1;j<retained.length;j++){
    const a=retained[i],b=retained[j];
    if(a.r.source!==b.r.source&&sameDay(a,b)&&overlap(a,b)>=0.95*Math.min(a.r.duration_s,b.r.duration_s)*1000)ambiguous=true;
  }
  const sessions=rows.flatMap((r,i)=>excluded.has(i)?[]:[counts.has(i)?{...r,grouped_segments:counts.get(i)}:{...r}]);
  return {sessions,ambiguous};
}
export function groupActivitySessions(rows) {
  return groupActivitySessionsDetailed(rows).sessions;
}

function bucketWellness(rows,from,through,bucketDays){
  return sources(rows,from,through).map(({key,days,...identity})=>{
    const values=rows.filter(r=>sourceKey(r)===key&&r.local_date>=from&&r.local_date<=through);
    const periods=[];
    for(let d=from;d<=through;d=shift(d,bucketDays)){
      const end=shift(d,bucketDays-1)<through?shift(d,bucketDays-1):through;
      const v=values.filter(r=>r.local_date>=d&&r.local_date<=end&&r.n===1&&Number.isFinite(r.representative)).map(r=>r.representative);
      periods.push({from:d,through:end,n:v.length,mean:v.length?v.reduce((a,b)=>a+b,0)/v.length:null,min:v.length?Math.min(...v):null,max:v.length?Math.max(...v):null});
    }
    return {...identity,periods};
  });
}
export function weeklyWellness(rows,from,through){
  return bucketWellness(rows,from,through,7).map(({periods,...identity})=>({...identity,weeks:periods}));
}
export function periodWellness(rows,from,through){
  return bucketWellness(rows,from,through,28).map(x=>({...x,bucket_days:28}));
}
export function summarizeCoverage(coverage,rows,from,through){
 const days=Math.round((Date.parse(through)-Date.parse(from))/86400000)+1;
 const families=new Set([...coverage.map(x=>x.family),...rows.filter(x=>x.local_date>=from&&x.local_date<=through).map(x=>x.family)]);
 return [...families].sort().map(family=>{
  const result={family,DATA:0,NO_CONTENT:0,NOT_FOUND:0,NO_DATED_DATA:0,NOT_QUERIED:days};
  for(const c of coverage)if(c.family===family&&c.local_date>=from&&c.local_date<=through&&c.status!=='NOT_QUERIED'){result[c.status]++;result.NOT_QUERIED--;}
  return result;
 });
}
