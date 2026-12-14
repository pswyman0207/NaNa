'use strict';const TAX=require('../errorTaxonomy.cjs');const {logCaught:__wLog}=require('../errorTaxonomy.cjs');const {isDeepStrictEqual}=require('node:util');
const {createDeliveryStore}=require('../vendor/human-vision-runtime-review/source/websiteDeliveryStore');
const {projectPublishedCharacter,repairChatPayload}=require('../vendor/human-vision-runtime-review/source/websiteChat');
const {buildRwTextPayload}=require('./rwTextPayload.cjs'); // more-human-20261209: short-chat style via payload for ALL bound accounts (not pilot-only)
const {parseRwReply}=require('../media/standaloneProactiveTextResources.cjs');
const {cleanRwReplyParts}=require('./rwTextCleanup.cjs');
const {ordinaryTextDue}=require('./rwTextTiming.cjs');
const {baselineMacauCalendar}=require('./rwMacauCalendar.cjs');
const {recordGeneratedTopic}=require('./rwTextContext.cjs');
const {assertValidation}=require('./rwValidation.cjs');
const P=require('./rwWorldProtocol.cjs');
const W=require('../world/worldProtocol.cjs');
const {evaluatePhotoGates,photoWindow}=require('./rwPhotoGates.cjs');
const {convertToPhotoOperation,runConvertedPhoto}=require('./rwProactivePhoto.cjs');
const {isNewsEligibleAccount,prepareNewsShare,ensureLinkInParts,buildImageSendParts,markNewsShared,retireUnconfirmedNews,headlineNewsFloorOpen,headlinePhotoFloorOpen,recordHeadlinePhoto}=require('./rwNewsShare.cjs');
const {retryBusy,isNotSubmittedSendError,receiptMessageId,canFallbackToText,claimTextFallback}=require('../outboundSendSaga.cjs');
const fail=code=>Object.assign(Error(code),{code});
function readRequireCharacterInFrameWindow(nowMs){
 /* TEMP 20261207 t2675u: window is on until 22:00 Asia/Macau. File marker is preferred; baked until is the fallback if the file cannot be read. After expiry unlink markers when possible. */
 const now=Number.isSafeInteger(nowMs)?nowMs:Date.now();
 const bakedUntil=Date.parse('2026-12-07T22:00:00+08:00');
 try{
  const fs=require('node:fs');
  const path=require('node:path');
  const dir=path.join(process.env.ProgramData||'C:\\ProgramData','NANA','StandaloneWA');
  const untilPath=path.join(dir,'force-proactive-inframe-until.json');
  const forcePath=path.join(dir,'force-next-proactive-photo.json');
  let until=bakedUntil;
  if(fs.existsSync(untilPath)){
   const marker=JSON.parse(fs.readFileSync(untilPath,'utf8'));
   const parsed=Date.parse(marker&&marker.until);
   if(Number.isFinite(parsed))until=parsed;
  }
  if(now<until)return true;
  try{fs.unlinkSync(untilPath);}catch(_){}
  try{if(fs.existsSync(forcePath))fs.unlinkSync(forcePath);}catch(_){}
  return false;
 }catch(_){return now<bakedUntil;}
}
function softPhotoGateOnly(g){return !!(g&&Array.isArray(g.reasons)&&g.reasons.length&&g.reasons.every(r=>r==='scene_incomplete'||r==='photo_interval'));}
function hardPhotoBlocked(g){const hard=new Set(['sleeping','outside_photo_window','inbound','service','binding','in_flight']);return !!(g&&Array.isArray(g.reasons)&&g.reasons.some(r=>hard.has(r)));}
function photoDrawAllowed(g,windowOn){return !!(g&&(g.ok||(windowOn&&!hardPhotoBlocked(g))));}
// This is the EXISTING43.1 missing-URL branch, not a new tone classifier.
// Private partner/name fallback is replaced with published-role-neutral dialogue.
function sourceLinkFallback(parts){return parts;}
function textEnvelope(envelope){if(!envelope||typeof envelope!=='object'||Array.isArray(envelope))return envelope;const rest={...envelope};delete rest.media;return rest;}
const log=o=>{try{process.stdout.write(JSON.stringify({event:'PUBLIC_PP_V1',...o})+'\n');}catch(__wErr){__wLog('proactive/v43TextHandler.cjs:20',__wErr);}};
// pp-v1 photoconvert 20261111: strip leaked English internal notes from a CJK caption (clean, never cancel).
const CAPTION_CJK=/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/,CAPTION_EN_TAIL=/[A-Za-z][A-Za-z'\u2019-]*(?:[\s,.;:?!]+[A-Za-z][A-Za-z'\u2019-]*){2,}[\s,.;:?!\u2026]*$/;
function cleanCaptionMeta(parts){try{if(!Array.isArray(parts)||!parts.some(p=>typeof p==='string'&&CAPTION_CJK.test(p)))return parts;const out=[];for(const p of parts){if(typeof p!=='string')return parts;let s=p.split('\n').filter(l=>CAPTION_CJK.test(l)||(l.match(/[A-Za-z]+/g)||[]).length<3).join('\n').trim(),prev;do{prev=s;const m=s.match(CAPTION_EN_TAIL);if(m&&m.index>0&&!/[A-Za-z0-9]/.test(s[m.index-1]))s=s.slice(0,m.index).trim();}while(s!==prev);if(s&&s.isWellFormed())out.push(s);}return out.length?out:parts;}catch{return parts;}}
function createRwTextHandler({store,resources,query,appearanceRuntime,serviceCurrent,channelFor,assertTextLanguageCapability,onSafeResult=()=>{},photo=null}={}){
 if(!store||typeof resources?.runGeneration!=='function'||typeof query!=='function'||typeof serviceCurrent!=='function'||typeof channelFor!=='function'||typeof assertTextLanguageCapability!=='function')throw fail('RW_HANDLER_COMPOSITION_REQUIRED');
 return async function handle(h){
  if(!serviceCurrent()){await store.releaseUnsubmitted(h,'SERVICE_DRAINING');return;}
  let initial;
  try{initial=await store.readContext(h);}catch(e){const k=TAX.classify(e);log({phase:k.kind==='busy'?'slot_release_busy':'slot_cancel',reason_code:'RW_CONTEXT_READ_FAILED',errorKind:k.kind,code:k.code,sqlState:k.sqlState,pgMessage:k.pgMessage,pgStage:k.pgStage});/* step2: busy (rolled back) -> release the claim so the slot is retried, instead of cancelling it */if(k.kind==='busy'){try{await store.releaseUnsubmitted(h,'BUSY_RETRY_LATER');return;}catch(e2){__wLog('proactive/v43TextHandler.cjs:29:release',e2);}}await store.cancel(h);return;}
  const now=Date.now(),due=ordinaryTextDue(initial.timing,initial.scope,{now,calendar:baselineMacauCalendar(now)});
  if(!due.due){await store.releaseUnsubmitted(h,'CLAIM_NOT_DUE');return;}
  let channel,unregister=()=>{},dispatchStarted=false,nativeBegun=false,photoLinkAttempted=false;const sdkObservations=[];
  const inboundAtStart=typeof photo?.inboundVersion==='function'?photo.inboundVersion(initial.route.peerRef):0;
  try{
   await assertTextLanguageCapability(Object.freeze({choice:initial.memberProfile.profile.languageChoice,mappingVersion:'member-language-map-v1',memberPolicyVersion:initial.scope.memberPolicyVersion}));
   channel=await channelFor(initial.route.peerRef);
   if(!serviceCurrent()||!channel.transport.inspect().ready){await store.releaseUnsubmitted(h,!serviceCurrent()?'SERVICE_DRAINING':'WA_NOT_READY');return;}
   const begin=await store.beginNative(h,initial.contextDigest);nativeBegun=true;
   if(begin?.action!=='generate')return;
   const op=initial.shareId,token=begin.generationToken,scope=initial.scope,role=projectPublishedCharacter(scope,initial.published).roleType;
   let newsShare=null;
   try{if(isNewsEligibleAccount(scope.accountId)){newsShare=await prepareNewsShare({accountId:scope.accountId,roleType:role});}}catch(__wErr){__wLog('proactive/rwTextHandler.cjs:news_prepare',__wErr);newsShare=null;}
   if(newsShare)log({phase:'news_share_ready',force:newsShare.force===true,topic:newsShare.topic||null,source:newsShare.source||null});
   let sceneRecovery=false,petOffer=false;
   const pet=['cat','dog'].includes(role);
   let petReference;
   const assertPetReference=c=>{if(pet&&petReference!==undefined&&!isDeepStrictEqual(c.appearance.petReference??null,petReference))throw fail('RW_GENERATION_STALE');};
   const verify=async()=>{if(!serviceCurrent())throw fail('RW_SERVICE_DRAINING');const c=await store.current(h);assertValidation(c);assertPetReference(c);if(c.generationToken!==token||projectPublishedCharacter(scope,c.published).roleType!==role)throw fail('RW_GENERATION_STALE');P.captureGenerationAssociation(c,scope,op,token);return{origin:'proactive_share_rw_v1',shareId:op,operationId:op,generationToken:token,scope:c.scope,roleType:role,binding:{bindingId:c.route.bindingId,bindingVersion:String(c.route.bindingVersion),serviceAccountRef:c.route.serviceAccountRef,peerRef:c.route.peerRef},appearanceInput:c.appearance.input,proactiveContextVersion:c.proactiveContextVersion,worldSnapshot:structuredClone(c.worldSnapshot),generationWorldRef:structuredClone(c.generationWorldRef),sceneRecovery:sceneRecovery||petOffer,petPhoto:petOffer};};
   const gatesFor=(c,gateNow)=>{
    const cal=baselineMacauCalendar(gateNow);
    const interval=photo?.clock?.intervalState(c.scope,gateNow);
    const inboundNow=typeof photo?.inboundVersion==='function'?photo.inboundVersion(c.route.peerRef):inboundAtStart;
    const runtime=channel.generatedPhotoRuntime;
    const genReady=Boolean(runtime&&typeof runtime.inspect==='function'&&runtime.inspect().offerReady===true&&typeof runtime.canStartForScope==='function'&&runtime.canStartForScope(c.scope));
    return evaluatePhotoGates({now:gateNow,calendar:cal,worldSnapshot:c.worldSnapshot,worldActivityClock:c.worldActivityClock,interval,inFlight:photo?.isInFlight?.(c.scope)===true,inboundChanged:inboundNow!==inboundAtStart,unprocessedInbound:false,serviceReady:serviceCurrent()===true,bindingReady:channel.transport.inspect().ready===true,generatedReady:genReady,petPhotoEligible:role==='cat'||role==='dog'});
   };
   const human=role==='male'||role==='female';
   const missingSceneOnly=g=>g.reasons.length===1&&g.reasons[0]==='scene_incomplete';
   const beforeGeneration=await store.current(h);
   if(pet)petReference=beforeGeneration.appearance.petReference??null;
   // proactive photo 20261207: publish generated runtime before photo gates, same as user-requested photo path.
   if(photo!==null&&channel.generatedPhotoRuntime&&typeof channel.generatedPhotoRuntime.publish==='function'){
    try{await channel.generatedPhotoRuntime.publish({scope:beforeGeneration.scope,route:beforeGeneration.route,operationId:op});}
    catch(__wErr){__wLog('proactive/rwTextHandler.cjs:publish',__wErr);log({phase:'photo_publication_failed'});}
   }
   sceneRecovery=human&&photo!==null&&missingSceneOnly(gatesFor(beforeGeneration,Date.now()));
   const pre20Offer=readRequireCharacterInFrameWindow(Date.now());
   petOffer=!human&&['cat','dog'].includes(role)&&photo!==null&&photoDrawAllowed(gatesFor(beforeGeneration,Date.now()),pre20Offer);
   let photoEligible=false,worldAtDecision=null;
   const generation=await resources.runGeneration(verify,async call=>{
    const c=await store.current(h);assertPetReference(c);const gates=gatesFor(c,Date.now());
    const pre20Window=readRequireCharacterInFrameWindow(Date.now());
    const recoveryTurn=sceneRecovery&&missingSceneOnly(gates);
    // TEMP 20261207 t2675u: until 22:00, force photo even if remaining is 0; only sleeping/outside_photo_window/inbound/service/binding/in_flight stay hard. Do not text-fallback during the window.
    let drawnPhoto=false;
    let forceRatio='75_25';
    const forceNewsShare=newsShare&&newsShare.force===true;
    /* STANDING t2758u/t2761u/t2837u: per-account daily headline FLOOR (>=2 photos, >=1 news). Not a cap — lottery may send more. All bound accounts. */
    const needHeadlineNews=headlineNewsFloorOpen(scope.accountId)&&!!newsShare;
    const needHeadlinePhoto=headlinePhotoFloorOpen(scope.accountId);
    if(forceNewsShare||needHeadlineNews){drawnPhoto=false;forceRatio=forceNewsShare?'news_force':'headline_news_floor';log({phase:'media_draw',draw:'text',ratio:forceRatio});}
    else if(photo!==null&&photoDrawAllowed(gates,pre20Window)){
      drawnPhoto=false;
      forceRatio='75_25';
      if(pre20Window){
        drawnPhoto=true;
        forceRatio='force_wave';
        log({phase:'media_draw',draw:'photo',ratio:'force_wave',pre20:true,reasons:[...gates.reasons]});
      } else if(needHeadlinePhoto){
        drawnPhoto=true;
        forceRatio='headline_photo_floor';
        log({phase:'media_draw',draw:'photo',ratio:'headline_photo_floor'});
      } else try{
        const fs=require('node:fs');
        const markerPath=require('node:path').join(process.env.ProgramData||'C:\\ProgramData','NANA','StandaloneWA','force-next-proactive-photo.json');
        if(fs.existsSync(markerPath)){
          const raw=fs.readFileSync(markerPath,'utf8');
          const marker=JSON.parse(raw);
          const rem=Number(marker&&marker.remaining);
          if(Number.isFinite(rem)&&rem>0){
            drawnPhoto=true;
            forceRatio='force_wave';
            const next=Math.max(0,Math.floor(rem)-1);
            if(next<=0){
              try{fs.unlinkSync(markerPath);}catch(_){fs.writeFileSync(markerPath,JSON.stringify({remaining:0,disabled:true}),'utf8');}
            }else{
              fs.writeFileSync(markerPath,JSON.stringify({remaining:next}),'utf8');
            }
          }
        }
      }catch(_){ /* marker optional; fall through to lottery */ }
      if(forceRatio!=='force_wave'&&forceRatio!=='headline_photo_floor') drawnPhoto=Math.random()<0.25;
      log({phase:'media_draw',draw:drawnPhoto?'photo':'text',ratio:forceRatio});
    }
    const photoTurn=human&&photo!==null&&photoDrawAllowed(gates,pre20Window)&&drawnPhoto;
    const petTurn=petOffer&&photoDrawAllowed(gates,pre20Window)&&drawnPhoto;
    photoEligible=photoTurn||(recoveryTurn&&drawnPhoto)||petTurn;worldAtDecision=structuredClone(c.worldSnapshot);
    if(gates.ok)log({phase:'photo_gates_open'});else log({phase:'photo_gates_closed',operationId:TAX.prefix8(op),reasons:[...gates.reasons],sceneRecovery:recoveryTurn});
    const built=buildRwTextPayload(c,{availableMedia:photoTurn||petTurn||(recoveryTurn&&drawnPhoto)?['text','photo']:['text'],sceneRecovery:recoveryTurn||petTurn,petPhoto:petTurn,newsShare:(newsShare&&!(photoTurn||petTurn||(recoveryTurn&&drawnPhoto)))?newsShare:null}),request={scope,payload:built.payload,appearanceInput:c.appearance.input};let raw=await call(request),parsed;
    try{parsed=parseRwReply(raw);}catch{raw=await call({...request,payload:repairChatPayload(request.payload,raw)});parsed=parseRwReply(raw);}
    let parts=sourceLinkFallback(cleanRwReplyParts(parsed.replyParts),role);
    if(newsShare&&newsShare.url&&!(photoTurn||petTurn||(recoveryTurn&&drawnPhoto)))parts=ensureLinkInParts(parts,newsShare.url);
    const topics=recordGeneratedTopic(c.recentTopics,scope,parts.join('\n'));
    // Preserve voluntary world changes with real dialogue evidence; no cadence-driven change is required.
    // photoShot/inFrame still leave the stored envelope; code still sets media=photo.
    const {photoShot:shot,inFrame:frame,...env}=parsed.envelope;/* NONSELFIE 20261112: inFrame leaves the stored envelope too. */
    const photoWorld=(env.world&&typeof env.world==='object'&&!Array.isArray(env.world))?env.world:{version:1,turnRef:built.worldSnapshot.turnRef,baseRevision:built.worldSnapshot.revision,changes:[]};
    const envelope=photoTurn?{...env,world:photoWorld,media:'photo'}:parsed.envelope;
    const proposedPhoto=(recoveryTurn||petTurn)&&drawnPhoto&&env.media==='photo'&&typeof shot==='string'&&shot.trim()&&typeof frame==='boolean';
    // TEMP 20261207 t2658u: pre-20:00 force window — petTurn mirrors human photoTurn (do not depend on model media/photoShot).
    const forcePetPhoto=petTurn&&drawnPhoto&&forceRatio==='force_wave'&&pre20Window;
    const forcedPetShot=(typeof shot==='string'&&shot.trim())?shot.trim():'Natural candid photograph of the pet fully visible in frame in the current scene, natural posture and lighting.';
    if(forcePetPhoto)log({phase:'pet_force_photo_wave',hasModelShot:typeof shot==='string'&&!!shot.trim()});
    const photoShotOut=photoTurn?(typeof shot==='string'?shot:null):(proposedPhoto?(typeof shot==='string'?shot:null):(forcePetPhoto?forcedPetShot:null));
    /* STANDING 20261208 t2755u: human proactive photo ~8:2 character:object (not temp until-marker). Pets stay in-frame. */
    const preferCharacterInFrame=!petTurn&&(photoTurn||proposedPhoto)&&Math.random()<0.8;
    const photoInFrameOut=(pre20Window||forcePetPhoto||preferCharacterInFrame)?true:((photoTurn||proposedPhoto)&&frame===false?false:true);
    if(preferCharacterInFrame)log({phase:'photo_prefer_character_inframe',ratio:'8_2'});
    return{parts,topic:parts.length?topics.topics[0]:null,envelope:recoveryTurn||petTurn?env:envelope,metaStatus:built.metaStatus,recoveryTurn,photoShot:photoShotOut,photoInFrame:photoInFrameOut,drawnPhoto};
   },proof=>store.providerStart(h,proof));
   // Forced by draw when gates passed: do not re-ask the model media field for the 75/25 decision.
   const wantPhoto=photoEligible&&(!(generation.recoveryTurn||petOffer)||generation.photoShot!==null)&&Array.isArray(generation.parts)&&generation.parts.some(p=>typeof p==='string'&&p.trim());
   let saved;
   const saveOnce=async(photoRecovery=null)=>{
    if(!saved)saved=await store.acceptGeneration(h,{parts:generation.parts,topic:generation.topic,envelope:textEnvelope(generation.envelope),metaStatus:generation.metaStatus,photoRecovery});
    return saved;
   };
   const commitAndSendText=async()=>{
    const saved=await saveOnce();if(saved.blocked){onSafeResult({phase:saved.phase,reason:saved.reason,persisted:saved.persisted===true,persistence:saved.persistence,sent:false});return {sent:false,blocked:true,phase:saved.phase};}if(saved.empty){onSafeResult({phase:saved.phase,reason:saved.reason,persisted:saved.persisted===true,persistence:saved.persistence,sent:false});return {sent:false,empty:true,phase:saved.phase};}
    const c=await store.current(h),base=createDeliveryStore({query,scope,channel:'website_wa',bindingId:c.route.bindingId,bindingVersion:c.route.bindingVersion,quota:channel.proactiveQuota,appearanceRuntime,appearanceInput:c.appearance.input});
    const envelope={id:'proactive-share-rw-v1:'+op,conversationType:'private',kind:'text',text:'[internal proactive consideration v43; not a member message]'};
    const step=await base.begin(op,'text_v1',envelope);if(step.action!=='send')throw fail('RW_NATIVE_SEND_REQUIRED');
    let replyParts=P.outwardParts(step.operation);
    let imageCaption=null;
    if(newsShare&&!photoEligible){
      const img=buildImageSendParts(newsShare,replyParts);
      if(!img)throw fail('NEWS_CARD_UNAVAILABLE');
      replyParts=img.replyParts;imageCaption=img.imageCaption;
      log({phase:'news_share_image_caption',bytes:newsShare.thumbBytes||null});
    }
    unregister=channel.registerProactiveGuard(op,async request=>{if(!serviceCurrent())throw fail('RW_SERVICE_DRAINING');const ctx=await store.current(h);assertValidation(ctx,request);assertPetReference(ctx);},event=>{const write=store.noteSdk(h,event);write.catch(__wErr=>{__wLog('proactive/v43TextHandler.cjs:117',__wErr);});sdkObservations.push(write);});
    await store.current(h);const start=await store.beginDispatch(h,step.sendToken);if(start?.action!=='dispatch')throw fail('RW_NATIVE_DISPATCH_REQUIRED');dispatchStarted=true;
    const cap=channel.proactiveQuota.captureDispatch({channel:'website_wa',query},start);
    const request=Object.freeze({operationId:op,attemptId:step.sendToken,scope,replyParts,route:c.route,appearanceInput:c.appearance.input,...(imageCaption?{imageCaption}:{})});
    let receipt=null;try{receipt=await retryBusy(()=>channel.transport.send(request),{shouldRetry:e=>isNotSubmittedSendError(e)||TAX.classify(e).kind==='busy'});}catch(__wErr){/* Step 4c: pre-submit WA busy is not_submitted and is retried above; leftover busy is released for a later queue. A throw after submit stays unknown — never resend. */__wLog('proactive/v43TextHandler.cjs:120',__wErr);
     if(isNotSubmittedSendError(__wErr)){try{await channel.proactiveQuota.settle(cap,{kind:'quota_not_submitted_v1'});}catch(e2){__wLog('proactive/v43TextHandler.cjs:120:settle_not_submitted',e2);}onSafeResult({phase:'send_not_submitted',reason:__wErr.code,sent:false});return {sent:false,notSubmitted:true,code:__wErr.code};}
     try{await channel.proactiveQuota.settle(cap,null);}catch(e2){__wLog('proactive/v43TextHandler.cjs:120:settle_unknown',e2);}try{await store.holdUnknown(h);}catch(e2){__wLog('proactive/v43TextHandler.cjs:120:hold',e2);}onSafeResult({phase:'unknown',reason:'DISPATCH_OUTCOME_UNKNOWN',sent:false});return {sent:false,unknown:true};}
    /* 20261208 t2757u: mid must come from readReceipt(proof); bare proof has no parts in-band. */
    let receiptOutcome=null;
    try{if(receipt&&typeof channel.transport.readReceipt==='function')receiptOutcome=channel.transport.readReceipt(receipt);}catch(e2){__wLog('proactive/rwTextHandler.cjs:news_read_receipt',e2);}
    const mid=receiptMessageId(receiptOutcome)||receiptMessageId(receipt);
    if(newsShare&&newsShare.force===true)log({phase:'news_force_receipt',hasMid:Boolean(mid),disp:receiptOutcome?.outcome?.parts?.[0]?.disposition||null});
    /* Force news, send returned, but no reliable mid: phone may still have received (t2757u).
       Do NOT store.result (fake success / last_outbound). Consume force so the same article is not re-sent.
       holdUnknown frees active_share (sets PROVIDER_OUTCOME_UNKNOWN); it also advances last_chat — prefer mid path. */
    if(newsShare&&newsShare.force===true&&!mid){
      try{retireUnconfirmedNews(newsShare);}catch(e2){__wLog('proactive/rwTextHandler.cjs:news_force_no_mid_consume',e2);}
      try{await channel.proactiveQuota.settle(cap,receipt||null);}catch(e2){__wLog('proactive/rwTextHandler.cjs:news_force_no_mid_settle',e2);}
      try{await store.holdUnknown(h);}catch(e2){__wLog('proactive/rwTextHandler.cjs:news_force_no_mid_hold',e2);}
      onSafeResult({phase:'unknown',reason:'NEWS_FORCE_SEND_NO_MID',sent:false,newsShare:true,forceConsumed:true});
      return {sent:false,unknown:true,code:'NEWS_FORCE_SEND_NO_MID'};
    }
    const persistReceipt=async proof=>{try{const value=await channel.proactiveQuota.settle(cap,proof);if(value?.action!=='receipt_recorded'||value.receiptRecorded!==true||value.operationId!==op)throw fail('RW_NATIVE_RECEIPT_REQUIRED');await Promise.allSettled(sdkObservations);const result=await store.result(h);
       if(newsShare&&imageCaption&&proof){
         try{
           const acceptedNewsMid=receiptMessageId(typeof channel.transport.readReceipt==='function'?channel.transport.readReceipt(proof):null)||receiptMessageId(proof);
           if(acceptedNewsMid&&result.deliveryReceipt?.platformAccepted===true)markNewsShared(newsShare,op);
         }catch(e){__wLog('proactive/rwTextHandler.cjs:news_mark',e);}
       }
       if(proof)channel.transport.complete(proof);return result;}catch(error){if(proof)channel.transport.markReceiptUncertain(proof);throw error;}};
    const settled=persistReceipt(receipt);let receiptTail=settled;
    if(receipt)channel.transport.subscribe(receipt,proof=>{const next=receiptTail.catch(()=>{}).then(()=>persistReceipt(proof));receiptTail=next;return next;});
    const result=await settled;onSafeResult({phase:result.phase,operationId:result.operationId,platformAcceptedAt:result.platformAcceptedAt,sent:Boolean(mid),messageId:mid||null,platformAccepted:result.deliveryReceipt?.platformAccepted===true,handsetVerified:false,newsShare:Boolean(newsShare&&imageCaption)}); 
    return {sent:Boolean(mid),messageId:mid||null,result};
   };
   if(wantPhoto){
    const captionParts=human?cleanCaptionMeta(generation.parts):generation.parts;if(captionParts.join('\n')!==generation.parts.join('\n'))log({phase:'caption_meta_stripped'});
    let expectedScene,photoLink;
    {
     photoLinkAttempted=true;
     const receipt=await saveOnce(generation.recoveryTurn);
     if(receipt.photoIntent==='original_receipt_only'){onSafeResult({phase:'proactive_photo_unknown',reason:'PHOTO_ORIGINAL_RECEIPT_ONLY',sent:false});return;}
     photoLink=receipt.photoLink||null;
     photoLinkAttempted=Boolean(photoLink);
     if(receipt.blocked||receipt.empty){await commitAndSendText();return;}
     if(receipt.decision!=='valid'||(generation.recoveryTurn?receipt.reason!=='WORLD_ACCEPTED':!['WORLD_ACCEPTED','WORLD_NO_CHANGE'].includes(receipt.reason))){await commitAndSendText();return;}
     if(receipt.persisted!==true||receipt.phase!=='generated')throw fail('ACCEPTANCE_SQL_UNKNOWN');
     expectedScene=receipt.acceptedWorldRef;
     if(!expectedScene||expectedScene.turnRef!==op)throw fail('CONTEXT_ACCEPTED_WORLD_STALE');
     // Intentional world-before-send on photo: refresh decision baseline so digest check does not false-fallback to text.
     if(receipt.reason==='WORLD_ACCEPTED'){
      try{const after=await store.current(h);if(after?.worldSnapshot)worldAtDecision=structuredClone(after.worldSnapshot);}catch(__wErr){__wLog('proactive/rwTextHandler.cjs:world_before_photo_refresh',__wErr);}
     }
    }
    const reportAdministrativeClosure=()=>onSafeResult({phase:'proactive_photo_administratively_closed',administrativelyClosed:true,dispatchAuthorized:false,sent:false});
    const resolveWithoutText=async()=>{const outcome=await store.finishPhoto(h,false);if(outcome.state==='administratively_closed'){reportAdministrativeClosure();return;}onSafeResult({phase:outcome.state==='not_submitted'?'proactive_photo_not_submitted':'proactive_photo_unknown',reason:'PHOTO_CONTEXT_CHANGED',sent:false});};
    if(!photoLink)throw fail('PHOTO_DURABLE_LINK_REQUIRED');
    if((typeof photo.inboundVersion==='function'?photo.inboundVersion(initial.route.peerRef):inboundAtStart)!==inboundAtStart){await resolveWithoutText();return;}
    const c=await store.current(h),gateNow=Date.now(),gates=gatesFor(c,gateNow);
    if(gates.reasons.includes('inbound')){await resolveWithoutText();return;}
    const currentScene=W.acceptedStateRef(c.worldSnapshot,scope);
    if(expectedScene&&['turnRef','revision','stateDigest'].some(k=>expectedScene[k]!==currentScene[k]||expectedScene[k]!==c.acceptedWorldRef?.[k]))throw fail('CONTEXT_ACCEPTED_WORLD_STALE');
    const allowSoftPre20=photoDrawAllowed(gates,readRequireCharacterInFrameWindow(gateNow));
    if((!gates.ok&&!allowSoftPre20)||(!generation.recoveryTurn&&worldAtDecision&&W.captureSnapshot(c.worldSnapshot,c.scope).stateDigest!==W.captureSnapshot(worldAtDecision,c.scope).stateDigest)){
     const resolution=await store.finishPhoto(h,true);
     if(resolution.state==='administratively_closed'){reportAdministrativeClosure();return;}
     if(resolution.state==='text_only'&&resolution.dispatchAuthorized===true)await commitAndSendText();
     else await resolveWithoutText();
     return;
    }
    let converted;
    {
     try{
      const requireCharacterInFrame=readRequireCharacterInFrameWindow(gateNow);
      if(requireCharacterInFrame)log({phase:'photo_require_character_inframe',untilMarker:true});
      converted=await convertToPhotoOperation({query,instance:photo.instance,appearanceRuntime,sidecar:photo.sidecar,provider:photo.provider,route:c.route,scope:c.scope,appearanceInput:c.appearance.input,captionParts,memberProfile:c.memberProfile,now:gateNow,photoShot:generation.photoShot,photoInFrame:requireCharacterInFrame?true:generation.photoInFrame,expectedScene,photoLink,role,petPhotoNative:channel.petPhotoNative});
     }catch(e){converted={ok:false,code:typeof e?.code==='string'?e.code:'PHOTO_CONVERT_FAILED',started:false,execution:'unknown'};}
    }
    const holdPhotoUnknown=async reason=>{log({phase:'photo_outcome_unknown',code:reason||null});onSafeResult({phase:'proactive_photo_unknown',reason,sent:false});};
    const fallbackText=async(reason,photoOutcome)=>{
     if(!canFallbackToText(photoOutcome)){await holdPhotoUnknown(reason);return;}
     if((typeof photo?.inboundVersion==='function'?photo.inboundVersion(c.route.peerRef):inboundAtStart)!==inboundAtStart){await resolveWithoutText();return;}
     const resolution=await store.finishPhoto(h,true);
     if(resolution.state==='administratively_closed'){reportAdministrativeClosure();return;}
     if(resolution.state!=='text_only'||resolution.dispatchAuthorized!==true){await holdPhotoUnknown(reason);return;}
     const claim=claimTextFallback(op);if(!claim.granted){onSafeResult({phase:'proactive_text_fallback_replayed',reason,sent:false});return;}
     log({phase:'photo_text_fallback',reason_code:reason||null,operationId:TAX.prefix8(op)});
     try{const r=await commitAndSendText();if(r?.messageId)claim.complete(r.messageId);else claim.release();return r;}catch(e){claim.release();throw e;}
    };
    if(!converted.ok){
     const code=converted.code||'PHOTO_CONVERT_FAILED',cls=TAX.classify({code,execution:converted.execution});
     log({phase:'photo_not_started',code,reason_code:code,action:cls.kind==='unknown'?'hold':(cls.kind==='busy'?'retry_later':'text_fallback')});
     if(converted.execution!=='not_started'||cls.kind==='unknown'||code==='WA_PG_OUTCOME_UNKNOWN'){await holdPhotoUnknown(code);return;}
     if(readRequireCharacterInFrameWindow(Date.now())){log({phase:'photo_no_text_fallback_until',code});await holdPhotoUnknown(code);return;}
     await fallbackText(code,{status:'cancelled',execution:'not_started',sent:false,code});return;
    }
    /* Step 4: do not release the text slot before the photo result (was TextHandler:86-91). */
    log({phase:'photo_converted',released:false,photoOperationId:TAX.prefix8(converted.operationId)});
    const scopeKey=c.scope,peerRef=c.route.peerRef;
    const preSendCheck=async({stage,started}={})=>{
     if(!serviceCurrent()||!channel.transport.inspect().ready)return {ok:false,code:'RW_SERVICE_DRAINING'};
     if((typeof photo?.inboundVersion==='function'?photo.inboundVersion(peerRef):inboundAtStart)!==inboundAtStart)return {ok:false,code:'PROACTIVE_INBOUND_CHANGED'};
     const nowCheck=Date.now(),calCheck=baselineMacauCalendar(nowCheck);
     if(!photoWindow(calCheck))return {ok:false,code:'OUTSIDE_PHOTO_WINDOW'};
     try{
      const latest=await store.current(h);
      if(latest.worldActivityClock?.isSleep===true)return {ok:false,code:'SLEEPING'};
      if(expectedScene){
       const ref=W.acceptedStateRef(latest.worldSnapshot,scope);
       if(['turnRef','revision','stateDigest'].some(k=>expectedScene[k]!==ref[k]))return {ok:false,code:'CONTEXT_ACCEPTED_WORLD_STALE'};
      }
     }catch{return {ok:false,code:'CONTEXT_ACCEPTED_WORLD_STALE'};}
     return true;
    };
    let photoResult;
    try{
     const run=()=>runConvertedPhoto({converted,photoLink,generatedPhotoRuntime:channel.generatedPhotoRuntime,preSendCheck,clock:photo.clock,scope:scopeKey,now:Date.now()});
     photoResult=typeof photo?.enqueue==='function'?await photo.enqueue(scopeKey,run):await run();
    }catch(error){
     if(!expectedScene)throw error;
     await holdPhotoUnknown('PHOTO_OUTCOME_UNKNOWN');return;
    }
    if(photoResult?.status==='queued'){
     onSafeResult({phase:'proactive_photo_queued',sent:false});return;
    }
    if(photoResult?.sent===true&&photoResult.platformAccepted===true){
     try{recordHeadlinePhoto(scope.accountId);}catch(e2){__wLog('proactive/rwTextHandler.cjs:headline_photo',e2);}
     let settled=false,administrativelyClosed=false;
     try{const resolution=await store.finishPhoto(h);administrativelyClosed=resolution.state==='administratively_closed';settled=resolution.state==='accepted'||administrativelyClosed;}
     catch(e){__wLog('proactive/v43TextHandler.cjs:photo_parent_settlement',e);}
     if(!settled)log({phase:'photo_slot_release_unconfirmed',operationId:TAX.prefix8(op),photoOperationId:TAX.prefix8(converted.operationId)});
     onSafeResult({phase:administrativelyClosed?'proactive_photo_administratively_closed':settled?'proactive_photo_sent':'proactive_photo_parent_settlement_pending',sent:true,platformAccepted:true,parentSettled:settled,administrativelyClosed,messageId:photoResult.messageId||null});return;
    }
    if((photoResult?.execution==='not_started'&&canFallbackToText(photoResult))||photoResult?.code==='PHOTO_RUNTIME_REQUIRED'){if(readRequireCharacterInFrameWindow(Date.now())){log({phase:'photo_no_text_fallback_until',code:photoResult?.code||'PHOTO_NOT_SENT'});await holdPhotoUnknown(photoResult?.code||'PHOTO_NOT_SENT');return;}await fallbackText(photoResult?.code||'PHOTO_NOT_SENT',(photoResult&&photoResult.execution==='not_started')?photoResult:{status:'cancelled',execution:'not_started',sent:false,code:photoResult?.code||'PHOTO_RUNTIME_REQUIRED'});return;}
    await holdPhotoUnknown(photoResult?.code||'PHOTO_OUTCOME_UNKNOWN');return;
   }

   await commitAndSendText();

  }catch(e){
   // No retry or redispatch after an uncertain SQL result, even if a receipt exists.
   if(e?.code==='GENERATION_RESULT_CONFLICT'){
    // Reject this SECOND result only. Do not call outcome/cancel/hold/accept/read/dispatch.
    onSafeResult({phase:'generation_result_rejected',reason:'GENERATION_RESULT_CONFLICT',sqlState:'P7C01',originalPreserved:true,persisted:false,persistence:'original_generation_preserved',dispatchAuthorized:false,sent:false});return;
   }
   if(e?.code==='ACCEPTANCE_SQL_ROLLED_BACK'){
    try{const result=await store.recordOutcome(h,'TECHNICAL_ACCEPTANCE_FAILED',e.sqlState);onSafeResult({phase:result.phase,reason:result.reason,sqlState:e.sqlState,persisted:result.persisted===true,persistence:result.persistence,sent:false});}
    catch{onSafeResult({phase:'unknown',reason:'OUTCOME_PERSISTENCE_UNKNOWN',sqlState:e.sqlState,persisted:false,persistence:'unconfirmed',sent:false});}return;
   }
   if(e?.code==='ACCEPTANCE_SQL_UNKNOWN'){
    let lookup=null;try{lookup=await store.readGenerationAcceptance(h);}catch(__wErr){__wLog('proactive/v43TextHandler.cjs:135',__wErr);}
    // A missing receipt is NOT proof of rollback or persistence. Never retry or dispatch here.
    const generationRecorded=lookup?.recorded===true;
    onSafeResult({phase:'unknown',observedWorkPhase:typeof lookup?.workPhase==='string'?lookup.workPhase:null,reason:'ACCEPTANCE_SQL_UNKNOWN',receiptKnown:generationRecorded,generationReceiptPersisted:generationRecorded,persisted:false,persistence:'unknown_outcome_unconfirmed',outcomeRecorded:lookup?.outcomeRecorded===true,dispatchAuthorized:false,sent:false});return;
   }
   if(photoLinkAttempted&&!dispatchStarted){onSafeResult({phase:'proactive_photo_unknown',reason:'PHOTO_DURABLE_RESULT_UNCONFIRMED',sent:false});return;}
   if(dispatchStarted){await store.holdUnknown(h);onSafeResult({phase:'unknown',reason:'DISPATCH_OUTCOME_UNKNOWN',sent:false});return;}
   /* step2-error-taxonomy: classify first. Busy before the native claim began = nothing changed in the DB -> release the slot for a later retry
      (was recorded as GENERATION_REFUSED). After the claim began the DB only accepts the existing hints, so the stored hint stays as before but the log says busy. */
   const cls=TAX.classify(e);log({phase:'proactive_error_classified',errorKind:cls.kind,code:cls.code,sqlState:cls.sqlState,pgMessage:cls.pgMessage,pgStage:cls.pgStage,transactionOutcome:cls.transactionOutcome,nativeBegun});
   if(cls.kind==='busy'&&!nativeBegun){try{await store.releaseUnsubmitted(h,'BUSY_RETRY_LATER');onSafeResult({phase:'released_busy',reason:'BUSY_RETRY_LATER',sqlState:cls.sqlState,persisted:true,sent:false});return;}catch(e2){__wLog('proactive/v43TextHandler.cjs:busy_release',e2);}}
   const reason=e?.code==='TEXT_ENVELOPE_INVALID'?'TEXT_FORMAT_EXHAUSTED':
    (e?.providerDisposition==='unknown'?'PROVIDER_OUTCOME_UNKNOWN':
    (String(e?.code||'').includes('STALE')||['40001','42501'].includes(e?.code)?'CONTEXT_CHECK_REQUIRED':'GENERATION_REFUSED'));
   try{const result=await store.recordOutcome(h,reason);onSafeResult({phase:result.phase,reason:result.reason,persisted:result.persisted===true,persistence:result.persistence,sent:false});}
   catch{onSafeResult({phase:'unknown',reason:'OUTCOME_PERSISTENCE_UNKNOWN',persisted:false,sent:false});}
  }finally{unregister();}
 };
}
module.exports={createRwTextHandler};
