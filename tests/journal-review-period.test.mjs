import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewPeriod,validReviewRange} from '../src/domain/journal-review-period.mjs';
test('periods use ISO Monday and immutable calendar date semantics across DST',()=>{
 const x={kind:'weekly',period_from:'2026-10-19',recommendation_from:'2026-10-26',recommendation_through:'2026-11-01'};
 assert.deepEqual(reviewPeriod(x,'2026-10-26'),{period_through:'2026-10-25',period_complete:true});
 assert.equal(reviewPeriod({...x,period_from:'2026-10-20'},'2026-10-26'),null);
 assert.equal(reviewPeriod({...x,period_from:'2026-10-19'},'2026-10-18'),null);
 assert.equal(reviewPeriod({...x,recommendation_through:'2026-11-02'},'2026-10-26'),null);
 assert.deepEqual(reviewPeriod({kind:'daily',period_from:'2026-03-29',recommendation_from:'2026-03-29',recommendation_through:'2026-03-30'},'2026-03-29'),{period_through:'2026-03-29',period_complete:false});
 assert.equal(validReviewRange({from:'2026-02-30',through:'2026-03-01',limit:10}),false);
 assert.equal(validReviewRange({from:'2026-01-01',through:'2026-12-31',limit:10}),true);
});
