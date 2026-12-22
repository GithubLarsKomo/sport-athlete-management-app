import {GarminError} from '../domain/garmin-fit-archive.mjs';
import {planWellnessWindow,wellnessDateValid,WELLNESS_FAMILIES,WELLNESS_ENRICHMENT_FAMILIES,wellnessDays,validWellnessScalarGroup,confirmedWeightField,shiftWellnessDate} from '../domain/garmin-wellness-history.mjs';

const blocked=reason=>({status:'BLOCKED',reason});
const hold=reason=>({status:'HOLD',reason});
const pass=extra=>({status:'PASS',...extra});
const code=e=>e instanceof GarminError&&/^[A-Z][A-Z0-9_]{0,63}$/.test(e.code)?e.code:'WELLNESS_UNEXPECTED';
const validOwner=id=>typeof id==='string'&&/^[A-Za-z0-9_.:@-]{1,64}$/.test(id);

function validObservation(row,window,weightGramsConfirmed){
  return validWellnessScalarGroup(row,{weightGramsConfirmed})&&wellnessDateValid(row.date)&&row.date>=window.from&&row.date<=window.to;
}

// Existing shared Garmin operation lock; a single bounded window in one DB
// transaction. Remote calls are reads. A provider failure commits only HOLD,
// never partial observations or a cursor advance.
export async function runWellnessImport({db,athleteId,mode,start,target,families,weightGramsConfirmed=false,enabled=false,clientFactory,today=new Date().toISOString().slice(0,10)}){
  if(!enabled)return blocked('WELLNESS_DISABLED');
  if(!validOwner(athleteId)||!['history','daily','inspect','enrich'].includes(mode))return blocked('WELLNESS_OWNER_OR_MODE');
  const supplement=mode==='inspect'||mode==='enrich';
  if(supplement&&(!Array.isArray(families)||!families.length||new Set(families).size!==families.length||families.some(f=>!WELLNESS_ENRICHMENT_FAMILIES.includes(f))))return blocked('WELLNESS_FAMILY');
  const selected=supplement?families:WELLNESS_FAMILIES;
  try{
    const locked=await db.withGarminExclusive(athleteId,async conn=>{
      // Hold the existing advisory lock during remote reads, not athlete rows:
      // normal Journal requests can still resolve the owner during a backfill.
      async function context(forUpdate=false){
        const suffix=forUpdate?' FOR UPDATE':'';
        const [active]=await conn.query('SELECT id,created_at FROM athletes WHERE id=? AND active=TRUE'+suffix,[athleteId]);
        if(!active)return {active:null};
        const [binding]=await conn.query('SELECT profile_fingerprint,bound_at,sync_state,sync_claim,sync_hold_reason,sync_state_changed_at FROM garmin_personal_bindings WHERE athlete_id=?'+suffix,[athleteId]);
        const [activity]=await conn.query("SELECT cursor_value FROM activity_import_cursors WHERE athlete_id=? AND provider='garmin' AND cursor_key='history_window_v1'"+suffix,[athleteId]);
        const [state]=await conn.query('SELECT first_date::text,through_date::text,state,hold_reason,updated_at FROM garmin_wellness_sync WHERE athlete_id=?'+suffix,[athleteId]);
        return {active,binding,activity,state};
      }
      const before=await context();
      const {active,binding,activity}=before;
      if(!active)return blocked('WELLNESS_OWNER_INACTIVE');
      if(!binding||!['disabled','ready'].includes(binding.sync_state)||binding.sync_claim!==null||binding.sync_hold_reason!==null)return blocked('WELLNESS_ACTIVITY_STATE');
      if(mode==='daily'&&binding.sync_state!=='ready')return blocked('WELLNESS_ACTIVITY_NOT_ARMED');
      let cp;try{cp=JSON.parse(activity?.cursor_value);}catch{return blocked('WELLNESS_ACTIVITY_CHECKPOINT');}
      if(cp?.version!==1||!wellnessDateValid(cp.first)||!wellnessDateValid(cp.through)||cp.first>cp.through||cp.through>=today)return blocked('WELLNESS_ACTIVITY_CHECKPOINT');
      const fingerprint=String(binding.profile_fingerprint).trim();
      if(!/^[a-f0-9]{64}$/.test(fingerprint))return blocked('WELLNESS_BINDING_INVALID');
      let state=before.state;
      if(state?.state==='hold')return blocked('WELLNESS_HOLD');
      if(!state&&(mode==='daily'||supplement))return blocked('WELLNESS_BOOTSTRAP_REQUIRED');
      let window;
      try{
        if(supplement){
          if(!state?.through_date||!wellnessDateValid(start)||!wellnessDateValid(target)||start<state.first_date||target>state.through_date||target>shiftWellnessDate(today,-2))return blocked('WELLNESS_ENRICHMENT_RANGE');
          wellnessDays(start,target);
          window={from:start,to:target};
        }else window=planWellnessWindow({first:state?.first_date??start,through:state?.through_date??null,mode,start,target,today});
      }
      catch(e){return blocked(code(e));}
      if(!window)return pass({complete:true,windows:0});
      let fetched,providerFailure;
      try{
        const client=await clientFactory();
        if(await client.accountFingerprint(cp.through)!==fingerprint)throw new GarminError('WELLNESS_ACCOUNT_MISMATCH');
        fetched=await client.readWellnessDaily({...window,families:selected,weightGramsConfirmed});
        if(fetched?.status!=='PASS')throw new GarminError(/^[A-Z][A-Z0-9_]{0,63}$/.test(fetched?.reason??'')?fetched.reason:'WELLNESS_PROVIDER_HOLD');
        const dates=wellnessDays(window.from,window.to),expected=new Set(dates.flatMap(date=>selected.map(f=>date+'|'+f)));
        for(const row of fetched.coverage??[]){
          if(!expected.delete(row.date+'|'+row.family)||!['DATA','NO_CONTENT','NOT_FOUND','NO_DATED_DATA'].includes(row.status))throw new GarminError('WELLNESS_COVERAGE_INVALID');
        }
        if(expected.size||!Array.isArray(fetched.observations))throw new GarminError('WELLNESS_COVERAGE_INVALID');
        const keys=new Set(),covered=new Set(fetched.coverage.filter(c=>c.status==='DATA').map(c=>c.date+'|'+c.family));
        for(const row of fetched.observations){
          if(!validObservation(row,window,weightGramsConfirmed)||!covered.has(row.date+'|'+row.family))throw new GarminError('WELLNESS_NORMALIZED_INVALID');
          const k=[row.date,row.family,row.variant,row.field].join('|');
          if(keys.has(k))throw new GarminError('WELLNESS_NORMALIZED_DUPLICATE');
          keys.add(k);
        }
      }catch(e){providerFailure=code(e);}
      // Re-check the binding and checkpoint under row locks immediately before
      // any write; deletion/rebinding during the provider call cannot resurrect data.
      if(JSON.stringify(await context(true))!==JSON.stringify(before))return hold('WELLNESS_CONTEXT_CHANGED');
      if(supplement&&providerFailure)return hold(providerFailure);
      if(!state){
        await conn.query('INSERT INTO garmin_wellness_sync(athlete_id,first_date) VALUES (?,?)',[athleteId,start]);
        state={first_date:start,through_date:null};
      }
      if(providerFailure){
        await conn.query("UPDATE garmin_wellness_sync SET state='hold',hold_reason=?,updated_at=CURRENT_TIMESTAMP WHERE athlete_id=?",[providerFailure,athleteId]);
        return hold(providerFailure);
      }
      let values=0,changed=0,preserved=0;
      const field_counts=new Map();
      for(const row of fetched.observations){
        const key=row.family+'|'+row.variant+'|'+row.field;
        field_counts.set(key,(field_counts.get(key)||0)+1);
      }
      for(const row of fetched.observations){
        const key=[athleteId,row.date,row.family,row.variant,row.field];
        const old=await conn.query('SELECT value,metric_code,unit FROM garmin_wellness_observations WHERE athlete_id=? AND local_date=? AND family=? AND variant=? AND source_field=? ORDER BY value',key);
        values+=row.values.length;
        if(supplement&&old.length){preserved++;continue;}
        if(JSON.stringify(old.map(x=>[Number(x.value),x.metric_code,x.unit]))===JSON.stringify(row.values.map(v=>[v,row.metric,row.unit])))continue;
        if(supplement&&mode==='inspect'){changed++;continue;}
        await conn.query('DELETE FROM garmin_wellness_observations WHERE athlete_id=? AND local_date=? AND family=? AND variant=? AND source_field=?',key);
        for(const v of row.values)await conn.query('INSERT INTO garmin_wellness_observations(athlete_id,local_date,family,variant,source_field,metric_code,unit,value) VALUES (?,?,?,?,?,?,?,?)',[...key,row.metric,row.unit,v]);
        changed++;
      }
      if(supplement){
        // Supplement is insert-only by exact field group; keep existing coverage
        // and both cursors unchanged. Inspection does not write.
        return pass({mode,from:window.from,through:window.to,scalar_values:values,
          [mode==='inspect'?'would_add_fields':'added_fields']:changed,preserved_fields:preserved,
          field_days:Object.fromEntries([...field_counts].sort(([a],[b])=>a.localeCompare(b))),
          pending_weight_fields:(fetched.pending_weight_fields??[]).filter(confirmedWeightField),
          invalid_fields:fetched.invalid??0,undated_fields:fetched.undated??0});
      }
      for(const c of fetched.coverage)await conn.query('INSERT INTO garmin_wellness_coverage(athlete_id,local_date,family,status) VALUES (?,?,?,?) ON CONFLICT(athlete_id,local_date,family) DO UPDATE SET status=EXCLUDED.status,checked_at=CURRENT_TIMESTAMP',[athleteId,c.date,c.family,c.status]);
      const through=state.through_date&&state.through_date>window.to?state.through_date:window.to;
      await conn.query("UPDATE garmin_wellness_sync SET through_date=?,state='ready',hold_reason=NULL,updated_at=CURRENT_TIMESTAMP WHERE athlete_id=?",[through,athleteId]);
      const coverage_by_family=Object.fromEntries(WELLNESS_FAMILIES.map(f=>[f,{data:0,no_content:0,not_found:0,no_dated_data:0}]));
      for(const row of fetched.coverage)coverage_by_family[row.family][row.status.toLowerCase()]++;
      return pass({from:window.from,through,complete:mode==='history'&&through>=target,windows:1,scalar_values:values,changed_fields:changed,coverage_rows:fetched.coverage.length,coverage_by_family,invalid_fields:fetched.invalid??0,undated_fields:fetched.undated??0});
    });
    return locked.acquired?locked.value:blocked('WELLNESS_LOCK_BUSY');
  }catch{return hold('WELLNESS_DB_OR_TRANSACTION_UNVERIFIED');}
}

export async function resumeWellnessHold({db,athleteId,reason,confirmed=false}){
  if(!confirmed||!validOwner(athleteId)||!/^[A-Z][A-Z0-9_]{0,63}$/.test(reason??''))return blocked('WELLNESS_RESUME_AUTHORIZATION');
  try{
    const locked=await db.withGarminExclusive(athleteId,async conn=>{
      const [active]=await conn.query('SELECT id FROM athletes WHERE id=? AND active=TRUE FOR UPDATE',[athleteId]);
      if(!active)return blocked('WELLNESS_OWNER_INACTIVE');
      const rows=await conn.query("UPDATE garmin_wellness_sync SET state='ready',hold_reason=NULL,updated_at=CURRENT_TIMESTAMP WHERE athlete_id=? AND state='hold' AND hold_reason=? RETURNING athlete_id",[athleteId,reason]);
      return rows.length===1?pass({resumed:true}):blocked('WELLNESS_HOLD_CHANGED');
    });
    return locked.acquired?locked.value:blocked('WELLNESS_LOCK_BUSY');
  }catch{return hold('WELLNESS_DB_OR_TRANSACTION_UNVERIFIED');}
}
