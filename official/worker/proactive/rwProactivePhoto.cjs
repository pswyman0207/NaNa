'use strict';const {logCaught:__wLog}=require('../errorTaxonomy.cjs');
// pp-v1 20261110: convert a v43 consideration into the existing generated-photo
// path (claim/begin/finish + generatedPhotoRuntime), using the original parent's durable child ID.
const {isDeepStrictEqual}=require('node:util');
const {compileAcceptedPetPhoto}=require('../media/photo/petPhotoPlan.cjs');
const W=require('../world/worldProtocol.cjs');
const C=require('../media/r3/sceneClock.cjs');
const {createHumanReplyNativeStore}=require('../media/r3/humanReplyNativeStore.cjs');
const {selectReplyRoute}=require('../media/r3/replyRoute.cjs');
const {compileGeneratedPhotoScene,compilePhotoPublicationContext,stageRecentPhotoShot,confirmRecentPhotoShot}=require('../media/r3/photoScene.cjs');
const {createMediaFence}=require('../media/voice/preparedReply.cjs');
const PHOTO_FENCE_MS=600000;
const fail=c=>Object.assign(Error(c),{code:c});
const log=o=>{try{process.stdout.write(JSON.stringify({event:'PUBLIC_PP_V1',...o})+'\n');}catch(__wErr){__wLog('proactive/v43ProactivePhoto.cjs:13',__wErr);}};
async function convertToPhotoOperation({query,instance,appearanceRuntime,sidecar,provider,route,scope,appearanceInput,captionParts,memberProfile,now,photoShot=null,photoInFrame=true,expectedScene=null,photoLink=null,role=null,petPhotoNative=null}={}){
 if(typeof query!=='function'||!appearanceRuntime||!route||!scope||!Array.isArray(captionParts)||!captionParts.length||captionParts.some(x=>typeof x!=='string'||!x.trim()||!x.isWellFormed()))return {ok:false,code:'PHOTO_CONVERT_INPUT',started:false,execution:'not_started'};
 if(role==='cat'||role==='dog'){
  if(!petPhotoNative||typeof photoShot!=='string'||!photoShot.trim())return {ok:false,code:'PET_PHOTO_NATIVE_REQUIRED',execution:'not_started'};
  let handle=null;
  try{
   const claim=await petPhotoNative.claimProactive({scope,route,memberProfile,photoLink});
   if(claim.action!=='prepared')return {ok:false,code:'PET_PHOTO_PRIOR_ADMISSION',execution:'unknown'};
   handle=claim.handle;const context=await petPhotoNative.current(handle),world=context.worldSnapshot;
   if(!expectedScene||world.revision!==expectedScene.revision||world.stateDigest!==expectedScene.stateDigest)throw fail('PET_PHOTO_WORLD_STALE');
   const choice={media:photoInFrame?'pet':'object',reply:captionParts.join('\n\n'),photoShot};
   const accepted=await petPhotoNative.accept(handle,choice);
   if(accepted.action!=='accepted')return {ok:false,code:'PET_PHOTO_ACCEPTANCE_UNKNOWN',execution:'unknown'};
   const plan=compileAcceptedPetPhoto({scope,published:context.published,reference:context.reference,choice,
    operationId:context.operationId,worldSnapshot:world,sceneClock:context.sceneClock,requestText:choice.reply});
   // TEMP 20261207 t2675u: proactive pet convert must carry the same synthetic message.id as human convert so generatedPhotoRuntime can start.
   return Object.freeze({ok:true,petPhoto:true,scope,operationId:context.operationId,worldSnapshot:world,
    message:{id:'proactive-share-rw-v1:'+context.operationId,conversationType:'private',kind:'text',text:'[internal proactive consideration rw_v1; not a member message]'},requestDigest:accepted.proposalDigest,photoShot,photoInFrame,plan,route:structuredClone(route)});
  }catch(error){
   // A proven untouched pre-reservation child can be closed; this never sanctions another send.
   if(handle)try{await petPhotoNative.abandon(handle);}catch(cleanup){__wLog('pet_photo:proactive_admission_cleanup',cleanup);}
   return {ok:false,code:error?.code||'PET_PHOTO_ACCEPTANCE_UNKNOWN',execution:'unknown'};
  }
 }
 let modelDigest;
 try{modelDigest=selectReplyRoute(sidecar,provider).modelDigest;}catch{return {ok:false,code:'PHOTO_CONVERT_ROUTE',started:false,execution:'not_started'};}
 if(typeof modelDigest!=='string')return {ok:false,code:'PHOTO_CONVERT_ROUTE',started:false,execution:'not_started'};
 const native=createHumanReplyNativeStore({query,instance,appearanceTuple:appearanceRuntime.tuple,modelDigest});
 if(typeof photoLink?.childId!=='string'||typeof photoLink?.shareId!=='string'||!expectedScene)throw fail('PHOTO_DURABLE_LINK_REQUIRED');
 const operationId=photoLink.childId;
 const message={id:'proactive-share-rw-v1:'+operationId,conversationType:'private',kind:'text',text:'[internal proactive consideration rw_v1; not a member message]'};
 let handle=null,beginAttempted=false,begun=false,finishing=false;
 try{
  handle=await native.prepare({route,scope,operationId,message,appearanceInput,audioConfigured:false,photoConfigured:false,generatedConfigured:true,proactivePhotoLink:photoLink.shareId});
  if(handle.existing)return {ok:false,code:'PHOTO_CONVERT_EXISTING',started:false,execution:'unknown'};
  const snap=native.snapshot(handle),kinds=snap.claim?.allowedKinds||[];
  if(!kinds.includes('generated_human_photo_v1')||!snap.claim.context?.nativeSelectedImage){
   finishing=true;
   const closed=await native.finish(handle,null,'not_started');
   if(closed?.recorded!==true||closed.state!=='not_started')return {ok:false,code:'PHOTO_NATIVE_CLEANUP_UNCONFIRMED',started:false,execution:'unknown'};
   return {ok:false,code:'PHOTO_CONVERT_KIND',started:false,execution:'not_started'};
  }
  const captured=W.captureSnapshot(snap.claim.context.worldSnapshot,scope);
  if(expectedScene&&(captured.revision!==expectedScene.revision||captured.stateDigest!==expectedScene.stateDigest)){
   finishing=true;
   const closed=await native.finish(handle,null,'not_started');
   if(closed?.recorded!==true||closed.state!=='not_started')return {ok:false,code:'PHOTO_NATIVE_CLEANUP_UNCONFIRMED',started:false,execution:'unknown'};
   return {ok:false,code:'WORLD_SNAPSHOT_CHANGED',started:false,execution:'not_started'};
  }
  const sceneClock=C.captureSceneClock({scope,memberProfile,now});
  beginAttempted=true;await native.begin(handle);begun=true;
  // 20261208: activity/outfit world writes happen earlier in acceptGeneration (saveOnce) before convert.
  // This photo-native finish keeps changes:[] on the *current* baseRevision (post-accept), i.e. WORLD_NO_CHANGE here.
  const result={kind:'generated_human_photo_v1',replyParts:captionParts,world:{version:1,turnRef:captured.turnRef,baseRevision:captured.revision,changes:[]}};
  // Complete the caption proposal, which owns the accepted world turn required by the photo prepare RPC.
  // This receipt authorizes preparation only. The image and delivery remain separate work.
  finishing=true;
  const finished=await native.finish(handle,result,'completed');
  const accepted=W.captureSnapshot(finished.acceptedWorld,scope);
  if(expectedScene&&(accepted.revision!==expectedScene.revision||accepted.stateDigest!==expectedScene.stateDigest))return {ok:false,code:'PHOTO_ACCEPTED_WORLD_MISMATCH',started:false,execution:'unknown'};
  return Object.freeze({ok:true,started:false,operationId,message,photoShot:typeof photoShot==='string'&&photoShot.trim()?photoShot.trim():null,photoInFrame:photoInFrame===false?false:true,requestDigest:snap.claim.requestDigest,nativeSelectedImage:structuredClone(snap.claim.context.nativeSelectedImage),worldSnapshot:accepted,sceneClock,result,route:structuredClone(route),scope:structuredClone(scope),appearanceInput:structuredClone(appearanceInput)});
 }catch(e){
  // Do not submit a second finish after a failed or unconfirmed finish call.
  if(finishing)return {ok:false,code:'PHOTO_NATIVE_CLEANUP_UNCONFIRMED',started:false,execution:'unknown'};
  const rolledBack=e?.pgQueryContract==='wa-pg-query-v1'&&e.transactionOutcome==='rolled_back'&&e.safeKind==='statement_rolled_back';
  if((!handle||beginAttempted&&!begun)&&!rolledBack)return {ok:false,code:'PHOTO_NATIVE_STATE_UNCONFIRMED',started:false,execution:'unknown'};
  if(handle&&!handle.existing){
   try{const closed=await native.finish(handle,null,begun?'unknown':'not_started');if(closed?.recorded!==true||closed.state!=='not_started')return {ok:false,code:'PHOTO_NATIVE_CLEANUP_UNCONFIRMED',started:false,execution:'unknown'};}
   catch(__wErr){__wLog('proactive/v43ProactivePhoto.cjs:39',__wErr);return {ok:false,code:'PHOTO_NATIVE_CLEANUP_UNCONFIRMED',started:false,execution:'unknown'};}
  }
  return {ok:false,code:typeof e?.code==='string'?e.code:'PHOTO_CONVERT_FAILED',started:false,execution:'not_started'};
 }
}
function deliveryMessageId(result,receipt){
 const walk=v=>{
  if(!v||typeof v!=='object')return null;
  if(typeof v.messageId==='string'&&v.messageId.trim())return v.messageId;
  if(typeof v.id==='string'&&typeof v.disposition==='string'&&v.id.trim()&&v.disposition!=='unknown'&&!v.id.startsWith('private-'))return v.id;
  if(Array.isArray(v.parts)){for(const p of v.parts){const f=walk(p);if(f)return f;}}
  for(const k of ['outcome','deliveryReceipt','real_transport_receipt','receipt']){if(v[k]){const f=walk(v[k]);if(f)return f;}}
  return null;
 };
 return walk(receipt)||walk(result);
}
async function runConvertedPhoto({converted,photoLink,generatedPhotoRuntime,preSendCheck,clock,scope,now}={}){
 if(!converted?.ok)return {status:'failed',sent:false,code:'PHOTO_CONVERT_REQUIRED',execution:'not_started'};
 // Secondary guard if respond is still missing after wiring: proven not_started so text-fallback can close new shares.
 if(typeof generatedPhotoRuntime?.respond!=='function'){try{log({phase:'photo_runtime_required',reason:'RECORD_PEER_NO_RESPOND'});}catch(_){}
  return {status:'cancelled',sent:false,code:'PHOTO_RUNTIME_REQUIRED',execution:'not_started'};}

 const fence=createMediaFence();let timer,startedGen=false;
 const run=async()=>{
  fence.assertCurrent();
  if(typeof preSendCheck==='function'){
   const gate=await preSendCheck({stage:'before_generate',started:false});
   if(gate!==true&&gate?.ok!==true)throw Object.assign(Error(gate?.code||'PROACTIVE_PHOTO_CANCELLED'),{code:gate?.code||'PROACTIVE_PHOTO_CANCELLED',execution:'not_started'});
  }
  /* CHANGE-04 B11/B12 20261111: the model's English composition feeds the image prompt and the recent-composition context. */
  /* APPEARANCE-SOL 20261111: stored identity description + attached reference are both required for every generated photo. */
  stageRecentPhotoShot(converted.scope,converted.operationId,converted.photoShot,converted.photoInFrame);
  if(converted.petPhoto)return generatedPhotoRuntime.respond({origin:'proactive',scope:converted.scope,
   operationId:converted.operationId,proposalDigest:converted.requestDigest,message:converted.message,
   worldSnapshot:converted.worldSnapshot,appearanceBinding:null,petPhoto:true,...converted.plan,
   preSendCheck:async(info)=>{if(info?.started)startedGen=true;fence.assertCurrent();return typeof preSendCheck==='function'?preSendCheck(info):true;}
  },fence,{photoLink,route:converted.route});
  if(typeof generatedPhotoRuntime.readAppearancePrompt!=='function')throw Object.assign(Error('GENERATED_APPEARANCE_PROMPT_REQUIRED'),{code:'GENERATED_APPEARANCE_PROMPT_REQUIRED',execution:'not_started'});
  const appearanceBinding=await generatedPhotoRuntime.readAppearancePrompt({scope:converted.scope});
  const generationPrompt=compileGeneratedPhotoScene({scope:converted.scope,worldSnapshot:converted.worldSnapshot,sceneClock:converted.sceneClock,requestText:converted.result.replyParts.join('\n'),replyParts:converted.result.replyParts,photoShot:converted.photoShot,inFrame:converted.photoInFrame,appearancePrompt:appearanceBinding.appearancePrompt});
  const publicationExpectation=compilePhotoPublicationContext({scope:converted.scope,worldSnapshot:converted.worldSnapshot,sceneClock:converted.sceneClock,operationId:converted.operationId,replyTurnRef:converted.worldSnapshot.turnRef,inFrame:converted.photoInFrame});
  return generatedPhotoRuntime.respond({
   origin:'proactive',
   scope:converted.scope,
   operationId:converted.operationId,
   proposalDigest:converted.requestDigest,
   selectedImage:converted.nativeSelectedImage,
   message:converted.message,
   replyParts:converted.result?.replyParts,
   generationPrompt,
   appearanceBinding,
   worldSnapshot:converted.worldSnapshot,
   publicationExpectation,
   preSendCheck:async({stage,started}={})=>{
    if(started)startedGen=true;
    fence.assertCurrent();
    if(typeof preSendCheck!=='function')return true;
    const gate=await preSendCheck({stage:stage||'before_send',started:started===true||startedGen});
    if(gate!==true&&gate?.ok!==true)throw Object.assign(Error(gate?.code||'PROACTIVE_PHOTO_CANCELLED'),{code:gate?.code||'PROACTIVE_PHOTO_CANCELLED',execution:(started===true||startedGen)?'unknown':'not_started'});
    return true;
   }
  },fence,{photoLink,route:converted.route});
 };
 const work=Promise.resolve().then(()=>run());
 let outcome;
 try{
  outcome=await Promise.race([
   work.then(value=>{
    if(value?.status==='queued'&&value.operationId===converted.operationId)
     return {status:'queued',sent:false,execution:'queued'};
    const receipt=value?.deliveryReceipt;
    const platformAccepted=value?.operationId===converted.operationId&&isDeepStrictEqual(value.scope,converted.scope)&&receipt?.platformAccepted===true&&receipt.allPartsAccepted===true&&typeof receipt.eventId==='string'&&/^[a-f0-9-]{36}$/.test(receipt.eventId);
    const messageId=platformAccepted?deliveryMessageId(value):null;
    const provenWithheld=value?.operationId===converted.operationId&&value.status==='cancelled'&&value.reviewWithheld===true&&value.deliveryNotSubmitted===true;
    const execution=provenWithheld||(value?.execution==='not_started'&&!startedGen)?'not_started':'unknown';
    return {status:platformAccepted?'sent':execution==='not_started'?'cancelled':'unknown',sent:platformAccepted,platformAccepted,messageId,reviewWithheld:value?.reviewWithheld===true,code:value?.code,execution:platformAccepted?'completed':execution};
   },e=>{const execution=e?.execution==='not_started'&&!startedGen?'not_started':'unknown';return {status:execution==='not_started'?'cancelled':'unknown',sent:false,code:typeof e?.code==='string'?e.code:'MEDIA_FAILED',errName:typeof e?.name==='string'?e.name:null,execution,started:startedGen};}),
   new Promise(resolve=>{timer=setTimeout(()=>{fence.expire();resolve({status:'unknown',sent:false,code:'MEDIA_TURN_TIMEOUT',started:true});},PHOTO_FENCE_MS);})
  ]);
 }finally{clearTimeout(timer);fence.expire();work.catch(__wErr=>{__wLog('proactive/v43ProactivePhoto.cjs:102',__wErr);});}
 if(outcome.platformAccepted===true)confirmRecentPhotoShot(converted.scope,converted.operationId);
 const at=Number.isSafeInteger(now)?now:Date.now();
 try{
  if(clock&&scope&&outcome.status!=='queued'){
   if(outcome.platformAccepted===true)clock.record(scope,'success',at);
   else if(outcome.reviewWithheld===true)clock.record(scope,'review_block',at);
   else if(outcome.execution==='not_started'||(outcome.status==='cancelled'&&outcome.execution==='not_started'))clock.record(scope,'not_started',at);
   else clock.record(scope,'attempt',at);
  }
 }catch(__wErr){__wLog('proactive/v43ProactivePhoto.cjs:111',__wErr);}
 log({phase:'photo_terminal',status:outcome.status,sent:outcome.sent===true,hasMessageId:Boolean(outcome.messageId),reviewWithheld:outcome.reviewWithheld===true,code:outcome.code||null,errName:outcome.errName||null});
 return Object.freeze({status:outcome.status,sent:outcome.sent===true,platformAccepted:outcome.platformAccepted===true,messageId:outcome.messageId||null,execution:outcome.execution||'unknown',reviewWithheld:outcome.reviewWithheld===true,code:outcome.code||undefined});
}
module.exports={convertToPhotoOperation,runConvertedPhoto,deliveryMessageId,PHOTO_FENCE_MS};

