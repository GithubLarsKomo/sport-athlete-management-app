// G2b.3: descriptive, date-aligned personal recovery evidence.
// Source identity is exact; never merge aliases, fill gaps or calculate a score.
import {sources,sourceKey,buildSeries,shift} from './wellness-series.js';

const metric=(id,label,unit,paths)=>({id,label,unit,paths});
export const recoveryMetrics=Object.freeze([
  metric('overnight_hrv','Nächtliche HRV','ms',[
    ['hrv_summary','lastNightAvg'],['sleep_detail','avgOvernightHrv'],['sleep_detail','avgSleepHRV'],
    ['sleep_summary','avgOvernightHrv'],['sleep_summary','avgSleepHRV']]),
  metric('resting_hr','Ruheherzfrequenz','bpm',[
    ['heart_rate','restingHeartRate'],['daily_summary','heartRate.restingValue'],['daily_summary','restingHeartRate']]),
  metric('sleep_duration','Schlafdauer','s',[
    ['sleep_summary','sleepTimeSeconds'],['sleep_summary','sleepDurationSeconds'],['sleep_detail','sleepTimeSeconds'],
    ['sleep_detail','sleepDurationSeconds'],['daily_summary','sleepingSeconds']]),
  metric('sleep_score','Garmin Schlafscore','score',[
    ['sleep_summary','sleepScores.overall.value'],['sleep_summary','overallSleepScore'],['sleep_detail','sleepScores.overall.value'],['sleep_detail','overallSleepScore']]),
  metric('avg_stress','Ø Tagesstress','score',[
    ['daily_summary','stress.avgLevel'],['stress','values.overallStressLevel'],['daily_summary','averageStressLevel'],
    ['stress','averageStressLevel'],['stress','avgStressLevel'],['daily_summary','avgStressLevel']]),
  metric('battery_high','Body Battery · Tagesmaximum','score',[
    ['daily_summary','bodyBattery.maxValue'],['daily_summary','bodyBatteryHighestValue'],['body_battery','bodyBatteryHighestValue']]),
  metric('avg_respiration','Ø Tagesatemfrequenz','breaths/min',[
    ['daily_summary','respiration.avgValue'],['daily_summary','averageRespirationValue']])
]);

function mean(points){
  const values=points.map(p=>p.value).filter(Number.isFinite);
  return {n:values.length,mean:values.length>=4?values.reduce((a,b)=>a+b,0)/values.length:null};
}
function sourceRank(spec,s){
  if(s.metric_code!==spec.id||s.unit!==spec.unit||s.variant!=='default')return -1;
  return spec.paths.findIndex(([family,field])=>s.family===family&&s.source_field===field);
}
export function compareRecovery(data,choices={}){
  const through=data.through,from=shift(through,-13),referenceFrom=shift(through,-28);
  // Context in the existing analytics response includes at least the 28 days
  // before the selected date, even in the seven-day view.
  const available=sources(data.rows,referenceFrom,through);
  const cards=recoveryMetrics.map(spec=>{
    const candidates=available.filter(s=>sourceRank(spec,s)>=0).sort((a,b)=>sourceRank(spec,a)-sourceRank(spec,b));
    const series=candidates.map(source=>{
      const points=buildSeries({...data,from},source.key);
      const end=points.at(-1),recent=mean(points.slice(-7)),prior=mean(points.slice(0,7));
      return {source,points,end,recent,prior};
    });
    // Prefer a stable exact source with sufficient prior data. Never choose
    // today's most favorable reading or substitute another source on a gap.
    const chosen=series.find(s=>s.source.key===choices[spec.id])||
      series.find(s=>s.end.reference)||series[0]||null;
    const end=chosen?.end;
    const ref=end?.reference??null;
    const current=end?.value??null;
    const lower=ref?ref.mean-ref.sd:null,upper=ref?ref.mean+ref.sd:null;
    const state=current===null?(end?.n>1?'ambiguous':'missing'):
      !ref?'no_reference':current<lower?'below':current>upper?'above':'within';
    const recent=chosen?.recent??{n:0,mean:null},prior=chosen?.prior??{n:0,mean:null};
    const delta=recent.mean===null||prior.mean===null?null:recent.mean-prior.mean;
    return {id:spec.id,label:spec.label,unit:spec.unit,source:chosen?.source??null,
      alternatives:candidates,points:chosen?.points??[],current,currentCount:end?.n??0,
      currentMin:end?.lo??null,currentMax:end?.hi??null,reference:ref,lower,upper,state,
      recent,prior,delta};
  });
  const counts={dated:0,referenced:0,comparable:0,above:0,below:0,within:0,missing:0,ambiguous:0,no_reference:0};
  for(const c of cards){
    if(c.current!==null)counts.dated++;
    if(c.reference)counts.referenced++;
    if(c.delta!==null)counts.comparable++;
    counts[c.state]++;
  }
  return {through,referenceFrom,referenceThrough:shift(through,-1),recentFrom:shift(through,-6),priorFrom:from,priorThrough:shift(through,-7),cards,counts};
}
