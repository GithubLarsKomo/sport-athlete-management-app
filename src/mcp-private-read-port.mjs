// App-side typed in-process port; no route, DB credential or live data export.
// Release MCP.5 must implement source-specific live projections separately.
import { createReadPort,Denial } from '../mcp/read-port.mjs';
import { createFixtureDependencies } from '../mcp/fixtures.mjs';
export function createPrivateSyntheticAppReadPort({enabled=false,appState}={}){
 if(enabled!==true||typeof appState!=='function')throw new Denial('DISABLED');
 const deps=createFixtureDependencies();
 return createReadPort({...deps,state:()=>{
  const state=appState();
  return {mode:'synthetic',enabled:state?.enabled===true&&state?.mode==='synthetic',appStatus:state?.appStatus,preview:state?.preview,maintenance:state?.maintenance};
 }});
}
