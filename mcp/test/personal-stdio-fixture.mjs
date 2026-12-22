// CI-only child. Not included in production app image or launcher.
import { createPersonalBridgeClient } from '../personal-bridge.mjs';
import { servePersonalStdio } from '../personal-stdio-core.mjs';
const [socketPath,token]=process.argv.slice(2);
if(!socketPath?.startsWith('/tmp/')||token!=='a'.repeat(64))throw Error('fixture only');
const client=createPersonalBridgeClient({socketPath,readToken:()=>token,mode:'qualification'});
await servePersonalStdio({client,mode:'qualification'});
