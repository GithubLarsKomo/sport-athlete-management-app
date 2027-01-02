// Presentation-only period selection. No training reasoning or plan mutation.
export const berlinDay = date => new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
export function shiftDay(day,offset){
 const d=new Date(day+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+offset);return d.toISOString().slice(0,10);
}
export function reviewWindows(day){
 const yesterday=shiftDay(day,-1),weekday=new Date(day+'T12:00:00Z').getUTCDay(),monday=shiftDay(day,-((weekday+6)%7));
 return {daily:{kind:'daily',from:yesterday,through:yesterday},weekly:{kind:'weekly',from:shiftDay(monday,-7),through:shiftDay(monday,-1)}};
}
export function selectCurrentReview(rows,window,day){
 if(!Array.isArray(rows))return null;
 const valid=rows.filter(r=>r&&r.kind===window.kind&&r.period_complete===true&&r.period_from===window.from&&r.period_through===window.through&&typeof r.recommendation_from==='string'&&typeof r.recommendation_through==='string'&&r.recommendation_from<=day&&r.recommendation_through>=day&&typeof r.recommendation==='string'&&r.recommendation.trim()&&Number.isInteger(r.revision)&&r.revision>0);
 return valid.sort((a,b)=>b.revision-a.revision)[0]??null;
}
export function previewText(value,max=170){
 const s=typeof value==='string'?value.trim():'';
 const chars=Array.from(s);return chars.length<=max?s:chars.slice(0,max).join('').trimEnd()+' …';
}
