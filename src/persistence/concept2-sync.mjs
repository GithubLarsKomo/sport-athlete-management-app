import {fetchConcept2Results} from '../domain/concept2-client.mjs';
import {normalizeConcept2Result} from '../domain/activity-import.mjs';
const fail=(code,statusCode=409)=>{throw Object.assign(new Error(code),{statusCode});};
const cursorTime=d=>d.toISOString().slice(0,19).replace('T',' ');
const timestampMs=v=>v instanceof Date?v.getTime():Date.parse(v);
function parseCursor(value){
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\d(?: \d\d:\d\d:\d\d)?$/.test(value))fail('concept2_cursor_invalid',400);
  const full=value.length===10?value+' 00:00:00':value;
  const date=new Date(full.replace(' ','T')+'Z');
  if(!Number.isFinite(date.getTime())||cursorTime(date)!==full)fail('concept2_cursor_invalid',400);
  return date.getTime();
}
export async function runConcept2Sync({db,createRepository,athleteId,actor=athleteId,config,mode='manual',explicitFrom=null,fetchResults=fetchConcept2Results,now=()=>new Date()}){
  if(!config?.accessToken||config.athleteId!==athleteId)fail('concept2_not_linked_to_athlete',403);
  if(!['manual','probe','bootstrap','daily'].includes(mode))fail('concept2_mode_invalid',400);
  if(mode!=='manual'&&!/^[1-9]\d*$/.test(String(config.expectedUserId??'')))fail('concept2_owner_required',403);
  const result=await db.withConcept2Exclusive(athleteId,async conn=>{
    const repository=createRepository(conn);
    const active=await conn.query('SELECT id FROM athletes WHERE id=? AND active=TRUE',[athleteId]);
    if(active.length!==1)fail('concept2_owner_inactive',403);
    const started=now();
    const stored=await repository.getImportCursor(athleteId,'concept2');
    const old=stored?parseCursor(stored):null;
    if(old!==null&&old>started.getTime())fail('concept2_cursor_future');
    if(mode==='daily'&&(!stored||explicitFrom!==null))fail('concept2_bootstrap_required');
    if(mode==='bootstrap'&&stored)fail('concept2_already_bootstrapped');
    if(explicitFrom!==null){
      const requested=parseCursor(explicitFrom);
      if(requested>started.getTime()||(old!==null&&requested>old))fail('concept2_cursor_gap');
    }
    const results=await fetchResults({...config,updatedAfter:explicitFrom||stored||null});
    if(!Array.isArray(results)||results.length>12500)fail('concept2_result_limit');
    const normalized=[],issues={utc_or_duration:0,other_invalid:0,changed_source:0,legacy_timestamp:0};
    for(const row of results){
      let incoming;
      try{incoming=normalizeConcept2Result(row);}catch(e){
        if(['concept2_utc_end_required','concept2_duration_unqualified'].includes(e.message))issues.utc_or_duration++;
        else issues.other_invalid++;
        continue;
      }
      normalized.push(incoming);
    }
    // Serialize the short DB write phase with ordinary file ingestion.
    if(mode!=='probe'){
      const owner=await conn.query('SELECT id FROM athletes WHERE id=? AND active=TRUE FOR UPDATE',[athleteId]);
      if(owner.length!==1)fail('concept2_owner_inactive',403);
    }
    for(const incoming of normalized){
      const [oldSource]=await conn.query("SELECT raw_sha256,source_started_at,source_ended_at FROM activity_sources WHERE athlete_id=? AND provider='concept2' AND external_activity_id=?",[athleteId,incoming.externalActivityId]);
      if(!oldSource)continue;
      if(String(oldSource.raw_sha256).trim()!==incoming.rawSha256)issues.changed_source++;
      if(timestampMs(oldSource.source_started_at)!==timestampMs(incoming.startedAt)||timestampMs(oldSource.source_ended_at)!==timestampMs(incoming.endedAt))issues.legacy_timestamp++;
    }
    const hasIssues=Object.values(issues).some(Boolean);
    if(mode==='probe'||hasIssues)return {status:hasIssues?'HOLD':'PASS',fetched:results.length,qualified:normalized.length,issues,checkpoint_present:!!stored,cursor_advanced:false};
    const dispositions={created:0,auto_merged:0,exact_duplicate:0,review:0};
    // All writes and the cursor share the outer transaction; any exception rolls back all.
    for(const incoming of normalized){
      const imported=await repository.ingestActivity(athleteId,incoming,actor);
      if(!Object.hasOwn(dispositions,imported.disposition))fail('concept2_disposition_invalid');
      dispositions[imported.disposition]++;
    }
    const overlap=Math.max(old??0,started.getTime()-120000);
    await repository.setImportCursor(athleteId,'concept2',cursorTime(new Date(overlap)));
    return {status:'PASS',fetched:results.length,dispositions,failures:[],cursor_advanced:true};
  });
  if(!result.acquired)fail('concept2_sync_busy');
  return result.value;
}
