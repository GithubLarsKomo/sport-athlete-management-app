import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateRawSync } from 'node:zlib';
import { Encoder, Profile } from '@garmin/fitsdk';
import { extractSingleFit } from '../src/domain/garmin-fit-archive.mjs';
import { createGarminClient } from '../src/domain/garmin-client.mjs';
import { normalizeGarminFit } from '../src/domain/activity-import.mjs';

const encoder=new Encoder();
encoder.onMesg(Profile.MesgNum.FILE_ID,{manufacturer:'development',product:1,serialNumber:123456,timeCreated:new Date('2026-09-27T06:00:00Z'),type:'activity'});
const fit=Buffer.from(encoder.close());
function archive({data=fit,name='123.fit',method=8,descriptor=false}={}) {
  const n=Buffer.from(name), p=method===8?deflateRawSync(data):data, crc=crc32(data);
  const a=Buffer.alloc(30), c=Buffer.alloc(46), e=Buffer.alloc(22), d=Buffer.alloc(descriptor?16:0);
  a.writeUInt32LE(0x04034b50); a.writeUInt16LE(20,4); a.writeUInt16LE(descriptor?8:0,6); a.writeUInt16LE(method,8);
  if(!descriptor){a.writeUInt32LE(crc,14);a.writeUInt32LE(p.length,18);a.writeUInt32LE(data.length,22);}
  a.writeUInt16LE(n.length,26);
  if(descriptor){d.writeUInt32LE(0x08074b50);d.writeUInt32LE(crc,4);d.writeUInt32LE(p.length,8);d.writeUInt32LE(data.length,12);}
  c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,6);c.writeUInt16LE(descriptor?8:0,8);c.writeUInt16LE(method,10);
  c.writeUInt32LE(crc,16);c.writeUInt32LE(p.length,20);c.writeUInt32LE(data.length,24);c.writeUInt16LE(n.length,28);
  e.writeUInt32LE(0x06054b50);e.writeUInt16LE(1,8);e.writeUInt16LE(1,10);
  e.writeUInt32LE(c.length+n.length,12);e.writeUInt32LE(a.length+n.length+p.length+d.length,16);
  return Buffer.concat([a,n,p,d,c,n,e]);
}
const token='e30.'+Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')+'.fake';
const mock=(...responses)=>{
  const calls=[];
  return {calls,fetchImpl:async(url,opts)=>{calls.push({url,opts});const r=responses.shift();if(r instanceof Error)throw r;return r;}};
};
test('stored and deflated FIT archives including descriptor',()=>{
  for(const method of [0,8])for(const descriptor of [false,true]) assert.deepEqual(extractSingleFit(archive({method,descriptor})),fit);
});
test('reject path traversal, extra entries, invalid signature and oversized declared fit',()=>{
  assert.throws(()=>extractSingleFit(archive({name:'../secret.fit'})),/ZIP_FILENAME/);
  const multi=archive(); multi.writeUInt16LE(2,multi.length-12);
  assert.throws(()=>extractSingleFit(multi),/ZIP_ENTRY_COUNT/);
  assert.throws(()=>extractSingleFit(archive({data:Buffer.alloc(20)})),/FIT_SIGNATURE/);
  const huge=archive(), cd=huge.readUInt32LE(huge.length-6);
  huge.writeUInt32LE(13*1024*1024,cd+24);
  assert.throws(()=>extractSingleFit(huge),/FIT_SIZE/);
});
test('reject corrupted CRC, truncated archive and encrypted flag',()=>{
  const crc=archive({method:0}); crc[30+'123.fit'.length+4]^=1;
  assert.throws(()=>extractSingleFit(crc),/ZIP_INTEGRITY/);
  assert.throws(()=>extractSingleFit(archive().subarray(0,-1)),/ZIP_STRUCTURE/);
  const enc=archive(),cd=enc.readUInt32LE(enc.length-6);enc.writeUInt16LE(1,cd+8);
  assert.throws(()=>extractSingleFit(enc),/ZIP_UNSUPPORTED/);
});
test('authenticated list and download preserve manual FIT identity and cloud provenance',async()=>{
  const m=mock(new Response(token),new Response('[{"activityId":123}]'),new Response(archive()));
  const c=await createGarminClient('fake-key',m);
  assert.deepEqual(await c.listPage({start:0,limit:1}),['123']);
  const a=await c.downloadFit('123'), manual=await normalizeGarminFit(fit.toString('base64'),'manual.fit');
  assert.equal(a.rawSha256,manual.rawSha256);
  assert.equal(a.externalActivityId,manual.externalActivityId);
  assert.equal(a.rawPayload.garmin_connect_activity_id,'123');
  assert.equal(a.rawPayload.ingestion,'garmin_personal_api');
  assert.deepEqual(m.calls.map(x=>x.opts.method),['POST','GET','GET']);
  assert.equal(m.calls[2].url,'https://personal.connectapi.garmin.com/download-service/files/activity/123');
  assert.ok(m.calls.every(x=>x.opts.redirect==='error'&&x.opts.cache==='no-store'));
  assert.equal(m.calls[0].opts.headers.Authorization,'ApiKey fake-key');
  assert.equal(m.calls[2].opts.headers.Authorization,'Bearer '+token);
});
test('explicit pagination and bounds',async()=>{
  const m=mock(new Response(token),new Response('[{"activityId":"2"}]'),new Response('[]'));
  const c=await createGarminClient('fake-key',m);
  await assert.rejects(c.listPage({start:-1}),/LIST_RANGE/);
  await assert.rejects(c.listPage({limit:101}),/LIST_RANGE/);
  await assert.rejects(c.downloadFit('../secret'),/ACTIVITY_ID/);
  assert.deepEqual(await c.listPage({start:1,limit:1}),['2']);
  assert.deepEqual(await c.listPage({start:2,limit:1}),[]);
  assert.equal(m.calls[1].url,'https://personal.connectapi.garmin.com/activitylist-service/activities/search/activities?start=1&limit=1');
  assert.equal(m.calls.length,3);
});
test('bad list and duplicate IDs fail closed',async()=>{
  for(const [body,reason] of [['{}',/LIST_SHAPE/],['[{"activityId":1},{"activityId":1}]',/LIST_DUPLICATE_ID/],['[{"activityId":0}]',/ACTIVITY_ID/],['no',/LIST_JSON/]]){
    const c=await createGarminClient('fake-key',mock(new Response(token),new Response(body)));
    await assert.rejects(c.listPage(),reason);
  }
});
test('auth, download and transport failures sanitized with no retries',async()=>{
  let m=mock(new Response('secret',{status:401}));
  await assert.rejects(createGarminClient('fake-key',m),/^GarminError: TOKEN_HTTP_401$/);
  assert.equal(m.calls.length,1);
  m=mock(new Response(token),new Response('secret',{status:429}));
  let c=await createGarminClient('fake-key',m);
  await assert.rejects(c.downloadFit('123'),/^GarminError: DOWNLOAD_HTTP_429$/);
  assert.equal(m.calls.length,2);
  m=mock(new Response(token),new Error('secret'));
  c=await createGarminClient('fake-key',m);
  await assert.rejects(c.listPage(),/^GarminError: LIST_TRANSPORT$/);
});
