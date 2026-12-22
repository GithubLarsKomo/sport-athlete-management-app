// Isolated browser qualification against actual Journal markup, CSS and module.
// No live API, real athletes, provider call or production login.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdir} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {join,resolve} from 'node:path';
import {shift,sourceKey} from '../site/app/wellness-series.js';
const {chromium}=await import(pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE)).href);
const site=resolve('site'),through='2020-03-01';
const raw=await readFile(join(site,'index.html'),'utf8');
const html=raw.replace(/<script type="module" src="[^"]+"><\/script>/g,'').replace('</body>', '<script type="module" src="/fixture.js"></script></body>');
const defs=[
 ['overnight_hrv','ms','hrv_summary','lastNightAvg',50],
 ['overnight_hrv','ms','sleep_detail','avgOvernightHrv',60],
 ['resting_hr','bpm','heart_rate','restingHeartRate',48],
 ['sleep_duration','s','sleep_summary','sleepTimeSeconds',28080],
 ['sleep_score','score','sleep_summary','sleepScores.overall.value',86],
 ['avg_stress','score','daily_summary','stress.avgLevel',24],
 ['battery_high','score','daily_summary','bodyBattery.maxValue',82],
 ['avg_respiration','breaths/min','daily_summary','respiration.avgValue',14]
];
const row=(date,d,v,ambiguous=false)=>({local_date:date,metric_code:d[0],unit:d[1],family:d[2],variant:'default',source_field:d[3],n:ambiguous?2:1,lo:v,hi:ambiguous?v+1:v});
const requests=[];
function payload(days,end){
 const from=shift(end,1-days),context_from=shift(from,-28),rows=[];
 if(end>='2020-01-01'){
   for(let i=-34;i<=0;i++){
     const date=shift(end,i);
     for(const d of defs){
       // Missing and multi-value current days must not be borrowed from history.
       if(d[0]==='battery_high'&&i===0)continue;
       if(d[0]==='avg_stress'&&i===-3)continue;
       rows.push(row(date,d,d[4]+(i===0&&d[2]==='hrv_summary'?14:0),d[0]==='avg_respiration'&&i===0));
     }
   }
 }
 return {from,through:end,context_from,sync:{first_date:'2020-01-01',through_date:through,state:'ready'},rows:rows.filter(r=>r.local_date>=context_from),coverage:[]};
}
const allowed=new Set(['/brand/dr-komorowski-header.png','/app/styles.css','/app/wellness-analytics.js','/app/wellness-longitudinal.js','/app/wellness-longitudinal-series.js','/app/wellness-series.js','/app/recovery-dashboard.js','/app/recovery-series.js']);
const server=createServer(async(req,res)=>{
 try{
   const u=new URL(req.url,'http://127.0.0.1');
   if(u.pathname==='/'){res.writeHead(200,{'content-type':'text/html; charset=utf-8'}).end(html);return;}
   if(u.pathname==='/fixture.js'){
     res.writeHead(200,{'content-type':'text/javascript'}).end("import {initWellnessAnalytics} from '/app/wellness-analytics.js';document.body.dataset.role='athlete';document.querySelector('#view-today').hidden=true;document.querySelector('#view-recovery').hidden=false;document.querySelector('#wellnessPanel').hidden=false;initWellnessAnalytics(async path=>{const r=await fetch(path);if(!r.ok)throw Error('fixture');return r.json();});");return;
   }
   if(u.pathname==='/api/v1/wellness/analytics'){
     const end=u.searchParams.get('through')||through,days=Number(u.searchParams.get('days'));requests.push({days,end});
     if(end==='2010-01-02'){res.writeHead(500).end();return;}
     res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(payload(days,end)));return;
   }
   if(allowed.has(u.pathname)){const file=await readFile(join(site,u.pathname.slice(1)));res.writeHead(200,{'content-type':u.pathname.endsWith('.css')?'text/css':u.pathname.endsWith('.png')?'image/png':'text/javascript'}).end(file);return;}
   res.writeHead(404).end();
 }catch{res.writeHead(500).end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
try{
 browser=await chromium.launch({headless:true});
 const output=resolve(process.env.RECOVERY_UI_ARTIFACTS||'recovery-ui-artifacts');
 await mkdir(output,{recursive:true});
 for(const viewport of [{width:1440,height:1000},{width:390,height:844}]){
   const page=await browser.newPage({viewport});
   const errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.goto('http://127.0.0.1:'+server.address().port);
   const board=page.locator('#recoveryDashboard'),cards=board.locator('[data-metric]');
   const hrv=board.locator('[data-metric="overnight_hrv"]');
   await hrv.waitFor();
   assert.equal(await cards.count(),7);
   assert.equal(await hrv.getAttribute('data-state'),'above');
   assert.match(await hrv.locator('.recovery-value').innerText(),/64 ms/);
   assert.equal(await board.locator('[data-metric="battery_high"]').getAttribute('data-state'),'missing');
   assert.equal(await board.locator('[data-metric="avg_respiration"]').getAttribute('data-state'),'ambiguous');
   assert.match(await board.locator('[data-recovery-overview]').innerText(),/Stichtag 2020-03-01/);
   const selected=board.locator('[data-recovery-detail]');assert.ok(await selected.locator('.recovery-band').count());
   assert.equal(await board.locator('.recovery-spark').count(),1);
   await board.locator('[data-metric="battery_high"]').click();
   assert.match(await selected.innerText(),/Kein Tageswert/);
   await hrv.click();
   await board.scrollIntoViewIfNeeded();
   const layout=await board.evaluate(e=>{
     const root=e.getBoundingClientRect();
     const children=Array.from(e.querySelectorAll('.recovery-metric'));
     return {within:children.every(c=>{const r=c.getBoundingClientRect();return r.left>=root.left-1&&r.right<=root.right+1&&c.scrollWidth<=c.clientWidth+1;}),rootWidth:root.width,viewport:innerWidth};
   });
   assert.ok(layout.within&&layout.rootWidth<=layout.viewport,'recovery overflow at '+viewport.width+': '+JSON.stringify(layout));
   await board.screenshot({path:join(output,'recovery-'+viewport.width+'.png')});
   await selected.locator('summary').click();
   await selected.locator('select').selectOption(sourceKey(row(through,defs[1],60)));
   assert.match(await hrv.locator('.recovery-value').innerText(),/60 ms/);
   assert.equal(await hrv.getAttribute('data-state'),'within');
   assert.equal(await selected.locator('details').evaluate(e=>e.open),true);
   const range=page.locator('#wellnessAnalyticsRange');
   for(const days of ['7','90','365','28']){
     await range.locator('[name=days]').selectOption(days);
     const response=page.waitForResponse(r=>r.url().includes('/api/v1/wellness/analytics?')&&new URL(r.url()).searchParams.get('days')===days);
     await range.locator('button').click();await response;await hrv.waitFor();
     assert.equal(await cards.count(),7);assert.equal(await hrv.getAttribute('data-state'),'within');
   }
   await range.locator('[name=through]').fill('2020-01-15');await range.locator('button').click();
   await board.getByText(/Stichtag 2020-01-15/).waitFor();
   assert.equal(await cards.count(),7);
   await range.locator('[name=through]').fill('2010-01-01');await range.locator('button').click();
   await board.getByText(/Stichtag 2010-01-01/).waitFor();
   assert.equal(await board.locator('[data-metric][data-state=missing]').count(),7);
   assert.equal(await selected.locator('select').count(),0);
   await range.locator('[name=through]').fill('2010-01-02');await range.locator('button').click();
   await board.getByText('Recovery konnte nicht geladen werden.').waitFor();
   assert.equal(await cards.count(),0);assert.deepEqual(errors,[]);
   console.log('RECOVERY_UI_'+viewport.width+'=PASS');
   await page.close();
 }
 assert.ok([7,28,90,365].every(d=>requests.some(r=>r.days===d)));
 console.log('RECOVERY_UI_SYNTHETIC=PASS');
}finally{await browser?.close();await new Promise(r=>server.close(r));}
