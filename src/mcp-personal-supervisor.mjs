// Retry only a competing Unix socket. Never unlink a path, even if stale.
export function createPersonalSupervisor({start,report=()=>{},delayMs=2000}){
 let bridge=null,timer=null,pending=null,stopped=false,reported=null;
 function publish(state){if(state!==reported){reported=state;report(state);}}
 function attempt(){
  if(stopped||bridge||pending)return pending;
  pending=(async()=>{
   try{
    const candidate=await Promise.resolve().then(start);
    if(stopped){await candidate?.close();return;}
    if(candidate){bridge=candidate;publish('READY');}
   }catch(e){
    if(stopped)return;
    publish('HOLD');
    if(e?.code==='SOCKET_OCCUPIED'||e?.code==='EADDRINUSE'){
     timer=setTimeout(()=>{timer=null;attempt();},delayMs);timer.unref?.();
    }
   }finally{pending=null;}
  })();
  return pending;
 }
 return Object.freeze({start:attempt,async close(){stopped=true;if(timer)clearTimeout(timer);await pending;if(bridge){const active=bridge;bridge=null;await active.close();}}});
}
