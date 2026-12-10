import test from 'node:test';
import assert from 'node:assert/strict';
import { probe } from '../scripts/garmin-api-probe.mjs';

const key = 'synthetic-only-key';
const jwt = 'e30.' + Buffer.from(JSON.stringify({ exp: Math.floor(Date.now()/1000)+3600 })).toString('base64url') + '.fake';
const mock = (...responses) => {
  const calls = [];
  return { calls, fetchImpl: async (url, opts) => {
    calls.push({url, opts});
    const response = responses.shift();
    if (response instanceof Error) throw response;
    return response;
  }};
};
test('fixed-host token exchange then one read; no secret or raw data in result', async () => {
  const m = mock(new Response(jwt), new Response(JSON.stringify([{activityId:123,secretField:'private'}])));
  const r = await probe(key,m);
  assert.deepEqual(r,{status:'PASS',token:'PASS',activity_read:'PASS',sample_count:1});
  assert.equal(m.calls.length,2);
  assert.equal(m.calls[0].url,'https://personal.connectapi.garmin.com/personalapitoken-service/personal-api/personal-api-key/token');
  assert.equal(m.calls[0].opts.method,'POST');
  assert.equal(m.calls[0].opts.headers.Authorization,'ApiKey '+key);
  assert.equal(m.calls[1].url,'https://personal.connectapi.garmin.com/activitylist-service/activities/search/activities?start=0&limit=1');
  assert.equal(m.calls[1].opts.method,'GET');
  assert.equal(m.calls[1].opts.headers.Authorization,'Bearer '+jwt);
  assert.ok(m.calls.every(c=>c.opts.redirect==='error' && c.opts.cache==='no-store'));
  assert.ok(!JSON.stringify(r).includes('private') && !JSON.stringify(r).includes(jwt));
});
test('empty list is HOLD',async()=>{
  assert.equal((await probe(key,mock(new Response(jwt),new Response('[]')))).status,'HOLD');
});
test('invalid input makes no requests',async()=>{
  const m=mock();
  assert.deepEqual(await probe('bad\nkey',m),{status:'FAIL',reason:'KEY_INVALID'});
  assert.equal(m.calls.length,0);
});
test('auth failures stop, never echo body',async()=>{
  for (const status of [401,403,429,500]) {
    const m=mock(new Response(key,{status}));
    assert.deepEqual(await probe(key,m),{status:'FAIL',reason:'TOKEN_HTTP_'+status});
    assert.equal(m.calls.length,1);
  }
});
test('transport errors never echo message; no retry or redirect',async()=>{
  const m=mock(new Error(key));
  assert.deepEqual(await probe(key,m),{status:'FAIL',reason:'TOKEN_TRANSPORT'});
  assert.equal(m.calls.length,1);
});
test('invalid and expired token rejected',async()=>{
  const expired='e30.'+Buffer.from('{"exp":1}').toString('base64url')+'.fake';
  for(const [token,reason] of [['not-a-token','TOKEN_FORMAT'],[expired,'TOKEN_EXPIRY']]){
    const m=mock(new Response(token));
    assert.deepEqual(await probe(key,m),{status:'FAIL',reason});
    assert.equal(m.calls.length,1);
  }
});
test('activity errors and unexpected data shape fail closed',async()=>{
  for (const [response,reason] of [
    [new Response(key,{status:403}),'ACTIVITY_HTTP_403'],
    [new Response('not json'),'ACTIVITY_JSON'],
    [new Response('{}'),'ACTIVITY_SHAPE'],
    [new Response('[{}]'),'ACTIVITY_SHAPE'],
    [new Response('[{"activityId":1},{"activityId":2}]'),'ACTIVITY_SHAPE'],
    [new Response('x'.repeat(1024*1024+1)),'ACTIVITY_BODY_LIMIT']
  ]) assert.deepEqual(await probe(key,mock(new Response(jwt),response)),{status:'FAIL',reason});
});
test('oversized token stops before read',async()=>{
  const m=mock(new Response('x'.repeat(16385)));
  assert.deepEqual(await probe(key,m),{status:'FAIL',reason:'TOKEN_BODY_LIMIT'});
  assert.equal(m.calls.length,1);
});
