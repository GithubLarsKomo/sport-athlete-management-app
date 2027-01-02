import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createApplication} from '../src/app.mjs';
const config={nodeEnv:'development',appStatus:'active',publicOrigin:'',auth:{mode:'dev',devUserId:'athlete-a'},skillz:{adaptationUrl:'',token:'',timeoutMs:5000},p1:{ingestSecret:''},concept2:{athleteId:'athlete-b',accessToken:'fake',expectedUserId:'7',strokeReadEnabled:true}};
test('rowing read uses athlete scope; foreign target and provider token denied before read; no-store',async()=>{
 let calls=0;
 const repository={ensureAthlete:async()=>{},getRowingEvidence:async(athlete,id)=>{calls++;assert.equal(athlete,'athlete-a');return id==='owned'?{id,activity_type:'indoor_rowing',match_state:'standalone',truncated:false,sources:[{id:'src',provider:'rp3',samples:[],summary:{source_format:'csv'},raw_sha256:'a'.repeat(64)}]}:null;},getRowingCoverage:async athlete=>{assert.equal(athlete,'athlete-a');return [];}};
 const server=createServer(createApplication({config,repository}));await new Promise(r=>server.listen(0,'127.0.0.1',r));
 try{
 const root='http://127.0.0.1:'+server.address().port+'/api/v1/journal/';
 let r=await fetch(root+'owned/rowing',{headers:{'x-sam-target-athlete':'athlete-b'}});assert.equal(r.status,403);assert.equal(calls,0);
 r=await fetch(root+'owned/rowing/concept2-refresh',{method:'POST'});assert.equal(r.status,403);assert.equal(calls,0);
 r=await fetch(root+'foreign/rowing');assert.equal(r.status,404);
 r=await fetch(root+'owned/rowing?detail=1');assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'private, no-store');assert.equal((await r.json()).reports[0].quality.status,'unavailable');
 r=await fetch(root+'rowing-coverage');assert.equal(r.status,200);
 }finally{await new Promise(r=>server.close(r));}
});

test('assigned coach may read local bounded evidence but cannot request provider refresh',async()=>{
 const writes=[],reads=[];
 const repository={resolvePrincipal:async()=>({role:'coach',subject:'coach-a'}),coachCanAccess:async(_,athlete)=>athlete==='assigned',audit:async(...a)=>writes.push(a),getRowingEvidence:async(athlete,id)=>{reads.push([athlete,id]);return {id,activity_type:'indoor_rowing',match_state:id==='unresolved'?'review':'standalone',truncated:false,sources:[]};}};
 const server=createServer(createApplication({config,repository}));await new Promise(r=>server.listen(0,'127.0.0.1',r));
 try{
 const root='http://127.0.0.1:'+server.address().port+'/api/v1/journal/',headers={'x-sam-target-athlete':'assigned'};
 let r=await fetch(root+'owned/rowing',{headers:{'x-sam-target-athlete':'other'}});assert.equal(r.status,403);assert.equal(reads.length,0);
 r=await fetch(root+'owned/rowing/concept2-refresh',{method:'POST',headers});assert.equal(r.status,403);assert.equal(reads.length,0);
 r=await fetch(root+'owned/rowing',{headers});assert.equal(r.status,200);assert.deepEqual(reads,[['assigned','owned']]);
 r=await fetch(root+'unresolved/rowing',{headers});assert.equal(r.status,409);
 }finally{await new Promise(r=>server.close(r));}
});
