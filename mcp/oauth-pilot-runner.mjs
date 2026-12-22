import { readFile,stat } from 'node:fs/promises';
import { createOAuthFixturePilot } from './oauth-pilot.mjs';
import { createPrivateSyntheticAppReadPort } from '../src/mcp-private-read-port.mjs';
// Separate loopback fixture candidate. It cannot enable or connect to live data.
if(process.env.SPORT_MCP_OAUTH_PILOT!=='true'||!process.env.SPORT_MCP_OAUTH_CONFIG_FILE)throw Error('Explicit synthetic OAuth pilot required');
if(Object.keys(process.env).some(k=>/^(DATABASE_URL|AUTH_PROXY_SHARED_SECRET|CONTROL_PLANE_API_KEY|GARMIN_.*|CONCEPT2_ACCESS_TOKEN)$/.test(k)))throw Error('Unexpected credential environment');
const file=process.env.SPORT_MCP_OAUTH_CONFIG_FILE,info=await stat(file);
if(!info.isFile()||(info.mode&0o077)!==0||info.size>16384)throw Error('Private configuration required');
const c=JSON.parse(await readFile(file,'utf8'));
const keys=['mode','issuer','resource','introspectionEndpoint','clientId','clientSecret','ownerSubject','listenPort'];
if(c?.binding==='authentik-static-resource')keys.push('binding','userinfoEndpoint');
if(c?.mode!=='synthetic'||Object.keys(c).length!==keys.length||keys.some(k=>!Object.hasOwn(c,k))||!Number.isInteger(c.listenPort)||c.listenPort<1024||c.listenPort>65535)throw Error('Invalid synthetic configuration');
const appReadPort=createPrivateSyntheticAppReadPort({enabled:true,appState:()=>({mode:'synthetic',enabled:true,appStatus:'active',preview:false,maintenance:false})});
const app=createOAuthFixturePilot({issuer:c.issuer,resource:c.resource,introspectionEndpoint:c.introspectionEndpoint,clientId:c.clientId,clientSecret:c.clientSecret,ownerSubject:c.ownerSubject,listenPort:c.listenPort,appReadPort,binding:c.binding,userinfoEndpoint:c.userinfoEndpoint});
const url=await app.start();
console.log('SPORT_MCP_OAUTH_FIXTURE_LISTENER='+url.href);
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>app.close());
