import { createPersonalAppPort } from './mcp-personal-port.mjs';
import { createPersonalBridge } from '../mcp/personal-bridge.mjs';
import { readPersonalPolicy,readServiceToken } from '../mcp/personal-policy.mjs';
// No default live mode. A false/missing enable flag keeps even the Unix listener absent.
export async function startPersonalRuntime({config,db,env=process.env}){
 if(env.SAM_MCP_PERSONAL_ENABLED!=='true')return null;
 if(config.nodeEnv!=='production'||config.auth?.mode!=='proxy'||!config.personal?.enabled||!config.auth.ownerSubject||config.appStatus!=='active'||config.personal.preview!==false)throw Error('MCP personal deployment prerequisites missing');
 const socketPath=env.SAM_MCP_PERSONAL_SOCKET,tokenPath=env.SAM_MCP_PERSONAL_TOKEN_FILE,policyPath=env.SAM_MCP_PERSONAL_POLICY_FILE;
 if(socketPath!=='/run/sport-journal-mcp/socket/read.sock'||tokenPath!=='/run/sport-journal-mcp-config/read.token'||policyPath!=='/run/sport-journal-mcp-config/release.json')throw Error('MCP dedicated mount paths required');
 const readPolicy=()=>readPersonalPolicy(policyPath),readToken=()=>readServiceToken(tokenPath);
 const state=()=>({enabled:env.SAM_MCP_LIVE_EGRESS==='true',appStatus:config.appStatus,preview:config.personal.preview,maintenance:env.SAM_MCP_MAINTENANCE==='true',reviewWriteEnabled:env.SAM_MCP_REVIEW_WRITE_ENABLED==='true'});
 // A listener can be staged while egress remains explicitly disabled.
 readToken();
 const port=createPersonalAppPort({db,ownerSubject:config.auth.ownerSubject,readPolicy,state});
 const bridge=createPersonalBridge({socketPath,port,readToken});
 await bridge.start();
 return bridge;
}
