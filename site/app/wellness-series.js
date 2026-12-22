// G2b pure descriptive analytics. Exact source streams; calendar-day windows.
const DAY=86400000;
export const sourceKey=r=>JSON.stringify([r.metric_code,r.unit,r.family,r.variant,r.source_field]);
export const shift=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*DAY).toISOString().slice(0,10);
export function sources(rows,from,through){
  const map=new Map();
  for(const r of rows){
    if(r.local_date<from||r.local_date>through)continue;
    const key=sourceKey(r);
    if(!map.has(key))map.set(key,{key,metric_code:r.metric_code,unit:r.unit,family:r.family,variant:r.variant,source_field:r.source_field,days:0});
    map.get(key).days++;
  }
  return [...map.values()].sort((a,b)=>a.metric_code.localeCompare(b.metric_code)||b.days-a.days||a.key.localeCompare(b.key));
}
function stats(values,min){
  if(values.length<min)return null;
  const mean=values.reduce((a,b)=>a+b,0)/values.length;
  return {mean,sd:Math.sqrt(values.reduce((a,b)=>a+(b-mean)**2,0)/values.length),n:values.length};
}
export function buildSeries(data,key){
  const rowMap=new Map(data.rows.filter(r=>sourceKey(r)===key).map(r=>[r.local_date,r]));
  const source=data.rows.find(r=>sourceKey(r)===key);
  const coverage=new Map(data.coverage.filter(c=>c.family===source?.family).map(c=>[c.local_date,c.status]));
  const scalar=d=>{const r=rowMap.get(d);return r?.n===1&&Number.isFinite(r.lo)&&r.lo===r.hi?r.lo:null;};
  const history=(d,first,last)=>{const a=[];for(let i=first;i<=last;i++){const v=scalar(shift(d,i));if(v!==null)a.push(v);}return a;};
  const result=[];
  for(let d=data.from;d<=data.through;d=shift(d,1)){
    const r=rowMap.get(d),value=scalar(d);
    result.push({date:d,value,n:r?.n??0,lo:r?.lo??null,hi:r?.hi??null,coverage:coverage.get(d)??'NOT_QUERIED',rolling:stats(history(d,-6,0),4),reference:stats(history(d,-28,-1),14)});
  }
  return result;
}
export function coverageSummary(data){
  const families=['daily_summary','hrv_summary','sleep_summary','stress','body_battery','vo2max','weight','sleep_detail','heart_rate','spo2'];
  const days=Math.round((Date.parse(data.through)-Date.parse(data.from))/DAY)+1;
  return families.map(family=>{
    const result={family,DATA:0,NO_CONTENT:0,NOT_FOUND:0,NO_DATED_DATA:0,NOT_QUERIED:days,
      stored_days:new Set((data.rows??[]).filter(r=>r.family===family&&r.local_date>=data.from&&r.local_date<=data.through).map(r=>r.local_date)).size};
    for(const c of data.coverage){if(c.family===family&&c.local_date>=data.from&&c.local_date<=data.through&&['DATA','NO_CONTENT','NOT_FOUND','NO_DATED_DATA'].includes(c.status)){result[c.status]++;result.NOT_QUERIED--;}}
    return result;
  });
}
