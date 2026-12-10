import {open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {GarminError} from './garmin-fit-archive.mjs';
const fail=code=>{throw new GarminError(code);};
export const productionKeyPath='/run/secrets/garmin-personal-api-key';

// Read only after the DB claim. Linux container, dedicated read-only bind mount,
// owned by effective user, exact 0400 permissions, no symlinks or special files.
export async function readProductionGarminKey(path=productionKeyPath){
  let handle;
  try {
    handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const st=await handle.stat();
    if(!st.isFile()||st.uid!==process.getuid()||(st.mode&0o777)!==0o400||st.size<1||st.size>8192)fail('KEY_FILE_POLICY');
    const buf=Buffer.alloc(8193);
    let offset=0;
    while(offset<buf.length){
      const {bytesRead}=await handle.read(buf,offset,buf.length-offset,offset);
      if(!bytesRead)break;offset+=bytesRead;
    }
    if(offset!==st.size||offset>8192)fail('KEY_FILE_POLICY');
    const value=buf.subarray(0,offset).toString('utf8').trim();
    buf.fill(0);
    if(!/^[\x21-\x7e]{1,4096}$/.test(value))fail('KEY_INVALID');
    return value;
  }catch(e){if(e instanceof GarminError)throw e;fail('KEY_FILE_UNAVAILABLE');}
  finally{if(handle)await handle.close().catch(()=>{});}
}
