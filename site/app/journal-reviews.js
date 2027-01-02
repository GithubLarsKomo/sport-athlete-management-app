// Stored review text is untrusted. Render only with textContent.
import {berlinDay,reviewWindows,selectCurrentReview,previewText} from "./today-review-model.js";
const $=s=>document.querySelector(s);
const element=(tag,text,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=String(text);if(cls)e.className=cls;return e;};
const berlin=d=>new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit'}).format(d);
const formatDate=d=>d.split('-').reverse().join('.');
function block(parent,label,value){parent.append(element('h4',label),element('p',value||'–','review-text'));}
function card(r){
 const root=element('article',undefined,'card journal-review-card');
 root.append(element('p',(r.kind==='weekly'?'Woche':'Tag')+' · '+formatDate(r.period_from)+(r.period_through!==r.period_from?' – '+formatDate(r.period_through):'')+' · Revision '+r.revision,'eyebrow'));
 root.append(element('p','KI-gestützt · '+(r.period_complete?'Abgeschlossener':'Offener')+' Zeitraum · '+new Intl.DateTimeFormat('de-DE',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Berlin'}).format(new Date(r.created_at)),'muted'));
 block(root,'Auswertung',r.analysis);
 block(root,'Empfehlung · '+formatDate(r.recommendation_from)+' – '+formatDate(r.recommendation_through),r.recommendation);
 const details=element('details');details.append(element('summary','Datengrundlage und Unsicherheiten'));
 block(details,'Datenabdeckung',({complete:'vollständig angegeben',partial:'teilweise',unknown:'unbekannt'})[r.data_coverage]||'unbekannt');
 block(details,'Evidenz',r.evidence_summary);block(details,'Unsicherheiten',r.uncertainties);
 if(r.source_as_of)block(details,'Quellenstand',new Intl.DateTimeFormat('de-DE',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Berlin'}).format(new Date(r.source_as_of)));
 root.append(details);return root;
}
const coverageLabels={complete:'vollständig angegeben',partial:'teilweise',unknown:'unbekannt'};
function insightContent(target,r){
 const p=element('p',previewText(r.recommendation,100),'insight-preview');
 const details=element('details',undefined,'insight-details');details.append(element('summary','Empfehlung & Gründe'));
 block(details,'Empfehlung',r.recommendation);block(details,'Auswertung',r.analysis);
 block(details,'Evidenz',r.evidence_summary);block(details,'Unsicherheiten',r.uncertainties);
 if(r.source_as_of)block(details,'Quellenstand',new Intl.DateTimeFormat('de-DE',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Berlin'}).format(new Date(r.source_as_of)));
 target.replaceChildren(p,details);
}
let insightSeq=0;
async function loadTodayInsights(){
 const day=berlinDay(new Date()),windows=reviewWindows(day),seq=++insightSeq;
 const date=$('#todayDate');if(date)date.textContent=new Intl.DateTimeFormat('de-DE',{dateStyle:'full',timeZone:'Europe/Berlin'}).format(new Date());
 for(const key of ['todayReview','todayWeekReview']){const status=$('#'+key+'Status'),content=$('#'+key+'Content');if(status)status.textContent='Review wird geladen …';content?.replaceChildren();}
 await Promise.all(Object.entries(windows).map(async ([kind,window])=>{
  const prefix=kind==='daily'?'todayReview':'todayWeekReview',status=$('#'+prefix+'Status'),content=$('#'+prefix+'Content');if(!status||!content)return;
  try{
   const p=new URLSearchParams({...window,history:'0',limit:'10'});
   const res=await fetch('/api/v1/journal/reviews?'+p,{credentials:'same-origin',cache:'no-store'});
   if(!res.ok)throw Error('review unavailable');const data=await res.json();if(seq!==insightSeq)return;
   if(data.truncated)throw Error('review truncated');
   const r=selectCurrentReview(data.rows,window,day);
   if(!r){status.textContent=kind==='daily'?'Noch keine gültige Tagesempfehlung für heute.':'Noch kein gültiger Wochenreview für diese Woche.';return;}
   insightContent(content,r);
   status.textContent='Review '+formatDate(r.period_from)+(r.period_from===r.period_through?'':' – '+formatDate(r.period_through))+' · gültig '+formatDate(r.recommendation_from)+(r.recommendation_from===r.recommendation_through?'':' – '+formatDate(r.recommendation_through))+' · Daten: '+(coverageLabels[r.data_coverage]||'unbekannt')+' · Rev. '+r.revision;
  }catch{if(seq===insightSeq){content.replaceChildren();status.textContent='Review derzeit nicht verfügbar.';}}
 }));
}
async function init(){
 const panel=$('#journalReviewPanel'),form=$('#journalReviewFilter'),status=$('#journalReviewStatus'),list=$('#journalReviews');
 if(!panel||!form)return;
 const me=await fetch('/api/v1/me',{credentials:'same-origin',cache:'no-store'});if(!me.ok||(await me.json()).role!=='athlete')return;
 panel.hidden=false;$('#todayReviewPanel').hidden=false;$('#todayWeekReview').hidden=false;
 const refreshToday=()=>{if(!location.hash||location.hash==='#today')void loadTodayInsights();};
 window.addEventListener('hashchange',refreshToday);
 // Preserve workspace hash navigation and jump only after the journal workspace is visible.
 document.querySelector('[data-review-jump]')?.addEventListener('click',()=>{
  const jump=()=>{const title=panel.querySelector('h3');if(title){title.tabIndex=-1;title.focus({preventScroll:true});}panel.scrollIntoView({block:'start'});};
  if(location.hash==='#journal')jump();else window.addEventListener('hashchange',jump,{once:true});
 });
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshToday();});
 refreshToday();
 form.elements.through.value=berlin(new Date());form.elements.from.value=berlin(new Date(Date.now()-28*86400000));
 let seq=0;
 async function load(){
  const n=++seq,p=new URLSearchParams(new FormData(form));if(!p.get('kind'))p.delete('kind');p.set('history',form.elements.history.checked?'1':'0');p.set('limit','10');
  status.textContent='Reviews werden geladen …';list.replaceChildren();
  try{
   const res=await fetch('/api/v1/journal/reviews?'+p,{credentials:'same-origin',cache:'no-store'});
   if(!res.ok)throw Error('Nicht verfügbar');
   const data=await res.json();if(n!==seq)return;
   list.replaceChildren(...data.rows.map(card));
   status.textContent=data.rows.length?(data.rows.length+' Reviews'+(data.truncated?' · Weitere Einträge: Zeitraum eingrenzen.':'')):'Noch keine Reviews im gewählten Zeitraum.';
  }catch{if(n===seq){list.replaceChildren();status.textContent='Reviews konnten nicht geladen werden.';}}
 }
 form.addEventListener('submit',e=>{e.preventDefault();load();});
 window.addEventListener('hashchange',()=>{if(location.hash==='#journal')load();});
 if(location.hash==='#journal')await load();
}
init().catch(()=>{});
