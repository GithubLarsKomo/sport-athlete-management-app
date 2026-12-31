import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createApplication} from '../src/app.mjs';
import {normalizeRecovery,recoveryRange} from '../src/domain/recovery-sync.mjs';
const SECRET='a'.repeat(64), ORIGIN='https://synthetic-hrv.invalid', SUBJECT='synthetic-athlete';
const p={schema_version:1,session_uuid:'12345678-1234-4234-8234-123456789abc',source:'autonomic_balance',started_at:'2026-01-01T22:30:00.000Z',timezone:'Europe/Berlin',active_seconds:180,breaths_per_minute:6,inhale_fraction:.4,ritual:'evening',mode:'breathing',outcome:'completed'};
test('bounded summary, strict keys, date and timezone',()=>{
 const n=normalizeRecovery(p,Date.parse('2026-01-02'));assert.equal(n.localDate,'2026-01-01');
 assert.equal(n.hash,normalizeRecovery(Object.fromEntries(Object.entries(p).reverse()),Date.parse('2026-01-02')).hash);
 for(const q of [{...p,athlete_id:'other'},{...p,samples:[]},{...p,mode:'synthetic'},{...p,outcome:'stopped'},{...p,timezone:'bad'},{...p,active_seconds:2}])assert.equal(normalizeRecovery(q),null);
 assert.ok(recoveryRange(new URLSearchParams('from=2026-01-01&through=2026-01-07')));
 assert.equal(recoveryRange(new URLSearchParams('from=2026-01-01&through=2026-12-31')),null);
});
test('gateway rejects wrong identity, secret, origin and payload before persistence',async()=>{
 const config={nodeEnv:'development',appStatus:'active',publicOrigin:'',auth:{mode:'dev',devUserId:SUBJECT},recoverySync:{enabled:true,secret:SECRET,ownerSubject:SUBJECT,clientOrigin:ORIGIN}};
 const calls=[];const repository={async recoveryOwnerReady(s){calls.push(s);return true},async saveRecoverySession(s,n){calls.push(s);return {schema_version:1,session_uuid:n.payload.session_uuid,status:'recorded',idempotent:false}}};
 const server=createServer(createApplication({config,repository}));await new Promise(r=>server.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+server.address().port+'/api/v1/recovery-sync';
 const headers={'x-ab-recovery-secret':SECRET,'x-ab-owner-subject':SUBJECT,'origin':ORIGIN,'content-type':'application/json','sec-fetch-site':'same-origin'};
 try{
  for(const [h,body,status] of [[{'x-ab-recovery-secret':'bad'},p,403],[{'x-ab-owner-subject':'other'},p,403],[{origin:'https://other.invalid'},p,403],[{'x-sam-target-athlete':'other'},p,403],[{}, {...p,rr:[1]},400]]){
   const response=await fetch(url,{method:'POST',headers:{...headers,...h},body:JSON.stringify(body)});assert.equal(response.status,status);
  }
  assert.equal(calls.length,0);
  const ready=await fetch(url,{headers});assert.equal(ready.status,200);assert.deepEqual(await ready.json(),{schema_version:1,status:'ready'});
  const response=await fetch(url,{method:'POST',headers,body:JSON.stringify(p)});assert.equal(response.status,201);assert.equal((await response.json()).session_uuid,p.session_uuid);assert.deepEqual(calls,[SUBJECT,SUBJECT]);
 }finally{await new Promise(r=>server.close(r))}
});
