import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {mkdtemp,chmod,rm,writeFile,lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPersonalSupervisor} from '../../src/mcp-personal-supervisor.mjs';
import {createPersonalBridge} from '../personal-bridge.mjs';
test('rolling replacement waits for previous listener, no unlink or takeover',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'sport-supervisor-'));await chmod(dir,0o700);
 const socketPath=join(dir,'read.sock'),token='a'.repeat(64),make=()=>createPersonalBridge({socketPath,port:{},readToken:()=>token});
 const old=make();await old.start();const original=await lstat(socketPath);
 const seen=[];const supervisor=createPersonalSupervisor({delayMs:10,start:async()=>{const b=make();await b.start();return b;},report:s=>seen.push(s)});
 try{
  await supervisor.start();assert.deepEqual(seen,['HOLD']);assert.equal((await lstat(socketPath)).ino,original.ino);
  await old.close();
  for(let i=0;i<100&&!seen.includes('READY');i++)await wait(10);
  assert.deepEqual(seen,['HOLD','READY']);assert((await lstat(socketPath)).isSocket());
 }finally{await supervisor.close();await old.close();await rm(dir,{recursive:true,force:true});}
});
test('unsafe file is never removed or retried',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'sport-supervisor-'));await chmod(dir,0o700);
 const socketPath=join(dir,'read.sock');await writeFile(socketPath,'sentinel');
 let calls=0;const supervisor=createPersonalSupervisor({delayMs:10,start:async()=>{calls++;const b=createPersonalBridge({socketPath,port:{},readToken:()=> 'a'.repeat(64)});await b.start();return b;}});
 try{await supervisor.start();await wait(40);assert.equal(calls,1);assert((await lstat(socketPath)).isFile());}
 finally{await supervisor.close();await rm(dir,{recursive:true,force:true});}
});
test('shutdown cancels pending retry',async()=>{
 let calls=0;const s=createPersonalSupervisor({delayMs:10,start:async()=>{calls++;throw Object.assign(Error('occupied'),{code:'SOCKET_OCCUPIED'});}});
 await s.start();await s.close();await wait(40);assert.equal(calls,1);
});
