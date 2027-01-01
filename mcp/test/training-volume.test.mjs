import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeTrainingVolume } from '../training-volume.mjs';

const range = { from:'2026-12-20', through:'2026-12-22' };
const row = (overrides = {}) => ({
  started_at:'2026-12-21T10:00:00Z', activity_type:'indoor_rowing',
  source:'garmin', duration_s:1800, distance_m:6000, ...overrides
});
test('no observations are not zero training or confirmed rest', () => {
  const x = summarizeTrainingVolume([], range);
  assert.equal(x.calendar_days,3);
  assert.equal(x.observed_days,0);
  assert.equal(x.days_without_rows,3);
  assert.equal(x.observed_duration_s,null);
  assert.equal(x.duration_s.sum_known,null);
  assert(x.daily.every(d => d.retained_rows===0 && d.duration_s.sum_known===null));
  assert(x.limitations.includes('source_completeness_unknown'));
});
test('reuse qualified cross-provider grouping; retain sport-specific distances', () => {
  const rows = [
    row(),
    row({source:'concept2', started_at:'2026-12-21T10:00:01Z',duration_s:1801,distance_m:6001}),
    row({source:'manual',activity_type:'cycling',started_at:'2026-12-21T14:00:00Z',duration_s:1200,distance_m:9000})
  ];
  const before = JSON.stringify(rows);
  const x = summarizeTrainingVolume(rows, range);
  assert.equal(x.input_rows,3);
  assert.equal(x.retained_rows,2);
  assert.equal(x.grouped_away_rows,1);
  assert.equal(x.observed_duration_s,3000);
  assert.equal(x.ambiguity_detected,false);
  assert.deepEqual(x.by_activity_type.map(a => [a.activity_type,a.distance_m.sum_known]),[['cycling',9000],['indoor_rowing',6000]]);
  assert.equal(Object.hasOwn(x,'distance_m'),false);
  assert.equal(x.daily[1].duration_s.sum_known,3000);
  assert.equal(x.observed_days,1);
  assert.equal(JSON.stringify(rows),before);
  assert.deepEqual(summarizeTrainingVolume(rows.slice().reverse(),range),x);
});
test('unresolved overlap is not reported as an unambiguous training total', () => {
  const x = summarizeTrainingVolume([row(),row({source:'rp3',distance_m:6400})],range);
  assert.equal(x.ambiguity_detected,true);
  assert.equal(x.retained_rows,2);
  assert.equal(x.duration_s.sum_known,3600);
  assert.equal(x.observed_duration_s,null);
  assert(x.limitations.includes('unresolved_rowing_overlap'));
});
test('unknown durations are explicit and not imputed', () => {
  const x = summarizeTrainingVolume([row(),row({source:'manual',activity_type:'strength_training',duration_s:null,distance_m:null})],range);
  assert.deepEqual(x.duration_s,{known_rows:1,missing_rows:1,sum_known:1800});
  assert.equal(x.observed_duration_s,null);
  assert(x.limitations.includes('missing_duration'));
  assert.equal(x.by_activity_type[1].distance_m.sum_known,null);
});
test('Berlin calendar partition respects DST and does not group across local midnight', () => {
  const r={from:'2026-03-28',through:'2026-03-29'};
  const x=summarizeTrainingVolume([
    row({started_at:'2026-03-28T22:59:59Z'}),
    row({started_at:'2026-03-28T23:00:00Z',source:'concept2'})
  ],r);
  assert.deepEqual(x.daily.map(d=>[d.local_date,d.retained_rows]),[['2026-03-28',1],['2026-03-29',1]]);
  assert.equal(x.grouped_away_rows,0);
});
test('reject invalid dates, reversed or excessive ranges and out-of-range observations', () => {
  for (const r of [{from:'2026-02-30',through:'2026-03-01'}, {from:'2026-12-22',through:'2026-12-20'}, {from:'2026-12-01',through:'2026-12-29'}]) {
    assert.throws(()=>summarizeTrainingVolume([],r),RangeError);
  }
  assert.throws(()=>summarizeTrainingVolume([row({started_at:'2026-12-22T23:00:00Z'})],range),/SOURCE_OUT_OF_RANGE/);
  assert.throws(()=>summarizeTrainingVolume(Array.from({length:401},()=>row()),range),/SOURCE_LIMIT/);
});
test('reject invalid metrics, missing fields, pre-grouped input and overflow', () => {
  for (const r of [row({duration_s:-1}),row({distance_m:NaN}),row({duration_s:undefined}),row({grouped_segments:1}),row({source:'invalid source'}),row({started_at:'2026-12-21T10:00:00'})]) {
    assert.throws(()=>summarizeTrainingVolume([r],range),/SOURCE_SCHEMA_INVALID/);
  }
  assert.throws(()=>summarizeTrainingVolume([row({duration_s:Number.MAX_VALUE,source:'manual'}),row({duration_s:Number.MAX_VALUE,source:'manual'})],range),/METRIC_OVERFLOW/);
});
