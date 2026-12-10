import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
const run=(script,env={})=>spawnSync(process.execPath,['scripts/'+script],{env:{...process.env,GARMIN_SCHEDULED_SYNC_ENABLED:'false',GARMIN_SYNC_CONTROL_ENABLED:'false',...env},input:'synthetic-never-send',encoding:'utf8',timeout:10000});
test('scheduled CLI defaults disabled, no configuration or provider needed',()=>{
  const r=run('garmin-recent-sync.mjs',{DATABASE_URL:'invalid'});
  assert.equal(r.status,2);assert.match(r.stdout,/GARMIN_G2A_JOB=BLOCKED/);assert.doesNotMatch(r.stdout,/synthetic-never-send/);
});
test('control CLI disabled and unbound legacy probes retired',()=>{
  assert.equal(run('garmin-sync-control.mjs').status,1);
  for(const script of ['garmin-api-probe.mjs','garmin-fit-probe.mjs']){
    const r=run(script);assert.equal(r.status,2);assert.match(r.stdout,/RETIRED_USE_BOUND_IMPORT/);
  }
});

test('production release gate blocks before DB or secret file access',()=>{
  const r=run('garmin-recent-sync.mjs',{NODE_ENV:'production',GARMIN_SCHEDULED_SYNC_ENABLED:'true',GARMIN_PRODUCTION_RELEASE_ENABLED:'false',DATABASE_URL:'invalid'});
  assert.equal(r.status,2);assert.match(r.stdout,/PRODUCTION_RELEASE_DISABLED/);
});
