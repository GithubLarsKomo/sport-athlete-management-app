// G3.2g: offline / injected transport qualification, NOT an RP3 API client.
// Contract uses normalized provider detail, not guessed RP3 field names.
// No network implementation, credentials, database writes or durable cursor.
const fail=code=>{throw Error(code)};
const id=x=>Number.isSafeInteger(x)&&x>0;
const nn=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0;
const near=(x,y,t=1e-6)=>Math.abs(x-y)<=Math.max(t,Math.abs(y)*1e-9);
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const fields=['power','avg_power','avg_calculated_power','stroke_rate','time','stroke_length','distance','distance_per_stroke','estimated_500m_time','energy_per_stroke','energy_sum','peak_force','peak_force_pos','rel_peak_force_pos','drive_time','recover_time'];
function qualifyPair(detail,bytes,owner,workout){
  if(!object(detail)||detail.id!==workout||detail.user_id!==owner)fail('RP3_DETAIL_IDENTITY');
  if(detail.status!=='finished'||!id(detail.executed_at)||detail.executed_at>253402300799||!nn(detail.work_duration_s)||!nn(detail.work_distance_m)||detail.work_duration_s<=0||detail.work_distance_m<=0||!nn(detail.rest_duration_s)||!nn(detail.rest_distance_m)||!nn(detail.elapsed_s)||!near(detail.elapsed_s,detail.work_duration_s+detail.rest_duration_s))fail('RP3_DETAIL_TOTALS');
  if(!Array.isArray(detail.intervals)||!detail.intervals.length||detail.intervals.length>1000)fail('RP3_DETAIL_INTERVALS');
  if(!Buffer.isBuffer(bytes)||bytes.length===0||bytes.length>12*1024*1024)fail('RP3_EXPORT_SIZE');
  let root;
  try{root=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))}catch{fail('RP3_EXPORT_JSON')}
  if(!object(root)||root.id!==workout||root.executed_at!==detail.executed_at||root.upload_status!=='finished'||!id(root.total_number_strokes)||root.total_number_strokes>20000||!Array.isArray(root.workout_intervals)||root.workout_intervals.length!==detail.intervals.length)fail('RP3_EXPORT_IDENTITY');
  let offset=0,work=0,rest=0,wd=0,rd=0,count=0,points=0,previousTime=-1;
  const ids=new Set();
  for(let i=0;i<detail.intervals.length;i++){
    const p=detail.intervals[i],r=root.workout_intervals[i];
    if(!object(p)||!object(r)||p.number!==i||r.workout_interval_number!==i||!id(r.id)||p.id!==r.id||ids.has(r.id)||!['work','rest','terminal'].includes(p.kind)||!nn(p.duration_s)||!nn(p.distance_m)||!id(r.executed_at)||!near(r.executed_at-detail.executed_at,offset)||!Array.isArray(r.strokes))fail('RP3_INTERVAL_IDENTITY');
    ids.add(r.id);
    if(p.kind==='terminal'){
      if(i!==detail.intervals.length-1||p.duration_s!==0||p.distance_m!==0||r.strokes.length)fail('RP3_TERMINAL');
    }else{
      if(p.duration_s<=0)fail('RP3_INTERVAL_DURATION');
      if(p.kind==='work'){
        if(!r.strokes.length)fail('RP3_WORK_COVERAGE');
        work+=p.duration_s;wd+=p.distance_m;
      }else{
        // Only previously qualified stroke-free rest profile; reject new variants.
        if(r.strokes.length)fail('RP3_REST_COVERAGE');
        rest+=p.duration_s;rd+=p.distance_m;
      }
    }
    let distance=0,energy=0,sum=0;
    for(let j=0;j<r.strokes.length;j++){
      const s=r.strokes[j];
      if(!object(s)||s.workout_interval_id!==r.id||s.stroke_number!==count+1||s.stroke_number_in_interval!==j+1||fields.some(k=>!nn(s[k]))||s.stroke_length<=0||s.rel_peak_force_pos>1||s.time<=previousTime||s.time<offset||s.time>=offset+p.duration_s||s.pulse!=null&&!nn(s.pulse))fail('RP3_STROKE');
      sum+=s.power;
      if(!near(s.distance-distance,s.distance_per_stroke/100)||!near(s.energy_sum-energy,s.energy_per_stroke)||!near(s.peak_force_pos/s.stroke_length,s.rel_peak_force_pos)||!near(sum/(j+1),s.avg_calculated_power))fail('RP3_STROKE_CONSISTENCY');
      if(typeof s.curve_data!=='string'||s.curve_data.length>32768||!/^\d+(,\d+)*$/.test(s.curve_data))fail('RP3_CURVE_FORMAT');
      const a=s.curve_data.split(',').map(Number);
      points+=a.length;
      if(a.length<2||a.length>4096||a.some(v=>!Number.isSafeInteger(v))||points>2000000||Math.abs(Math.max(...a)-s.peak_force)>=1.000001)fail('RP3_CURVE_CONSISTENCY');
      if(s.distance>p.distance_m&&!near(s.distance,p.distance_m))fail('RP3_STROKE_DISTANCE_EXCEEDS_INTERVAL');
      distance=s.distance;energy=s.energy_sum;previousTime=s.time;count++;
      if(count>root.total_number_strokes)fail('RP3_STROKE_COUNT');
    }
    offset+=p.duration_s;
  }
  // Structured, unrounded SI totals are required; screenshot rounding is not accepted.
  if(count!==root.total_number_strokes||!near(work,detail.work_duration_s)||!near(rest,detail.rest_duration_s)||!near(wd,detail.work_distance_m)||!near(rd,detail.rest_distance_m)||!near(offset,detail.elapsed_s))fail('RP3_PAIR_TOTALS');
  return {count,points};
}
export async function qualifyRp3Transport({transport,expectedOwnerId,maxPages=20,maxWorkouts=100}={}){
  if(!id(expectedOwnerId)||!Number.isInteger(maxPages)||maxPages<1||maxPages>100||!Number.isInteger(maxWorkouts)||maxWorkouts<1||maxWorkouts>1000)fail('RP3_CONFIG');
  for(const name of ['getIdentity','listPage','getWorkout','getStrokes'])if(typeof transport?.[name]!=='function')fail('RP3_TRANSPORT');
  const call=async(name,...args)=>{try{return await transport[name](...args)}catch{fail('RP3_TRANSPORT_FAILURE')}};
  const identity=await call('getIdentity');
  if(!object(identity)||identity.id!==expectedOwnerId)fail('RP3_OWNER');
  let cursor=null,pages=0,qualified=0,strokes=0,curvePoints=0;
  const seen=new Set(),cursors=new Set(),inventory=[];
  do{
    if(++pages>maxPages)fail('RP3_PAGE_LIMIT');
    const page=await call('listPage',cursor);
    if(!object(page)||!Array.isArray(page.items)||!Object.hasOwn(page,'nextCursor')||page.items.length>maxWorkouts)fail('RP3_PAGE_SHAPE');
    for(const row of page.items){
      if(!object(row)||!id(row.id)||row.user_id!==expectedOwnerId||seen.has(row.id))fail('RP3_LIST_IDENTITY');
      if(seen.size>=maxWorkouts)fail('RP3_WORKOUT_LIMIT');
      seen.add(row.id);inventory.push(row.id);
    }
    cursor=page.nextCursor;
    if(cursor!==null){
      if(typeof cursor!=='string'||!cursor.length||cursor.length>1024||cursors.has(cursor)||!page.items.length)fail('RP3_CURSOR');
      cursors.add(cursor);
    }
  }while(cursor!==null);
  for(const workout of inventory){
    const detail=await call('getWorkout',workout);
    // Verify identity and completion BEFORE requesting the large stroke export.
    if(!object(detail)||detail.id!==workout||detail.user_id!==expectedOwnerId||detail.status!=='finished')fail('RP3_DETAIL_IDENTITY');
    const result=qualifyPair(detail,await call('getStrokes',workout),expectedOwnerId,workout);
    qualified++;strokes+=result.count;curvePoints+=result.points;
  }
  // A successful injected transport test is not proof of actual RP3 authorization.
  return {status:'QUALIFIED_CANDIDATE',pages,qualified,strokes,curvePoints,canonical_workout_ready:false,provider_authorization_verified:false,cursor_advanced:false};
}
