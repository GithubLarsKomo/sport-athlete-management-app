import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { createApplication } from '../src/app.mjs';
import { resolveIdentity } from '../src/auth.mjs';

const cfg={nodeEnv:'production',appStatus:'active',publicOrigin:'https://synthetic.invalid',personal:{enabled:true,preview:true},auth:{mode:'proxy',ownerSubject:'owner-1',sharedSecret:'synthetic-secret',sharedSecretHeader:'x-sam-proxy-secret',subjectHeader:'x-authentik-uid',emailHeader:'x-authentik-email',nameHeader:'x-authentik-name'}};
const headers={'x-sam-proxy-secret':'synthetic-secret','x-authentik-uid':'owner-1'};
test('personal preview admits only owner and never invokes persistence or external API',async()=>{
  const repository=new Proxy({}, {get(){throw Error('repository access forbidden');}});
  const server=createServer(createApplication({config:cfg,repository}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const root='http://127.0.0.1:'+server.address().port;
  try {
    const path='/api/v1/deployment-check';
    for (const h of [{},{'x-authentik-uid':'owner-1'},{...headers,'x-authentik-uid':'other-user'},{...headers,'x-authentik-uid':'owner-1, other-user'},{...headers,'x-sam-proxy-secret':'wrong'}]) {
      assert.equal((await fetch(root+path,{headers:h})).status,401);
    }
    const ok=await fetch(root+path,{headers});
    assert.equal(ok.status,200);
    assert.deepEqual(await ok.json(),{status:'PRIVATE_PREVIEW_AUTH_PASS'});
    for (const path of ['/','/api/v1/me','/api/v1/athlete/profile','/api/v1/data/export','/api/v1/internal/specialists/generate']) {
      assert.equal((await fetch(root+path,{headers})).status,503);
    }
    assert.equal((await fetch(root+'/api/v1/checkins',{method:'POST',headers})).status,503);
  } finally {await new Promise(resolve=>server.close(resolve));}
});
test('owner restriction remains when preview is off',()=>{
  const config={...cfg,personal:{enabled:true,preview:false}};
  assert.equal(resolveIdentity({headers:{...headers,'x-authentik-uid':'other-user'}},config),null);
  assert.equal(resolveIdentity({headers},config)?.subject,'owner-1');
  assert.equal(resolveIdentity({headers},{...config,auth:{...config.auth,ownerSubject:''}}),null);
});
test('personal preview refuses missing owner and any enabled provider',()=>{
  const env={PATH:process.env.PATH,NODE_ENV:'production',PUBLIC_ORIGIN:'https://synthetic.invalid',DATABASE_URL:'postgresql://sport_athlete_app:synthetic@db:5432/sport_athlete',AUTH_MODE:'proxy',AUTH_PROXY_SHARED_SECRET:'synthetic-only-not-real-secret-32',SAM_PERSONAL_DEPLOYMENT:'true',SAM_PERSONAL_PREVIEW:'true',AUTH_OWNER_SUBJECT:'owner-1'};
  const run=patch=>spawnSync(process.execPath,['--input-type=module','-e',"import {loadConfig} from './src/config.mjs'; loadConfig();"],{env:{...env,...patch},encoding:'utf8'}).status;
  assert.equal(run({}),0);
  for(const patch of [{AUTH_OWNER_SUBJECT:''},{SAM_PERSONAL_DEPLOYMENT:'false'},{GARMIN_SCHEDULED_SYNC_ENABLED:'true'},{GARMIN_PRODUCTION_RELEASE_ENABLED:'true'},{GARMIN_SYNC_CONTROL_ENABLED:'true'},{GARMIN_PERSONAL_ATHLETE_ID:'owner-1'},{CONCEPT2_ACCESS_TOKEN:'synthetic'},{SPECIALIST_SERVICE_SHARED_SECRET:'synthetic-only-not-real-secret-32'},{SKILLZ_ADAPTATION_URL:'https://synthetic.invalid'}])assert.notEqual(run(patch),0);
});
