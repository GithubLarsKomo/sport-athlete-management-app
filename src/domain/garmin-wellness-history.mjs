// Explicit daily scalar allowlist. No inference from request dates, no raw
// response or time-series decoding. Provider variants remain distinguishable.
import {GarminError} from './garmin-fit-archive.mjs';
import {validateWellnessRange} from './garmin-wellness-probe.mjs';

const fail=code=>{throw new GarminError(code);};
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const obj=o=>o!==null&&typeof o==='object'&&!Array.isArray(o);
const DAY=86400000;
export const shiftWellnessDate=(date,n)=>new Date(Date.parse(date+'T00:00:00Z')+n*DAY).toISOString().slice(0,10);
export function wellnessDays(from,to){
  validateWellnessRange(from,to);
  return Array.from({length:(Date.parse(to)-Date.parse(from))/DAY+1},(_,i)=>shiftWellnessDate(from,i));
}
const validDate=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d+'T00:00:00Z'))&&new Date(Date.parse(d+'T00:00:00Z')).toISOString().slice(0,10)===d;
export const wellnessDateValid=validDate;
const spec=(metric,unit,min,max,scale=1)=>({metric,unit,min,max,scale});
const hr={
  restingHeartRate:spec('resting_hr','bpm',1,300),
  minHeartRate:spec('min_hr','bpm',1,300),
  maxHeartRate:spec('max_hr','bpm',1,300)
};
const oxygen={
  averageSpO2:spec('avg_spo2','%',1,100),
  lowestSpO2:spec('min_spo2','%',1,100),
  averageSpO2Value:spec('avg_spo2','%',1,100),
  lowestSpO2Value:spec('min_spo2','%',1,100)
};
const stress={
  averageStressLevel:spec('avg_stress','score',0,100),
  avgStressLevel:spec('avg_stress','score',0,100),
  maxStressLevel:spec('max_stress','score',0,100)
};
const battery={
  bodyBatteryChargedValue:spec('battery_charged','score',0,1000),
  bodyBatteryDrainedValue:spec('battery_drained','score',0,1000),
  bodyBatteryHighestValue:spec('battery_high','score',0,100),
  bodyBatteryLowestValue:spec('battery_low','score',0,100),
  bodyBatteryMostRecentValue:spec('battery_last','score',0,100)
};
const sleep={
  sleepTimeSeconds:spec('sleep_duration','s',0,172800),
  sleepDurationSeconds:spec('sleep_duration','s',0,172800),
  deepSleepSeconds:spec('deep_sleep','s',0,172800),
  lightSleepSeconds:spec('light_sleep','s',0,172800),
  remSleepSeconds:spec('rem_sleep','s',0,172800),
  awakeSleepSeconds:spec('awake','s',0,172800),
  avgOvernightHrv:spec('overnight_hrv','ms',1,1000),
  overallSleepScore:spec('sleep_score','score',0,100),
  ...oxygen
};
// Exact dotted paths in documented V2 blocks; never recursively treat a generic
// "value" or "avgValue" as a measurement in an arbitrary object.
const respiration={
  averageRespirationValue:spec('avg_respiration','breaths/min',1,100),
  lowestRespirationValue:spec('min_respiration','breaths/min',1,100),
  highestRespirationValue:spec('max_respiration','breaths/min',1,100)
};
const extraDaily={
  totalKilocalories:spec('total_energy','kcal',0,20000),
  activeKilocalories:spec('active_energy','kcal',0,20000),
  bmrKilocalories:spec('bmr_energy','kcal',0,10000),
  totalDistanceMeters:spec('daily_distance','m',0,500000),
  dailyStepGoal:spec('step_goal','count',0,200000),
  moderateIntensityMinutes:spec('moderate_minutes','min',0,1440),
  vigorousIntensityMinutes:spec('vigorous_minutes','min',0,1440),
  ...respiration,
  'movement.steps.value':spec('steps','count',0,200000),
  'movement.steps.goal':spec('step_goal','count',0,200000),
  'movement.steps.distanceInMeters':spec('step_distance','m',0,500000),
  'calories.burnedActive':spec('active_energy','kcal',0,20000),
  'calories.burnedResting':spec('resting_energy','kcal',0,10000),
  'calories.burnedTotal':spec('total_energy','kcal',0,20000),
  'hydration.consumedInMl':spec('hydration_consumed','ml',0,50000),
  'hydration.goalInMl':spec('hydration_goal','ml',0,50000),
  'pulseOx.avgValue':oxygen.averageSpO2,
  'pulseOx.minValue':oxygen.lowestSpO2,
  'pulseOx.latestValue':spec('latest_spo2','%',1,100),
  'heartRate.restingValue':hr.restingHeartRate,
  'heartRate.minValue':hr.minHeartRate,
  'heartRate.maxValue':hr.maxHeartRate,
  'stress.avgLevel':stress.avgStressLevel,
  'stress.maxLevel':stress.maxStressLevel,
  'bodyBattery.maxValue':battery.bodyBatteryHighestValue,
  'bodyBattery.minValue':battery.bodyBatteryLowestValue,
  'bodyBattery.latestValue':battery.bodyBatteryMostRecentValue,
  'bodyBattery.chargedValue':battery.bodyBatteryChargedValue,
  'bodyBattery.drainedValue':battery.bodyBatteryDrainedValue,
  'intensityMinutes.moderate':spec('moderate_minutes','min',0,1440),
  'intensityMinutes.vigorous':spec('vigorous_minutes','min',0,1440),
  'respiration.avgValue':respiration.averageRespirationValue,
  'respiration.minValue':respiration.lowestRespirationValue,
  'respiration.maxValue':respiration.highestRespirationValue,
  // This V2 block explicitly names milliseconds. The separate range stats
  // paths below are seconds per independently cross-checked client evidence.
  'stress.restDurationInMillis':spec('stress_rest_duration','s',0,86400000,.001),
  'stress.lowStressDurationInMillis':spec('stress_low_duration','s',0,86400000,.001),
  'stress.mediumStressDurationInMillis':spec('stress_medium_duration','s',0,86400000,.001),
  'stress.highStressDurationInMillis':spec('stress_high_duration','s',0,86400000,.001)
};
const extraSleep={...respiration,napTimeSeconds:spec('nap_duration','s',0,86400),
  avgSleepHRV:spec('overnight_hrv','ms',1,1000),avgSleepStress:spec('sleep_stress','score',0,100),
  'sleepScores.overall.value':spec('sleep_score','score',0,100)};
const fields=Object.freeze({
  daily_summary:{...hr,...oxygen,...stress,...battery,totalSteps:spec('steps','count',0,200000),sleepingSeconds:spec('sleep_duration','s',0,172800),...extraDaily},
  hrv_summary:{lastNightAvg:spec('overnight_hrv','ms',1,1000),lastNight5MinHigh:spec('hrv_5min_high','ms',1,1000),weeklyAvg:spec('weekly_hrv','ms',1,1000)},
  sleep_summary:{...sleep,...extraSleep},
  stress:{...stress,'values.overallStressLevel':stress.avgStressLevel,
    'values.restStressDuration':spec('stress_rest_duration','s',0,86400),
    'values.lowStressDuration':spec('stress_low_duration','s',0,86400),
    'values.mediumStressDuration':spec('stress_medium_duration','s',0,86400),
    'values.highStressDuration':spec('stress_high_duration','s',0,86400)},
  body_battery:{...battery,charged:spec('battery_charged','score',0,1000),drained:spec('battery_drained','score',0,1000)},
  vo2max:{vo2MaxValue:spec('vo2max','ml/kg/min',1,150),vo2MaxPreciseValue:spec('vo2max_precise','ml/kg/min',1,150),vo2Max:spec('vo2max','ml/kg/min',1,150),vO2MaxValue:spec('vo2max','ml/kg/min',1,150),vO2MaxPreciseValue:spec('vo2max_precise','ml/kg/min',1,150)},
  weight:{weightInGrams:spec('weight','kg',1000,500000,0.001),bmi:spec('bmi','kg/m2',1,150),bodyFatPercentage:spec('body_fat','%',0,100)},
  sleep_detail:{...sleep,...extraSleep},
  heart_rate:hr,
  spo2:oxygen
});
// Range endpoint wire unit is disputed in public references. Activate these
// aliases only after an operator confirms the unit privately in Garmin Connect.
const confirmedWeightFields=Object.freeze({
  weight:spec('weight','kg',1000,500000,.001),
  bodyFat:spec('body_fat','%',0,100),
  bodyWater:spec('body_water','%',0,100),
  muscleMass:spec('muscle_mass','kg',0,500000,.001),
  boneMass:spec('bone_mass','kg',0,50000,.001)
});
export const WELLNESS_FAMILIES=Object.freeze(Object.keys(fields));
export const WELLNESS_ENRICHMENT_FAMILIES=Object.freeze(['daily_summary','stress','weight','sleep_summary','sleep_detail','vo2max']);
export const confirmedWeightField=field=>own(confirmedWeightFields,field);
export function validWellnessScalarGroup(row,{weightGramsConfirmed=false}={}){
  if(!row||!own(fields,row.family)||!['default','generic','cycling'].includes(row.variant))return false;
  const r=own(fields[row.family],row.field)?fields[row.family][row.field]:
    row.family==='weight'&&weightGramsConfirmed===true&&confirmedWeightField(row.field)?confirmedWeightFields[row.field]:null;
  if(!r)return false;
  return row.metric===r.metric&&row.unit===r.unit&&Array.isArray(row.values)&&row.values.length>=1&&row.values.length<=16&&
    row.values.every((v,i)=>Number.isFinite(v)&&v>=r.min*r.scale&&v<=r.max*r.scale&&(i===0||v>row.values[i-1]));
}
const wrappers=new Set(['data','dailySummaries','dailySummary','hrvSummaries','hrvSummary','dailySleepDTO','dailySleepSummary','sleepSummary','sleepSummaries','allWeightMetrics','dateWeightList','weightMetrics','dailyStress','bodyBattery','vo2Max','generic','cycling','metrics','summaries','results']);
const dateKeys=['calendarDate','date','calendarDateLocal'];

export function normalizeWellnessDaily(family,payload,from,to,{weightGramsConfirmed=false}={}){
  if(!own(fields,family))fail('WELLNESS_FAMILY');
  const days=wellnessDays(from,to), groups=new Map();
  let visited=0,invalid=0,undated=0;
  const rules=family==='weight'&&weightGramsConfirmed===true?{...fields[family],...confirmedWeightFields}:fields[family];
  const pendingWeight=new Set();
  function dateAt(value,inherited){
    // DateWeightDTO also carries a numeric measurement timestamp in "date".
    // It is not a calendar-date alias for this family. Never derive a local
    // date from that timestamp; require the explicit calendar date instead.
    const declared=dateKeys.filter(k=>own(value,k)&&!(family==='weight'&&k==='date'&&typeof value[k]==='number'&&Number.isSafeInteger(value[k])&&value[k]>=0)).map(k=>value[k]);
    if(!declared.length)return family==='weight'&&own(value,'date')&&typeof value.date==='number'?null:inherited;
    const dates=declared.filter(d=>d!==null);
    if(dates.some(d=>!validDate(d))||new Set(dates).size>1)fail('WELLNESS_DATE_INVALID');
    const date=dates.length?dates[0]:null;
    if(date&&(date<from||date>to))fail('WELLNESS_DATE_RANGE');
    return date;
  }
  function walk(value,inherited=null,variant='default',depth=0){
    if(++visited>10000||depth>12)fail('WELLNESS_SHAPE_LIMIT');
    if(Array.isArray(value)){for(const row of value)walk(row,inherited,variant,depth+1);return;}
    if(!obj(value))return;
    const date=dateAt(value,inherited);
    if(family==='weight'&&date&&!weightGramsConfirmed){
      for(const field of Object.keys(confirmedWeightFields)){
        if(own(value,field)&&typeof value[field]==='number'&&Number.isFinite(value[field]))pendingWeight.add(field);
      }
    }
    for(const [field,rule] of Object.entries(rules)){
      let node=value,fieldDate=date;
      const parts=field.split('.'),leaf=parts.pop();
      for(const key of parts){
        if(!obj(node)||!own(node,key)||!obj(node[key])){node=null;break;}
        node=node[key];
        const childDate=dateAt(node,fieldDate);
        if(fieldDate&&childDate&&fieldDate!==childDate)fail('WELLNESS_DATE_INVALID');
        fieldDate=childDate;
      }
      if(!obj(node)||!own(node,leaf)||node[leaf]==null)continue;
      const v=node[leaf];
      if(obj(v)||Array.isArray(v))continue;
      if(typeof v!=='number'||!Number.isFinite(v)||v<rule.min||v>rule.max){invalid++;continue;}
      if(!fieldDate){undated++;continue;}
      const key=[fieldDate,variant,field].join('|');
      if(!groups.has(key))groups.set(key,{date:fieldDate,family,variant,field,metric:rule.metric,unit:rule.unit,values:new Set()});
      const g=groups.get(key);
      g.values.add(v*rule.scale);
      if(g.values.size>16)fail('WELLNESS_SCALAR_LIMIT');
    }
    for(const k of Object.keys(value)){
      if(wrappers.has(k)&&(obj(value[k])||Array.isArray(value[k])))walk(value[k],date,k==='generic'||k==='cycling'?k:variant,depth+1);
    }
  }
  if(payload===null||(!obj(payload)&&!Array.isArray(payload)))fail('WELLNESS_PAYLOAD_SHAPE');
  walk(payload);
  const observations=[...groups.values()].map(g=>({...g,values:[...g.values].sort((a,b)=>a-b)}));
  const observed=new Set(observations.map(g=>g.date));
  return {observations,coverage:days.map(date=>({date,family,status:observed.has(date)?'DATA':'NO_DATED_DATA'})),invalid,undated,pending_weight_fields:[...pendingWeight].sort()};
}

export function planWellnessWindow({first,through,mode,start,target,today}){
  if(!validDate(today))fail('WELLNESS_CLOCK');
  const latest=shiftWellnessDate(today,-2);
  if(!['history','daily'].includes(mode))fail('WELLNESS_MODE');
  if(!validDate(first)||first>latest||(through!==null&&(!validDate(through)||through<first||through>latest)))fail('WELLNESS_CHECKPOINT');
  if(mode==='history'){
    if(start!==first||!validDate(target)||target<first||target>latest)fail('WELLNESS_HISTORY_RANGE');
    if(through!==null&&through>=target)return null;
    const from=through===null?first:shiftWellnessDate(through,1);
    const to=shiftWellnessDate(from,6);
    return {from,to:to<target?to:target};
  }
  if(through===null)fail('WELLNESS_BOOTSTRAP_REQUIRED');
  const overlap=shiftWellnessDate(through,-1),from=overlap<first?first:overlap;
  const to=shiftWellnessDate(from,6);
  return {from,to:to<latest?to:latest};
}
