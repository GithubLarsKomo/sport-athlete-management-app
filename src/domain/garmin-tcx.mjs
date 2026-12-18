import {createHash} from 'node:crypto';
import {SaxesParser} from 'saxes';
import {GarminError,FIT_MAX_BYTES} from './garmin-fit-archive.mjs';

const fail=code=>{throw new GarminError(code);};
const requireShape=(ok,code='TCX_SHAPE')=>{if(!ok)fail(code);};
const NS='http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2';
const EXT='http://www.garmin.com/xmlschemas/ActivityExtension/v2';
const A='/TrainingCenterDatabase/Activities/Activity',L=A+'/Lap',P=L+'/Track/Trackpoint';
const fields=new Map([
  [A+'/Id',['activity','id']],
  [L+'/TotalTimeSeconds',['lap','duration']],
  [L+'/DistanceMeters',['lap','distance']],
  [L+'/Calories',['lap','calories']],
  [L+'/AverageHeartRateBpm/Value',['lap','avgHr']],
  [L+'/MaximumHeartRateBpm/Value',['lap','maxHr']],
  [L+'/Cadence',['lap','cadence']],
  [P+'/Time',['point','time']],
  [P+'/DistanceMeters',['point','distance']],
  [P+'/HeartRateBpm/Value',['point','hr']],
  [P+'/Cadence',['point','cadence']],
  [P+'/AltitudeMeters',['point','altitude']],
  [P+'/Position/LatitudeDegrees',['point','lat']],
  [P+'/Position/LongitudeDegrees',['point','lon']],
  [P+'/Extensions/TPX/Watts',['point','power']],
  [P+'/Extensions/TPX/Speed',['point','speed']]
]);
const own=(o,k)=>Object.hasOwn(o,k);
function timestamp(value){
  requireShape(typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(value));
  const day=value.slice(0,10),d=Date.parse(day+'T00:00:00Z'),t=Date.parse(value);
  requireShape(Number.isFinite(d)&&new Date(d).toISOString().slice(0,10)===day&&Number.isFinite(t));
  return new Date(t).toISOString();
}
function numeric(value,min=0,max=1e12){
  if(value===undefined)return null;
  requireShape(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value));
  const n=Number(value);
  requireShape(Number.isFinite(n)&&n>=min&&n<=max);
  return n;
}
const sumComplete=(rows,key)=>rows.every(r=>r[key]!==null)?rows.reduce((s,r)=>s+r[key],0):null;
const sportMap={Running:'running',Biking:'cycling',Other:'other'};

// Personal API TCX: validate XML in memory, no DTD, external resources or
// filesystem access. Only the single activity and its direct lap fields count.
// Keep legacy manual TCX and FIT identity behavior unchanged.
export function normalizeGarminTcx(bytes,filename='activity.tcx'){
  requireShape(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=FIT_MAX_BYTES,'TCX_SIZE');
  let xml;
  try{xml=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{fail('TCX_ENCODING');}
  const parser=new SaxesParser({xmlns:true});
  const stack=[],activity={},laps=[],points=[];
  let rootNS,lap=null,point=null,activityCount=0,activitiesCount=0,nodes=0;
  parser.on('error',()=>fail('TCX_XML'));
  parser.on('doctype',()=>fail('TCX_DTD'));
  parser.on('processinginstruction',()=>fail('TCX_XML'));
  parser.on('xmldecl',decl=>{
    requireShape(decl.version==='1.0'&&(!decl.encoding||/^utf-8$/i.test(decl.encoding)),'TCX_ENCODING');
  });
  parser.on('opentag',tag=>{
    requireShape(++nodes<=500000&&stack.length<32,'TCX_LIMIT');
    const parent=stack.at(-1);
    requireShape(!parent?.field);
    let path=null;
    if(!parent){
      requireShape(tag.local==='TrainingCenterDatabase'&&(tag.uri===NS||tag.uri===''));
      rootNS=tag.uri;path='/TrainingCenterDatabase';
    }else if(parent.path&&tag.uri===rootNS){
      path=parent.path+'/'+tag.local;
    }else if(tag.uri===EXT&&(
      (parent?.path===P+'/Extensions'&&tag.local==='TPX')||
      (parent?.path===P+'/Extensions/TPX'&&['Watts','Speed'].includes(tag.local))
    )){
      path=parent.path+'/'+tag.local;
    }
    const attr=name=>tag.attributes[name]?.value;
    if(path==='/TrainingCenterDatabase/Activities')requireShape(++activitiesCount===1);
    if(path===A){
      requireShape(++activityCount===1);
      const sport=attr('Sport');
      requireShape(typeof sport==='string'&&own(sportMap,sport));
      activity.sport=sport;
    }
    if(path===L){
      requireShape(laps.length<1000&&lap===null,'TCX_LIMIT');
      lap={start:timestamp(attr('StartTime'))};
    }
    if(path===P){
      requireShape(points.length<100000&&point===null,'TCX_LIMIT');
      point={};
    }
    // A foreign namespace cannot supply any core field. Only known extension
    // namespace can supply the two optional extension measurements.
    const extension=path===P+'/Extensions/TPX/Watts'||path===P+'/Extensions/TPX/Speed';
    const field=extension&&tag.uri!==EXT?null:fields.get(path);
    stack.push({path,field,text:''});
  });
  const capture=text=>{
    const f=stack.at(-1);
    if(f?.field){
      requireShape(f.text.length+text.length<=256,'TCX_LIMIT');
      f.text+=text;
    }
  };
  parser.on('text',capture);
  parser.on('cdata',capture);
  parser.on('closetag',()=>{
    const f=stack.pop();
    if(f.field){
      const [scope,key]=f.field,target=scope==='activity'?activity:scope==='lap'?lap:point;
      requireShape(target&&!own(target,key));
      const value=f.text.trim();
      // Empty optional measurements are missing, never zero. Preserve the own
      // property even when undefined so repeated empty/nonempty fields fail.
      const required=scope==='activity'||(scope==='lap'&&key==='duration')||(scope==='point'&&key==='time');
      requireShape(!required||value.length>0);
      target[key]=value.length?value:undefined;
    }
    if(f.path===P){
      points.push({
        time:timestamp(point.time),
        distance_m:numeric(point.distance),
        heart_rate_bpm:numeric(point.hr,0,255),
        cadence:numeric(point.cadence,0,255),
        power_w:numeric(point.power,0,65535),
        speed_mps:numeric(point.speed,0,1000),
        altitude_m:numeric(point.altitude,-20000,100000),
        latitude:numeric(point.lat,-90,90),
        longitude:numeric(point.lon,-180,180)
      });
      point=null;
    }
    if(f.path===L){
      const duration=numeric(lap.duration,0,31536000);
      requireShape(duration!==null);
      laps.push({
        index:laps.length,start_time:lap.start,time_s:duration,
        distance_m:numeric(lap.distance),calories:numeric(lap.calories),
        avg_hr_bpm:numeric(lap.avgHr,0,255),max_hr_bpm:numeric(lap.maxHr,0,255),
        cadence:numeric(lap.cadence,0,255)
      });
      lap=null;
    }
  });
  try{parser.write(xml).close();}
  catch(e){if(e instanceof GarminError)throw e;fail('TCX_XML');}
  requireShape(activityCount===1&&activitiesCount===1&&laps.length>0&&stack.length===0);
  const startedAt=timestamp(activity.id);
  const durationS=sumComplete(laps,'time_s');
  requireShape(durationS>0&&durationS<=31536000);
  const distanceM=sumComplete(laps,'distance_m');
  const endTime=Date.parse(startedAt)+durationS*1000;
  requireShape(Number.isFinite(endTime)&&endTime<=8640000000000000);
  const avgHr=laps.every(l=>l.avg_hr_bpm!==null)?
    laps.reduce((s,l)=>s+l.avg_hr_bpm*l.time_s,0)/durationS:null;
  const maxHr=laps.every(l=>l.max_hr_bpm!==null)?Math.max(...laps.map(l=>l.max_hr_bpm)):null;
  const step=Math.max(1,Math.ceil(points.length/5000));
  const samples=points.filter((_,i)=>i%step===0).map(({time,...p},i)=>({
    index:i*step,elapsed_ms:Date.parse(time)-Date.parse(startedAt),...p
  }));
  return {
    provider:'garmin',externalActivityId:activity.id,activityType:sportMap[activity.sport],
    startedAt,endedAt:new Date(endTime).toISOString(),durationS,distanceM,
    rawSha256:createHash('sha256').update(bytes).digest('hex'),
    summary:{duration_s:durationS,distance_m:distanceM,avg_hr_bpm:avgHr,max_hr_bpm:maxHr,
      calories:sumComplete(laps,'calories'),sport:activity.sport,source_format:'tcx'},
    intervals:laps,samples,
    rawPayload:{filename,format:'tcx',id:activity.id,lap_count:laps.length,record_count:points.length,
      normalization:'garmin_tcx_v1',sample_step:step}
  };
}
