// Calendar contracts shared by the private MCP and owner-facing journal API.
const DAY=86400000;
export function isReviewDate(s){
 if(typeof s!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(s)||s<'1900-01-01'||s>'2199-12-31')return false;
 const d=new Date(s+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===s;
}
const ms=s=>Date.parse(s+'T00:00:00Z');
const shift=(s,n)=>new Date(ms(s)+n*DAY).toISOString().slice(0,10);
export function reviewPeriod(input,today){
 const {kind,period_from:from,recommendation_from:rf,recommendation_through:rt}=input;
 if(!['daily','weekly'].includes(kind)||![from,rf,rt,today].every(isReviewDate)||from>today)return null;
 if(kind==='weekly'&&new Date(ms(from)).getUTCDay()!==1)return null;
 const through=shift(from,kind==='weekly'?6:0);
 if(!isReviewDate(through)||rf<from||rf>rt||ms(rt)-ms(rf)>=7*DAY||rt>shift(through,31))return null;
 return {period_through:through,period_complete:through<today};
}
export function validReviewRange({from,through,kind,include_history,limit}){
 return isReviewDate(from)&&isReviewDate(through)&&ms(through)>=ms(from)&&ms(through)-ms(from)<366*DAY&&
 (kind===undefined||kind==='daily'||kind==='weekly')&&(include_history===undefined||typeof include_history==='boolean')&&
 Number.isInteger(limit)&&limit>=1&&limit<=10;
}
