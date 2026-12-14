'use strict';
const path=require('node:path');
const worker=path.resolve(__dirname,'./worker');
const {createRealWebsiteWaRouting,operationIdFor}=require(path.join(worker,'vendor/model-real-wa-review/websiteRealWaRouting.cjs'));
const {createRealWaTransport}=require(path.join(worker,'vendor/model-real-wa-review/websiteRealWaTransport.cjs'));
const {createRealWaQuota}=require(path.join(worker,'vendor/model-real-wa-review/websiteRealWaQuota.cjs'));

function createBoundText({client,owner,ref,selfPeer,verify,isCurrent,store,openHumanResources,onSafeState,inbox,downloadImage,fallbackFor}) {
  const {authority,appearance,callTextModel:callModel}=store;
  const channels=new Map();
  const projections=new WeakMap();
  const prepared=new (require('node:async_hooks').AsyncLocalStorage)();
  const arrivals=new Map(),observed=new Map(),fallbackTurns=new (require('node:async_hooks').AsyncLocalStorage)();
  function noteArrival({peerRef,eventRef}) {
    arrivals.delete(peerRef);arrivals.set(peerRef,eventRef);
    if(arrivals.size>1024)arrivals.delete(arrivals.keys().next().value);
    observed.set(eventRef,peerRef);
    if(observed.size>4096)observed.delete(observed.keys().next().value);
  }
  async function assertTextLanguageCapability(x) {
    if(x.choice!=='yue_hant')throw Error('TEXT_LANGUAGE_UNAVAILABLE');
  }
  function check() {
    if(isCurrent()!==true) throw Error('WA_OWNER_NO_LONGER_CURRENT');
  }
  async function approvedPeer(peer) {
    check();
    if(peer===selfPeer||!/^\d{8,15}@c\.us$/.test(peer)) return false;
    const state=await authority.query('select local_sandbox.website_public_incoming_peer($1,$2) state',[ref,peer]);
    check();
    return state?.approved===true;
  }
  async function bind(event) {
    check();const e=verify(event);
    if(e.serviceAccountRef!==ref||!(e.inputSource==='sdk_received'||(e.inputSource==='operator_test_v1'&&typeof e.eventRef==='string'&&e.eventRef.startsWith('operator-test-v1:')))||!e.isPrivate||e.fromMe!==false||
       !(await approvedPeer(e.peerRef))) throw Error('WA_FRESH_BOUND_EVENT_REQUIRED');
    const operationId=operationIdFor(e);
    const context=appearance.project(await authority.resolve({serviceAccountRef:ref,peerRef:e.peerRef,operationId}),{});
    check();
    if(context.route.serviceAccountRef!==ref||context.route.peerRef!==e.peerRef||!context.scope.accountId) throw Error('WA_BOUND_PEER_MISMATCH');
    const retained={account:context.scope.accountId,peer:e.peerRef,scope:context.scope,binding:context.route,operationId,existing:!!context.existingOperation};
    projections.set(retained,context);
    return retained;
  }
  function channel(peer) {
    if(channels.has(peer))return channels.get(peer);
    let routing;
    const transport=createRealWaTransport({client,serviceAccountRef:ref,approvedPeer:peer,assertServiceCurrent:request=>{
        check();
        const turn=fallbackTurns.getStore();
        if(turn && turn.id===request.operationId)turn.current();
      },
      beforePart:async request=>{
        check();
        const context=appearance.project(await authority.resolve({serviceAccountRef:ref,peerRef:peer,bindingId:request.route.bindingId,
          bindingVersion:request.route.bindingVersion,scope:request.scope,operationId:request.operationId,appearanceInput:request.appearanceInput}),request.scope);
        if(context.existingOperation?.status!=='sending_test'||context.existingOperation.operationKind!=='text_v1')throw Error('WA_ROUTE_STALE');
        await routing.assertBeforePart(request,context);check();
      }});
    const resolveOutputKind=Object.assign(async()=>({kind:'text_v1'}),{kind:'server_text_only'});
    const petTextBinding={async runGeneration(verifyCurrent,work){
      await verifyCurrent();check();
      return work(async request=>{await verifyCurrent();check();const result=await callModel(request);await verifyCurrent();check();return result;});
    }};
    let imagePeer;
    const createImages=()=>imagePeer??=store.createIncomingPeer({instance:owner.instance,
      appearanceTuple:appearance.tuple,serviceAccountRef:ref,approvedPeer:peer,serviceCurrent:isCurrent,downloadImage});
    const incomingImages={};
    for(const name of ['claim','prepare','messageFor','call','assertCurrentReply','fallbackReason','release']){
      incomingImages[name]=(...args)=>createImages()[name](...args);
    }
    routing=createRealWebsiteWaRouting({serviceAccountRef:ref,verifyTransportEvent:verify,authority,resolveOutputKind,
      callModel:request=>(prepared.getStore()??callModel)(request),transport,petTextBinding,appearanceRuntime:appearance,quota:createRealWaQuota({transport,instance:owner.instance}),incomingImages,
      assertTextLanguageCapability});
    const c={routing,transport,human:null};
    c.humanPeer=()=>c.human??=(require('./typed-human-peer.cjs').openTypedHumanPeer({
      client,owner,ref,peer,isCurrent,store,routing,transport,onSafeState,assertTextLanguageCapability,
      originalTextBranch(call,{event,options,arrival}) {
        if(options.legacy)return prepared.run(callModel,()=>routing.consumeEvent(event));
        const {textChildOperationId}=require('./worker/media/voice/preparedReply.cjs');
        const {PHOTO_UNAVAILABLE_NOTE}=require('./worker/media/r3/photoScene.cjs');
        const id=textChildOperationId(operationIdFor(event));
        function current() {
          check();
          if(arrivals.get(peer)!==arrival.latest || (arrival.observed && arrival.latest!==event.eventRef))
            throw Error('WA_ROUTE_STALE');
        }
        current();
        let used=false;
        async function read(request) {
          current();
          if(used)throw Error('PHOTO_FALLBACK_SINGLE_CALL');
          used=true;
          const payload=structuredClone(request.payload),parts=payload.systemInstruction.parts;
          parts[parts.length-1]={text:parts[parts.length-1].text+'\\n\\n'+PHOTO_UNAVAILABLE_NOTE};
          try {const result=await callModel({...request,payload});current();return result;}
          catch(error){current();throw error;}
        }
        return fallbackTurns.run({id,current},()=>prepared.run(read,()=>routing.consumePreparedText(event)));
      },
      withPreparedReply:(read,event)=>prepared.run(read,()=>routing.consumePreparedText(event))
    },openHumanResources));channels.set(peer,c);return c;
  }
  async function ordinary(inbound) {
    const {verified,scope,markStage}=inbound;
    if(verified.kind==='private_image'&&!scope.existing){
      const routing=channel(scope.peer).routing;
      const retained={scope:scope.scope,binding:scope.binding};
      let fallback;
      try{
        markStage?.('image_prepare');
        try{await routing.captureEvent(verified,retained);}
        catch(error){
          const reason=routing.imageFallbackReason(verified);
          if(!['download_failed','unreadable'].includes(reason))throw error;
          fallback=fallbackFor(verified,reason);
          await routing.captureEvent(fallback,retained);
        }
        check();
        markStage?.(fallback?'image_fallback':'image_reply');
        const result=await routing.consumeEvent(fallback??verified);
        if(!fallback||result.operationId!==operationIdFor(fallback))return result;
        return {...result,operationId:scope.operationId,fallbackOperationId:result.operationId};
      }finally{
        await routing.releaseImage(verified);
        if(fallback)await routing.releaseImage(fallback);
      }
    }
    if(verified.kind!=='private_text'||scope.existing)throw Error('FRESH_TEXT_OPERATION_REQUIRED');
    const arrival={latest:arrivals.get(scope.peer),observed:observed.get(verified.eventRef)===scope.peer};
    markStage?.('capture');
    const c=channel(scope.peer),routing=c.routing;
    await routing.captureEvent(verified,{scope:scope.scope,binding:scope.binding});
    check();
    const initial=projections.get(scope);
    if(openHumanResources && ['male','female'].includes(initial?.published?.publishedConfig?.roleType))
      { markStage?.('human_peer'); const peer = await c.humanPeer(); check(); return peer.consume(verified,initial,arrival,markStage); }
    if (openHumanResources && initial?.appearance?.input?.mode==='pet_not_applicable') {
      const route=await require('./standalone-turn-route.cjs').selectTurnRoute(
        request=>callModel({...request,scope:initial.scope}),verified,initial);
      if(route==='new_photo') {
        c.petResources??=openHumanResources({client,store,ref,peer:scope.peer,isCurrent,onSafeState,assertTextLanguageCapability});
        const resources=await c.petResources;
        check();
        return require('./pet-requested-photo.cjs').consumePetPhoto({event:verified,initial,inbox,channel:c,
          resources,store,instance:owner.instance,verify,isCurrent,check});
      }
      // Pet conversation: voice-in (isInboundVoice eventRef, ptt/audio mark) -> one
      // random 貓/狗 voice note. Text-in stays on the existing pet text path.
      // Modality is the media-type mark only; no keyword/phrase/regex lists.
      // Species is publishedConfig.roleType only (cat|dog). petBreedId is ignored.
      // Prepare failure falls through to existing pet text for this turn only.
      if(route==='conversation') {
        const inboundVoice=require('./worker/media/voice/voiceSendGate.cjs').isInboundVoice(verified.eventRef)===true;
        if(inboundVoice){
          const prepared=await require('./pet-conversation-voice.cjs').tryPreparePetConversationVoice({
            roleType:initial?.published?.publishedConfig?.roleType,
            petReferenceSubject:initial?.appearance?.petReference?.subject,
            inboundVoice:true,
            MessageMedia:require('./node_modules/whatsapp-web.js').MessageMedia
          });
          if(prepared){
            markStage?.('pet_voice');
            return routing.consumePetConversationVoice(verified,prepared);
          }
        }
      }
    }
    return routing.consumeEvent(verified);
  }
  return {approvedPeer,bind,ordinary,noteArrival,async close(){await Promise.all([...channels.values()].map(async c=>{
    try{if(c.human)await (await c.human).close();}finally{try{if(c.petResources)await (await c.petResources).close();}finally{await c.transport.close();}}
  }));}};
}
module.exports={createBoundText};
