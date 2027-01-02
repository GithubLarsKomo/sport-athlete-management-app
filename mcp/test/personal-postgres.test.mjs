import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,chmod,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createDatabase } from '../../src/persistence/db.mjs';
import { loadMigrations,ledgerDDL,migrationLock } from '../../src/persistence/migration-source.mjs';
import { createPersonalAppPort } from '../../src/mcp-personal-port.mjs';
import { reviewedDigest,listPersonalReviewCandidates } from '../../src/persistence/mcp-personal-repository.mjs';
import { createPersonalBridge,createPersonalBridgeClient } from '../personal-bridge.mjs';
import { validatePersonalPolicy } from '../personal-policy.mjs';
import { startPersonalRuntime } from '../../src/mcp-personal-runtime.mjs';
import { outputSchema,TOOLS,listTools,shiftDate } from '../catalog.mjs';

const adminUrl=process.env.MCP_FIXTURE_DATABASE_URL;
const expectedAdmin='postgresql://mcp_fixture:mcp_fixture_ci@127.0.0.1:5432/mcp_fixture';
const qualificationUrl='postgresql://mcp_fixture:mcp_fixture_ci@127.0.0.1:5432/mcp_personal_fixture';
const owner='synthetic-personal-owner',athlete='synthetic-personal-athlete',other='synthetic-other-athlete',otherSub='synthetic-other-owner';
const day='2026-12-21',today='2026-12-22',at=day+'T10:00:00Z',fixedClock=()=>new Date(today+'T12:00:00Z');
const token='a'.repeat(64),privateNote='private-note-never-export';
const range={from:'2026-12-20',through:day};
const args={sport_get_status:{},sport_get_today:{},sport_get_training_week:{from:day},sport_get_week_comparison:{from:day},sport_list_activities:{...range,limit:10},sport_get_checkin:{},sport_get_wellness:range,sport_get_wellness_analytics:{days:7,through:day},sport_list_performance_tests:{...range,limit:10},sport_get_adaptation_history:{limit:10},sport_get_specialist_artifacts:{layer:'P1'},sport_get_goals:{}};
const series={family:'daily_summary',variant:'default',source_field:'restingHeartRate',metric_code:'resting_hr',unit:'bpm'};
function policy(){return {version:1,enabled:true,release_id:'fixture-release',owner_subject:owner,athlete_id:athlete,approval_ref:'synthetic-review',approved_tools:Object.keys(TOOLS).filter(x=>x!=='sport_get_status'),local_classes:['local_plan','local_goal','owner_checkin'],activity_providers:['manual','garmin'],wellness_series:[series],wellness_coverage_families:[series.family],reviewed_digests:[]};}
const rejectCode=(fn,code)=>assert.rejects(fn,e=>e.code===code);

test('personal policy requires exact owner, explicit scoped release and reviewed sources',()=>{
 assert.throws(()=>validatePersonalPolicy({...policy(),enabled:false}),e=>e.code==='DISABLED');
 assert.throws(()=>validatePersonalPolicy({...policy(),approved_tools:['sport_get_status']}),e=>e.code==='DISABLED');
 assert.throws(()=>validatePersonalPolicy({...policy(),activity_providers:['unknown']}),e=>e.code==='DISABLED');
 assert.throws(()=>validatePersonalPolicy({...policy(),unexpected:true}),e=>e.code==='DISABLED');
 assert.equal(validatePersonalPolicy(policy()).owner_subject,owner);
 assert.equal(validatePersonalPolicy(policy()).recovery_access,'none');
 assert.throws(()=>validatePersonalPolicy({...policy(),recovery_access:'write'}),e=>e.code==='DISABLED');
});
test('production runtime is disabled by default and rejects preview/incorrect deployment before socket creation',async()=>{
 assert.equal(await startPersonalRuntime({config:{},db:null,env:{}}),null);
 await assert.rejects(startPersonalRuntime({config:{nodeEnv:'production',auth:{mode:'proxy',ownerSubject:owner},personal:{enabled:true,preview:true},appStatus:'active'},db:null,env:{SAM_MCP_PERSONAL_ENABLED:'true'}}),/prerequisites/);
});
test('full migrated PostgreSQL: actual twelve source reads through private socket and official stdio SDK, isolated owner and revocation',{skip:!adminUrl,timeout:90000},async()=>{
 assert.equal(adminUrl,expectedAdmin,'only disposable CI database permitted');
 const admin=createDatabase({db:{url:adminUrl,poolMax:1}});
 try{await admin.query('CREATE DATABASE mcp_personal_fixture');}finally{await admin.close();}
 const db=createDatabase({db:{url:qualificationUrl,poolMax:4}});
 const state={enabled:true,appStatus:'active',preview:false,maintenance:false};
 let currentPolicy=policy(),currentToken=token,bridge,client;
 const dir=await mkdtemp(join(tmpdir(),'sport-mcp-personal-'));await chmod(dir,0o700);
 const socketPath=join(dir,'read.sock');
 let readOnlyChecks=0,afterReadHook=null;
 const checkedDb={transaction:fn=>db.transaction(async tx=>fn({query:async(sql,params)=>{
  const rows=await tx.query(sql,params);
  if(sql.startsWith('SET TRANSACTION')){
   const [r]=await tx.query('SHOW transaction_read_only');assert.equal(r.transaction_read_only,'on');readOnlyChecks++;
  }
  if(afterReadHook&&sql.startsWith('SELECT goal_type')){const hook=afterReadHook;afterReadHook=null;await hook();}
  return rows;
 }}))};
 try{
  await db.query(ledgerDDL);
  const migrations=await loadMigrations(fileURLToPath(new URL('../../migrations/postgresql/',import.meta.url)));
  for(const m of migrations)await db.transaction(async tx=>{await tx.query(migrationLock);for(const statement of m.statements)await tx.query(statement);await tx.query('INSERT INTO schema_migrations (migration_name,sha256) VALUES (?,?)',[m.name,m.digest]);});
  assert(migrations.some(m=>m.name==='014_garmin_wellness.sql'));
  const q=(s,p=[])=>db.query(s,p),j=x=>JSON.stringify(x);
  for(const [a,sub] of [[athlete,owner],[other,otherSub]]){
   await q('INSERT INTO athletes(id,auth_subject) VALUES (?,?)',[a,sub]);
   await q("INSERT INTO app_principals(auth_subject,role,athlete_id,active) VALUES (?,'athlete',?,true)",[sub,a]);
   await q("INSERT INTO goals(id,athlete_id,goal_type,description,target_value,target_unit,target_date) VALUES (?,?,'performance',?,?, 's','2027-03-01')",[a+'-goal',a,privateNote,a===athlete?420:999999]);
   await q('INSERT INTO garmin_personal_bindings(athlete_id,profile_fingerprint) VALUES (?,?)',[a,(a===athlete?'b':'c').repeat(64)]);
   await q('INSERT INTO garmin_wellness_sync(athlete_id,first_date,through_date) VALUES (?,?,?)',[a,'2026-11-17',day]);
   await q('INSERT INTO garmin_wellness_observations(athlete_id,local_date,family,variant,source_field,metric_code,unit,value) VALUES (?,?,?,?,?,?,?,?)',[a,day,...Object.values(series),a===athlete?52:999999]);
   await q("INSERT INTO garmin_wellness_coverage(athlete_id,local_date,family,status) VALUES (?,?,?,'DATA')",[a,day,series.family]);
   await q("INSERT INTO planned_sessions(id,athlete_id,local_date,planned_start,session_type,objective,planned_duration_min,planned_rpe,payload_json) VALUES (?,?,?,?, 'rowing',?, ?,3,?::text::jsonb)",[a+'-today',a,today,today+'T09:00:00Z',privateNote,a===athlete?45:999999,j({private:privateNote})]);
  }
  await q("INSERT INTO planned_sessions(id,athlete_id,local_date,planned_start,session_type,objective,planned_duration_min,planned_rpe,payload_json,status) VALUES ('fixture-plan',?,?,?,'rowing',?,45,3,?::text::jsonb,'completed')",[athlete,day,at,privateNote,j({private:privateNote})]);
  await q("INSERT INTO completed_sessions(id,athlete_id,planned_session_id,started_at,completed_at,duration_min,session_rpe,session_load,completion_status,payload_json) VALUES ('fixture-completion',?,'fixture-plan',?,?,45,3,135,'completed',?::text::jsonb)",[athlete,at,day+'T10:45:00Z',j({source_refs:['activity:fixture-activity'],comment:privateNote})]);
  await q("INSERT INTO activities(id,athlete_id,planned_session_id,completed_session_id,activity_type,started_at,duration_s,distance_m,canonical_source,canonical_summary_json) VALUES ('fixture-activity',?,'fixture-plan','fixture-completion','rowing',?,2700,9500,'manual',?::text::jsonb)",[athlete,at,j({distance_m:9500,private:privateNote})]);
  await q("INSERT INTO activity_sources(id,activity_id,athlete_id,provider,raw_sha256,summary_json,raw_payload_json) VALUES ('fixture-source','fixture-activity',?,'manual',?,?::text::jsonb,?::text::jsonb)",[athlete,'d'.repeat(64),j({distance_m:9500}),j({secret:privateNote})]);
  await q("INSERT INTO activities(id,athlete_id,activity_type,started_at,duration_s,distance_m,canonical_source) VALUES ('other-activity',?,'rowing',?,2700,999999,'manual')",[other,at]);
  await q("INSERT INTO activity_sources(id,activity_id,athlete_id,provider,raw_sha256) VALUES ('other-source','other-activity',?,'manual',?)",[other,'e'.repeat(64)]);
  await q("INSERT INTO daily_checkins(id,athlete_id,local_date,payload_json) VALUES ('fixture-checkin',?,?,?::text::jsonb)",[athlete,today,j({local_date:today,sleep_duration_min:420,sleep_quality_1_5:4,fatigue_1_5:2,soreness_1_5:null,stress_1_5:2,motivation_1_5:4,pain_0_10:null,comment:privateNote})]);
  await q("INSERT INTO audit_log(athlete_id,actor_subject,event_type,entity_type,entity_id,details_json) VALUES (?,?,'checkin.saved','daily_checkin',?,'{}'::jsonb)",[athlete,owner,today]);
  for(let i=1;i<=28;i++)await q('INSERT INTO garmin_wellness_observations(athlete_id,local_date,family,variant,source_field,metric_code,unit,value) VALUES (?,?,?,?,?,?,?,?)',[athlete,shiftDate(day,-i),...Object.values(series),50]);
  await q("INSERT INTO performance_tests(id,athlete_id,protocol_id,protocol_version,protocol_source,protocol_snapshot_json,modality,status,scheduled_at,performed_at,device,result_json,planned_by_subject,performed_by_subject) VALUES ('fixture-test',?,'rowerg-2000m',1,'built_in',?::text::jsonb,'rowerg','performed',?,?,?,?::text::jsonb,?,?)",[athlete,j({protocol_kind:'fixed_effort'}),at,at,'fixture-device',j({metrics:{duration_s:{value:440,unit:'s',measurement_class:'measured',source_ref:privateNote}}}),owner,owner]);
  const decision={adaptation_decision_id:'fixture-decision',generated_at:at,decision_level:'acute',action:'review_required',safety_state:'YELLOW',rationale:privateNote};
  await q("INSERT INTO adaptation_decisions(id,athlete_id,decision_level,action,safety_state,trigger_text,input_snapshot_json,decision_json,rationale,confidence,engine_version,applied_at) VALUES ('fixture-decision',?,'acute','review_required','YELLOW',?,?::text::jsonb,?::text::jsonb,?,0.8,'fixture',?)",[athlete,privateNote,j({private:privateNote}),j(decision),privateNote,at]);
  for(const [id,type] of [['fixture-p1','endurance_plan'],['fixture-p2','environment_adjustment'],['fixture-excluded','performance_psychology_plan']])await q('INSERT INTO specialist_artifacts(id,athlete_id,artifact_type,artifact_version,generated_at,payload_json,created_by_subject) VALUES (?,?,?,1,?,?::text::jsonb,?)',[id,athlete,type,at,j({private:privateNote}),owner]);
  const [completion]=await q("SELECT id,athlete_id,started_at,completed_at,duration_min,completion_status,payload_json FROM completed_sessions WHERE id='fixture-completion'");
  const [assessment]=await q("SELECT id,athlete_id,protocol_id,protocol_version,protocol_snapshot_json,modality,status,scheduled_at,performed_at,device,result_json,performed_by_subject FROM performance_tests WHERE id='fixture-test'");
  const [decisionRow]=await q("SELECT id,athlete_id,decision_json,input_snapshot_json,applied_at FROM adaptation_decisions WHERE id='fixture-decision'");
  const specialist=await q("SELECT id,athlete_id,artifact_type,artifact_version,generated_at,payload_json,provenance_json,reasoning_run_id FROM specialist_artifacts WHERE id IN ('fixture-p1','fixture-p2')");
  currentPolicy.reviewed_digests=[reviewedDigest('completion',completion),reviewedDigest('assessment',assessment),reviewedDigest('decision',decisionRow),...specialist.map(r=>reviewedDigest('specialist',r))];
  const inventory=await db.transaction(async tx=>{await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');return listPersonalReviewCandidates(tx,{subject:owner,athleteId:athlete});});
  assert.deepEqual(Object.values(inventory.candidates).flatMap(x=>x.rows.map(r=>r.digest)).sort(),currentPolicy.reviewed_digests.slice().sort());
  assert(!JSON.stringify(inventory).includes(privateNote));assert(!JSON.stringify(inventory).includes(other));
  assert.equal(inventory.wellness_series[0].metric_code,series.metric_code);
  for(const [id,type,start,duration,hash] of [['group-parent','indoor_rowing','08:00:00',3600,'1'],['group-segment','fitnessequipment','08:10:00',600,'2']]){
   await q("INSERT INTO activities(id,athlete_id,activity_type,started_at,duration_s,canonical_source) VALUES (?,?,?,?,?,'garmin')",[id,athlete,type,day+'T'+start+'Z',duration]);
   await q("INSERT INTO activity_sources(id,activity_id,athlete_id,provider,raw_sha256) VALUES (?,?,?,'garmin',?)",[id+'-source',id,athlete,hash.repeat(64)]);
  }
  // Invented multi-provider fixtures in a separate date partition.
  const multiDay=shiftDate(day,-3),conflictDay=shiftDate(day,-4);
  const multiFixtures=[
   ['multi-parent',multiDay,'garmin','indoor_rowing','10:00:00',3600,12000,'3'],
   ['multi-g1',multiDay,'garmin','fitnessequipment','10:05:00',600,2000,'4'],
   ['multi-c2',multiDay,'concept2','indoor_rowing','10:05:00.500',600,2000.01,'5'],
   ['multi-g2',multiDay,'garmin','fitnessequipment','10:20:00',900,3000,'6'],
   ['multi-rp3',multiDay,'rp3','indoor_rowing','10:20:00',900,3000,'7'],
   ['conflict-g',conflictDay,'garmin','indoor_rowing','11:00:00',1800,6000,'8'],
   ['conflict-e',conflictDay,'concept2','indoor_rowing','11:00:00',1800,6400,'9']
  ];
  for(const [id,date,provider,type,start,duration,distance,hash] of multiFixtures){
   await q('INSERT INTO activities(id,athlete_id,activity_type,started_at,duration_s,distance_m,canonical_source) VALUES (?,?,?,?,?,?,?)',[id,athlete,type,date+'T'+start+'Z',duration,distance,provider]);
   await q('INSERT INTO activity_sources(id,activity_id,athlete_id,provider,raw_sha256) VALUES (?,?,?,?,?)',[id+'-source',id,athlete,provider,hash.repeat(64)]);
  }
  const baseline=await q("SELECT (SELECT count(*) FROM athletes) AS athletes,(SELECT count(*) FROM planned_sessions) AS plans,(SELECT count(*) FROM activities) AS activities,(SELECT count(*) FROM audit_log) AS audit,(SELECT count(*) FROM goals) AS goals");
  const port=createPersonalAppPort({db:checkedDb,ownerSubject:owner,readPolicy:()=>currentPolicy,state:()=>state,clock:fixedClock,mode:'qualification'});
  bridge=createPersonalBridge({socketPath,port,readToken:()=>currentToken,mode:'qualification'});await bridge.start();
  const local=createPersonalBridgeClient({socketPath,readToken:()=>token,mode:'qualification'});
  const unauthorized=createPersonalBridgeClient({socketPath,readToken:()=>'f'.repeat(64),mode:'qualification'});
  await rejectCode(()=>unauthorized.call('sport_get_status',{}),'UNAUTHORIZED');
  const wrongMode=createPersonalBridgeClient({socketPath,readToken:()=>token,mode:'personal'});
  await rejectCode(()=>wrongMode.call('sport_get_status',{}),'SOURCE_SCHEMA_INVALID');
  // Official SDK launches a separate stdio facade process; no DB or provider credential in child env.
  client=new Client({name:'personal-qualified-sdk',version:'1'});
  const child=fileURLToPath(new URL('./personal-stdio-fixture.mjs',import.meta.url));
  await client.connect(new StdioClientTransport({command:process.execPath,args:[child,socketPath,token],env:{PATH:process.env.PATH??'/usr/bin:/bin'}}));
  const tools=(await client.listTools()).tools;
  assert.deepEqual(tools.map(t=>t.name).sort(),listTools({mode:'qualification'}).map(t=>t.name).sort());
  const out={};
  for(const [name,input] of Object.entries(args)){
   const r=await client.callTool({name,arguments:input});
   assert.notEqual(r.isError,true,name+': '+JSON.stringify(r.content));
   assert(outputSchema(name,{mode:'qualification'}).safeParse(r.structuredContent).success,name);
   assert.deepEqual(JSON.parse(r.content[0].text),r.structuredContent);
   assert.equal(r.structuredContent.provenance.source,'sport_journal_qualification');
   assert.equal(r.structuredContent.coverage.status,'data',name);
   assert.doesNotMatch(JSON.stringify(r.structuredContent),/private-note|synthetic-personal-owner|synthetic-personal-athlete|synthetic-other|999999|fixture-device|performance_psychology/);
   out[name]=r.structuredContent.data;
   console.log('PERSONAL_PG_TOOL='+name+':PASS');
  }
  assert.equal(out.sport_get_status.live_data,false);
  assert.equal(out.sport_get_today.planned_duration_min,45);
  assert.equal(out.sport_get_training_week.length,2);
  assert.equal(out.sport_get_week_comparison.find(r=>r.actual).actual.duration_min,45);
  assert.equal(out.sport_list_activities[0].distance_m,9500);
  assert.equal(out.sport_get_checkin.sleep_duration_min,420);
  assert.equal(out.sport_get_wellness.observations.find(r=>r.local_date===day).value,52);
  assert.equal(out.sport_get_wellness_analytics.latest_series[0].latest.reference.mean,50);
  const grouped=await client.callTool({name:'sport_list_activities',arguments:{...range,limit:10,view:'sessions'}});
  assert.notEqual(grouped.isError,true);assert.equal(grouped.structuredContent.data.length,2);
  assert.equal(grouped.structuredContent.data.find(x=>x.activity_type==='indoor_rowing').grouped_segments,1);
  assert.equal(out.sport_list_activities.length,3);
  const multiRange={from:multiDay,through:multiDay,limit:10};
  const priorPolicy=currentPolicy;
  for(const view of ['raw','sessions'])await rejectCode(()=>local.call('sport_list_activities',{...multiRange,view}),'SOURCE_NOT_APPROVED');
  currentPolicy={...priorPolicy,activity_providers:[...priorPolicy.activity_providers,'concept2']};
  await rejectCode(()=>local.call('sport_list_activities',{...multiRange,view:'sessions'}),'SOURCE_NOT_APPROVED');
  currentPolicy={...priorPolicy,activity_providers:[...priorPolicy.activity_providers,'concept2','rp3']};
  const multiRaw=await local.call('sport_list_activities',{...multiRange,view:'raw'});
  assert.equal(multiRaw.data.length,5);
  const multiGrouped=await client.callTool({name:'sport_list_activities',arguments:{...multiRange,view:'sessions'}});
  assert.notEqual(multiGrouped.isError,true,JSON.stringify(multiGrouped.content));
  assert.deepEqual(JSON.parse(multiGrouped.content[0].text),multiGrouped.structuredContent);
  assert.deepEqual(multiGrouped.structuredContent.coverage,{status:'data',truncated:false});
  assert.deepEqual(multiGrouped.structuredContent.data,[{...multiRaw.data.find(x=>x.duration_s===3600),grouped_segments:4}]);
  assert.deepEqual((await local.call('sport_list_activities',{...multiRange,view:'raw'})).data,multiRaw.data);
  const wider=await local.call('sport_list_activities',{from:multiDay,through:day,limit:10,view:'sessions'});
  assert.deepEqual(wider.data.filter(x=>x.started_at.startsWith(multiDay)),multiGrouped.structuredContent.data);
  const conflictRange={from:conflictDay,through:conflictDay,limit:10};
  const unresolved=await local.call('sport_list_activities',{...conflictRange,view:'sessions'});
  assert.deepEqual(unresolved.coverage,{status:'partial',truncated:false});
  assert.equal(unresolved.data.length,2);
  assert.deepEqual(unresolved.data,(await local.call('sport_list_activities',{...conflictRange,view:'raw'})).data);
  currentPolicy=priorPolicy;
  await rejectCode(()=>local.call('sport_list_activities',{...multiRange,view:'sessions'}),'SOURCE_NOT_APPROVED');
  console.log('PERSONAL_PG_MULTI_PROVIDER_SESSIONS=PASS');
  const selected=await client.callTool({name:'sport_get_wellness_analytics',arguments:{days:7,through:day,view:'summary',metric_codes:['resting_hr']}});
  assert.notEqual(selected.isError,true);assert.equal(selected.structuredContent.data.rows.length,0);
  assert.equal(selected.structuredContent.data.weekly_series[0].weeks[0].n,7);
  assert.equal(selected.structuredContent.data.weekly_series[0].weeks[0].mean,352/7);
  assert.equal(selected.structuredContent.data.latest_series[0].latest.reference.mean,50);
  assert.equal(out.sport_list_performance_tests[0].metrics[0].value,440);
  assert.equal(out.sport_get_adaptation_history[0].applied_at,new Date(at).toISOString());
  assert.equal(out.sport_get_specialist_artifacts[0].artifact_type,'endurance_plan');
  assert.equal((await local.call('sport_get_specialist_artifacts',{layer:'P2'})).data[0].artifact_type,'environment_adjustment');
  assert.equal(out.sport_get_goals[0].target_value,420);
  assert.deepEqual((await local.call('sport_list_activities',{from:'2026-11-01',through:'2026-11-02',limit:10})).data,[]);
  await rejectCode(()=>local.call('sport_get_today',{athlete_id:other}),'INVALID_ARGUMENTS');
  // A different athlete's current-day record must not leak into an empty owner snapshot.
  await q('INSERT INTO garmin_wellness_observations(athlete_id,local_date,family,variant,source_field,metric_code,unit,value) VALUES (?,?,?,?,?,?,?,?)',[other,today,...Object.values(series),999999]);
  const emptyToday=await local.call('sport_get_wellness',{from:today,through:today});
  assert.deepEqual(emptyToday.coverage,{status:'empty',truncated:false});assert.deepEqual(emptyToday.data.observations,[]);
  const missingToday=await local.call('sport_get_wellness_analytics',{days:7,through:today,metric_codes:['resting_hr']});
  assert.deepEqual(missingToday.coverage,{status:'partial',truncated:false});assert.equal(missingToday.data.latest_series[0].latest.value,null);
  await q('INSERT INTO garmin_wellness_observations(athlete_id,local_date,family,variant,source_field,metric_code,unit,value) VALUES (?,?,?,?,?,?,?,?)',[athlete,today,...Object.values(series),51]);
  await q("INSERT INTO garmin_wellness_coverage(athlete_id,local_date,family,status) VALUES (?,?,?,'DATA')",[athlete,today,series.family]);
  await q('UPDATE garmin_wellness_sync SET through_date=? WHERE athlete_id=?',[today,athlete]);
  const current=await client.callTool({name:'sport_get_wellness',arguments:{from:today,through:today}});
  assert.notEqual(current.isError,true,JSON.stringify(current.content));
  assert.deepEqual(current.structuredContent.coverage,{status:'partial',truncated:false});
  assert.deepEqual(current.structuredContent.data.observations.map(x=>x.value),[51]);
  assert.deepEqual(JSON.parse(current.content[0].text),current.structuredContent);
  const currentAnalytics=await client.callTool({name:'sport_get_wellness_analytics',arguments:{days:7,through:today,view:'full',metric_codes:['resting_hr']}});
  assert.notEqual(currentAnalytics.isError,true,JSON.stringify(currentAnalytics.content));
  assert.deepEqual(currentAnalytics.structuredContent.coverage,{status:'partial',truncated:false});
  assert.equal(currentAnalytics.structuredContent.data.latest_series[0].latest.value,51);
  const closedDefault=await local.call('sport_get_wellness_analytics',{days:7});
  assert.equal(closedDefault.range.through,day);assert.equal(closedDefault.coverage.status,'data');
  const tomorrow=shiftDate(today,1);
  await rejectCode(()=>local.call('sport_get_wellness',{from:today,through:tomorrow}),'INVALID_ARGUMENTS');
  await rejectCode(()=>local.call('sport_get_wellness_analytics',{days:7,through:tomorrow}),'INVALID_ARGUMENTS');
  const preCurrentPolicy=currentPolicy;currentPolicy={...currentPolicy,wellness_series:[]};
  await rejectCode(()=>local.call('sport_get_wellness',{from:today,through:today}),'SOURCE_NOT_APPROVED');
  await rejectCode(()=>local.call('sport_get_wellness_analytics',{days:7,through:today}),'SOURCE_NOT_APPROVED');
  currentPolicy=preCurrentPolicy;
  console.log('PERSONAL_PG_CURRENT_DAY_WELLNESS=PASS');
  await rejectCode(()=>local.call('sport_get_specialist_artifacts',{layer:'P2',type:'endurance_plan'}),'ARTIFACT_CLASS_DISABLED');
  assert.deepEqual(await q("SELECT (SELECT count(*) FROM athletes) AS athletes,(SELECT count(*) FROM planned_sessions) AS plans,(SELECT count(*) FROM activities) AS activities,(SELECT count(*) FROM audit_log) AS audit,(SELECT count(*) FROM goals) AS goals"),baseline);
  const original=structuredClone(currentPolicy);
  // Actual isolated DB -> private socket -> SDK, no real data.
  const recoveryRange={from:day,through:today};
  await rejectCode(()=>local.call('sport_get_autonomic_recovery',recoveryRange),'INSUFFICIENT_SCOPE');
  const recoveryOriginal=structuredClone(currentPolicy);
  currentPolicy={...recoveryOriginal,recovery_access:'read'};
  const emptyRecovery=await local.call('sport_get_autonomic_recovery',recoveryRange);
  assert.equal(emptyRecovery.coverage.status,'empty');
  // Berlin midnight on 22 Dec, even though capture timezone still has 21 Dec.
  for(const [a,id,seconds] of [[athlete,'12345678-1234-4234-8234-123456789abc',180],[other,'22345678-1234-4234-8234-123456789abc',600]])
   await q("INSERT INTO autonomic_recovery_sessions(athlete_id,session_uuid,schema_version,started_at,local_date,timezone,active_seconds,breaths_per_minute,inhale_fraction,ritual,mode,content_hash) VALUES (?,?,1,?::timestamptz,?::date,'America/New_York',?,6,0.4,'evening','breathing',?)",[a,id,day+'T23:30:00Z',day,seconds,'f'.repeat(64)]);
  const recovery=await client.callTool({name:'sport_get_autonomic_recovery',arguments:recoveryRange});
  assert.notEqual(recovery.isError,true,JSON.stringify(recovery.content));
  assert.deepEqual(recovery.structuredContent.data,{source:'autonomic_balance',session_count:1,active_seconds:180,evening_count:1,days:[{local_date:today,session_count:1,active_seconds:180,evening_count:1}]});
  assert.equal(recovery.structuredContent.coverage.status,'partial');
  assert.equal((await local.call('sport_get_autonomic_recovery',{from:day,through:day})).coverage.status,'empty');
  await rejectCode(()=>local.call('sport_get_autonomic_recovery',{from:day,through:'2026-12-23'}),'INVALID_ARGUMENTS');
  await rejectCode(()=>local.call('sport_get_autonomic_recovery',{...recoveryRange,athlete_id:other}),'INVALID_ARGUMENTS');
  currentPolicy=recoveryOriginal;
  await rejectCode(()=>local.call('sport_get_autonomic_recovery',recoveryRange),'INSUFFICIENT_SCOPE');
  console.log('PERSONAL_PG_AUTONOMIC_RECOVERY=PASS');
  const reviewRange={from:day,through:today,limit:10};
  const input={kind:'weekly',period_from:day,recommendation_from:day,recommendation_through:'2026-12-27',analysis:'Invented review',recommendation:'Invented recommendation',evidence_summary:'Synthetic evidence',uncertainties:'Fixture only',data_coverage:'partial',source_as_of:null,expected_revision:0,request_id:'11111111-1111-4111-8111-111111111111'};
  await rejectCode(()=>local.call('sport_get_reviews',reviewRange),'INSUFFICIENT_SCOPE');
  await rejectCode(()=>local.call('sport_save_review',input),'INSUFFICIENT_SCOPE');
  currentPolicy={...original,review_access:'read'};
  assert.deepEqual((await local.call('sport_get_reviews',reviewRange)).data,[]);
  await rejectCode(()=>local.call('sport_save_review',input),'INSUFFICIENT_SCOPE');
  currentPolicy={...original,review_access:'write'};
  await rejectCode(()=>local.call('sport_save_review',input),'INSUFFICIENT_SCOPE');
  state.reviewWriteEnabled=true;
  const saved=await client.callTool({name:'sport_save_review',arguments:input});
  assert.notEqual(saved.isError,true,JSON.stringify(saved.content));assert.equal(saved.structuredContent.data.revision,1);
  const retry=await local.call('sport_save_review',input);assert.equal(retry.data.id,saved.structuredContent.data.id);assert.equal(retry.data.idempotent,true);
  await rejectCode(()=>local.call('sport_save_review',{...input,analysis:'changed'}),'IDEMPOTENCY_CONFLICT');
  await rejectCode(()=>local.call('sport_save_review',{...input,request_id:'22222222-2222-4222-8222-222222222222'}),'REVISION_CONFLICT');
  await rejectCode(()=>local.call('sport_save_review',{...input,athlete_id:other}),'INVALID_ARGUMENTS');
  await rejectCode(()=>local.call('sport_save_review',{...input,period_from:today}),'INVALID_ARGUMENTS');
  const v2=await local.call('sport_save_review',{...input,analysis:'Revised review',expected_revision:1,request_id:'22222222-2222-4222-8222-222222222222'});
  assert.equal(v2.data.revision,2);
  const latest=await local.call('sport_get_reviews',reviewRange);
  assert.equal(latest.data.length,1);assert.equal(latest.data[0].analysis,'Revised review');assert.equal(latest.data[0].period_complete,false);
  assert.equal((await local.call('sport_get_reviews',{...reviewRange,include_history:true})).data.length,2);
  const [written]=await q("SELECT count(*)::int AS n FROM journal_period_reviews WHERE athlete_id=?",[athlete]);assert.equal(written.n,2);
  const [otherWritten]=await q("SELECT count(*)::int AS n FROM journal_period_reviews WHERE athlete_id=?",[other]);assert.equal(otherWritten.n,0);
  const [auditReviews]=await q("SELECT count(*)::int AS n FROM audit_log WHERE event_type='journal.review_saved' AND athlete_id=?",[athlete]);assert.equal(auditReviews.n,2);
  const unchanged=await q("SELECT (SELECT count(*) FROM planned_sessions) AS plans,(SELECT count(*) FROM activities) AS activities,(SELECT count(*) FROM goals) AS goals");
  assert.equal(unchanged.length,1);assert.deepEqual({...unchanged[0]},{plans:baseline[0].plans,activities:baseline[0].activities,goals:baseline[0].goals});
  currentPolicy={...original,review_access:'read'};await rejectCode(()=>local.call('sport_save_review',input),'INSUFFICIENT_SCOPE');
  currentPolicy=original;state.reviewWriteEnabled=false;
  await rejectCode(()=>local.call('sport_get_reviews',reviewRange),'INSUFFICIENT_SCOPE');
  console.log('PERSONAL_PG_JOURNAL_REVIEW_WRITE_READBACK=PASS');
  currentPolicy={...original,activity_providers:['garmin']};await rejectCode(()=>local.call('sport_list_activities',args.sport_list_activities),'SOURCE_NOT_APPROVED');
  currentPolicy={...original,wellness_series:[]};await rejectCode(()=>local.call('sport_get_wellness_analytics',args.sport_get_wellness_analytics),'SOURCE_NOT_APPROVED');
  await rejectCode(()=>local.call('sport_get_wellness_analytics',{...args.sport_get_wellness_analytics,metric_codes:['resting_hr'],view:'summary'}),'SOURCE_NOT_APPROVED');
  currentPolicy={...original,reviewed_digests:[]};await rejectCode(()=>local.call('sport_list_performance_tests',args.sport_list_performance_tests),'SOURCE_NOT_APPROVED');
  await rejectCode(()=>local.call('sport_get_adaptation_history',args.sport_get_adaptation_history),'SOURCE_NOT_APPROVED');
  currentPolicy={...original,approved_tools:['sport_get_today']};await rejectCode(()=>local.call('sport_get_goals',{}),'INSUFFICIENT_SCOPE');
  currentPolicy={...original,athlete_id:other};await rejectCode(()=>local.call('sport_get_status',{}),'FORBIDDEN');
  currentPolicy=original;state.preview=true;await rejectCode(()=>local.call('sport_get_status',{}),'DISABLED');state.preview=false;
  state.enabled=false;await rejectCode(()=>local.call('sport_get_status',{}),'DISABLED');state.enabled=true;
  currentToken='b'.repeat(64);await rejectCode(()=>local.call('sport_get_status',{}),'UNAUTHORIZED');currentToken=token;
  await q("UPDATE app_principals SET active=false WHERE auth_subject=?",[owner]);await rejectCode(()=>local.call('sport_get_status',{}),'FORBIDDEN');await q('UPDATE app_principals SET active=true WHERE auth_subject=?',[owner]);
  await q("UPDATE performance_tests SET result_json=jsonb_set(result_json,'{metrics,duration_s,value}','441'::jsonb) WHERE id='fixture-test'");await rejectCode(()=>local.call('sport_list_performance_tests',args.sport_list_performance_tests),'SOURCE_NOT_APPROVED');
  // Real concurrent owner revocation after query inside the read-only snapshot.
  afterReadHook=()=>q('UPDATE app_principals SET active=false WHERE auth_subject=?',[owner]);
  await rejectCode(()=>local.call('sport_get_goals',{}),'FORBIDDEN');
  assert(readOnlyChecks>24);
  console.log('PERSONAL_PG_MIGRATIONS='+migrations.length);
  console.log('PERSONAL_PG_PRIVATE_STDIO=PASS_12_OF_12');
  console.log('PERSONAL_PG_SOURCE_POLICY_REVOKE=PASS');
 }finally{
  await client?.close().catch(()=>{});await bridge?.close().catch(()=>{});await db.close();await rm(dir,{recursive:true,force:true});
 }
});
