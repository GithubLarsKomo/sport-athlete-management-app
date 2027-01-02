// Local operator runner: reads two private regular files, never writes/imports.
import {open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {buildRp3PairedImportCandidate,compareRp3PrivateOracle} from '../src/domain/rp3-paired-import-candidate.mjs';
async function read(path,max){
 let fd;
 try{
  fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  const a=await fd.stat();
  if(!a.isFile()||a.size<1||a.size>max)throw Error('RP3_FILE_SIZE');
  const bytes=Buffer.alloc(a.size+1);let offset=0;
  while(offset<bytes.length){const {bytesRead}=await fd.read(bytes,offset,bytes.length-offset,offset);if(!bytesRead)break;offset+=bytesRead;}
  const b=await fd.stat();
  if(offset!==a.size||a.size!==b.size||a.mtimeMs!==b.mtimeMs||a.ctimeMs!==b.ctimeMs)throw Error('RP3_FILE_CHANGED');
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,offset)));
 }finally{if(fd)await fd.close();}
}
let result={status:'HOLD'};
try{
 if(process.argv.length!==4||process.env.RP3_PRIVATE_ACCEPTANCE_CONFIRM!=='LOCAL_READ_ONLY')throw Error('RP3_ACCEPTANCE_GUARD');
 const ownerText=process.env.RP3_EXPECTED_OWNER_ID??'';
 if(!/^[1-9]\d*$/.test(ownerText)||!Number.isSafeInteger(Number(ownerText)))throw Error('RP3_OWNER_REQUIRED');
 const candidate=await buildRp3PairedImportCandidate(await read(process.argv[2],12*1024*1024),Number(ownerText));
 result=compareRp3PrivateOracle(candidate,await read(process.argv[3],65536));
}catch(e){result={status:'HOLD',reason:/^RP3_[A-Z_]+$/.test(String(e?.message))?e.message:'RP3_ACCEPTANCE_FAILED',canonical_import_allowed:false,provider_authorization_verified:false};}
console.log(JSON.stringify(result));console.log('RP3_PAIRED_PRIVATE_ACCEPTANCE='+result.status);process.exitCode=result.status==='PASS_PRIVATE_FORMAT'?0:1;
