// G2UX: actual app scripts, synthetic same-origin API, no real athlete or provider.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdir} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {join,resolve} from 'node:path';
import {shift} from '../site/app/wellness-series.js';
import {berlinDay,reviewWindows} from '../site/app/today-review-model.js';
const {chromium}=await import(pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE)).href);
const site=resolve('site'),through='2020-03-01';
const session={id:'planned-1',objective:'Grundlagenausdauer · RowErg',session_type:'endurance',planned_duration_min:55,planned_rpe:4,version:2,status:'planned',local_date:new Date().toISOString().slice(0,10)};
const protocol={protocol_id:'staged-1',version:1,name:'RowErg · Laktatstufentest',modality:'rowing',protocol_kind:'staged',source:'standard',stage_fields:['power_w','heart_rate_bpm','lactate_mmol_l','rpe'],stages:[{},{}]};
const plannedTest={test_id:'test-1',protocol_id:protocol.protocol_id,protocol_version:1,protocol,status:'planned',scheduled_at:through+'T09:00:00Z',device:'Concept2 PM5',protocol_source:'standard'};
const defs=[['overnight_hrv','ms','hrv_summary','lastNightAvg',50],['resting_hr','bpm','heart_rate','restingHeartRate',48],['sleep_duration','s','sleep_summary','sleepTimeSeconds',28080],['sleep_score','score','sleep_summary','sleepScores.overall.value',86],['avg_stress','score','daily_summary','stress.avgLevel',24],['battery_high','score','daily_summary','bodyBattery.maxValue',82],['avg_respiration','breaths/min','daily_summary','respiration.avgValue',14]];
const observations=Array.from({length:35},(_,i)=>defs.map(d=>({local_date:shift(through,i-34),metric_code:d[0],unit:d[1],family:d[2],variant:'default',source_field:d[3],n:1,lo:d[4]+(d[0]==='overnight_hrv'?i%5:0),hi:d[4]+(d[0]==='overnight_hrv'?i%5:0)}))).flat();
const profile={sport:'Rudern',discipline:'RowErg',age_band:'50+',profile_version:2,availability:{sessions_per_week:5,weekday_minutes:60}};
const initialActivities=[
 {id:'row-1',activity_type:'rowing',started_at:through+'T07:15:00Z',canonical_summary:{duration_s:3300,distance_m:12000,avg_power_w:160,avg_hr_bpm:128,stroke_rate_spm:20},sources:[{provider:'garmin'},{provider:'concept2'}]},
 {id:'bike-2',activity_type:'cycling',started_at:'2020-02-28T07:00:00Z',canonical_summary:{duration_s:2500,distance_m:20000,avg_power_w:180,avg_hr_bpm:130},sources:[{provider:'garmin'}]}
];
let activities=structuredClone(initialActivities),writes=[],unknown=[],coach=false,deny=false;
const server=createServer(async(req,res)=>{
 const u=new URL(req.url,'http://127.0.0.1'),path=u.pathname;
 const json=(value,status=200)=>res.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(value));
 try{
  if(path==='/'){res.writeHead(200,{'content-type':'text/html; charset=utf-8'}).end(await readFile(join(site,'index.html')));return;}
  if(/^\/app\/[a-z0-9-]+\.(js|css)$/.test(path)||/^\/brand\/[a-z0-9-]+\.(svg|png)$/.test(path)){
   res.writeHead(200,{'content-type':path.endsWith('.css')?'text/css':path.endsWith('.svg')?'image/svg+xml':path.endsWith('.png')?'image/png':'text/javascript'}).end(await readFile(join(site,path.slice(1))));return;
  }
  if(!path.startsWith('/api/')){res.writeHead(404).end();return;}
  if(deny)return json({error:'not_authenticated'},401);
  if(req.method!=='GET'){
   let body='';for await(const chunk of req)body+=chunk;
   const data=body?JSON.parse(body):{};writes.push({path,method:req.method,data});
   if(coach)return json({error:'forbidden'},403);
   if(path==='/api/v1/checkins')return json({checkin:data});
   if(path==='/api/v1/journal/row-1'){activities[0].journal={...data,finalized_at:through+'T12:00:00Z'};return json({activity:activities[0]});}
   if(path==='/api/v1/tests/test-1/result')return json({test:{...plannedTest,result:data}});
   unknown.push(path);return json({error:'fixture_write_not_defined'},400);
  }
  if(path==='/api/v1/me')return json({role:coach?'coach':'athlete',subject:'synthetic',displayName:coach?'Demo Coach':'Demo Athlet'});
  if(path==='/api/v1/coach/athletes')return json({athletes:[{athlete_id:'synthetic-athlete',display_name:'Demo Athlet'}]});
  if(path==='/api/v1/athlete/profile')return json({profile});
  if(path==='/api/v1/context')return json({active_goal:{description:'Ausdauer entwickeln'},mesocycle:{primary_adaptation:'Grundlage',version:1},microcycle:{focus:'Technik',version:1}});
  if(path==='/api/v1/training/today')return json({session});
  if(path==='/api/v1/adaptation/latest')return json({decision:null});
  if(path==='/api/v1/adaptation/history')return json({decisions:[]});
  if(path==='/api/v1/checkins/today')return json({checkin:null});
  if(path==='/api/v1/training/week-comparison')return json({sessions:[{plan:session,actual:null}],summary:{planned_sessions:3,completed_planned_sessions:1,unplanned_sessions:0,planned_duration_min:180,actual_duration_min:55},unplanned:[]});
  if(path==='/api/v1/planning/imports')return json({imports:[]});
  if(path==='/api/v1/p1/artifacts/latest')return json({artifacts:[]});
  if(path==='/api/v1/import/status')return json({concept2_configured:true});
  if(path==='/api/v1/journal')return json({activities});
  if(path==='/api/v1/journal/recovery'){
   if(coach){unknown.push('coach-autonomic-recovery');return json({error:'forbidden'},403);}
   const end=u.searchParams.get('through'),from=u.searchParams.get('from');
   return json({schema_version:1,source:'autonomic_balance',from,through:end,session_count:1,active_seconds:180,rows:[{session_uuid:'synthetic-recovery',started_at:end+'T20:00:00Z',local_date:end,active_seconds:180,breaths_per_minute:6,ritual:'evening',mode:'breathing'}],truncated:false});
  }
  if(path==='/api/v1/journal/reviews'){
   if(coach){unknown.push('coach-journal-reviews');return json({error:'forbidden'},403);}
   const base={id:'synthetic-review',kind:'daily',period_from:'2020-02-28',period_through:'2020-02-28',recommendation_from:'2020-02-29',recommendation_through:'2020-02-29',revision:2,analysis:'Synthetische Tagesauswertung <img src=x onerror="window.reviewInjected=true">',recommendation:'Synthetische Empfehlung',evidence_summary:'Nur erfundene Testdaten',uncertainties:'Keine Live-Daten',data_coverage:'partial',source_as_of:'2020-03-01T10:00:00Z',period_complete:true,author_type:'ai_assisted',created_at:'2020-03-01T11:00:00Z'};
   const week={...base,id:'synthetic-week',kind:'weekly',period_from:'2020-02-24',period_through:'2020-03-01',recommendation_from:'2020-03-02',recommendation_through:'2020-03-08',revision:1,analysis:'Synthetische Wochenauswertung'};
   const day=berlinDay(new Date()),window=reviewWindows(day).daily;
   const todayReview={...base,id:'synthetic-today',period_from:window.from,period_through:window.through,recommendation_from:day,recommendation_through:day,recommendation:'Synthetische heutige Empfehlung: Grundlagen ruhig trainieren.',evidence_summary:'Nur Testdaten <img src=x onerror="window.reviewInjected=true">'};
   const rows=[base,week,todayReview,...(u.searchParams.get('history')==='1'?[{...base,id:'synthetic-earlier',revision:1,analysis:'Frühere Revision'}]:[])].filter(r=>(!u.searchParams.get('kind')||r.kind===u.searchParams.get('kind'))&&r.period_from>=(u.searchParams.get('from')||'0000-01-01')&&r.period_through<=(u.searchParams.get('through')||'9999-12-31'));
   return json({rows,truncated:false});
  }
  if(path==='/api/v1/tests/protocols')return json({protocols:[protocol]});
  if(path==='/api/v1/tests')return json({tests:[plannedTest]});
  if(path==='/api/v1/wellness/longitudinal'){
   if(coach){unknown.push('coach-longitudinal');return json({error:'forbidden'},403);}
   const end=u.searchParams.get('through')||through,years=Number(u.searchParams.get('years')||6),from=String(Number(end.slice(0,4))-years+1)+'-01-01';
   if(end==='2010-01-02')return json({error:'fixture_failure'},500);
   const monthly=[['2018-02',26,47],['2019-02',25,50],['2019-03',15,51],['2020-01',31,52],['2020-02',28,54],['2020-03',1,56]].filter(r=>r[0]>=from.slice(0,7)&&r[0]<=end.slice(0,7));
   const rows=end<'2018-01-01'?[]:monthly.flatMap(([month,valid_days,mean])=>[
    {month,valid_days,ambiguous_days:0,mean,sd:2,metric_code:'overnight_hrv',unit:'ms',family:'hrv_summary',variant:'default',source_field:'lastNightAvg'},
    {month,valid_days,ambiguous_days:0,mean:mean+4,sd:1,metric_code:'resting_hr',unit:'bpm',family:'daily_summary',variant:'default',source_field:'restingHeartRate'}
   ]);
   return json({from,through:end,years,sync:{first_date:'2018-01-01',through_date:through,state:'ready'},rows});
  }
  if(path==='/api/v1/wellness/analytics'){
   if(coach){unknown.push('coach-wellness');return json({error:'forbidden'},403);}
   const end=u.searchParams.get('through')||through,from=shift(end,1-Number(u.searchParams.get('days')||28));
   return json({from,through:end,context_from:shift(from,-28),sync:{first_date:'2020-01-01',through_date:through,state:'ready'},rows:observations.filter(r=>r.local_date>=shift(from,-28)&&r.local_date<=end),coverage:[]});
  }
  if(path==='/api/v1/wellness')return json({from:'2020-02-01',through,sync:null,observations:[],coverage:[]});
  unknown.push(path);return json({error:'fixture_read_not_defined'},404);
 }catch(e){return json({error:String(e)},500);}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
const output=resolve(process.env.RECOVERY_UI_ARTIFACTS||'recovery-ui-artifacts');
await mkdir(output,{recursive:true});
try{
 browser=await chromium.launch({headless:true});
 const origin='http://127.0.0.1:'+server.address().port;
 for(const viewport of [{width:1440,height:1000},{width:1024,height:900},{width:390,height:844},{width:430,height:932},{width:360,height:800},{width:320,height:780}]){
  const page=await browser.newPage({viewport});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',d=>d.accept());
  activities=structuredClone(initialActivities);writes=[];coach=false;
  await page.goto(origin);
  const mark=page.locator('.brand-mark');await page.waitForFunction(()=>document.querySelector('.brand-mark')?.naturalWidth===92);
  assert.equal(await mark.getAttribute('src'),'/brand/dr-komorowski-header.png');
  assert.equal(await page.locator('.brand-heading .eyebrow').innerText(),'DR. KOMOROWSKI SPORT');
  const size=await mark.boundingBox();assert.equal(size.width,viewport.width<=760?38:46);assert.equal(size.height,size.width);
  await page.getByRole('heading',{name:session.objective,exact:true}).waitFor();
  await page.locator('#todayRecoveryMetrics dd').first().waitFor();
  await page.locator('#todayReviewContent .insight-preview').waitFor();
  assert.match(await page.locator('#todayReviewContent').innerText(),/Synthetische heutige Empfehlung/);
  assert.equal(await page.locator('#todayReviewContent img').count(),0);
  assert.equal(await page.evaluate(()=>window.reviewInjected),undefined);
  await page.screenshot({path:join(output,'workspace-today-first-fold-'+viewport.width+'.png')});
  const nav=page.locator(viewport.width<=760?'.mobile-nav':'.workspace-nav');
  await page.locator('[data-review-jump]').click();await page.locator('#view-journal').waitFor();
  await page.waitForFunction(()=>document.querySelector('#journalReviewPanel h3')===document.activeElement);
  await nav.locator('[data-route=today]').click();await page.locator('#view-today').waitFor();
  assert.equal(await page.locator('#todayRecoveryMetrics .today-trend').count(),3);
  await page.waitForFunction(()=>document.querySelector('#todayWeekReviewStatus')?.textContent.includes('Wochenreview'));
  await page.locator('#todayReviewContent .insight-preview').waitFor();
  await page.locator('#todayCheckin summary').click();
  async function go(id){
   if(['diagnostics','adaptation'].includes(id)&&viewport.width<=760){
    await nav.locator('[data-route=settings]').click();await page.locator('#view-settings').locator('a[href="#'+id+'"]').click();
   }else await nav.locator('[data-route='+id+']').click();
   await page.locator('#view-'+id).waitFor();
   assert.equal(await page.locator('[data-view]:visible').count(),1);
   const layout=await page.evaluate(()=>({page:document.documentElement.scrollWidth,viewport:innerWidth}));
   assert.ok(layout.page<=layout.viewport+1,'page overflow '+id+' '+JSON.stringify(layout));
  }
  const check=page.locator('#checkinForm');
  async function targets(selector){const sizes=await page.locator(selector).evaluateAll(nodes=>nodes.map(e=>{const r=e.getBoundingClientRect();return [r.width,r.height];}));assert.ok(sizes.length&&sizes.every(([w,h])=>w>=43.9&&h>=43.9),'touch targets '+selector+' '+JSON.stringify(sizes));}
  await targets('.rating-options span');
  assert.equal(await check.locator('fieldset.checkin-rating').count(),5);
  assert.equal(await check.locator('input[type=radio]:checked').count(),0);
  for(const name of ['sleep_quality_1_5','fatigue_1_5','soreness_1_5','stress_1_5','motivation_1_5'])await check.locator('input[name="'+name+'"][value="3"] + span').click();
  await go('plan');await go('today');
  assert.equal(await check.locator('[name=sleep_quality_1_5]:checked').inputValue(),'3');
  await check.locator('button[type=submit]').click();
  await page.getByText(/Gespeichert\. Adaptation/).waitFor();
  assert.equal(writes.at(-1).path,'/api/v1/checkins');assert.equal(writes.at(-1).data.fatigue_1_5,3);
  assert.equal(writes.at(-1).data.objective_metrics.length,0);
  await page.locator('#todayCheckin summary').click();
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.screenshot({path:join(output,'workspace-today-'+viewport.width+'.png'),fullPage:true});
  await go('plan');await page.locator('#weekSessions .week-day').first().waitFor();
  assert.equal(await page.locator('#weekSessions .week-day').count(),7);
  await targets('#weekSessions .week-day');
  await page.locator('#weekSessions [data-day="'+session.local_date+'"]').click();
  assert.equal(await page.locator('#weekComparisonDetails .comparison-row:visible').count(),1);
  await page.locator('#weekAllDays').click();
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.screenshot({path:join(output,'workspace-plan-'+viewport.width+'.png'),fullPage:true});
  await go('journal');await page.locator('.activity-row').first().waitFor();

  await page.locator('#journalReviewPanel').waitFor();
  await page.locator('#journalReviewFilter [name=from]').fill('2020-02-24');
  await page.locator('#journalReviewFilter [name=through]').fill('2020-03-01');
  await page.locator('#journalReviewFilter button[type=submit]').click();
  await page.getByText('Synthetische Wochenauswertung',{exact:true}).waitFor();
  assert.equal(await page.locator('.journal-review-card').count(),2);
  assert.equal(await page.locator('#journalReviews img').count(),0);
  assert.equal(await page.evaluate(()=>window.reviewInjected),undefined);
  await page.locator('#journalReviewFilter [name=kind]').selectOption('daily');
  await page.locator('#journalReviewFilter button[type=submit]').click();
  await page.waitForFunction(()=>document.querySelectorAll('.journal-review-card').length===1);
  await page.locator('#journalReviewFilter [name=history]').check();
  await page.locator('#journalReviewFilter button[type=submit]').click();
  await page.getByText('Frühere Revision',{exact:true}).waitFor();
  assert.equal(await page.locator('.journal-review-card').count(),2);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  assert.equal(await page.locator('.activity-row').count(),2);
  assert.equal(await page.locator('#journalActivities .journal-item:visible').count(),1);
  const row=page.locator('.journal-item[data-activity-id=row-1]');await row.locator('[name=session_rpe]').fill('5.5');
  await page.locator('.activity-row[data-activity=bike-2]').click();
  await page.locator('.activity-row[data-activity=row-1]').click();
  assert.equal(await row.locator('[name=session_rpe]').inputValue(),'5.5');
  await page.locator('#journalFilter').fill('cycling');assert.equal(await page.locator('.activity-row').count(),1);
  await page.locator('#journalFilter').clear();await page.locator('.activity-row[data-activity=row-1]').click();
  await row.locator('[name=expectation_match]').selectOption('as_expected');
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.screenshot({path:join(output,'workspace-journal-'+viewport.width+'.png'),fullPage:true});
  await row.locator('button[type=submit]').click();await row.locator('.finalized-subjective').waitFor();
  assert.equal(writes.at(-1).path,'/api/v1/journal/row-1');assert.equal(writes.at(-1).data.session_rpe,5.5);
  await go('recovery');await page.locator('[data-metric=overnight_hrv]').waitFor();
  await page.waitForFunction(()=>document.querySelector('#autonomicRecoverySummary')?.textContent.includes('1 Auszeiten · 3 Minuten'));
  await page.locator('#autonomicRecoveryRange').selectOption('28');
  await page.waitForFunction(()=>document.querySelector('#autonomicRecoveryRows')?.textContent.includes('Abend'));
  assert.equal(await page.locator('.recovery-row').count(),7);assert.equal(await page.locator('.recovery-spark').count(),1);
  if(viewport.width<=760)await page.locator('#recoveryMobileMetric').selectOption('sleep_duration');
  else await page.locator('[data-metric=sleep_duration]').click();
  assert.match(await page.locator('[data-recovery-detail]').innerText(),/Schlafdauer/);
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.screenshot({path:join(output,'workspace-recovery-'+viewport.width+'.png'),fullPage:true});
  await page.locator('#wellnessModeLong').click();
  const long=page.locator('#wellnessLongTerm');await long.locator('.longitudinal-chart').waitFor();
  assert.equal(await page.locator('#wellnessShortTerm').isVisible(),false);
  assert.equal(await long.locator('.long-provisional').count(),2);
  assert.match(await long.locator('#wellnessSeasonTable').innerText(),/\+4 ms/);
  await long.locator('#wellnessSeasonMonth').selectOption('3');
  assert.match(await long.locator('#wellnessSeasonTable').innerText(),/Teilmonat/);
  const seasonalWidth=await long.locator('#wellnessSeasonTable').evaluate(e=>({width:e.clientWidth,scroll:e.scrollWidth}));
  assert.ok(seasonalWidth.scroll<=seasonalWidth.width+1,'seasonal table overflow '+JSON.stringify(seasonalWidth));
  const key=await long.locator('#wellnessLongSource option').last().getAttribute('value');
  await long.locator('#wellnessLongSource').selectOption(key);
  assert.match(await long.locator('#wellnessLongSummary').innerText(),/bpm/);
  const layout=await page.evaluate(()=>({page:document.documentElement.scrollWidth,viewport:innerWidth}));
  assert.ok(layout.page<=layout.viewport+1,'longitudinal overflow '+JSON.stringify(layout));
  await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:join(output,'workspace-longitudinal-'+viewport.width+'.png'),fullPage:true});
  await page.locator('#wellnessAnalyticsRange [name=years]').selectOption('1');await page.locator('#wellnessAnalyticsRange button').click();
  await long.getByText(/2020-01-01 bis 2020-03-01/).waitFor();
  await page.locator('#wellnessAnalyticsRange [name=through]').fill('2010-01-01');await page.locator('#wellnessAnalyticsRange button').click();
  await long.getByText('Keine Messreihen im gewählten Zeitraum.').waitFor();
  assert.equal(await long.locator('#wellnessLongSource').isDisabled(),true);
  await page.locator('#wellnessAnalyticsRange [name=through]').fill('2010-01-02');await page.locator('#wellnessAnalyticsRange button').click();
  await long.getByText('Langzeitdaten konnten nicht geladen werden.').waitFor();
  await page.locator('#wellnessAnalyticsRange [name=through]').fill(through);
  await page.locator('#wellnessModeCurrent').click();await page.locator('[data-metric=overnight_hrv]').waitFor();
  assert.equal(await long.isVisible(),false);
  await go('diagnostics');await page.locator('.record-test-result').click();
  const editor=page.locator('#performanceResultEditor');await editor.waitFor();
  assert.equal(await editor.locator('.performance-stage-editor').count(),2);
  await editor.locator('[data-metric-name=power_w] input').first().fill('160');
  await targets('#performanceStages .remove-test-stage');
  await page.screenshot({path:join(output,'workspace-editor-viewport-'+viewport.width+'.png')});
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.screenshot({path:join(output,'workspace-diagnostics-'+viewport.width+'.png'),fullPage:true});
  await go('adaptation');assert.equal(await page.locator('#applyDecision').isVisible(),false);
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.screenshot({path:join(output,'workspace-adaptation-'+viewport.width+'.png'),fullPage:true});
  await go('settings');assert.equal(await page.locator('#profileForm [name=sport]').inputValue(),'Rudern');
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.screenshot({path:join(output,'workspace-settings-'+viewport.width+'.png'),fullPage:true});
  await page.goBack();await page.locator('#view-adaptation').waitFor();await page.goForward();await page.locator('#view-settings').waitFor();
  assert.equal(await page.locator('[data-view]:visible').count(),1);
  assert.deepEqual(errors,[]);await page.close({runBeforeUnload:false});
  console.log('WORKSPACE_OWNER_'+viewport.width+'=PASS');
 }
 coach=true;const c=await browser.newPage({viewport:{width:390,height:844}});
 await c.goto(origin+'/?athlete=synthetic-athlete#recovery');await c.locator('body[data-role=coach]').waitFor();await c.locator('#view-today').waitFor();
 assert.equal(await c.locator('.mobile-nav [data-route=recovery]').isVisible(),false);
 assert.equal(await c.locator('#todayRecoveryMetrics dd').count(),0);
 assert.equal(await c.locator('#checkinForm input[type=radio]').first().isDisabled(),true);
 assert.equal(await c.locator('#coachAthlete').inputValue(),'synthetic-athlete');
 await c.locator('.mobile-nav [data-route=journal]').click();await c.locator('.coach-readonly-note').first().waitFor();
 assert.equal(await c.locator('.journal-entry-form').count(),0);
  assert.equal(await c.locator('#autonomicRecovery').isVisible(),false);
 await c.screenshot({path:join(output,'workspace-coach-390.png'),fullPage:true});await c.close();
 coach=false;deny=true;const d=await browser.newPage();await d.goto(origin);await d.getByRole('heading',{name:'Zugriff nicht möglich'}).waitFor();assert.equal(await d.locator('.workspace-nav').count(),0);await d.close();
 assert.deepEqual(unknown,[]);console.log('WORKSPACE_ROLE_SCOPE=PASS');console.log('SPORT_G2UX_BROWSER=PASS_SYNTHETIC');
}finally{await browser?.close();await new Promise(r=>server.close(r));}
