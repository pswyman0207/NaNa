'use strict';
const {createRwRuntime}=require('./worker/proactive/rwRuntime.cjs');
const {createStandaloneProactiveTextResources}=require('./worker/media/standaloneProactiveTextResources.cjs');
const {createStandaloneProactiveChannelFactory}=require('./standaloneProactiveChannel.cjs');
const {createPeerTurnScheduler}=require('./worker/media/voice/preparedReply.cjs');
const {rwDurableLog}=require('./worker/proactive/rwDurableLog.cjs');
const fail=c=>Object.assign(Error(c),{code:c});

/**
 * Hang point (rewrite 20261205 + startfix 20261206):
 * Started from wa-session.cjs immediately after createBoundText succeeds.
 * Closed from wa-session release().
 * Needs live client, serviceAccountRef, store.authority.query, appearance,
 * openHumanResources, owner.instance — without PublicWa / ALY-20.
 */
async function startStandaloneProactive({
  client, owner, serviceAccountRef, isCurrent, store, openHumanResources, onSafeState=()=>{},
  humanReplyOptions=null, signal=null
}={}){
  if(!client||!owner?.instance||typeof serviceAccountRef!=='string'||!store?.authority?.query||!store?.appearance)
   throw fail('STANDALONE_PROACTIVE_HOST_REQUIRED');

  let textRoute=null;
  if(typeof store.getTextRoute==='function'){
   try{textRoute=store.getTextRoute();}catch{textRoute=null;}
  }
  if(!textRoute){
   const {openTextRoute}=require('./standalone-openai-text.cjs');
   textRoute=openTextRoute(store.authority.query);
  }
  const resources=createStandaloneProactiveTextResources({
   openai:textRoute.openai, usage:textRoute.usage,
   log:o=>onSafeState({phase:'proactive_text_provider', ...o, sent:false})
  });
  if(!resources.inspect().available){
   rwDurableLog('host_text_unavailable',{code:'PROACTIVE_TEXT_UNAVAILABLE'});
   throw fail('PROACTIVE_TEXT_UNAVAILABLE');
  }

  const channels=createStandaloneProactiveChannelFactory({
   client, owner, serviceAccountRef, isCurrent, store, openHumanResources, onSafeState
  });

  const turns=createPeerTurnScheduler({maxQueued:100});
  const appearanceRuntime=store.appearance;
  const photoSupport=humanReplyOptions?{
   query:store.authority.query,
   instance:humanReplyOptions.instance||owner.instance,
   sidecar:humanReplyOptions.sidecar,
   provider:humanReplyOptions.provider
  }:null;

  const runtime=createRwRuntime({
   query:store.authority.query,
   instance:owner.instance,
   serviceAccountRef,
   appearanceRuntime,
   resources,
   serviceCurrent:()=>isCurrent()===true&&!(signal&&signal.aborted),
   channelFor:peer=>channels.channelFor(peer),
   assertTextLanguageCapability:async x=>{
    if(x?.choice!=='yue_hant')throw Error('TEXT_LANGUAGE_UNAVAILABLE');
   },
   runPeer:(ids,fn)=>turns.run(ids.peerRef,fn),
   photoSupport,
   modelAccess:textRoute,
   onSafeResult:o=>onSafeState({
    phase:'proactive_'+o.phase,
    operationId:typeof o.operationId==='string'?o.operationId:null,
    platformAcceptedAt:typeof o.platformAcceptedAt==='string'?o.platformAcceptedAt:null,
    sent:o.sent===true,
    handsetVerified:o.handsetVerified===true
   })
  });
  await runtime.start();
  const snap=runtime.inspect?.()||{};
  if(!snap.started||snap.sealed){
   rwDurableLog('host_start_rejected',{started:!!snap.started,sealed:!!snap.sealed,schedulerStarted:!!snap.scheduler?.started});
   throw fail(snap.sealed?'PROACTIVE_RUNTIME_SEALED':'PROACTIVE_RUNTIME_NOT_STARTED');
  }
  rwDurableLog('host_started',{started:true,sealed:false,schedulerStarted:!!snap.scheduler?.started,ticks:snap.scheduler?.counters?.ticks||0});
  onSafeState({phase:'proactive_rewrite_started',sent:false});

  return Object.freeze({
   runtime,
   async close(){
    try{await runtime.beginDrain?.();}finally{
     try{await runtime.close();}finally{await channels.close();await resources.close();}
    }
   },
   inspect:()=>({runtime:runtime.inspect?.()||null, channels:channels.inspect()})
  });
}

module.exports={startStandaloneProactive};
