import {loadConfig} from '../src/config.mjs';
import {createDatabase} from '../src/persistence/db.mjs';
import {createActivityRepository} from '../src/persistence/activity-repository.mjs';
let db,result;
try{
  const args=process.argv.slice(2);
  const mode=args[0]?.slice(2);
  const allowed=['probe','bootstrap','daily'].includes(mode)&&args[0]==='--'+mode&&
    (mode==='bootstrap'?args.slice(1).every(a=>a==='--confirm=IMPORT'||a.startsWith('--from='))&&args.includes('--confirm=IMPORT')&&args.filter(a=>a.startsWith('--from=')).length<=1:
    mode==='probe'?args.length===1||(args.length===2&&args[1].startsWith('--from=')):args.length===1);
  const config=loadConfig();
  const owner=config.auth.ownerSubject;
  const guard=allowed&&config.nodeEnv==='production'&&config.personal.enabled&&!config.personal.preview&&
    owner&&config.concept2.athleteId===owner&&config.concept2.baseUrl==='https://log.concept2.com'&&
    config.concept2.accessToken&&/^[1-9]\d*$/.test(String(config.concept2.expectedUserId??''))&&
    (mode==='probe'||(mode==='bootstrap'?process.env.CONCEPT2_IMPORT_ENABLED==='true':process.env.CONCEPT2_SCHEDULED_SYNC_ENABLED==='true'));
  if(!guard)result={status:'BLOCKED',reason:'CONCEPT2_GUARD'};
  else{
    db=createDatabase(config);
    const [target]=await db.query("SELECT current_database() AS db,current_user AS role,pg_is_in_recovery() AS replica");
    if(target?.db!=='sport_athlete'||target.role!=='sport_athlete_app'||target.replica!==false)
      result={status:'BLOCKED',reason:'CONCEPT2_TARGET'};
    else result=await createActivityRepository(db).syncConcept2({athleteId:owner,config:config.concept2,mode,
      explicitFrom:args.find(a=>a.startsWith('--from='))?.slice(7)??null});
  }
}catch(e){
  result={status:'HOLD',reason:/^concept2_[a-z0-9_]+$/.test(String(e?.message))?e.message:'CONCEPT2_UNEXPECTED'};
}finally{if(db)await db.close().catch(()=>{});}
console.log(JSON.stringify(result));
console.log('CONCEPT2_SYNC='+result.status);
process.exitCode=result.status==='PASS'?0:result.status==='BLOCKED'?2:1;
