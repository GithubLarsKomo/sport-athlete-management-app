// MCP.6: derived analytical views only; never mutate source activities.
import { sourceKey, sources, shift } from '../site/app/wellness-series.js';

export function groupActivitySessions(rows) {
  const valid = r => r.source === 'garmin' && Number.isFinite(r.duration_s) && r.duration_s > 0 && Number.isFinite(Date.parse(r.started_at));
  const parents = rows.map((r,i)=>({r,i})).filter(({r})=>valid(r)&&r.activity_type==='indoor_rowing');
  const excluded=new Set(),counts=new Map();
  for(let i=0;i<rows.length;i++){
    const s=rows[i];
    if(!valid(s)||s.activity_type!=='fitnessequipment')continue;
    const start=Date.parse(s.started_at),end=start+s.duration_s*1000;
    const matches=parents.filter(({r:p})=>{
      const a=Date.parse(p.started_at),b=a+p.duration_s*1000;
      const overlap=Math.max(0,Math.min(end,b)-Math.max(start,a));
      return p.duration_s>=1.25*s.duration_s&&overlap>=0.95*s.duration_s*1000;
    });
    if(matches.length!==1)continue;
    const j=matches[0].i;excluded.add(i);counts.set(j,(counts.get(j)??0)+1);
  }
  return rows.flatMap((r,i)=>excluded.has(i)?[]:[counts.has(i)?{...r,grouped_segments:counts.get(i)}:{...r}]);
}

export function weeklyWellness(rows,from,through){
  return sources(rows,from,through).map(({key,days,...identity})=>{
    const values=rows.filter(r=>sourceKey(r)===key&&r.local_date>=from&&r.local_date<=through);
    const weeks=[];
    for(let d=from;d<=through;d=shift(d,7)){
      const end=shift(d,6)<through?shift(d,6):through;
      const v=values.filter(r=>r.local_date>=d&&r.local_date<=end&&r.n===1&&Number.isFinite(r.representative)).map(r=>r.representative);
      weeks.push({from:d,through:end,n:v.length,mean:v.length?v.reduce((a,b)=>a+b,0)/v.length:null,min:v.length?Math.min(...v):null,max:v.length?Math.max(...v):null});
    }
    return {...identity,weeks};
  });
}
