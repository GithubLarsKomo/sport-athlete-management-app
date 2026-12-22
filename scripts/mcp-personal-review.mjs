import { loadConfig } from '../src/config.mjs';
import { createDatabase } from '../src/persistence/db.mjs';
import { listPersonalReviewCandidates } from '../src/persistence/mcp-personal-repository.mjs';
// This CLI is deliberately not callable through MCP or the browser application.
// Output may contain private owner/record identifiers; redirect to a local 0600 file.
if(process.argv.length!==3||process.argv[2]!=='--local-review-only'||process.env.SAM_MCP_LOCAL_REVIEW!=='true')throw Error('explicit local operator review required');
const config=loadConfig();
if(config.nodeEnv!=='production'||config.auth?.mode!=='proxy'||!config.personal?.enabled||config.personal.preview!==false||config.appStatus!=='active'||!config.auth.ownerSubject)throw Error('active personal deployment required');
const db=createDatabase(config);
try{
 const result=await db.transaction(async tx=>{
  await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
  await tx.query("SET LOCAL statement_timeout='5s'");
  const [p]=await tx.query("SELECT athlete_id FROM app_principals WHERE auth_subject=? AND role='athlete' AND active=TRUE",[config.auth.ownerSubject]);
  if(!p?.athlete_id)throw Error('existing owner required');
  return listPersonalReviewCandidates(tx,{subject:config.auth.ownerSubject,athleteId:p.athlete_id});
 });
 process.stdout.write(JSON.stringify({version:1,review_only:true,approval_granted:false,...result},null,2)+'\n');
}catch{console.error('SPORT_MCP_LOCAL_REVIEW=HOLD');process.exitCode=1;}
finally{await db.close();}
