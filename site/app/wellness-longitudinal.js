import {monthlySources,monthlySeries,seasonalComparison} from './wellness-longitudinal-series.js';
const $=s=>document.querySelector(s);
const el=(tag,text,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;};
const svgEl=(tag,attrs={},text)=>{const e=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [k,v] of Object.entries(attrs))e.setAttribute(k,String(v));if(text!==undefined)e.textContent=text;return e;};
const months=['Januar','Februar','März','April','Mai','Juni','Juli','August','September','Oktober','November','Dezember'];
const states={comparable:'Vergleichbar',partial:'Teilmonat',sparse:'Geringe Abdeckung',missing:'Keine eindeutigen Werte'};
const fmt=v=>v==null?'–':v.toLocaleString('de-DE',{maximumFractionDigits:2});
const convert=(v,s)=>v==null?null:s.unit==='s'?v/3600:v;
const unit=s=>s.unit==='s'?'h':s.unit;
const value=(v,s)=>v==null?'–':fmt(convert(v,s))+' '+unit(s);
const signed=(v,s)=>v==null?'–':(v>0?'+':'')+value(v,s);
function table(headers,rows){
 const t=el('table'),h=el('thead'),r=el('tr');
 for(const v of headers){const th=el('th',v);th.scope='col';r.append(th);}h.append(r);t.append(h);
 const body=el('tbody');for(const line of rows){const row=el('tr');line.forEach((v,i)=>{const cell=el(i===0?'th':'td',v);if(i===0)cell.scope='row';row.append(cell);});body.append(row);}t.append(body);return t;
}
function chart(points,s,label,narrow){
 const valid=points.filter(p=>p.mean!==null);
 if(!valid.length)return el('p','Keine eindeutigen Monatswerte.','muted');
 const width=narrow?340:720,height=narrow?238:260,left=narrow?49:66,right=width-10,top=24,bottom=height-40;
 const svg=svgEl('svg',{viewBox:'0 0 '+width+' '+height,class:'longitudinal-chart',role:'img','aria-label':label+' · Monatsmittel, Lücken und offene vorläufige Punkte. Alle Werte in Tabelle.'});
 const vals=valid.map(p=>convert(p.mean,s));let min=Math.min(...vals),max=Math.max(...vals);const pad=Math.max((max-min)*.09,Math.abs(max)*.02,.1);min-=pad;max+=pad;
 const x=i=>left+i*(right-left)/Math.max(1,points.length-1),y=v=>bottom-(convert(v,s)-min)/(max-min)*(bottom-top);
 for(let i=0;i<5;i++){const v=min+i*(max-min)/4,yy=bottom-i*(bottom-top)/4;svg.append(svgEl('line',{x1:left,x2:right,y1:yy,y2:yy,class:'long-axis'}),svgEl('text',{x:left-5,y:yy+3,'text-anchor':'end'},fmt(v)));}
 svg.append(svgEl('text',{x:left,y:14},unit(s)));
 const step=points.length>24?(narrow?24:12):points.length>12?6:Math.max(1,Math.ceil(points.length/(narrow?4:8)));
 const ticks=[...new Set([0,...points.map((_,i)=>i).filter(i=>i>0&&i%step===0&&i<points.length-step/2),points.length-1])];
 for(const i of ticks){const p=points[i];svg.append(svgEl('text',{x:x(i),y:bottom+19,'text-anchor':i===0?'start':i===points.length-1?'end':'middle'},p.month.slice(5)+'/'+p.month.slice(2,4)));}
 let d='',open=false;
 points.forEach((p,i)=>{if(!p.eligible){open=false;return;}d+=(open?' L':' M')+x(i).toFixed(2)+' '+y(p.mean).toFixed(2);open=true;});
 if(d)svg.append(svgEl('path',{d,class:'long-trace'}));
 points.forEach((p,i)=>{if(p.mean===null)return;const dot=svgEl('circle',{cx:x(i),cy:y(p.mean),r:p.eligible?2.8:3.6,class:p.eligible?'long-dot':'long-provisional'});dot.append(svgEl('title',{},p.month+' · '+value(p.mean,s)+' · '+p.valid+'/'+p.days+' Tage · '+states[p.state]));svg.append(dot);});
 const wrap=el('div');wrap.append(svg,el('p','Linie: vergleichbare Monate · Offene Punkte: vorläufig · Lücken: keine eindeutigen Werte','long-chart-legend'));return wrap;
}
export function createLongitudinal(labels){
 const select=$('#wellnessLongSource'),month=$('#wellnessSeasonMonth'),status=$('#wellnessLongStatus'),summary=$('#wellnessLongSummary'),plot=$('#wellnessLongChart'),season=$('#wellnessSeasonTable'),all=$('#wellnessLongTable');
 let data=null,sources=[],points=[],source=null,chosenKey=null,chosenMonth=null;
 const responsive=matchMedia('(max-width:760px)');
 function clear(message='Langzeitdaten werden geladen …'){
  data=null;sources=[];points=[];source=null;status.textContent=message;
  select.replaceChildren();month.replaceChildren();select.disabled=month.disabled=true;summary.replaceChildren();plot.replaceChildren();season.replaceChildren();all.replaceChildren();
 }
 function renderSeason(){
  if(!source)return;
  const rows=seasonalComparison(points,Number(month.value));
  const t=table(['Jahr','Monatsmittel','Eindeutig / Tage','Δ Vorjahr'],rows.map(p=>[String(p.year),value(p.mean,source),p.valid+'/'+p.days,signed(p.delta,source)]));
  t.className='long-season-table';
  [...t.tBodies[0].rows].forEach((row,i)=>{
    const state=el('small',states[rows[i].state],'long-season-state');
    row.cells[2].append(state);
  });
  season.replaceChildren(t);
 }
 function renderChart(){if(source)plot.replaceChildren(chart(points,source,labels[source.metric_code]||source.metric_code,responsive.matches));}
 function render(){
  source=sources.find(s=>s.key===select.value)||null;
  if(!source)return;
  chosenKey=source.key;points=monthlySeries(data,source.key);
  const comparable=points.filter(p=>p.eligible),last=comparable.at(-1),latest=points.filter(p=>p.mean!==null).at(-1);
  summary.replaceChildren();
  for(const [label,v] of [['Letzter Monatswert',latest?latest.month+' · '+value(latest.mean,source)+' · '+states[latest.state]:'–'],['Vergleichbare Monate',comparable.length+' / '+points.length],['Letzter vergleichbarer Monat',last?last.month+' · '+value(last.mean,source):'–']]){
   const div=el('div');div.append(el('dt',label),el('dd',v));summary.append(div);
  }
  renderChart();
  month.replaceChildren(...months.map((label,i)=>{const o=el('option',label);o.value=String(i+1);return o;}));
  month.value=String(chosenMonth??last?.monthNumber??points.at(-1)?.monthNumber??1);month.disabled=false;
  renderSeason();
  all.replaceChildren(table(['Monat','Mittel','Streuung (SD)','Eindeutig / Tage','Mehrdeutig','Fehlend bis Stichtag','Status'],points.slice().reverse().map(p=>[p.month,value(p.mean,source),value(p.sd,source),p.valid+'/'+p.days,String(p.ambiguous),String(p.missing),states[p.state]])));
 }
 select.addEventListener('change',render);month.addEventListener('change',()=>{chosenMonth=Number(month.value);renderSeason();});
 responsive.addEventListener('change',renderChart);
 return {clear,show(payload){
   data=payload;sources=monthlySources(data);
   status.textContent=data.from+' bis '+data.through+' · '+sources.length+' Messreihen · Import bis '+(data.sync?.through_date||'–')+(data.sync?.state==='hold'?' (angehalten)':'')+(data.sync?.through_date&&data.through>data.sync.through_date?' · Stichtag nach Importcheckpoint':'');
   if(!sources.length){plot.replaceChildren(el('p','Keine Messreihen im gewählten Zeitraum.','muted'));return;}
   select.replaceChildren(...sources.map(s=>{const o=el('option',(labels[s.metric_code]||s.metric_code)+' · '+s.family+' / '+s.source_field+' / '+s.variant+' ('+s.valid_days+' eindeutige Tage)');o.value=s.key;return o;}));
   const pref=sources.find(s=>s.key===chosenKey)||sources.find(s=>s.metric_code==='overnight_hrv'&&s.valid_days>0)||sources.find(s=>s.metric_code==='resting_hr'&&s.valid_days>0)||sources[0];
   select.value=pref.key;select.disabled=false;render();
 }};
}
