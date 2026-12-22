import {compareRecovery} from './recovery-series.js';
const el=(tag,text,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;};
const svgEl=(tag,attrs={},text)=>{const e=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [k,v] of Object.entries(attrs))e.setAttribute(k,String(v));if(text!==undefined)e.textContent=text;return e;};
const number=v=>v==null?'–':v.toLocaleString('de-DE',{maximumFractionDigits:2});
const unit=c=>c.unit==='s'?'h':c.unit==='score'?'Punkte':c.unit==='breaths/min'?'Atemzüge/min':c.unit;
const scale=(v,c)=>v==null?null:c.unit==='s'?v/3600:v;
const value=(v,c)=>v==null?'–':number(scale(v,c))+' '+unit(c);
const signed=(v,c)=>v==null?'–':(v>0?'+':'')+number(scale(v,c))+' '+unit(c);
const states={within:'Im Referenzband',above:'Über Referenzband',below:'Unter Referenzband',missing:'Kein Tageswert',ambiguous:'Mehrere Tageswerte',no_reference:'Referenz fehlt'};
function spark(c){
  const svg=svgEl('svg',{viewBox:'0 0 280 84',class:'recovery-spark',role:'img','aria-label':c.label+' · 14 Tage. Fehlende und mehrdeutige Tage bleiben Lücken. Referenzband am Stichtag.'});
  const vals=[...c.points.map(p=>p.value),c.lower,c.upper].filter(Number.isFinite);
  if(!vals.length)return el('p','Keine eindeutigen Werte im Verlauf.','muted');
  const min=Math.min(...vals),max=Math.max(...vals),pad=Math.max((max-min)*.08,Math.abs(max)*.015,.01);
  const low=min-pad,high=max+pad,x=i=>7+i*266/13,y=v=>66-(v-low)/(high-low)*56;
  if(c.reference){
    svg.append(svgEl('rect',{x:7,y:y(c.upper),width:266,height:Math.max(1,y(c.lower)-y(c.upper)),class:'recovery-band'}));
    svg.append(svgEl('line',{x1:7,x2:273,y1:y(c.reference.mean),y2:y(c.reference.mean),class:'recovery-baseline'}));
  }
  svg.append(svgEl('line',{x1:x(6.5),x2:x(6.5),y1:6,y2:69,class:'recovery-week-divider'}));
  let path='',open=false;
  c.points.forEach((p,i)=>{
    if(!Number.isFinite(p.value)){open=false;return;}
    path+=(open?' L':' M')+x(i).toFixed(2)+' '+y(p.value).toFixed(2);open=true;
  });
  if(path)svg.append(svgEl('path',{d:path,class:'recovery-trace'}));
  c.points.forEach((p,i)=>{
    if(!Number.isFinite(p.value))return;
    const dot=svgEl('circle',{cx:x(i),cy:y(p.value),r:2.5,class:'recovery-dot'});
    dot.append(svgEl('title',{},p.date+' · '+value(p.value,c)));svg.append(dot);
  });
  svg.append(svgEl('text',{x:7,y:81},'Vorwoche'),svgEl('text',{x:273,y:81,'text-anchor':'end'},'Letzte 7 Tage'));
  return svg;
}
function stat(label,text){const wrap=el('div');wrap.append(el('dt',label),el('dd',text));return wrap;}
function renderCard(c,model,select){
  const article=el('article',undefined,'recovery-metric');
  article.dataset.metric=c.id;article.dataset.state=c.state;
  const title=el('h5',c.label),head=el('div',undefined,'recovery-metric-head');
  head.append(title,el('span',states[c.state],'recovery-state'));article.append(head);
  const current=el('p',value(c.current,c),'recovery-value');
  article.append(current);
  if(c.state==='ambiguous')article.append(el('p',c.currentCount+' unterschiedliche Werte: '+value(c.currentMin,c)+' bis '+value(c.currentMax,c),'muted'));
  article.append(spark(c));
  const stats=el('dl',undefined,'recovery-stats');
  stats.append(stat('28-Tage-Referenz',c.reference?value(c.reference.mean,c)+' ± '+value(c.reference.sd,c)+' · '+c.reference.n+'/28 Tage':'Nicht ausreichend belegt'),
    stat('Letzte 7 Tage',value(c.recent.mean,c)+' · '+c.recent.n+'/7 Tage'),
    stat('Vorherige 7 Tage',value(c.prior.mean,c)+' · '+c.prior.n+'/7 Tage'),
    stat('Änderung der Wochenmittel',c.delta===null?'Nicht vergleichbar':signed(c.delta,c)));
  article.append(stats);
  if(c.source){
    const details=el('details',undefined,'recovery-source');
    details.append(el('summary','Messquelle und Tageswerte'));
    const label=el('label','Exakte Messreihe');
    const picker=el('select');picker.setAttribute('aria-label','Quelle: '+c.label);
    for(const s of c.alternatives){const o=el('option',s.family+' / '+s.source_field+' / '+s.variant);o.value=s.key;picker.append(o);}
    picker.value=c.source.key;picker.addEventListener('change',()=>select(c.id,picker.value));
    label.append(picker);details.append(label);
    const list=el('dl',undefined,'recovery-days');
    for(const p of c.points.slice().reverse())list.append(stat(p.date,p.value!==null?value(p.value,c):p.n>1?'Mehrdeutig ('+p.n+')':'–'));
    details.append(list);article.append(details);
  }else article.append(el('p','Keine passende Messquelle in den letzten 29 Tagen.','muted'));
  return article;
}
export function createRecoveryDashboard(root){
  if(!root)return {clear(){},show(){}};
  const overview=root.querySelector('[data-recovery-overview]'),grid=root.querySelector('[data-recovery-grid]');
  let payload=null,choices={};
  function render(focusId){
    if(!payload)return;
    const model=compareRecovery(payload,choices),c=model.counts;
    const context=el('p','Stichtag '+model.through+' · Referenz: '+model.referenceFrom+' bis '+model.referenceThrough+
      ' · Import bis '+(payload.sync?.through_date||'–')+(payload.sync?.state==='hold'?' (angehalten)':'')+
      (payload.sync?.through_date&&model.through>payload.sync.through_date?' · Stichtag nach Importcheckpoint':''));
    const evidence=el('div',undefined,'recovery-evidence');
    for(const [label,v] of [['Eindeutige Tageswerte',c.dated+'/'+model.cards.length],['Persönliche Referenzen',c.referenced+'/'+model.cards.length],['Vergleichbare Wochen',c.comparable+'/'+model.cards.length]]){
      const item=el('div');item.append(el('span',label),el('strong',v));evidence.append(item);
    }
    const summary=el('p',c.above+' über, '+c.within+' im und '+c.below+' unter dem jeweiligen Referenzband; '+c.no_reference+' ohne Referenz, '+c.missing+' ohne Tageswert, '+c.ambiguous+' mehrdeutig. Die Richtung ist keine Bewertung der Erholung.','muted');
    overview.replaceChildren(context,evidence,summary);
    const choose=(id,key)=>{choices={...choices,[id]:key};render(id);};
    grid.replaceChildren(...model.cards.map(card=>renderCard(card,model,choose)));
    if(focusId){
      const card=Array.from(grid.children).find(e=>e.dataset.metric===focusId);
      const details=card?.querySelector('details');if(details)details.open=true;
      card?.querySelector('select')?.focus();
    }
  }
  return {
    clear(message='Recovery wird geladen …'){payload=null;overview.textContent=message;grid.replaceChildren();},
    show(data){payload=data;render();}
  };
}
