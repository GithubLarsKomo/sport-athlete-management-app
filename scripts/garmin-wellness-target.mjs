import postgres from 'postgres';
import {localManifest,probeTarget} from './garmin-release-preflight.mjs';
// No provider access, no raw output. Validate exact live role, DB, manifest,
// inventory and active owner before allowing the new production job.
export async function assertWellnessTarget(config,owner,{daily=false}={}){
  if(config.nodeEnv!=='production'||config.personal.enabled!==true||config.personal.preview!==false||config.auth.mode!=='proxy'||owner!==config.auth.ownerSubject)throw Error('WELLNESS_TARGET');
  const sql=postgres(config.db.url,{max:1,connect_timeout:10,prepare:false});
  try{
    const r=await probeTarget(sql,await localManifest(),owner);
    if(r.status!=='PASS'||!(daily?['ready']:['ready','disabled']).includes(r.state))throw Error('WELLNESS_TARGET');
  }finally{await sql.end({timeout:5}).catch(()=>{});}
}
