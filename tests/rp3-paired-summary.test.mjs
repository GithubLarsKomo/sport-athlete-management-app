import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeRp3PairedSummary as normalize,qualifyRp3PairedBundle as qualify,strictRp3Timestamp} from '../src/domain/rp3-paired-summary.mjs';
function fixture(){
 const at=1700000000;
 const stroke={workout_interval_id:4,stroke_number:1,stroke_number_in_interval:1,power:200,avg_power:100,avg_calculated_power:200,stroke_rate:30,time:1,stroke_length:100,distance:5,distance_per_stroke:500,estimated_500m_time:120,energy_per_stroke:200,energy_sum:200,peak_force:100.5,peak_force_pos:50,rel_peak_force_pos:0.5,drive_time:0.5,recover_time:1.5,pulse:120,curve_data:'0,100,0'};
 const row=(elapsed_time_millis,traveled_distance_millimeters,stroke_count)=>({elapsed_time_millis,traveled_distance_millimeters,stroke_count});
 return {schema:'rp3-private-paired-evidence-v1',canonical_import_allowed:false,account_binding:'observed_me_list_detail_match',detail:{id:2,user_id:1,executed_at_iso8601:new Date(at*1000).toISOString(),training_plan:{intervals:[{repetitions:1,parts:[{__typename:'DurationPart'},{__typename:'RestPart'}]}]},workout_part_results:[row(60000,300250,1),row(60000,30500,0),row(0,0,0)]},strokes:{id:2,executed_at:at,upload_status:'finished',total_number_strokes:1,workout_intervals:[{id:4,workout_interval_number:0,executed_at:at,strokes:[stroke]},{id:5,workout_interval_number:1,executed_at:at+60,strokes:[]},{id:6,workout_interval_number:2,executed_at:at+120,strokes:[]}]}};
}
test('maps millimetres and milliseconds without rounding, separating work/rest/terminal',()=>{
 const d=normalize(fixture(),1);
 assert.equal(d.work_duration_s,60);assert.equal(d.rest_duration_s,60);
 assert.equal(d.work_distance_m,300.25);assert.equal(d.rest_distance_m,30.5);
 assert.equal(d.elapsed_s,120);assert.deepEqual(d.intervals.map(x=>x.kind),['work','rest','terminal']);
});
test('paired mapping feeds existing stroke gate but never permits import',async()=>{
 const q=await qualify(fixture(),1);
 assert.equal(q.status,'QUALIFIED_CANDIDATE');assert.equal(q.strokes,1);assert.equal(q.canonical_workout_ready,false);assert.equal(q.cursor_advanced,false);assert.equal(q.provider_authorization_verified,false);
});
for(const [name,mutate,error] of [
 ['owner mismatch',b=>b.detail.user_id=9,'RP3_PAIRED_IDENTITY'],
 ['wrong workout identity',b=>b.strokes.id=9,'RP3_PAIRED_IDENTITY'],
 ['unfinished upload',b=>b.strokes.upload_status='pending','RP3_PAIRED_IDENTITY'],
 ['unqualified timestamp',b=>b.detail.executed_at_iso8601='2023-11-14T22:13:20','RP3_PAIRED_TIMESTAMP'],
 ['wrong time',b=>b.strokes.executed_at++,'RP3_PAIRED_TIMESTAMP'],
 ['missing distance',b=>delete b.detail.workout_part_results[0].traveled_distance_millimeters,'RP3_RESULT_FIELDS'],
 ['string distance',b=>b.detail.workout_part_results[0].traveled_distance_millimeters='300250','RP3_RESULT_FIELDS'],
 ['unknown plan kind',b=>b.detail.training_plan.intervals[0].parts[0].__typename='DistancePart','RP3_PLAN_KIND'],
 ['conflicting plan kinds',b=>b.detail.training_plan.intervals[0].parts[0].type='rest','RP3_PLAN_KIND'],
 ['plan repetition mismatch',b=>b.detail.training_plan.intervals[0].repetitions=2,'RP3_PLAN_ALIGNMENT'],
 ['nonzero trailing row',b=>b.detail.workout_part_results[2].traveled_distance_millimeters=1,'RP3_PLAN_ALIGNMENT'],
 ['part stroke mismatch',b=>b.detail.workout_part_results[0].stroke_count=2,'RP3_RESULT_ALIGNMENT'],
 ['wrong interval ID',b=>b.detail.workout_part_results[0].workout_interval_id=99,'RP3_RESULT_ALIGNMENT'],
 ['timeline gap',b=>b.strokes.workout_intervals[1].executed_at++,'RP3_RESULT_TIMELINE'],
 ['missing work duration',b=>b.detail.workout_part_results[0].elapsed_time_millis=0,'RP3_WORK_REST_PROFILE'],
 ['stroke total mismatch',b=>b.strokes.total_number_strokes=2,'RP3_RESULT_TOTALS']
])test(name,()=>{const b=fixture();mutate(b);assert.throws(()=>normalize(b,1),{message:error})});
test('invalid curve still rejected by existing full stroke gate',async()=>{const b=fixture();b.strokes.workout_intervals[0].strokes[0].curve_data='0,10,0';await assert.rejects(qualify(b,1),/RP3_CURVE_CONSISTENCY/)});

test('zero terminal result cannot hide a missing planned work part',async()=>{
 const b=fixture();b.detail.training_plan.intervals[0].parts.push({__typename:'DurationPart'});
 assert.throws(()=>normalize(b,1),/RP3_WORK_REST_PROFILE/);
 await assert.rejects(qualify(b,1),/RP3_WORK_REST_PROFILE/);
 const rest=fixture();rest.detail.training_plan.intervals[0].parts.push({__typename:'RestPart'});
 assert.equal(normalize(rest,1).intervals.at(-1).kind,'terminal');
});

test('strict calendar validation preserves leap days and explicit offsets but rejects normalization',async()=>{
 for(const bad of ['2027-02-29T10:00:00Z','2027-02-30T10:00:00.000Z','2027-04-31T10:00:00+01:00','1900-02-29T10:00:00Z','2027-03-01T24:00:00Z','2027-03-01T10:60:00Z','2027-03-01T10:00:60Z','2027-03-01T10:00:00+01:60','2027-03-01T10:00:00.0001Z'])assert.equal(strictRp3Timestamp(bad),null,bad);
 assert.equal(strictRp3Timestamp('2000-02-29T11:00:00+01:00'),'2000-02-29T10:00:00.000Z');
 assert.equal(strictRp3Timestamp('2028-02-29T10:00:00Z'),'2028-02-29T10:00:00.000Z');
 const b=fixture(),at=Date.parse('2027-03-02T10:00:00Z')/1000;
 b.detail.executed_at_iso8601='2027-02-30T10:00:00.000Z';b.strokes.executed_at=at;
 b.strokes.workout_intervals.forEach((v,i)=>{v.executed_at=at+i*60;});
 assert.throws(()=>normalize(b,1),/RP3_PAIRED_TIMESTAMP/);
 await assert.rejects(qualify(b,1),/RP3_PAIRED_TIMESTAMP/);
 b.detail.executed_at_iso8601='2027-03-02T11:00:00+01:00';
 assert.equal((await qualify(b,1)).status,'QUALIFIED_CANDIDATE');
});
