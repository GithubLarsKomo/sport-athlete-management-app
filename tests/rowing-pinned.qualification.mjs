import test from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {normalizeRp3PairedOffline,rowingDebrief,normalizeConcept2Strokes} from '../src/domain/rowing-intelligence.mjs';
import {buildRowingReviewEvidence} from '../mcp/rowing-review-evidence.mjs';
const root=process.env.ROWING_PINNED_ROOT;
if(!root)throw Error('ROWING_PINNED_ROOT required; run pinned qualification step');
const adapter=await import(pathToFileURL(root+'/src/domain/rp3-paired-summary.mjs'));
const {summarizeTrainingVolume}=await import(pathToFileURL(root+'/mcp/training-volume.mjs'));
const at=1700000000;
const row=(elapsed_time_millis,traveled_distance_millimeters,stroke_count)=>({elapsed_time_millis,traveled_distance_millimeters,stroke_count});
function bundle(){
 const strokes=[1,2].map(j=>({workout_interval_id:4,stroke_number:j,stroke_number_in_interval:j,power:200,avg_power:100,avg_calculated_power:200,stroke_rate:30,time:j*2-1,stroke_length:100,distance:j*5,distance_per_stroke:500,estimated_500m_time:120,energy_per_stroke:200,energy_sum:j*200,peak_force:100.5,peak_force_pos:50,rel_peak_force_pos:.5,drive_time:.5,recover_time:1.5,pulse:120,curve_data:'0,100,0'}));
 return {schema:'rp3-private-paired-evidence-v1',canonical_import_allowed:false,account_binding:'observed_me_list_detail_match',detail:{id:2,user_id:1,executed_at_iso8601:new Date(at*1000).toISOString(),training_plan:{intervals:[{repetitions:1,parts:[{__typename:'DurationPart'},{__typename:'RestPart'}]}]},workout_part_results:[row(4000,10000,2),row(2000,0,0),row(0,0,0)]},strokes:{id:2,executed_at:at,upload_status:'finished',total_number_strokes:2,workout_intervals:[{id:4,workout_interval_number:0,executed_at:at,strokes},{id:5,workout_interval_number:1,executed_at:at+4,strokes:[]},{id:6,workout_interval_number:2,executed_at:at+6,strokes:[]}]}};
}
test('actual pinned #76 mapper gates native RP3; independent SI oracle',async()=>{
 const b=bundle(),s=await normalizeRp3PairedOffline(b,1,adapter),d=rowingDebrief(s,{detail:true});
 assert.equal(s.points[0].distance_per_stroke_m,null);assert.equal(s.points[1].distance_per_stroke_m,5);
 assert.equal(d.summary.work_duration_s,4);assert.equal(d.summary.work_distance_m,10);assert.equal(d.summary.work_pace_s_500,200);assert.equal(d.summary.rest_duration_s,2);
 assert.equal(d.summary.metrics.power_w.count,0);assert.equal(d.quality.status,'partial');assert.equal(d.intervals[1].kind,'rest');
 assert.ok(!JSON.stringify(d).includes('curve_data'));await assert.rejects(normalizeRp3PairedOffline(b,9,adapter),/RP3_PAIRED_IDENTITY/);
 const broken=bundle();broken.strokes.workout_intervals[0].strokes[1].distance_per_stroke=900;
 await assert.rejects(normalizeRp3PairedOffline(broken,1,adapter),/RP3_STROKE_CONSISTENCY/);
});
test('actual pinned #79 G0 summarizer owns overlap and review evidence receives no raw strokes',()=>{
 const rows=[{id:'a',started_at:'2027-01-01T10:00:00Z',activity_type:'indoor_rowing',duration_s:60,distance_m:300,canonical_source:'concept2',sources:[{provider:'concept2'}]}];
 const result={type:'rower',time:600,distance:300,rest_time:0,workout_type:'JustRow',stroke_count:30};
 const strokes=Array.from({length:30},(_,i)=>({t:(i+1)*20,d:(i+1)*100,p:1000,spm:30}));
 const report=rowingDebrief(normalizeConcept2Strokes(result,strokes));const range={from:'2027-01-01',through:'2027-01-01'};
 const policy={assertRow:x=>{if(x!==rows[0])throw Error('SOURCE_NOT_APPROVED')},assertProviders:x=>{if(x.some(v=>v.provider!=='concept2'))throw Error('SOURCE_NOT_APPROVED')},assertCanonical:x=>{if(x!=='concept2')throw Error('SOURCE_NOT_APPROVED')}};
 const assertDebrief=x=>{if(x.activity_id!=='a')throw Error('SOURCE_NOT_APPROVED')};
 const d=buildRowingReviewEvidence({rows,reports:[{activity_id:'a',report}],range,summarizeTrainingVolume,sourcePolicy:policy,assertDebrief});
 assert.equal(d.volume.observed_duration_s,60);assert.equal(d.rowing[0].work_pace_s_500,100);assert.ok(!JSON.stringify(d).includes('points'));
 assert.throws(()=>buildRowingReviewEvidence({rows,reports:[{activity_id:'foreign',report}],range,summarizeTrainingVolume,sourcePolicy:policy,assertDebrief}),/SOURCE_NOT_APPROVED/);
});
