// Capability discovery only. No raw payload, value, dynamic provider field name,
// identifier or timestamp is returned. Candidate aliases are not a metric contract.
import {GarminError} from './garmin-fit-archive.mjs';

const fail=code=>{throw new GarminError(code);};
const day=86400000;
function validDate(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const n=Date.parse(value+'T00:00:00Z');
  return Number.isFinite(n)&&new Date(n).toISOString().slice(0,10)===value;
}
export function validateWellnessRange(from,to,today=new Date().toISOString().slice(0,10)){
  if(!validDate(from)||!validDate(to)||!validDate(today)||from>to||
     Date.parse(to)-Date.parse(from)>6*day||to>=today)fail('WELLNESS_RANGE');
  return (Date.parse(to)-Date.parse(from))/day+1;
}
export const wellnessEndpointSpecs=Object.freeze({
  daily_summary:{
    range:true,path:(a,b)=>'/usersummary-service/v2/dailysummaries?'+new URLSearchParams({startDate:a,endDate:b}),
    fields:['restingHeartRate','minHeartRate','maxHeartRate','totalSteps','totalKilocalories','activeKilocalories','bmrKilocalories','averageStressLevel','maxStressLevel','averageRespirationValue','lowestRespirationValue','highestRespirationValue','avgWakingRespirationValue','averageSpO2','lowestSpO2','bodyBatteryChargedValue','bodyBatteryDrainedValue','sleepingSeconds','moderateIntensityMinutes','vigorousIntensityMinutes']
  },
  hrv_summary:{
    range:true,path:(a,b)=>'/hrv-service/hrv/daily/'+a+'/'+b,
    fields:['lastNightAvg','lastNight5MinHigh','weeklyAvg','status','baseline','hrvSummary','hrvReadings']
  },
  sleep_summary:{
    range:true,path:(a,b)=>'/sleep-service/sleep/dailySleepSummariesByDate?'+new URLSearchParams({startDate:a,endDate:b}),
    fields:['sleepTimeSeconds','sleepDurationSeconds','deepSleepSeconds','lightSleepSeconds','remSleepSeconds','awakeSleepSeconds','averageRespirationValue','lowestRespirationValue','highestRespirationValue','avgSleepStress','sleepScores','overallSleepScore','averageSpO2Value','lowestSpO2Value','avgOvernightHrv','skinTempDeviation','skinTemperatureDeviation']
  },
  stress:{
    range:true,path:(a,b)=>'/usersummary-service/stats/stress/daily/'+a+'/'+b,
    fields:['averageStressLevel','avgStressLevel','maxStressLevel','stressLevel','stressDuration','restStressDuration','lowStressDuration','mediumStressDuration','highStressDuration','stressValuesArray','value']
  },
  body_battery:{
    range:true,path:(a,b)=>'/wellness-service/wellness/bodyBattery/reports/daily?'+new URLSearchParams({startDate:a,endDate:b}),
    fields:['charged','drained','bodyBatteryValuesArray','bodyBatteryChargedValue','bodyBatteryDrainedValue','bodyBatteryHighestValue','bodyBatteryLowestValue','bodyBatteryMostRecentValue']
  },
  vo2max:{
    range:true,path:(a,b)=>'/metrics-service/metrics/maxmet/daily/'+a+'/'+b,
    fields:['vo2MaxValue','vo2MaxPreciseValue','vo2Max','maxMet','sport','generic','cycling']
  },
  weight:{
    range:true,path:(a,b)=>'/weight-service/weight/range/'+a+'/'+b+'?includeAll=true',
    fields:['weight','weightInGrams','bmi','bodyFat','bodyFatPercentage','bodyWater','muscleMass','boneMass','fatMass','fatFreeMass','physiqueRating','sourceType','measurementType']
  },
  sleep_detail:{
    range:false,path:(a,b)=>'/sleep-service/sleep/dailySleep?'+new URLSearchParams({date:b}),
    fields:['sleepTimeSeconds','sleepDurationSeconds','deepSleepSeconds','lightSleepSeconds','remSleepSeconds','awakeSleepSeconds','averageRespirationValue','lowestRespirationValue','highestRespirationValue','avgSleepStress','sleepScores','overallSleepScore','averageSpO2Value','lowestSpO2Value','avgOvernightHrv','skinTempDeviation','skinTemperatureDeviation','sleepLevels','sleepMovement','sleepHeartRate','sleepRespiration','sleepSpO2','hrvData']
  },
  heart_rate:{
    range:false,path:(a,b)=>'/wellness-service/wellness/dailyHeartRate?'+new URLSearchParams({date:b}),
    fields:['restingHeartRate','minHeartRate','maxHeartRate','lastSevenDaysAvgRestingHeartRate','heartRateValues']
  },
  spo2:{
    range:false,path:(a,b)=>'/wellness-service/wellness/daily/spo2acclimation/'+b,
    fields:['averageSpO2','lowestSpO2','averageSpO2Value','lowestSpO2Value','spO2Values','spo2Values','averageAltitude','latestSpO2']
  }
});
const wrappers=new Set(['data','dailySummaries','dailySummary','hrvSummaries','hrvSummary',
  'dailySleepDTO','dailySleepSummary','sleepSummary','sleepSummaries','allWeightMetrics','dateWeightList',
  'weightMetrics','dailyStress','bodyBattery','vo2Max','generic','cycling','metrics','summaries','results']);
const dateKeys=['calendarDate','date','calendarDateLocal'];
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const own=(x,k)=>Object.prototype.hasOwnProperty.call(x,k);
const type=x=>x===null?'null':Array.isArray(x)?'array':typeof x;
const empty=()=>({present:0,non_null:0,types:{},days:new Set(),nonNullDays:new Set()});

export function summarizeWellness(family,payload,from,to){
  if(!own(wellnessEndpointSpecs,family))fail('WELLNESS_FAMILY');
  const spec=wellnessEndpointSpecs[family],days=validateWellnessRange(from,to);
  const fields=new Map(spec.fields.map(k=>[k,empty()]));
  const covered=new Set();
  let nodes=0,records=0,undated=0,invalidDates=0,unknown=0;
  function walk(value,inherited=null,depth=0){
    if(++nodes>10000||depth>12)fail('WELLNESS_SHAPE_LIMIT');
    if(Array.isArray(value)){
      for(const row of value)walk(row,inherited,depth+1);
      return;
    }
    if(!object(value))return;
    let date=inherited;
    const dates=dateKeys.filter(k=>own(value,k)).map(k=>value[k]);
    if(dates.length){
      if(dates.some(d=>!validDate(d))||new Set(dates).size!==1){
        invalidDates++;date=null;
      }else{
        date=dates[0];
        if(date<from||date>to)fail('WELLNESS_DATE_RANGE');
      }
    }
    let matched=false;
    for(const [key,field] of fields){
      if(!own(value,key))continue;
      matched=true;
      const v=value[key],t=type(v);
      field.present++;
      field.types[t]=(field.types[t]||0)+1;
      if(date)field.days.add(date);
      if(v!==null){
        field.non_null++;
        if(date)field.nonNullDays.add(date);
      }
    }
    if(matched){
      records++;
      if(date)covered.add(date);else undated++;
    }
    for(const key of Object.keys(value)){
      if(wrappers.has(key)&&(object(value[key])||Array.isArray(value[key])))walk(value[key],date,depth+1);
      else if(!fields.has(key)&&!dateKeys.includes(key))unknown++;
    }
  }
  walk(payload);
  return {
    family,root_type:type(payload),requested_days:days,
    recognized_records:records,dated_days:covered.size,undated_records:undated,
    invalid_date_nodes:invalidDates,unrecognized_fields_count:unknown,
    candidate_fields:fields.size,
    fields:Object.fromEntries([...fields].filter(([,v])=>v.present).map(([k,v])=>[k,{
      present:v.present,non_null:v.non_null,types:v.types,
      dated_days:v.days.size,non_null_days:v.nonNullDays.size
    }]))
  };
}

// The read callback is internal to the authenticated client, never user-supplied URLs.
export async function probeWellnessWindow({from,to,readJson}){
  validateWellnessRange(from,to);
  const families=[];
  for(const [family,spec] of Object.entries(wellnessEndpointSpecs)){
    const start=spec.range?from:to;
    let payload;
    try{
      payload=await readJson(spec.path(start,to));
    }catch(error){
      if(error instanceof GarminError&&['WELLNESS_HTTP_204','WELLNESS_HTTP_404'].includes(error.code)){
        families.push({family,requested_days:validateWellnessRange(start,to),status:error.code==='WELLNESS_HTTP_204'?'NO_CONTENT':'NOT_FOUND'});
        continue;
      }
      // Never pass through provider messages, URLs, response content, or arbitrary errors.
      const code=error instanceof GarminError&&/^WELLNESS_(?:HTTP_[1-5][0-9]{2}|HTTP_UNKNOWN|BODY|BODY_LIMIT|TRANSPORT|JSON)$/.test(error.code)?error.code:'WELLNESS_UNEXPECTED';
      return {status:'HOLD',reason:code,failed_family:family,families};
    }
    try{
      families.push({status:'RESPONSE',...summarizeWellness(family,payload,start,to)});
    }catch(error){
      const code=error instanceof GarminError&&['WELLNESS_DATE_RANGE','WELLNESS_SHAPE_LIMIT'].includes(error.code)?error.code:'WELLNESS_UNEXPECTED';
      return {status:'HOLD',reason:code,failed_family:family,families};
    }
  }
  return {status:'PASS',families};
}
