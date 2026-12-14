'use strict';const TAX=require('../errorTaxonomy.cjs');const {logCaught:__wLog}=require('../errorTaxonomy.cjs');
const {createRwScheduleStore}=require('./rwScheduleStore.cjs');
const {createRwTextHandler}=require('./rwTextHandler.cjs');
const {createProactiveScheduler}=require('./scheduler.cjs');
const {createPhotoClock}=require('./rwPhotoClock.cjs');
const {rwDurableLog}=require('./rwDurableLog.cjs');
function emitStartupClass(stage,e){try{const pick=(v,re)=>typeof v==='string'&&re.test(v)?v:null;const name=e&&e.constructor&&typeof e.constructor.name==='string'?e.constructor.name:typeof e;process.stdout.write(JSON.stringify({event:'PUBLIC_WA_PROACTIVE_STARTUP_SEAL_CLASS',stage:['seed','scheduler_start','on_safe_result'].includes(stage)?stage:'other',errorClass:pick(name,/^[A-Za-z]{1,40}$/)||'other',code:pick(e?.code,/^[A-Z0-9_]{1,64}$/),sqlState:pick(e?.sqlState,/^[0-9A-Z]{5}$/),safeKind:pick(e?.safeKind,/^[a-z_]{1,40}$/),pgStage:pick(e?.stage,/^(connect|begin|role|execute|commit|committed|release)$/),transactionOutcome:pick(e?.transactionOutcome,/^(rolled_back|unknown)$/),atUtc:new Date().toISOString()})+'\n');}catch(__wErr){__wLog('proactive/rwRuntime.cjs:emitStartup',__wErr);}}
function scopeKey(scope){return scope&&scope.accountId&&scope.characterId&&scope.epoch?scope.accountId+'|'+scope.characterId+'|'+scope.epoch:null;}
function createRwRuntime({query,instance,serviceAccountRef,appearanceRuntime,resources,serviceCurrent,channelFor,runPeer,assertTextLanguageCapability,onSafeResult=()=>{},photoSupport=null,modelAccess=null}={}){
 const store=createRwScheduleStore({query,instance,serviceAccountRef,appearanceTuple:appearanceRuntime.tuple,projectContext:appearanceRuntime.project,modelAccess});
 let sealed=false,started=false,closing=false,startWork=null,closeWork=null;
 const inbound=new Map(),inFlight=new Set(),photoJobs=new Set();
 const clock=createPhotoClock();
 function inboundVersion(peerRef){return inbound.get(peerRef)||0;}
 function isInFlight(scope){const k=scopeKey(scope);return k?inFlight.has(k):false;}
 function enqueue(scope,job){
  const k=scopeKey(scope);if(k)inFlight.add(k);
  const work=Promise.resolve().then(job).catch(__wErr=>{__wLog('proactive/rwRuntime.cjs:enqueue',__wErr);}).finally(()=>{if(k)inFlight.delete(k);photoJobs.delete(work);});
  photoJobs.add(work);return work;
 }
 const photo=photoSupport&&typeof photoSupport.query==='function'?Object.freeze({
  query:photoSupport.query,instance:photoSupport.instance||instance,sidecar:photoSupport.sidecar,provider:photoSupport.provider,
  clock,inboundVersion,isInFlight,enqueue
 }):null;
 const handle=createRwTextHandler({store,resources,query,appearanceRuntime,serviceCurrent:()=>!closing&&!sealed&&serviceCurrent(),channelFor,assertTextLanguageCapability,onSafeResult,photo});
 const scheduler=createProactiveScheduler({store,handle:async h=>{let ctx;try{ctx=await store.readContext(h);}catch(e){__wLog('proactive/rwRuntime.cjs:readContext',e);if(TAX.isBusy(e)){try{await store.releaseUnsubmitted(h,'BUSY_RETRY_LATER');return;}catch(e2){__wLog('proactive/rwRuntime.cjs:release',e2);}}await store.cancel(h);return;}let entered=false;try{return await runPeer({accountId:ctx.scope.accountId,peerRef:ctx.route.peerRef},()=>{entered=true;return handle(h);});}catch(e){if(!entered&&['WA_SERVICE_BUSY','WA_SERVICE_UNAVAILABLE'].includes(e?.code)){await store.releaseUnsubmitted(h,e?.code==='WA_SERVICE_BUSY'?'WA_SERVICE_BUSY':'WA_SERVICE_UNAVAILABLE');return;}throw e;}},log:()=>onSafeResult({phase:'scheduler_bookkeeping_uncertain',sent:false})});
 function beginDrain(){closing=true;return scheduler.close();}
 return Object.freeze({
  start(){if(startWork)return startWork;startWork=(async()=>{let stage='seed';try{await store.openEligible();if(closing||sealed){rwDurableLog('runtime_start_aborted',{closing,sealed,stage});return;}stage='scheduler_start';scheduler.start();started=true;stage='on_safe_result';onSafeResult({phase:'scheduled',sent:false});rwDurableLog('runtime_scheduler_armed',{intervalMs:60000});try{await scheduler.tick();rwDurableLog('runtime_first_tick_done',{counters:scheduler.inspect().counters});}catch(tickErr){rwDurableLog('runtime_first_tick_error',{code:typeof tickErr?.code==='string'?tickErr.code:null,message:typeof tickErr?.message==='string'?tickErr.message.slice(0,120):null});}}catch(e){sealed=true;emitStartupClass(stage,e);rwDurableLog('runtime_startup_sealed',{stage,code:typeof e?.code==='string'?e.code:null,sqlState:typeof e?.sqlState==='string'?e.sqlState:null,message:typeof e?.message==='string'?e.message.slice(0,160):null});await scheduler.close();onSafeResult({phase:'startup_sealed',sent:false});throw e;}})();return startWork;},
  async noteArrival(meta){if(closing||sealed)return;try{if(meta.serviceAccountRef!==serviceAccountRef)throw Error('RW_SERVICE_MISMATCH');await store.noteVerifiedPrivateArrival(meta.peerRef,meta.eventRef);inbound.set(meta.peerRef,(inbound.get(meta.peerRef)||0)+1);}catch(e){rwDurableLog('arrival_bookkeeping_failed',{code:typeof e?.code==='string'?e.code:null,message:typeof e?.message==='string'?e.message.slice(0,160):null,sealed:false,schedulerClosed:false});onSafeResult({phase:'arrival_bookkeeping_failed',sent:false});}},
  beginDrain,
  close(){if(closeWork)return closeWork;closing=true;closeWork=(async()=>{await scheduler.close();if(startWork)await startWork;await Promise.allSettled([...photoJobs]);store.close();})();return closeWork;},
  inspect:()=>Object.freeze({started,closing,sealed,scheduler:scheduler.inspect(),photoInFlight:inFlight.size,photoClockFile:clock.file})
 });
}
module.exports={createRwRuntime};
