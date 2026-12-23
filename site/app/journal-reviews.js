// Stored review text is untrusted. Render only with textContent.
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
async function init(){
 const panel=$('#journalReviewPanel'),form=$('#journalReviewFilter'),status=$('#journalReviewStatus'),list=$('#journalReviews');
 if(!panel||!form)return;
 const me=await fetch('/api/v1/me',{credentials:'same-origin',cache:'no-store'});if(!me.ok||(await me.json()).role!=='athlete')return;
 panel.hidden=false;form.elements.through.value=berlin(new Date());form.elements.from.value=berlin(new Date(Date.now()-28*86400000));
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
