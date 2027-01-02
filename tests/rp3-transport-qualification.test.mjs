import test from 'node:test';
import assert from 'node:assert/strict';
import {qualifyRp3Transport as qualify} from '../src/domain/rp3-transport-qualification.mjs';
function fixture(){
 const at=1700000000;
 const stroke={workout_interval_id:4,stroke_number:1,stroke_number_in_interval:1,power:200,avg_power:100,avg_calculated_power:200,stroke_rate:30,time:1,stroke_length:100,distance:5,distance_per_stroke:500,estimated_500m_time:120,energy_per_stroke:200,energy_sum:200,peak_force:100.5,peak_force_pos:50,rel_peak_force_pos:0.5,drive_time:0.5,recover_time:1.5,pulse:120,curve_data:'0,100,0'};
 const root={id:2,executed_at:at,upload_status:'finished',total_number_strokes:1,workout_intervals:[{id:4,workout_interval_number:0,executed_at:at,strokes:[stroke]},{id:5,workout_interval_number:1,executed_at:at+60,strokes:[]}]};
 const detail={id:2,user_id:1,status:'finished',executed_at:at,work_duration_s:60,work_distance_m:300,rest_duration_s:60,rest_distance_m:30,elapsed_s:120,intervals:[{id:4,number:0,kind:'work',duration_s:60,distance_m:300},{id:5,number:1,kind:'rest',duration_s:60,distance_m:30}]};
 const identity={id:1};
 const page={items:[{id:2,user_id:1}],nextCursor:null};
 let downloads=0;
 const transport={getIdentity:async()=>identity,listPage:async()=>page,getWorkout:async()=>detail,getStrokes:async()=>{downloads++;return Buffer.from(JSON.stringify(root))}};
 return {root,detail,identity,page,transport,downloads:()=>downloads};
}
const run=f=>qualify({expectedOwnerId:1,transport:f.transport});
test('paired synthetic candidate never authorizes or advances cursor',async()=>{const r=await run(fixture());assert.deepEqual(r,{status:'QUALIFIED_CANDIDATE',pages:1,qualified:1,strokes:1,curvePoints:3,canonical_workout_ready:false,provider_authorization_verified:false,cursor_advanced:false})});
test('valid multi-page inventory',async()=>{const f=fixture();f.transport.listPage=async c=>c===null?{...f.page,nextCursor:'next'}:{items:[],nextCursor:null};assert.equal((await run(f)).pages,2)});
test('identity mismatch blocks inventory',async()=>{const f=fixture();f.identity.id=7;f.transport.listPage=async()=>assert.fail('must not fetch');await assert.rejects(run(f),/RP3_OWNER/);assert.equal(f.downloads(),0)});
for(const [name,mutate,error] of [
 ['wrong list owner',f=>f.page.items[0].user_id=7,'RP3_LIST_IDENTITY'],
 ['duplicate list ID',f=>f.page.items.push(f.page.items[0]),'RP3_LIST_IDENTITY'],
 ['wrong detail owner',f=>f.detail.user_id=7,'RP3_DETAIL_IDENTITY'],
 ['unfinished detail',f=>f.detail.status='pending','RP3_DETAIL_IDENTITY'],
 ['wrong export ID',f=>f.root.id=3,'RP3_EXPORT_IDENTITY'],
 ['wrong export time',f=>f.root.executed_at++,'RP3_EXPORT_IDENTITY'],
 ['wrong elapsed',f=>f.detail.elapsed_s++,'RP3_DETAIL_TOTALS'],
 ['observed distance substituted for official total',f=>f.detail.work_distance_m=5,'RP3_PAIR_TOTALS'],
 ['bad interval identity',f=>f.detail.intervals[0].id=6,'RP3_INTERVAL_IDENTITY'],
 ['missing stroke',f=>f.root.total_number_strokes=2,'RP3_PAIR_TOTALS'],
 ['bad curve',f=>f.root.workout_intervals[0].strokes[0].curve_data='bad','RP3_CURVE_FORMAT'],
 ['bad accumulator',f=>f.root.workout_intervals[0].strokes[0].distance=6,'RP3_STROKE_CONSISTENCY'],
 ['cursor cycle',f=>{f.page.nextCursor='repeat';f.transport.listPage=async c=>c===null?f.page:{items:[{id:3,user_id:1}],nextCursor:'repeat'}},'RP3_CURSOR'],
 ['partial failure',f=>f.transport.getStrokes=async()=>{throw Error('private data')},'RP3_TRANSPORT_FAILURE']
])test(name,async()=>{const f=fixture();mutate(f);await assert.rejects(run(f),{message:error});if(error==='RP3_DETAIL_IDENTITY')assert.equal(f.downloads(),0)});
test('page limit fails before details',async()=>{const f=fixture();f.page.nextCursor='next';await assert.rejects(qualify({transport:f.transport,expectedOwnerId:1,maxPages:1}),/RP3_PAGE_LIMIT/);assert.equal(f.downloads(),0)});
test('no cursor inferred from missing field',async()=>{const f=fixture();delete f.page.nextCursor;await assert.rejects(run(f),/RP3_PAGE_SHAPE/)});
test('missing transport fails closed',async()=>assert.rejects(qualify({expectedOwnerId:1}),/RP3_TRANSPORT/));

test('cumulative stroke distance cannot exceed official work interval; residual distance is permitted',async()=>{
 for(const distance of [5,5-0.0000005,6,300]){
   const f=fixture();f.detail.work_distance_m=distance;f.detail.intervals[0].distance_m=distance;
   assert.equal((await run(f)).status,'QUALIFIED_CANDIDATE');
 }
 const f=fixture();f.detail.work_distance_m=4.999;f.detail.intervals[0].distance_m=4.999;
 await assert.rejects(run(f),/RP3_STROKE_DISTANCE_EXCEEDS_INTERVAL/);
});
