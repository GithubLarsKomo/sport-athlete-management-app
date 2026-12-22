// G2b.4 — exact source identity; monthly observations, not synthetic daily data.
import {sourceKey} from './wellness-series.js';
export const MIN_MONTH_COVERAGE=0.75;
const pad=n=>String(n).padStart(2,'0');
function calendarDays(year,month){
  return [31,(year%4===0&&(year%100!==0||year%400===0))?29:28,31,30,31,30,31,31,30,31,30,31][month-1];
}
export function monthlySources(data){
  const found=new Map();
  for(const r of data.rows){
    const key=sourceKey(r);
    if(!found.has(key))found.set(key,{key,metric_code:r.metric_code,unit:r.unit,family:r.family,variant:r.variant,source_field:r.source_field,valid_days:0});
    found.get(key).valid_days+=r.valid_days;
  }
  return [...found.values()].sort((a,b)=>a.metric_code.localeCompare(b.metric_code)||b.valid_days-a.valid_days||a.key.localeCompare(b.key));
}
export function monthlySeries(data,key){
  const map=new Map(data.rows.filter(r=>sourceKey(r)===key).map(r=>[r.month,r]));
  const result=[];
  const firstYear=Number(data.from.slice(0,4)),endYear=Number(data.through.slice(0,4)),endMonth=Number(data.through.slice(5,7)),endDay=Number(data.through.slice(8,10));
  for(let year=firstYear;year<=endYear;year++){
    for(let month=1;month<=(year===endYear?endMonth:12);month++){
      const id=String(year).padStart(4,'0')+'-'+pad(month),r=map.get(id);
      const days=calendarDays(year,month),elapsed=year===endYear&&month===endMonth?endDay:days;
      const valid=r?.valid_days??0,ambiguous=r?.ambiguous_days??0;
      const mean=valid>0&&Number.isFinite(r?.mean)?r.mean:null;
      const sd=mean!==null&&Number.isFinite(r?.sd)?r.sd:null;
      const eligible=elapsed===days&&valid>=Math.ceil(days*MIN_MONTH_COVERAGE)&&mean!==null;
      const state=mean===null?'missing':elapsed<days?'partial':eligible?'comparable':'sparse';
      result.push({month:id,year,monthNumber:month,days,elapsed,valid,ambiguous,missing:Math.max(0,elapsed-valid-ambiguous),mean,sd,eligible,state});
    }
  }
  return result;
}
export function seasonalComparison(points,month){
  const byYear=new Map(points.filter(p=>p.monthNumber===month).map(p=>[p.year,p]));
  return [...byYear.values()].map(p=>{
    const prior=byYear.get(p.year-1);
    return {...p,delta:p.eligible&&prior?.eligible?p.mean-prior.mean:null};
  });
}
