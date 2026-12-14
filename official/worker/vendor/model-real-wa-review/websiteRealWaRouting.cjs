'use strict';
const {createHash}=require('node:crypto');
const {createWebsiteRuntime}=require('../human-vision-runtime-review/source/websiteEntry');
const {projectPublishedCharacter}=require('../human-vision-runtime-review/source/websiteChat');
const {projectTextHistory}=require('../member-profile-runtime-review/source/websiteOperationTypes');
const {createDeliveryStore}=require('../human-vision-runtime-review/source/websiteDeliveryStore');
const {executeDelivery}=require('./websiteRealWaDelivery.cjs');
const {createPetSemanticTools}=require('../pet-audio-semantic-r1-review/source/websitePetSemanticTools.cjs');
const {captureProfileContext}=require('../quota-runtime-review/source/websiteMemberProfile');
const {isAcceptedWaTransport:isRealWaTransport}=require('../pet-audio-native-review/source/websitePetWaTransport.cjs');
const {textChildOperationId,semanticEqual}=require('../../media/voice/preparedReply.cjs');
const failure=code=>Object.assign(Error(code),{code}),sha=x=>createHash('sha256').update(x).digest('hex');
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const nonempty=x=>typeof x==='string'&&x.trim()&&x.isWellFormed();
function operationIdFor(e){const bytes=createHash('sha256').update(JSON.stringify(['website_wa_operation_v1',e.serviceAccountRef,e.peerRef,e.eventRef])).digest().subarray(0,16);bytes[6]=(bytes[6]&15)|128;bytes[8]=(bytes[8]&63)|128;const s=bytes.toString('hex');return[s.slice(0,8),s.slice(8,12),s.slice(12,16),s.slice(16,20),s.slice(20)].join('-');}
function createRealWebsiteWaRouting({serviceAccountRef,verifyTransportEvent,authority,resolveOutputKind,callModel,transport,petTextBinding,petAudio,assertTextLanguageCapability,quota,appearanceRuntime,incomingImages}={}){
 if(!nonempty(serviceAccountRef)||[verifyTransportEvent,authority?.resolve,authority?.query,resolveOutputKind,callModel].some(x=>typeof x!=='function')||!isRealWaTransport(transport))throw failure('WA_COMPOSITION_REQUIRED');
 const tools=petAudio?createPetSemanticTools(petAudio):null,queues=new Map(),captures=new WeakMap(),imageEvents=new Map(),petReferences=new Map(),petVoiceByEvent=new WeakMap();
 async function captureEvent(event,retained=null){const e=await verifyTransportEvent(event);if(e.kind==='binding_proof')return;if(e.verificationKind!=='whatsapp_linked_device'||e.serviceAccountRef!==serviceAccountRef)throw failure('WA_EVENT_UNVERIFIED');const id=operationIdFor(e),initial=appearanceRuntime.project(await authority.resolve({serviceAccountRef,peerRef:e.peerRef,operationId:id}),{});if(retained&&(!semanticEqual(initial.scope,retained.scope)||!semanticEqual(initial.route,retained.binding)))throw failure('WA_DEFERRED_CONTEXT_STALE');if(e.kind==='private_image'){if(!incomingImages||imageEvents.size>=256)throw failure('WA_IMAGE_NOT_CONFIGURED');await incomingImages.claim(e,initial);imageEvents.set(id,e);try{await incomingImages.prepare(e);}catch(error){imageEvents.delete(id);throw error;}}captures.set(e,initial);}
 async function consumeEvent(event,preparedText=false,resumeTextOnly=false,originalPetText=null,originalPetReference=undefined){let e;try{e=await verifyTransportEvent(event);}catch{throw failure('WA_EVENT_UNVERIFIED');}
  if(e?.verificationKind!=='whatsapp_linked_device'||e.serviceAccountRef!==serviceAccountRef||e.isPrivate!==true||e.fromMe!==false)throw failure('WA_EVENT_UNVERIFIED');
  if(e.kind==='binding_proof')return authority.query('select local_sandbox.website_wa_confirm_real_challenge($1,$2,$3,$4) as state',[sha(e.code),serviceAccountRef,e.peerRef,e.eventRef]);
  if(!['private_text','private_image'].includes(e.kind))throw failure('WA_EVENT_INVALID');if(e.kind==='private_image'&&!incomingImages)throw failure('WA_IMAGE_NOT_CONFIGURED');
  if(!captures.has(e))throw failure('WA_ROUTE_SNAPSHOT_REQUIRED');
  const operationId=preparedText?textChildOperationId(operationIdFor(e)):operationIdFor(e),message=e.kind==='private_image'?incomingImages.messageFor(e):Object.freeze({id:e.eventRef,conversationType:'private',kind:'text',text:e.text}),initial=captures.get(e),scope=Object.freeze({...initial.scope}),route=Object.freeze({...initial.route}),key=JSON.stringify([scope.accountId,scope.characterId,scope.epoch]),prior=queues.get(key)||Promise.resolve();let release;const tail=new Promise(r=>release=r);queues.set(key,tail);await prior;
  try{
   const readContext=async()=>appearanceRuntime.project(await authority.resolve({serviceAccountRef,peerRef:e.peerRef,bindingId:route.bindingId,bindingVersion:route.bindingVersion,scope,operationId,appearanceInput:initial.appearance.input}),scope),current=await readContext(),character=projectPublishedCharacter(scope,current.published);
   const petVoice=petVoiceByEvent.get(e);
   if(resumeTextOnly&&(!current.existingOperation||current.existingOperation.operationKind!=='text_v1'||!['generated','sending_test'].includes(current.existingOperation.status)))throw failure('WA_RECOVERY_TEXT_NOT_RESUMABLE');
   if(!current.existingOperation&&!transport.inspect().ready)throw failure('WA_REAL_TRANSPORT_BUSY');
   let kind=current.existingOperation?.operationKind;
   if(!kind){if(!['server_text_only','server_text_or_predefined_pet_audio'].includes(resolveOutputKind.kind))throw failure('QUOTA_DISPATCH_UNAVAILABLE');const resolved=await resolveOutputKind(Object.freeze({purpose:'website_wa_output_kind_v1',scope,character,memberProfile:current.memberProfile,characterMemory:current.characterMemory,history:projectTextHistory(current.history),currentMessage:message,availableOutputKinds:tools?.available&&['cat','dog'].includes(character.roleType)?['text_v1','pet_audio_v1']:['text_v1']}));if(!exact(resolved,['kind']))throw failure('WA_OUTPUT_KIND_INVALID');kind=resolved.kind;}
   if(kind==='pet_audio_v1'&&(resolveOutputKind.kind!=='server_text_or_predefined_pet_audio'||!tools?.available))throw failure('PET_AUDIO_PRODUCTION_SEALED');
   if(!['text_v1','pet_audio_v1'].includes(kind)||(kind==='pet_audio_v1'&&(!tools||!['cat','dog'].includes(character.roleType))))throw failure('WA_OUTPUT_KIND_INVALID');
   if(petVoice&&(kind!=='text_v1'||!['cat','dog'].includes(character.roleType)||petVoice.sendAudioAsVoice!==true||!petVoice.media))throw failure('PET_VOICE_ADMISSION_INVALID');
   if(kind==='text_v1'){if(typeof assertTextLanguageCapability!=='function')throw failure('TEXT_LANGUAGE_UNAVAILABLE');await assertTextLanguageCapability(Object.freeze({choice:current.memberProfile.profile.languageChoice,mappingVersion:'member-language-map-v1',memberPolicyVersion:scope.memberPolicyVersion}));}
   const store=createDeliveryStore({query:authority.query,scope,channel:'website_wa',bindingId:route.bindingId,bindingVersion:route.bindingVersion,quota,appearanceRuntime,appearanceInput:current.appearance.input});
   const adapters={resolveVerifiedScope:async()=>({...((await readContext()).actor)}),readPublishedCharacter:async()=>(await readContext()).published,readProfileContext:async()=>{const c=await readContext();return{scope:c.scope,memberProfile:c.memberProfile,characterMemory:c.characterMemory};},readRecentHistory:async()=>projectTextHistory((await readContext()).history)};
   const routedRequest=request=>Object.freeze({...request,route,appearanceInput:current.appearance.input,...(e.inputSource==='operator_test_v1'&&e.eventRef.startsWith('operator-test-v1:')?{operatorTestTrace:request.operationId}:{})});
   const operation=await executeDelivery({scope,operationId,message,kind,store,transport,prepareRequest:routedRequest,generate:async generationToken=>{
     if(resumeTextOnly)throw Object.assign(failure('WA_RECOVERY_NO_REGENERATION'),{execution:'unknown'});
    if(kind==='text_v1'){
     if(originalPetText!==null){
      if(e.kind!=='private_text'||!['cat','dog'].includes(character.roleType)||!nonempty(originalPetText)||!semanticEqual(originalPetReference,current.appearance.petReference??null))
       throw failure('PET_PHOTO_TEXT_RESULT_REQUIRED');
      petReferences.set(operationId,originalPetReference);
      return {replyParts:[originalPetText]};
     }
     const respond=call=>createWebsiteRuntime({...adapters,readAppearanceContext:async()=>(await readContext()).appearance,callModel:call,assertTextLanguageCapability}).respondPrivateMessage({authorityKind:'website_wa_session'},message);
     if(e.kind==='private_text'&&['cat','dog'].includes(character.roleType)){
      if(typeof petTextBinding?.runGeneration!=='function')throw failure('PET_TEXT_UNAVAILABLE');
      petReferences.set(operationId,current.appearance.petReference??null);
      // Only the original native action=generate callback reaches this mint.
      // Every paid attempt and accepted result re-enters the original current guards.
      const verify=async()=>{
       const c=await readContext(),published=projectPublishedCharacter(scope,c.published),o=await store.read(operationId,kind),rec=o.operation||o;
       if(!semanticEqual(c.appearance.petReference??null,petReferences.get(operationId))||published.roleType!==character.roleType||!['cat','dog'].includes(published.roleType)||rec.status!=='generating'||rec.operationId!==operationId||rec.operationKind!=='text_v1'||!['accountId','characterId','epoch','configVersion','approvedMemoryVersion','profileVersion','memberPolicyVersion'].every(k=>(rec.scope||o.scope)?.[k]===scope[k])||c.route.bindingId!==route.bindingId||String(c.route.bindingVersion)!==String(route.bindingVersion))throw failure('WA_ROUTE_STALE');
       return Object.freeze({scope,operationId,generationToken,roleType:published.roleType,binding:Object.freeze({bindingId:route.bindingId,bindingVersion:String(route.bindingVersion),serviceAccountRef,peerRef:e.peerRef}),appearanceInput:c.appearance.input});
      };
      return petTextBinding.runGeneration(verify,async call=>{const r=await respond(call);if(!petVoice)return{replyParts:r.replyParts};const parts=r.replyParts,text=Array.isArray(parts)&&parts.length===1?parts[0]:Array.isArray(parts)?parts.join('\n'):'';if(!nonempty(text))throw failure('MODEL_REPLY_INVALID');return{replyParts:[text]};});
     }
     const r=await respond(request=>e.kind==='private_image'?incomingImages.call(e,{scope:request.scope,payload:request.payload}):callModel({scope:request.scope,payload:request.payload}));return{replyParts:r.replyParts};
    }
    const c=await readContext();return tools.generate({scope,character,memberProfile:captureProfileContext(scope,{scope:c.scope,memberProfile:c.memberProfile,characterMemory:c.characterMemory}).memberProfile,characterMemory:c.characterMemory,history:projectTextHistory(c.history),message,generationToken,readState:()=>store.read(operationId,kind)});
   },makeSendRequest:petVoice?(o,t)=>({operationId,attemptId:t,scope,replyParts:Object.freeze([petVoice.media]),sendAudioAsVoice:true}):kind==='pet_audio_v1'?(o,t)=>tools.makeSendRequest(o,t,scope,operationId):undefined});
   return Object.freeze({operationId:operation.operationId,status:operation.status,outputKind:kind==='text_v1'?'text':'pet_audio',verificationKind:'whatsapp_linked_device',inputSource:e.inputSource||'sdk_received',serviceReady:true,sent:operation.sent===true,replayed:preparedText&&Boolean(current.existingOperation),deliveryReceipt:operation.deliveryReceipt||null});
  }finally{petReferences.delete(operationId);if(e.kind==='private_image')imageEvents.delete(operationId);release();if(queues.get(key)===tail)queues.delete(key);}
 }
 // VISION-WA-01: known no-reply image outcome (for one in-character fallback text turn) and cleanup of a captured-but-unconsumed image.
 const imageFallbackReason=event=>incomingImages&&event?.kind==='private_image'?incomingImages.fallbackReason(event):null;
 async function releaseImage(event){if(!incomingImages||event?.kind!=='private_image')return;imageEvents.delete(operationIdFor(event));await incomingImages.release(event);}
 async function consumePetConversationVoice(event,prepared){if(!prepared||prepared.sendAudioAsVoice!==true||!prepared.media)throw failure('PET_VOICE_ADMISSION_INVALID');petVoiceByEvent.set(event,prepared);try{return await consumeEvent(event);}finally{petVoiceByEvent.delete(event);}}
 return Object.freeze({captureEvent,consumeEvent,consumePetConversationVoice,consumePetDecision:(event,reply,reference)=>consumeEvent(event,false,false,reply,reference),consumePreparedText:event=>consumeEvent(event,true),resumeText:(event,isChild)=>consumeEvent(event,isChild,true),imageFallbackReason,releaseImage,async assertBeforePart(request,context){if(petReferences.has(request.operationId)&&!semanticEqual(context.appearance.petReference??null,petReferences.get(request.operationId)))throw failure('APPEARANCE_CONTEXT_STALE');const e=imageEvents.get(request.operationId);if(e)await incomingImages.assertCurrentReply(e,request.replyParts);}});
}
module.exports={createRealWebsiteWaRouting,operationIdFor};
