import test from 'node:test';
import assert from 'node:assert/strict';
import {berlinDay,reviewWindows,selectCurrentReview,previewText} from '../site/app/today-review-model.js';
const day='2027-01-02',windows=reviewWindows(day),valid={kind:'daily',period_from:'2027-01-01',period_through:'2027-01-01',period_complete:true,recommendation_from:day,recommendation_through:day,recommendation:'Beispiel',revision:1};
test('Berlin calendar, ISO week and DST use dates, not fixed 24-hour local shifts',()=>{
 assert.equal(berlinDay(new Date('2027-01-01T23:15:00Z')),day);
 assert.deepEqual(windows.daily,{kind:'daily',from:'2027-01-01',through:'2027-01-01'});
 assert.deepEqual(windows.weekly,{kind:'weekly',from:'2026-12-21',through:'2026-12-27'});
 assert.deepEqual(reviewWindows('2027-01-04').weekly,{kind:'weekly',from:'2026-12-28',through:'2027-01-03'});
 assert.equal(reviewWindows('2026-03-30').daily.from,'2026-03-29');
});
test('only completed current review; latest valid revision; no stale/open/future substitution',()=>{
 assert.equal(selectCurrentReview([valid,{...valid,revision:2}],windows.daily,day).revision,2);
 for(const invalid of [{...valid,period_complete:false},{...valid,kind:'weekly'},{...valid,recommendation_through:'2027-01-01'},{...valid,recommendation_from:'2027-01-03'},{...valid,period_from:'2026-12-31'},{...valid,recommendation:''}])assert.equal(selectCurrentReview([invalid],windows.daily,day),null);
 assert.equal(selectCurrentReview([],windows.daily,day),null);
});
test('preview is explicitly shortened and preserves full text in caller',()=>{
 assert.equal(previewText('kurz'),'kurz');assert.equal(previewText('abcde',3),'abc …');
});
