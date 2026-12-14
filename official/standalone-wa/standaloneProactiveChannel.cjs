'use strict';
const path=require('node:path');
const {createRealWaTransport}=require('./worker/vendor/model-real-wa-review/websiteRealWaTransport.cjs');
const {createRealWaQuota}=require('./worker/vendor/model-real-wa-review/websiteRealWaQuota.cjs');
const {createPetPhotoNativeStore}=require('./worker/media/photo/petPhotoNativeStore.cjs');
const fail=c=>Object.assign(Error(c),{code:c});

/**
 * Standalone proactive channel adapter.
 * Wraps live transport + quota + provisioner GPR + petPhotoNative.
 * Does NOT restore websitePublicWaService.
 * Fix 20261206: createRealWaTransport requires beforePart; wire guards like PublicWa.
 */
function createStandaloneProactiveChannelFactory({
  client, owner, serviceAccountRef, isCurrent, store, openHumanResources, galleryRoot=null, onSafeState=()=>{}
}={}){
  if(!client||!owner||typeof serviceAccountRef!=='string'||typeof isCurrent!=='function'||!store?.authority?.query)
   throw fail('STANDALONE_PROACTIVE_CHANNEL_REQUIRED');
  const channels=new Map();
  const proactiveGuards=new Map();
  const proactiveSdkObservers=new Map();
  const query=store.authority.query;
  const appearance=store.appearance;

  async function channelFor(peerRef){
   if(typeof peerRef!=='string'||!/^\d{8,15}@c\.us$/.test(peerRef))throw fail('RW_PEER_REQUIRED');
   if(channels.has(peerRef))return channels.get(peerRef);

   const transport=createRealWaTransport({
    client,
    serviceAccountRef,
    approvedPeer:peerRef,
    assertServiceCurrent:()=>{if(isCurrent()!==true)throw fail('WA_OWNER_NO_LONGER_CURRENT');},
    onSdkSubmit:event=>{const observe=proactiveSdkObservers.get(event?.operationId);if(observe)observe(event);},
    beforePart:async request=>{
     if(isCurrent()!==true)throw fail('WA_SERVICE_UNAVAILABLE');
     const proactiveGuard=proactiveGuards.get(request?.operationId);
     if(proactiveGuard)await proactiveGuard(request);
     if(isCurrent()!==true)throw fail('WA_SERVICE_UNAVAILABLE');
    }
   });
   const proactiveQuota=createRealWaQuota({transport,instance:owner.instance});
   const petPhotoNative=createPetPhotoNativeStore({
    query, instance:owner.instance, appearanceTuple:appearance.tuple,
    serviceCurrent:()=>isCurrent()===true
   });

   let generatedPhotoRuntime=null;
   if(typeof openHumanResources==='function'){
    try{
     const resources=await openHumanResources({
      client, store, ref:serviceAccountRef, peer:peerRef, isCurrent,
      onSafeState, assertTextLanguageCapability:async x=>{
       if(x?.choice!=='yue_hant')throw Error('TEXT_LANGUAGE_UNAVAILABLE');
      }
     });
     generatedPhotoRuntime=resources?.producerOptions?.generatedPhotoRuntime||null;
    }catch(e){
     // Photo path may seal; text proactive can still run when gates require generatedReady=false path → text only.
     generatedPhotoRuntime=null;
     try{onSafeState({phase:'proactive_generated_runtime_unavailable',sent:false});}catch{}
    }
   }

   const channel=Object.freeze({
    transport,
    proactiveQuota,
    petPhotoNative,
    generatedPhotoRuntime,
    registerProactiveGuard(id,guard,observer){
     if(proactiveGuards.has(id)||typeof guard!=='function'||typeof observer!=='function')throw fail('RW_GUARD_CONFLICT');
     proactiveGuards.set(id,guard);proactiveSdkObservers.set(id,observer);
     return()=>{proactiveGuards.delete(id);proactiveSdkObservers.delete(id);};
    },
    async close(){
     const errors=[];
     try{await generatedPhotoRuntime?.close?.();}catch{errors.push(true);}
     try{await transport.close();}catch{errors.push(true);}
     if(errors.length)throw fail('WA_CHANNEL_CLOSE_UNCONFIRMED');
    }
   });
   channels.set(peerRef,channel);
   return channel;
  }

  async function close(){
   await Promise.allSettled([...channels.values()].map(c=>c.close()));
   channels.clear();proactiveGuards.clear();proactiveSdkObservers.clear();
  }

  return Object.freeze({channelFor,close,inspect:()=>({peers:channels.size,guards:proactiveGuards.size})});
}

module.exports={createStandaloneProactiveChannelFactory};
