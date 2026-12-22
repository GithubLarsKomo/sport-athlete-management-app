// G2UX — route state and in-memory drafts. Never persist personal input in browser storage.
const views=[...document.querySelectorAll('[data-view]')], routes=[...document.querySelectorAll('[data-route]')];
const known=new Set(views.map(v=>v.dataset.view));
const route=()=>{const key=location.hash.slice(1);return known.has(key)?key:'today';};
let active=null;
function show(){
  if(!views.length||!document.querySelector('#workspace-main'))return;
  let next=route();
  if(next==='recovery'&&document.body.dataset.role==='coach'){
    history.replaceState(null,'',location.pathname+location.search+'#today');next='today';
  }
  for(const v of views)v.hidden=v.dataset.view!==next;
  for(const a of routes){
    const match=a.dataset.route===next||(a.closest('.mobile-nav')&&a.dataset.route==='settings'&&['diagnostics','adaptation'].includes(next));
    if(match)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');
  }
  if(active!==null&&active!==next){
    document.querySelector('#heading-'+next)?.focus({preventScroll:true});window.scrollTo(0,0);
  }
  active=next;
}
document.querySelector('.skip-link')?.addEventListener('click',e=>{e.preventDefault();document.querySelector('#heading-'+route())?.focus();});
window.addEventListener('hashchange',show);
new MutationObserver(show).observe(document.body,{attributes:true,attributeFilter:['data-role']});
show();
const header=document.querySelector('.topbar');
if(header&&typeof ResizeObserver==='function')new ResizeObserver(()=>document.body.style.setProperty('--chrome-height',header.offsetHeight+'px')).observe(header);
const dirty=new Set();
const excluded=new Set(['wellnessRange','wellnessAnalyticsRange']);
function tracked(el){const form=el.closest?.('form');return form&&!excluded.has(form.id)?form:el.id==='adaptationProposalJson'?el:null;}
function mark(e){const form=tracked(e.target);if(form)dirty.add(form);}
document.addEventListener('input',mark);document.addEventListener('change',mark);
document.addEventListener('sport:draft-saved',e=>dirty.delete(e.target));
document.addEventListener('reset',e=>dirty.delete(e.target));
window.addEventListener('beforeunload',e=>{if([...dirty].some(el=>el.isConnected)){e.preventDefault();e.returnValue='';}});
export const isDirty=el=>dirty.has(el);
export function markDirty(el){if(el)dirty.add(el);}
export function saved(el){el?.dispatchEvent(new Event('sport:draft-saved',{bubbles:true}));}
export function allowDiscard(elements){
  const pending=Array.from(elements).filter(el=>dirty.has(el));
  if(!pending.length)return true;
  if(!window.confirm('Ungespeicherte Eingaben verwerfen?'))return false;
  for(const el of pending){dirty.delete(el);if(el.tagName==='FORM')el.reset();}
  return true;
}
