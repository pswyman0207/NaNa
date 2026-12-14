'use strict';const {logCaught:__wLog}=require('../errorTaxonomy.cjs');
const {rwDurableLog}=require('./rwDurableLog.cjs');
// A timer is not authority. Only the native store can return a stable owned slot.
// Construction/import does not start anything. The existing owner must call start.
function createProactiveScheduler({store,handle,intervalMs=60000,log=()=>{}}={}){
 //43.1 index.js385: fixed60s. No new frequency control in this port.
 if(['claimDue','releaseUnsubmitted','holdUnknown'].some(k=>typeof store?.[k]!=='function')||typeof handle!=='function'||intervalMs!==60000)throw Object.assign(Error('PROACTIVE_COMPOSITION_REQUIRED'),{code:'PROACTIVE_COMPOSITION_REQUIRED'});
 let closing=false,sealed=false,started=false,timer=null,work=null,closeWork=null;const counters={ticks:0,claimed:0,completed:0,held:0,claimUnknown:0,bookkeepingUnknown:0};
 const emit=stage=>{try{log({event:'PROACTIVE_SCHEDULER_STATE',stage,counters:{...counters}});}catch(__wErr){__wLog('proactive/scheduler.cjs:8',__wErr);}};
 function tick(){
  if(closing||sealed)return Promise.resolve();if(work)return work;
  work=(async()=>{
   counters.ticks++;try{await store.beginTick?.();}catch{counters.claimUnknown++;emit('seed_uncertain');return;}while(!closing&&!sealed){let claim;
   try{claim=await store.claimDue();}catch{counters.claimUnknown++;emit('claim_uncertain');return;}
   if(!claim)return;counters.claimed++;
   if(closing){try{await store.releaseUnsubmitted(claim,'SCHEDULER_DRAINING');}catch{counters.bookkeepingUnknown++;emit('release_uncertain');try{rwDurableLog('scheduler_sealed',{stage:'release_uncertain',sealed:false,schedulerClosed:false,counters:{...counters}});}catch(__wErr){__wLog('proactive/scheduler.cjs:release_seal_log',__wErr);}}return;}
   try{await handle(claim);counters.completed++;}
   catch{try{await store.holdUnknown(claim);counters.held++;}catch{counters.bookkeepingUnknown++;emit('hold_uncertain');try{rwDurableLog('scheduler_sealed',{stage:'hold_uncertain',sealed:false,schedulerClosed:false,counters:{...counters}});}catch(__wErr){__wLog('proactive/scheduler.cjs:hold_seal_log',__wErr);}}}
  }})().finally(()=>{work=null;});return work;
 }
 function start(){if(closing||sealed)throw Object.assign(Error('PROACTIVE_SCHEDULER_CLOSED'),{code:'PROACTIVE_SCHEDULER_CLOSED'});if(started)return;started=true;timer=setInterval(()=>{tick().catch(__wErr=>{__wLog('proactive/scheduler.cjs:20',__wErr);});},intervalMs);timer.unref?.();}
 function close(){if(closeWork)return closeWork;closing=true;if(timer)clearInterval(timer);timer=null;closeWork=(async()=>{if(work)await work;return Object.freeze({closed:true,active:false,sealed});})();return closeWork;}
 return Object.freeze({tick,start,close,inspect:()=>Object.freeze({started,closing,sealed,active:work!==null,counters:{...counters}})});
}
module.exports={createProactiveScheduler};
