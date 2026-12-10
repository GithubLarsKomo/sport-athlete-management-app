import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createGarminClient,validDate} from '../src/domain/garmin-client.mjs';
import {enumerateWindow} from '../src/persistence/garmin-window-sync.mjs';
const date='2026-09-10';
const token='e30.'+Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')+'.fake';
const fake=(...responses)=>{
 const calls=[];
 return {calls,fetchImpl:async(url,opts)=>{calls.push({url,opts});return responses.shift();}};
};
test('profile fingerprint uses only documented stable provider ID and exact calendar date',async()=>{
 const m=fake(new Response(token),new Response(JSON.stringify({userProfileId:123,calendarDate:date,displayName:'PRIVATE',restingHeartRate:50})));
 const c=await createGarminClient('fake-key',m);
 const id=await c.accountFingerprint(date);
 assert.equal(id,createHash('sha256').update('garmin-personal-profile:v1:123').digest('hex'));
 assert.equal(m.calls[1].url,'https://personal.connectapi.garmin.com/usersummary-service/usersummary/daily?calendarDate='+date);
 assert.equal(m.calls[1].opts.method,'GET');assert.equal(m.calls[1].opts.redirect,'error');
});
test('missing identity and mismatched date fail closed; no display-name fallback',async()=>{
 const m=fake(new Response(token),new Response('{"displayName":"PRIVATE","calendarDate":"2026-09-10"}'),new Response('{"userProfileId":123,"calendarDate":"2026-09-11"}'));
 const c=await createGarminClient('fake-key',m);
 await assert.rejects(c.accountFingerprint(date));
 await assert.rejects(c.accountFingerprint(date),{message:'PROFILE_DATE_MISMATCH'});
 assert.equal(validDate('2026-02-30'),false);
});
test('date-filtered listing returns only IDs and local dates; rejects out-of-window responses',async()=>{
 const m=fake(new Response(token),new Response('[{"activityId":123,"startTimeLocal":"2026-09-10 12:00:00","activityName":"PRIVATE"}]'),new Response('[{"activityId":123,"startTimeLocal":"2026-09-11 12:00:00"}]'));
 const c=await createGarminClient('fake-key',m);
 assert.deepEqual(await c.listWindowPage({from:date,to:date}),[{id:'123',date}]);
 assert.equal(m.calls[1].url,'https://personal.connectapi.garmin.com/activitylist-service/activities/search/activities?start=0&limit=20&startDate='+date+'&endDate='+date);
 await assert.rejects(c.listWindowPage({from:date,to:date}),{message:'LIST_WINDOW_MISMATCH'});
 await assert.rejects(c.listWindowPage({from:date,to:'2026-09-17'}),{message:'WINDOW_RANGE'});
});
test('exact pagination across two full pages plus terminal empty; duplicate and overflow rejected',async()=>{
 const page=(start,n)=>Array.from({length:n},(_,i)=>({id:String(start+i+1),date}));
 const calls=[];
 const c={listWindowPage:async({start})=>{calls.push(start);return start<20?page(start,10):[];}};
 assert.equal((await enumerateWindow(c,date,date)).length,20);assert.deepEqual(calls,[0,10,20]);
 await assert.rejects(enumerateWindow({listWindowPage:async()=>page(0,10)},date,date),{message:'LIST_PAGINATION_UNSTABLE'});
 await assert.rejects(enumerateWindow({listWindowPage:async({start})=>page(start,10)},date,date),{message:'WINDOW_ACTIVITY_LIMIT'});
});
