import test from 'node:test';
import assert from 'node:assert/strict';
import {assertIsolatedRowingTarget} from '../src/domain/rowing-acceptance-guard.mjs';
test('operator acceptance rejects production identity, wrong role, replica, missing marker and writable clone',()=>{
 const target={db:'sport_athlete_rowing_acceptance',role:'sport_athlete_rowing_reader',replica:false},marker={readonly:'on',marker:'ROWING_ISOLATED_OWNER_ACCEPTANCE_V1'};
 assert.doesNotThrow(()=>assertIsolatedRowingTarget(target,marker));
 for(const bad of [{...target,db:'sport_athlete'},{...target,role:'sport_athlete_app'},{...target,replica:true},null])assert.throws(()=>assertIsolatedRowingTarget(bad,marker),/ROWING_ACCEPTANCE_GUARD/);
 for(const bad of [{...marker,readonly:'off'},{...marker,marker:null},null])assert.throws(()=>assertIsolatedRowingTarget(target,bad),/ROWING_ACCEPTANCE_GUARD/);
});
