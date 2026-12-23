// Read-only offline qualification of one actual RP3 export; no DB or network.
import {open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {basename,extname} from 'node:path';
import {normalizeFileImport} from '../src/domain/activity-import.mjs';
let result,fd;
try{
  const file=process.argv[2],format=extname(file||'').slice(1).toLowerCase();
  if(process.argv.length!==3||!['json','csv','tcx'].includes(format))throw Error('RP3_FORMAT');
  fd=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  const stat=await fd.stat();
  if(!stat.isFile()||stat.size<1||stat.size>12*1024*1024)throw Error('RP3_SIZE');
  const buffer=Buffer.alloc(stat.size+1);
  const {bytesRead}=await fd.read(buffer,0,buffer.length,0);
  if(bytesRead!==stat.size||(await fd.stat()).size!==stat.size)throw Error('RP3_FILE_CHANGED');
  const content=new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,bytesRead));
  const n=await normalizeFileImport({provider:'rp3',format,filename:basename(file),content});
  const required={timestamp:!!n.startedAt,duration:Number.isFinite(n.durationS)&&n.durationS>0,distance:Number.isFinite(n.distanceM)&&n.distanceM>0};
  result={status:Object.values(required).every(Boolean)?'PARSED':'HOLD',format,required,
    samples:n.samples?.length||0,intervals:n.intervals?.length||0,
    fields:{power:Number.isFinite(n.summary?.avg_power_w),heart_rate:Number.isFinite(n.summary?.avg_hr_bpm),stroke_rate:Number.isFinite(n.summary?.stroke_rate_spm)}};
}catch(e){result={status:'HOLD',reason:/^RP3_[A-Z_]+$/.test(String(e.message))?e.message:'RP3_PARSE_FAILED'};}
finally{if(fd)await fd.close();}
console.log(JSON.stringify(result));
console.log('RP3_EXPORT_PROBE='+result.status);
process.exitCode=result.status==='PARSED'?0:1;
