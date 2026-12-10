import { createGarminClient } from '../src/domain/garmin-client.mjs';
import { GarminError } from '../src/domain/garmin-fit-archive.mjs';
let result;
try {
  if (process.argv.length!==2 || process.stdin.isTTY) throw new GarminError('KEY_STDIN_REQUIRED');
  const chunks=[]; let n=0;
  for await (const chunk of process.stdin) {
    n+=chunk.length;
    if(n>8192) throw new GarminError('KEY_INPUT_LIMIT');
    chunks.push(chunk);
  }
  const client=await createGarminClient(Buffer.concat(chunks).toString('utf8').trim());
  const ids=await client.listPage({limit:1});
  if(!ids.length) result={status:'HOLD',reason:'EMPTY_ACTIVITY_LIST'};
  else {
    const activity=await client.downloadFit(ids[0]);
    result={status:'PASS',listed:1,downloaded:1,decoded:1,identity:typeof activity.rawSha256==='string'?'PASS':'FAIL'};
  }
} catch(e) { result={status:'FAIL',reason:e instanceof GarminError?e.code:'UNEXPECTED'}; }
console.log(JSON.stringify(result));
console.log('GARMIN_G1A='+result.status);
process.exitCode=result.status==='PASS'?0:result.status==='HOLD'?2:1;
