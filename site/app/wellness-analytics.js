import {sources,buildSeries,coverageSummary} from './wellness-series.js';
import {compareRecovery} from './recovery-series.js';
import {createRecoveryDashboard} from './recovery-dashboard.js';
import {createLongitudinal} from './wellness-longitudinal.js';
const labels={resting_hr:'Ruhe-HF',min_hr:'Min. HF',max_hr:'Max. HF',overnight_hrv:'Nächtliche HRV',weekly_hrv:'HRV 7 Tage',hrv_5min_high:'HRV 5-min-Max.',sleep_duration:'Schlafdauer',deep_sleep:'Tiefschlaf',light_sleep:'Leichtschlaf',rem_sleep:'REM-Schlaf',awake:'Wach',sleep_score:'Schlafscore',avg_stress:'Ø Stress',max_stress:'Max. Stress',battery_high:'Body Battery Max.',battery_low:'Body Battery Min.',battery_last:'Body Battery zuletzt',battery_charged:'Body Battery geladen',battery_drained:'Body Battery entladen',vo2max:'VO₂max',vo2max_precise:'VO₂max (präzise)',weight:'Gewicht',bmi:'BMI',body_fat:'Körperfett',avg_spo2:'Ø SpO₂',min_spo2:'Min. SpO₂',steps:'Schritte',total_energy:'Gesamtenergie',active_energy:'Aktive Energie',bmr_energy:'Grundumsatz',daily_distance:'Tagesdistanz',step_goal:'Schrittziel',moderate_minutes:'Moderate Intensität',vigorous_minutes:'Hohe Intensität',avg_respiration:'Ø Atemfrequenz',min_respiration:'Min. Atemfrequenz',max_respiration:'Max. Atemfrequenz',stress_rest_duration:'Stress · Ruhezeit',stress_low_duration:'Stress · niedrig',stress_medium_duration:'Stress · mittel',stress_high_duration:'Stress · hoch',nap_duration:'Nickerchen',sleep_stress:'Schlafstress',body_water:'Körperwasser',muscle_mass:'Muskelmasse',bone_mass:'Knochenmasse',step_distance:'Schrittdistanz',resting_energy:'Ruheenergie',hydration_consumed:'Getrunkene Flüssigkeit',hydration_goal:'Trinkziel',latest_spo2:'Letzte SpO₂'};
const statuses={DATA:'Quelle mit Daten',NO_CONTENT:'204 – kein Inhalt',NOT_FOUND:'404 – nicht gefunden',NO_DATED_DATA:'Keine datierten Werte',NOT_QUERIED:'Nicht abgefragt'};
const $=s=>document.querySelector(s);
const el=(tag,text)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e;};
const svgEl=(tag,attrs={},text)=>{const e=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [k,v] of Object.entries(attrs))e.setAttribute(k,String(v));if(text!==undefined)e.textContent=text;return e;};
const fmt=v=>v==null?'–':v.toLocaleString('de-DE',{maximumFractionDigits:2});
const unit=s=>s.unit==='s'?'h':s.unit;
const convert=(v,s)=>v==null?null:s.unit==='s'?v/3600:v;
const value=(v,s)=>v==null?'–':fmt(convert(v,s))+' '+unit(s);
function table(headers,rows){
  const t=el('table'),head=el('thead'),tr=el('tr');
  for(const h of headers){const th=el('th',h);th.scope='col';tr.append(th);}
  head.append(tr);t.append(head);
  const b=el('tbody');for(const r of rows){const row=el('tr');for(const v of r)row.append(el('td',v));b.append(row);}t.append(b);return t;
}
function plot(points,s,selected){
  const svg=svgEl('svg',{viewBox:'0 0 640 260',class:'wellness-chart',role:'img','aria-label':'Zeitreihe '+(labels[s.metric_code]||s.metric_code)+'; Tageswerte, 7-Tage-Mittel und 28-Tage-Referenz. Werte zusätzlich in Tabelle.'});
  const vals=points.flatMap(p=>[p.value,p.rolling?.mean,p.reference?.mean]).filter(Number.isFinite).map(v=>convert(v,s));
  if(!vals.length)return el('p','Keine eindeutigen Tageswerte für diese Messreihe.');
  let lo=Math.min(...vals),hi=Math.max(...vals);const pad=Math.max((hi-lo)*.08,Math.abs(hi)*.02,.1);lo-=pad;hi+=pad;
  const x=i=>54+i*570/Math.max(1,points.length-1),y=v=>218-(convert(v,s)-lo)/(hi-lo)*184;
  for(let i=0;i<=4;i++){const v=lo+(hi-lo)*i/4,yy=218-i*46;svg.append(svgEl('line',{x1:54,x2:624,y1:yy,y2:yy,class:'axis'}),svgEl('text',{x:49,y:yy+4,'text-anchor':'end'},fmt(v)));}
  svg.append(svgEl('text',{x:54,y:20},unit(s)));
  for(const i of [...new Set([0,Math.floor((points.length-1)/2),points.length-1])])svg.append(svgEl('text',{x:x(i),y:238,'text-anchor':i===0?'start':i===points.length-1?'end':'middle'},points[i].date));
  const trace=(get,cls)=>{let path='',open=false;points.forEach((p,i)=>{const v=get(p);if(!Number.isFinite(v)){open=false;return;}path+=(open?' L':' M')+x(i).toFixed(2)+' '+y(v).toFixed(2);open=true;});if(path)svg.append(svgEl('path',{d:path,class:cls}));};
  trace(p=>p.reference?.mean,'reference');trace(p=>p.rolling?.mean,'mean');trace(p=>p.value,'daily');
  points.forEach((p,i)=>{if(p.value===null)return;const c=svgEl('circle',{cx:x(i),cy:y(p.value),r:points.length>90?1.7:3,class:'point'});c.append(svgEl('title',{},p.date+' · '+value(p.value,s)));svg.append(c);});
  const ix=points.findIndex(p=>p.date===selected);if(ix>=0)svg.append(svgEl('line',{x1:x(ix),x2:x(ix),y1:30,y2:218,class:'selected'}));
  const wrap=el('div');wrap.append(svg,el('p','Dunkelblau: Tag · Grün: 7-Tage-Mittel · Violett gestrichelt: 28-Tage-Referenzmittel'));return wrap;
}
export function initWellnessAnalytics(api){
  const panel=$('#wellnessAnalytics');if(!panel)return;
  const form=$('#wellnessAnalyticsRange'),select=$('#wellnessAnalyticsSource'),day=$('#wellnessAnalyticsDay'),status=$('#wellnessAnalyticsStatus'),summary=$('#wellnessAnalyticsSummary'),chart=$('#wellnessAnalyticsChart'),detail=$('#wellnessAnalyticsDetail'),rows=$('#wellnessAnalyticsTable'),coverage=$('#wellnessAnalyticsCoverage');
  const recovery=createRecoveryDashboard($('#recoveryDashboard'));
  const long=createLongitudinal(labels);let mode='current';
  let data=null,stream=[],points=[],source=null,generation=0;
  const clear=()=>{recovery.clear();data=null;stream=[];points=[];source=null;select.replaceChildren();day.replaceChildren();select.disabled=day.disabled=true;summary.replaceChildren();chart.replaceChildren();detail.textContent='';rows.replaceChildren();coverage.replaceChildren();};
  function showDay(){
    if(!source)return;
    const p=points.find(p=>p.date===day.value);
    if(!p)return;
    detail.textContent=p.date+' · '+(p.n>1?p.n+' unterschiedliche Werte: '+value(p.lo,source)+' bis '+value(p.hi,source):value(p.value,source))+' · '+(statuses[p.coverage]||p.coverage)+' · 7-Tage-Mittel: '+value(p.rolling?.mean,source)+' · Referenz: '+value(p.reference?.mean,source)+(p.reference?' ± '+value(p.reference.sd,source)+' (n='+p.reference.n+')':'');
    chart.replaceChildren(plot(points,source,day.value));
  }
  function showSource(){
    source=stream.find(s=>s.key===select.value)||null;
    points=[];summary.replaceChildren();chart.replaceChildren();rows.replaceChildren();day.replaceChildren();detail.textContent='';day.disabled=true;
    if(!source){chart.append(el('p','Keine Messreihen in diesem Zeitraum.'));return;}
    points=buildSeries(data,source.key);
    const valid=points.filter(p=>p.value!==null),last=valid.at(-1),end=points.at(-1);
    for(const [label,v] of [['Letzter eindeutiger Wert',last?value(last.value,source)+' · '+last.date:'–'],['Eindeutige Tage',valid.length+' / '+points.length],['Mehrdeutige Tage',String(points.filter(p=>p.n>1).length)],['7-Tage-Mittel am Ende',value(end?.rolling?.mean,source)],['Referenz am Ende',value(end?.reference?.mean,source)+(end?.reference?' ± '+value(end.reference.sd,source):'')]]){
      const card=el('div');card.append(el('span',label),el('strong',v));summary.append(card);
    }
    for(const p of points){const opt=el('option',p.date);opt.value=p.date;day.append(opt);}
    day.disabled=false;day.value=end.date;
    rows.replaceChildren(table(['Datum','Tageswert','Anzahl','Min','Max','7-Tage-Mittel','28-Tage-Mittel','Quellenstatus'],points.slice().reverse().map(p=>[p.date,value(p.value,source),String(p.n),value(p.lo,source),value(p.hi,source),value(p.rolling?.mean,source),value(p.reference?.mean,source),statuses[p.coverage]||p.coverage])));
    showDay();
  }
  async function load(){
    const n=++generation,previous=select.value;
    if(mode==='long'){
      const q=new URLSearchParams({years:form.elements.years.value});
      if(form.elements.through.value)q.set('through',form.elements.through.value);
      long.clear();
      try{const payload=await api('/api/v1/wellness/longitudinal?'+q);if(n!==generation)return;form.elements.through.value=payload.through;long.show(payload);}catch{if(n===generation)long.clear('Langzeitdaten konnten nicht geladen werden.');}
      return;
    }
    const q=new URLSearchParams({days:form.elements.days.value});
    if(form.elements.through.value)q.set('through',form.elements.through.value);
    clear();status.textContent='Analyse wird geladen …';
    try{
      const payload=await api('/api/v1/wellness/analytics?'+q);
      if(n!==generation)return;
      data=payload;form.elements.through.value=data.through;
      recovery.show(data);
      document.dispatchEvent(new CustomEvent('sport:analytics-loaded',{detail:{through:data.through}}));
      stream=sources(data.rows,data.from,data.through);
      status.textContent='Detailzeitraum '+data.from+' bis '+data.through+' · '+stream.length+' Messreihen'+(data.sync?.state==='hold'?' · Import angehalten':'')+'.';
      for(const s of stream){const o=el('option',(labels[s.metric_code]||s.metric_code)+' · '+s.family+' / '+s.source_field+' / '+s.variant+' ('+s.days+' Tage)');o.value=s.key;select.append(o);}
      select.disabled=!stream.length;if(stream.some(s=>s.key===previous))select.value=previous;
      else{const pref=stream.find(s=>s.metric_code==='overnight_hrv')||stream.find(s=>s.metric_code==='resting_hr');if(pref)select.value=pref.key;}
      coverage.replaceChildren(table(['Quelle','Tage mit gespeicherten Werten','Letzte Abfrage: Daten','204','404','Ohne datierte Werte','Nicht abgefragt'],coverageSummary(data).map(c=>[c.family,String(c.stored_days),String(c.DATA),String(c.NO_CONTENT),String(c.NOT_FOUND),String(c.NO_DATED_DATA),String(c.NOT_QUERIED)])));
      showSource();
    }catch{if(n===generation){clear();recovery.clear('Recovery konnte nicht geladen werden.');status.textContent='Wellness Analytics konnte nicht geladen werden.';}}
  }
  function changeMode(next){
    if(next===mode)return;mode=next;const isLong=mode==='long';
    $('#wellnessModeCurrent').setAttribute('aria-pressed',String(!isLong));$('#wellnessModeLong').setAttribute('aria-pressed',String(isLong));
    $('#wellnessShortDays').hidden=isLong;$('#wellnessLongYears').hidden=!isLong;
    $('#wellnessShortTerm').hidden=isLong;$('#wellnessLongTerm').hidden=!isLong;
    load();
  }
  $('#wellnessModeCurrent').addEventListener('click',()=>changeMode('current'));$('#wellnessModeLong').addEventListener('click',()=>changeMode('long'));
  form.addEventListener('submit',e=>{e.preventDefault();load();});select.addEventListener('change',showSource);day.addEventListener('change',showDay);load();
}

function compactTodayTrend(c){
 const points=c.points.slice(-7),values=points.map(p=>p.value).filter(Number.isFinite);
 if(!values.length)return el('small','Kein Verlauf');
 const svg=svgEl('svg',{viewBox:'0 0 100 36',class:'today-trend',role:'img','aria-label':c.label+' · 7 Tage, '+values.length+' eindeutige Tageswerte. Lücken bleiben offen.'});
 const scaleValues=[...values,c.lower,c.upper].filter(Number.isFinite);
 const min=Math.min(...scaleValues),max=Math.max(...scaleValues),pad=Math.max((max-min)*.08,Math.abs(max)*.015,.01),lo=min-pad,hi=max+pad;
 const x=i=>4+i*92/6,y=v=>32-(v-lo)/(hi-lo)*28;
 if(c.reference){svg.append(svgEl('rect',{x:4,y:y(c.upper),width:92,height:Math.max(1,y(c.lower)-y(c.upper)),class:'recovery-band'}));svg.append(svgEl('line',{x1:4,x2:96,y1:y(c.reference.mean),y2:y(c.reference.mean),class:'recovery-baseline'}));}
 let d='',open=false;points.forEach((p,i)=>{if(!Number.isFinite(p.value)){open=false;return;}d+=(open?' L':' M')+x(i)+' '+y(p.value);open=true;});
 if(d)svg.append(svgEl('path',{d,class:'recovery-trace'}));
 points.forEach((p,i)=>{if(Number.isFinite(p.value)){const dot=svgEl('circle',{cx:x(i),cy:y(p.value),r:2,class:'recovery-dot'});dot.append(svgEl('title',{},p.date+' · '+value(p.value,c)));svg.append(dot);}});
 return svg;
}
export async function loadTodayRecovery(api){
  const date=$('#todayRecoveryDate'),target=$('#todayRecoveryMetrics'),sync=$('#settingsSync');
  if(!date||!target)return;
  try{
    const data=await api('/api/v1/wellness/analytics?days=7');
    const model=compareRecovery(data);
    date.textContent='Messstichtag '+model.through+' · Import bis '+(data.sync?.through_date||'unbekannt')+(data.sync?.state==='hold'?' · Import angehalten':'')+' · Verlauf: 7 Tage';
    if(sync)sync.textContent='Wellness-Import: '+(data.sync?.through_date||'Kein Importcheckpoint')+' · '+(data.sync?.state||'unbekannt')+'. Kein Nachweis eines geplanten Laufs allein durch den Datenstand.';
    target.replaceChildren();
    for(const c of model.cards.filter(c=>['overnight_hrv','resting_hr','sleep_duration'].includes(c.id))){
      const wrap=el('div'),dt=el('dt',labels[c.id]||c.label),dd=el('dd',value(c.current,c));
      const states={within:'Im Referenzband',above:'Über Referenzband',below:'Unter Referenzband',missing:'Kein Tageswert',ambiguous:'Mehrdeutige Tageswerte',no_reference:'Referenz fehlt'};
      const note=el('small',states[c.state]||'Unbekannt');note.className='metric-state';
      const ref=el('small',c.reference?'28-Tage-Ref. '+value(c.reference.mean,c):'Keine Referenz');ref.className='metric-reference';
      const change=el('small',c.delta===null?'Wochenvergleich fehlt':'Änderung zur Vorwoche: '+(c.delta>0?'+':'')+value(c.delta,c));change.className='metric-reference';
      wrap.append(dt,dd,note,ref,compactTodayTrend(c),change);target.append(wrap);
    }
  }catch{target.replaceChildren();date.textContent='Erholungsdaten konnten nicht geladen werden.';if(sync)sync.textContent='Datenstand nicht verfügbar.';}
}
