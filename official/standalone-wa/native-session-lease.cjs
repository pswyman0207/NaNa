'use strict';
const {performance}=require('node:perf_hooks');
const publish='select local_sandbox.website_public_wa_publish($1,$2,$3,$4,$5,$6) state';
// Use the existing WA transport-role query and bridge-codec key identifier, never an administrator connection.
function sessionLease({waQuery,bridgeKeyId,textReady,onLost,instance,expectedServiceRef}){
  if(typeof waQuery!=='function'||typeof textReady!=='function'||typeof onLost!=='function'||
    !/^[a-f0-9]{64}$/.test(bridgeKeyId))throw Error('Native WA lease configuration required');
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(instance)||
    !/^wwebjs:[a-f0-9]{64}$/.test(expectedServiceRef))throw Error('Enrolled WA service identity required');
  let owner=null,ref=null,url=null,deadline=0,timer=null,inflight=null,stopped=false;
  async function renew(){
    if(stopped||!owner)throw Error('Session closed');
    if(inflight)return inflight;
    const start=performance.now();
    inflight=(async()=>{
      if (await textReady()!==true || stopped) throw Error('WA text ingress unavailable');
      const result=await waQuery(publish,[instance,ref,url,bridgeKeyId,true,true]);
      if(result?.published!==true || performance.now()>=start+20000)throw Error('WA lease unconfirmed');
      if(!stopped)deadline=start+20000;
    })();
    try{await inflight;}finally{inflight=null;}
  }
  function stop(){
    stopped=true;deadline=0;
    clearInterval(timer);
  }
  return {
    async acquire(serviceRef,wid){
      if(owner||stopped)throw Error('Single WA owner required');
      if(serviceRef!==expectedServiceRef||wid?.server!=='c.us'||!/^\d{8,15}$/.test(wid.user))
        throw Error('Verified phone mapping required');
      owner=Object.freeze({instance});ref=serviceRef;url='https://wa.me/'+wid.user;
      return owner;
    },
    async markIngressReady(handle,serviceRef){
      if(stopped||handle!==owner||serviceRef!==ref||timer)throw Error('WA ingress identity mismatch');
      try{await renew();}catch(e){stop();throw e;}
      timer=setInterval(()=>{renew().catch(()=>{if(stopped)return;stop();onLost();});},5000);
    },
    assertCurrent:(handle,serviceRef)=>!stopped && owner!==null && handle===owner && serviceRef===ref && performance.now()<deadline,
    async release(handle){
      if(handle!==owner)return;
      stop();if(inflight)await inflight.catch(()=>{});
      // Expiration is bounded by the existing 20 s TTL. Never overwrite another owner's row to clear it.
    }
  };
}
module.exports={sessionLease};
