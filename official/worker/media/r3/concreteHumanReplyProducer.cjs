'use strict';const {logCaught:__wLog}=require('../../errorTaxonomy.cjs');
const {tagNative,safeAudioError}=require('../voice/safeAudioDiagnostic.cjs');
const {capturePrepareIdentity,recordTerminalPrepareFailure}=require('./humanReplyTerminalEvidence.cjs');
const {createHumanReplyNativeStore}=require('./humanReplyNativeStore.cjs'),{buildTypedPayload,validateReply}=require('./humanReplyProtocol.cjs'),{createHumanReplyAdapter}=require('./humanReplyAdapter.cjs'),{createHumanReplyHttpsTransport}=require('./humanReplyHttpsTransport.cjs');
const {compileConnectionPolicy}=require('../../vendor/node-https-transport-review/source/websiteQwenConnectionPolicy');
const {createVoiceTranscriptProducer}=require('../../vendor/voice-current28-review/source/voiceTranscriptProducer');
const {createProductionHumanAudioRuntime}=require('../../vendor/voice-current28-review/source/productionHumanAudioRuntime');
const {isHumanPhotoRuntime}=require('../photo/humanPhotoRuntime.cjs');
const W=require('../../world/worldProtocol.cjs');
const {createBoundSemanticTurn}=require('./boundSemanticTurn.cjs');
const {compileGeneratedPhotoScene,compilePhotoPublicationContext,selectPhotoCapabilities,takePhotoPlan,stageRecentPhotoShot,confirmRecentPhotoShot}=require('./photoScene.cjs');
const {isGeneratedPhotoRuntime}=require('../../generated/generatedPhotoRuntime.cjs');
const {operationIdFor}=require('../../vendor/model-real-wa-review/websiteRealWaRouting.cjs');
const {selectReplyRoute}=require('./replyRoute.cjs');
// V7.2 voice trigger (PM-approved; Wyman red line t445u: follow 私人NANA whatsapp-ai/index.js exactly):
//   voice in (:761-763 containsVoice) or text matching the :868 regex (:869 isVoiceRequested) -> voice; otherwise text.
//   The decision is made here, BEFORE generation: not requested -> audioConfigured=false (model cannot pick voice);
//   requested -> voiceCanStart + DB claim (sealed/quota/runtime) still decide; closed -> text from the start.
//   t327u difference: 私人 index.js:1219-1222 falls back to text after a voice failure; here a mid-generation failure is log only.
const {voiceCanStart,decideVoiceTrigger,enforceVoiceTrigger}=require('../voice/voiceSendGate.cjs');
const {semanticEqual,createPreparedTranscript}=require('../voice/preparedReply.cjs');
const producers=new WeakSet(),plans=new WeakMap(),fail=c=>Object.assign(Error(c),{code:c}),same=semanticEqual;
function createConcreteHumanReplyProducer({query,instance,appearanceRuntime,sidecar,provider,admission,voicePeer,photoRuntime,generatedPhotoRuntime,semanticPhotoRuntime,pool,serviceAccountRef,approvedPeer,serviceCurrent,assertTextLanguageCapability}={}){
 if(typeof query!=='function'||!Array.isArray(appearanceRuntime?.tuple)||!sidecar||typeof provider?.apiKey!=='string'||typeof admission?.register!=='function'||typeof serviceCurrent!=='function')throw fail('HUMAN_REPLY_PRODUCER_REQUIRED');
 const semanticReady=semanticPhotoRuntime?.semanticReady===true;
 function contextFor(replyRoute){
  const native=createHumanReplyNativeStore({query,instance,appearanceTuple:appearanceRuntime.tuple,modelDigest:replyRoute.modelDigest}),policy=compileConnectionPolicy({source:'existing_local_qwen',location:'local_node',endpoint:replyRoute.endpoint,apiModelId:replyRoute.apiModelId,authMode:'bearer',verification:{endpoint:true,model:true,auth:true,tls:true},timeoutMs:120000,capacity:{maxConcurrentTurns:1,maxQueuedTurns:0}},{mode:'production',deployment:'local_node'});
  const semanticTurn=semanticReady?createBoundSemanticTurn({native,runtime:semanticPhotoRuntime}):null;
  return {replyRoute,native,policy,semanticTurn};
 }
 if(!sidecar.routeEnabled)throw fail('OPENAI_TEXT_ROUTE_UNAVAILABLE');
 const textContext=contextFor(selectReplyRoute(sidecar,provider));
 const photoContext=contextFor(selectReplyRoute({...sidecar,routeEnabled:false},provider));
 let closed=false,active=null,currentVoicePlan=null;const jobs=new Set();
 const own=handle=>{const p=plans.get(handle);if(!p||p.producer!==producer)throw fail('HUMAN_REPLY_ORIGINAL_PLAN_REQUIRED');return p;};
 async function verify(handle){const p=own(handle);if(closed||!serviceCurrent())throw fail('HUMAN_REPLY_CLOSED');if(p.semanticPlan&&p.semanticSource==='legacy_rule_fallback'){if(semanticPhotoRuntime.readSemantic(p.semanticPlan).source!=='legacy_rule_fallback')throw fail('HUMAN_REPLY_CONTEXT_STALE');return p;}const v=await query('select local_sandbox.website_verify_human_reply_result($1,$2,$3,$4::jsonb) state',[p.scope.accountId,p.operationId,p.requestDigest,JSON.stringify(p.result)]).catch(e=>{tagNative(e,'website_verify_human_reply_result');throw e;});if(closed||!serviceCurrent()||v?.verified!==true||!same(v.scope,p.scope)||v.kind!==p.result.kind||!same(v.replyParts,p.result.replyParts))throw fail('HUMAN_REPLY_CONTEXT_STALE');if(p.worldSnapshot&&!same(v.acceptedWorld,p.worldSnapshot))throw fail('WORLD_ACCEPTED_SNAPSHOT_STALE');return p;}
 function voiceContext(handle,ctx){const p=own(handle);if(p.result.kind!=='human_audio_v1'||ctx?.currentMessage?.text!==p.message.text||!same(ctx.scope,p.scope)||!same(ctx.voice,p.nativeVoiceInput))throw fail('VOICE_TRANSCRIPT_CONTEXT_REQUIRED');return p;}
 let voiceRuntime=null,photoPublication=null;
 // VOICE-WA-03: the voice runtime is (re)built from the refreshing peer's current capabilities, only while idle.
 function buildVoiceRuntime(){if(!voicePeer?.capabilities)return null;const transcriptProducer=createVoiceTranscriptProducer({mode:'production',capabilities:voicePeer.capabilities,
  async resolveIntent(ctx){const h=currentVoicePlan;voiceContext(h,ctx);await verify(h);if(h!==currentVoicePlan)throw fail('VOICE_CONTEXT_STALE');return{kind:'human_audio_v1'};},
  async verifyIntent(ctx,intent){const h=currentVoicePlan;voiceContext(h,ctx);if(intent?.kind!=='human_audio_v1')throw fail('VOICE_TRANSCRIPT_INTENT_REJECTED');await verify(h);if(h!==currentVoicePlan)throw fail('VOICE_CONTEXT_STALE');return{decision:'allow',reason:'full_context_voice_request_confirmed'};},
  async generateReply(ctx){const h=currentVoicePlan;voiceContext(h,ctx);const p=await verify(h);if(h!==currentVoicePlan)throw fail('VOICE_CONTEXT_STALE');return{replyParts:[...p.result.replyParts]};}});
  return createProductionHumanAudioRuntime({mode:'production',pool,appearanceRuntime,capabilities:voicePeer.capabilities,serviceAccountRef,approvedPeer,transcriptProducer,instance});
 }
 voiceRuntime=buildVoiceRuntime();
 // VOICE-WA-03: sync/close are bounded (~5 s) so a stuck voice peer can never block text replies.
 const VOICE_SYNC_TIMEOUT_MS=5000;let voiceRebuildPending=false;
 function boundedVoice(task){let t;return Promise.race([Promise.resolve().then(task),new Promise((_,rej)=>{t=setTimeout(()=>rej(fail('VOICE_SYNC_TIMEOUT')),VOICE_SYNC_TIMEOUT_MS);t.unref?.();})]).finally(()=>clearTimeout(t));}
 async function syncVoice(){if(typeof voicePeer?.sync!=='function'||currentVoicePlan||closed)return;let changed=false;try{changed=await boundedVoice(()=>voicePeer.sync());}catch(e){if(e?.code==='VOICE_SYNC_TIMEOUT'){const stale=voiceRuntime;voiceRuntime=null;voiceRebuildPending=true;if(stale)boundedVoice(()=>stale.close()).catch(__wErr=>{__wLog('media/r3/concreteHumanReplyProducer.cjs:42',__wErr);});}return;}if(!changed&&!voiceRebuildPending)return;voiceRebuildPending=false;const old=voiceRuntime;voiceRuntime=null;try{await boundedVoice(()=>old?.close());}catch(__wErr){__wLog('media/r3/concreteHumanReplyProducer.cjs:42',__wErr);}if(!closed)voiceRuntime=buildVoiceRuntime();}
 async function prepare(event,initial,photoIntake=null,deferred=false,classifiedTurnRoute=null){
  const requestedPhotoSubject=classifiedTurnRoute==='new_character_photo'?'character':classifiedTurnRoute==='new_scene_photo'?'scene_or_object':null;
  const clarifyPhotoSubject=classifiedTurnRoute==='photo_subject_unclear';
  const turnRoute=requestedPhotoSubject?'new_photo':clarifyPhotoSubject?'conversation':classifiedTurnRoute;
  const {native,policy,replyRoute,semanticTurn}=turnRoute==='new_photo'||turnRoute==='original_photo'?photoContext:textContext;
  if(closed||active||!serviceCurrent()||event.kind!=='private_text'||event.peerRef!==approvedPeer||event.serviceAccountRef!==serviceAccountRef)throw fail('HUMAN_REPLY_PRODUCER_BUSY');
  const operationId=operationIdFor(event),scope=structuredClone(initial.scope),route=structuredClone(initial.route),message={id:event.eventRef,conversationType:'private',kind:'text',text:event.text},terminalIdentity=capturePrepareIdentity(event,{scope,route});
  if(!['male','female'].includes(initial.published?.publishedConfig?.roleType))throw fail('HUMAN_REPLY_HUMAN_REQUIRED');
  if(initial.existingOperation&&deferred)throw fail('WA_DEFERRED_EXISTING_OPERATION');
  if(initial.existingOperation)return Object.freeze({existingOperation:true,kind:initial.existingOperation.operationKind,operationId});
  const work=(async()=>{
   await syncVoice();
   const freshPhoto = turnRoute === null || turnRoute === 'new_photo';
   const referencePhoto = turnRoute === null || turnRoute === 'original_photo';
   let objectPhotoConfigured = false, generatedReady = false;
   if (freshPhoto && isGeneratedPhotoRuntime(generatedPhotoRuntime)) {
     try { await generatedPhotoRuntime.publish({scope,route,operationId}); }
     catch { console.log('PUBLIC_OPTIONAL_PHOTO_PUBLICATION_FAILED'); }
     if (generatedPhotoRuntime.inspect().offerReady === true && generatedPhotoRuntime.canStartForScope(scope)) {
       objectPhotoConfigured = event.inputSource === 'sdk_received' && /^sdk-key-v1:[a-f0-9]{64}$/.test(event.eventRef);
       try {
         const appearance = await generatedPhotoRuntime.readAppearancePrompt({scope});
         generatedReady = typeof appearance?.appearancePrompt === 'string' && !!appearance.appearancePrompt.trim();
       } catch { generatedReady = false; }
       if (generatedPhotoRuntime.inspect().offerReady !== true || !generatedPhotoRuntime.canStartForScope(scope)) {
         generatedReady = false;
         objectPhotoConfigured = false;
       }
     }
   }
   const trigger=decideVoiceTrigger({eventRef:event.eventRef,text:event.text});console.log('PUBLIC_VOICE_TRIGGER '+JSON.stringify({operation:String(operationId).slice(0,8),voiceRequested:trigger.voiceRequested,reason:trigger.reason}));
   const photoCapabilities=selectPhotoCapabilities({referenceConfigured:referencePhoto&&isHumanPhotoRuntime(photoRuntime),generatedConfigured:freshPhoto&&isGeneratedPhotoRuntime(generatedPhotoRuntime),generatedReady});
   const h=await native.prepare({route,scope,operationId,message,semanticConfigured:freshPhoto&&semanticReady,photoIntake,replyQuote:event.replyQuote??null,objectPhotoConfigured,appearanceInput:initial.appearance.input,audioConfigured:(()=>{if(!trigger.voiceRequested)return false;const g=voiceCanStart({voiceRuntime,voicePeer});if(!g.ok){console.log('PUBLIC_HUMAN_AUDIO_PRECHECK '+JSON.stringify({open:false,reason:g.reason,trigger:trigger.reason}));return false;}return true;})(),...photoCapabilities});
   let result,requestDigest,nativeVoiceInput=null,nativeSelectedImage=null,generationContext=null,worldSnapshot=null,sceneClock=null,modelExecution='not_started',claim=null,unregister,adapter,semanticPlan=null,semanticSource=null;
   const makePlan=async()=>{const handle=Object.freeze({});plans.set(handle,{producer,scope,route,operationId,event:structuredClone(event),message:structuredClone(message),result:structuredClone(result),worldSnapshot:worldSnapshot?structuredClone(worldSnapshot):null,sceneClock,requestDigest,nativeVoiceInput:structuredClone(nativeVoiceInput),nativeSelectedImage:structuredClone(nativeSelectedImage),generationContext:structuredClone(generationContext),semanticPlan,semanticSource});await verify(handle);return handle;};
   try{
    if(h.existing){
     if(deferred)throw fail('WA_DEFERRED_EXISTING_OPERATION');
     if(h.state!=='completed'||!h.result)throw fail(h.state==='unknown'||h.state==='started'?'HUMAN_REPLY_UNKNOWN_HELD':'HUMAN_REPLY_NOT_AVAILABLE');
     result=validateReply(h.result,['text_v1','human_audio_v1','human_photo_v1','generated_human_photo_v1','generated_object_photo_v1'],{worldSnapshot:h.worldSnapshot,legacy:!h.worldSnapshot});
     worldSnapshot=h.acceptedWorld?W.captureSnapshot(h.acceptedWorld,scope):null;requestDigest=h.requestDigest;nativeVoiceInput=h.nativeVoiceInput;nativeSelectedImage=h.nativeSelectedImage;generationContext={published:initial.published,history:null};
     if(semanticReady&&h.semanticCaller&&result.kind==='generated_human_photo_v1'){
      if(!worldSnapshot)throw fail('HUMAN_REPLY_CONTEXT_STALE');
      semanticPlan=await semanticPhotoRuntime.prepareSemantic(event,{scope,route,requestDigest,modelDigest:replyRoute.modelDigest,worldSnapshot});
      const p=semanticPhotoRuntime.readSemantic(semanticPlan);if(p.source!=='llm'||p.photoRequest.caption!==result.replyParts.join('\n\n'))throw fail('HUMAN_REPLY_CONTEXT_STALE');semanticSource='llm';
     }
    }else{
     claim=h;const snap=native.snapshot(h),ctx=snap.claim.context,typed=buildTypedPayload(ctx,message.text,{conversationOnly:turnRoute==='conversation'});if(clarifyPhotoSubject)typed.payload.systemInstruction.parts[0].text+='\n\nThe person wants a new photo but its subject is unclear in context. Ask one short, natural question in character to clarify what or who they want pictured. Do not promise or claim a photo; this is a text conversation turn.';sceneClock=typed.sceneClock;generationContext={published:ctx.published,history:ctx.history};nativeVoiceInput=ctx.nativeVoiceInput;nativeSelectedImage=ctx.nativeSelectedImage;requestDigest=snap.claim.requestDigest;
     const ak=Array.isArray(ctx.allowedKinds)?ctx.allowedKinds:[];console.log('PUBLIC_VOICE_CLAIM_KINDS '+JSON.stringify({operation:String(operationId).slice(0,8),allowedKinds:ak}));if(trigger.voiceRequested&&!ak.includes('human_audio_v1'))console.log('PUBLIC_VOICE_TRIGGER_DENIED '+JSON.stringify({operation:String(operationId).slice(0,8),reason:'db_claim_withheld_audio',dbExposedReason:null}));
     if(typeof assertTextLanguageCapability!=='function')throw fail('TEXT_LANGUAGE_UNAVAILABLE');await assertTextLanguageCapability({choice:ctx.memberProfile?.profile?.languageChoice,mappingVersion:'member-language-map-v1',memberPolicyVersion:scope.memberPolicyVersion});
     await native.begin(h);if(closed||!serviceCurrent())throw fail('HUMAN_REPLY_CLOSED');unregister=admission.register(native,h,turnRoute,requestedPhotoSubject);
     const transport=createHumanReplyHttpsTransport({endpoint:policy.endpoint,timeoutMs:policy.timeoutMs,tls:{caPem:provider.ca}});adapter=createHumanReplyAdapter({policy,transport,bearer:provider.apiKey});
     result=await adapter.call({claim:h,payload:typed.payload});modelExecution='completed';
     if (turnRoute === 'new_photo' && !['generated_human_photo_v1','generated_object_photo_v1'].includes(result.kind) ||
         turnRoute === 'original_photo' && result.kind !== 'human_photo_v1' ||
         turnRoute === 'photo_history' && !['text_v1','human_audio_v1'].includes(result.kind))
       throw fail('HUMAN_REPLY_ROUTE_MISMATCH');
     const forced=enforceVoiceTrigger(result,ctx.allowedKinds);if(forced!==result)console.log('PUBLIC_VOICE_TRIGGER_ENFORCED '+JSON.stringify({operation:String(operationId).slice(0,8),from:result.kind,to:forced.kind}));result=forced;
     if(semanticTurn&&snap.semanticCaller){const completed=await semanticTurn.complete({claim:h,event,result});result=completed.result;worldSnapshot=W.captureSnapshot(completed.worldSnapshot,scope);semanticPlan=completed.semanticPlan;semanticSource=completed.source;}
     else{const finished=await native.finish(h,result,'completed');worldSnapshot=W.captureSnapshot(finished.acceptedWorld,scope);}
     claim=null;
    }
    return await makePlan();
   }catch(e){
    if(claim){
     if(semanticTurn&&native.snapshot(claim).semanticCaller){
      let recovered;try{recovered=await semanticTurn.recover({claim,event,error:e,execution:e.execution||modelExecution});}catch{throw fail('HUMAN_REPLY_BOOKKEEPING_UNKNOWN');}
      if(recovered.semanticPlan){result=null;semanticPlan=recovered.semanticPlan;semanticSource=recovered.source;worldSnapshot=W.captureSnapshot(recovered.worldSnapshot,scope);claim=null;return await makePlan();}
      if(recovered.finished&&terminalIdentity)recordTerminalPrepareFailure(e,recovered.finished,{...terminalIdentity,operationId});
     }else try{const finished=await native.finish(claim,null,e.execution||modelExecution);if(terminalIdentity)recordTerminalPrepareFailure(e,finished,{...terminalIdentity,operationId});}catch{throw fail('HUMAN_REPLY_BOOKKEEPING_UNKNOWN');}
    }
    throw e;
   }finally{if(adapter)await adapter.close();unregister?.();}
  })();
  active=work;jobs.add(work);try{return await work;}finally{jobs.delete(work);if(active===work)active=null;}
 }
 const producer=Object.freeze({prepare,kind:handle=>own(handle).semanticPlan?'generated_human_photo_v1':own(handle).result.kind,isSemanticPhoto:handle=>Boolean(own(handle).semanticPlan),async respondSemanticPhoto(handle,fence){const p=await verify(handle);if(!p.semanticPlan||!semanticReady)throw fail('PHOTO_PRODUCTION_UNAVAILABLE');return semanticPhotoRuntime.respondSemantic(p.semanticPlan,p.event,fence);},operationId:handle=>own(handle).operationId,
 async cachedText(handle,request){const p=await verify(handle);if(p.result.kind!=='text_v1')throw fail('HUMAN_REPLY_CACHED_TEXT_KIND');/* VOICE-ONLY 20261112: cachedText is text_v1 only */if(!same(request.scope,p.scope))throw fail('HUMAN_REPLY_CONTEXT_STALE');return JSON.stringify({reply:p.result.replyParts});},
 async readExistingPhoto(event,initial){const operationId=operationIdFor(event),message={id:event.eventRef,conversationType:'private',kind:'text',text:event.text};const generated=await query('select local_sandbox.website_read_generated_photo_v2($1,$2,$3::jsonb) state',[initial.scope.accountId,operationId,JSON.stringify(message)]);if(generated?.found===true)return generated.operation;if(generated?.found!==false)throw fail('PHOTO_RECEIPT_PROJECTION_UNAVAILABLE');if(!isHumanPhotoRuntime(photoRuntime))throw fail('PHOTO_PRODUCTION_UNAVAILABLE');return photoRuntime.readExisting({scope:initial.scope,operationId,message});},
 async respondPhoto(handle,fence){const p=await verify(handle);if(!isHumanPhotoRuntime(photoRuntime)||p.result.kind!=='human_photo_v1')throw fail('PHOTO_PRODUCTION_UNAVAILABLE');return photoRuntime.respond({scope:p.scope,operationId:p.operationId,proposalDigest:p.requestDigest,selectedImage:p.nativeSelectedImage,message:p.message},fence);},
 async respondGeneratedPhoto(handle,fence){const p=await verify(handle);if(!isGeneratedPhotoRuntime(generatedPhotoRuntime)||!['generated_human_photo_v1','generated_object_photo_v1'].includes(p.result.kind))throw fail('PHOTO_PRODUCTION_UNAVAILABLE');
  const destination=require('../../../completed-photo-turn.cjs').recordDestination();
  if(destination)return destination(p,generatedPhotoRuntime,instance,fence);
  try{await generatedPhotoRuntime.publish();}catch{console.log('PUBLIC_OPTIONAL_PHOTO_PUBLICATION_FAILED');throw fail('PHOTO_PRODUCTION_UNAVAILABLE');}
  /* CHANGE-04 B11/B12 20261111: the model's English composition for this operation (in-process; absent after restart -> caption-only prompt). */
  const photoPlan=takePhotoPlan(p.scope.accountId,p.operationId),photoShot=photoPlan.shot,inFrame=photoPlan.inFrame;/* NONSELFIE 20261112 */
  /* APPEARANCE-SOL 20261111: stored identity description + attached reference are both required for every generated photo. */
  const objectMode=p.result.kind==='generated_object_photo_v1';
   if(objectMode&&(inFrame!==false||!photoShot))throw fail('GENERATED_OBJECT_SUBJECT_REQUIRED');
   const inputMode=objectMode?'object_without_reference_v1':undefined;
   const appearanceBinding=objectMode?null:await generatedPhotoRuntime.readAppearancePrompt({scope:p.scope});
  const generationPrompt=compileGeneratedPhotoScene({scope:p.scope,worldSnapshot:p.worldSnapshot,sceneClock:p.sceneClock,requestText:p.message.text,replyParts:p.result.replyParts,photoShot,inFrame,inputMode,appearancePrompt:appearanceBinding?.appearancePrompt});
  stageRecentPhotoShot(p.scope,p.operationId,photoShot,inFrame);
  return generatedPhotoRuntime.respond({scope:p.scope,operationId:p.operationId,proposalDigest:p.requestDigest,selectedImage:p.nativeSelectedImage,message:p.message,generationPrompt,appearanceBinding,inputMode,worldSnapshot:p.worldSnapshot,publicationExpectation:compilePhotoPublicationContext({scope:p.scope,worldSnapshot:p.worldSnapshot,sceneClock:p.sceneClock,operationId:p.operationId,replyTurnRef:p.result.world?.turnRef,inFrame,inputMode,subject:photoShot})},fence,{eventRef:p.message.id,route:p.route}).then(value=>{if(value?.operationId===p.operationId&&value.deliveryReceipt?.platformAccepted===true&&value.deliveryReceipt.allPartsAccepted===true)confirmRecentPhotoShot(p.scope,p.operationId);return value;});},
 async readExistingAudio(event,initial){if(!voiceRuntime)throw fail('VOICE_TRANSCRIPT_PRODUCER_UNAVAILABLE');const operationId=operationIdFor(event);return voiceRuntime.respondAutomatically({...initial.route,scope:initial.scope},{operationId,text:event.text});},
 async respondAudio(handle,fence){let p,ownsPlan=false;try{p=await verify(handle);if(!voiceRuntime||!voiceRuntime.automaticProducerReady||p.result.kind!=='human_audio_v1'||currentVoicePlan)throw fail('VOICE_TRANSCRIPT_PRODUCER_UNAVAILABLE');currentVoicePlan=handle;ownsPlan=true;const transcript=createPreparedTranscript({operationId:p.operationId,scope:p.scope,route:p.route,voiceInput:p.nativeVoiceInput,replyParts:p.result.replyParts,verify:async()=>{fence?.assertCurrent();await verify(handle);}});return await voiceRuntime.respondPrepared({...p.route,scope:p.scope},{operationId:p.operationId,text:p.message.text},transcript,fence);}catch(e){/* t331u B: mid-generation failure (incl. 429) = log only; existing 60s DB cooldown stays; no voice retry, no text make-up. V7.2: kept per Wyman t327u although 私人NANA index.js:1219-1222 switches to text */console.log('PUBLIC_HUMAN_AUDIO_FAILED '+JSON.stringify({operation:p?String(p.operationId).slice(0,8):null,...safeAudioError(e)}));throw e;}finally{if(ownsPlan&&currentVoicePlan===handle)currentVoicePlan=null;}},
 inspect:()=>({closed,active:Boolean(active),voiceProducerReady:voiceRuntime?.automaticProducerReady===true,photoProducerReady:isHumanPhotoRuntime(photoRuntime),classifierCalls:0}),async close(){closed=true;await Promise.allSettled([...jobs]);await voiceRuntime?.close();await voicePeer?.close();await photoRuntime?.close();await generatedPhotoRuntime?.close();}});producers.add(producer);return producer;
}
module.exports={createConcreteHumanReplyProducer,isConcreteHumanReplyProducer:x=>producers.has(x)};
