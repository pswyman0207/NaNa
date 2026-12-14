'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {createPetPhotoNativeStore}=require('./worker/media/photo/petPhotoNativeStore.cjs');
const {compileAcceptedPetPhoto,parsePetPhotoChoice,petPhotoChoiceInstruction,petPhotoChoiceSchema}=require('./worker/media/photo/petPhotoPlan.cjs');
const {projectPublishedCharacter,buildChatPayload}=require('./worker/vendor/human-vision-runtime-review/source/websiteChat.js');
const {projectTextHistory}=require('./worker/vendor/member-profile-runtime-review/source/websiteOperationTypes');
const {captureProfileContext}=require('./worker/vendor/quota-runtime-review/source/websiteMemberProfile');
const {operationIdFor}=require('./worker/vendor/model-real-wa-review/websiteRealWaRouting.cjs');
const {recordDestination}=require('./completed-photo-turn.cjs');

async function consumePetPhoto({event,initial,inbox,channel,resources,store,instance,verify,isCurrent,check}) {
  const runtime=resources.producerOptions.generatedPhotoRuntime;
  const op=operationIdFor(event);
  const registered=await runtime.publish({scope:initial.scope,route:initial.route,operationId:op});
  if(!registered)return {status:'not_started',sent:false};
  const native=createPetPhotoNativeStore({query:store.authority.query,instance,
    appearanceTuple:store.appearance.tuple,verifyTransportEvent:verify,serviceCurrent:isCurrent});
  const claim=await native.claimRequested(event,initial,inbox.retainedFor(op));
  if(claim.action!=='prepared')return {status:claim.action,sent:false};
  const ctx=await native.current(claim.handle);
  const role=ctx.published.publishedConfig.roleType;
  const caps={allowPet:Boolean(ctx.reference),allowObject:ctx.objectAllowed===true};
  const profile=captureProfileContext(ctx.scope,{scope:ctx.scope,memberProfile:initial.memberProfile,characterMemory:initial.characterMemory});
  const payload=buildChatPayload({scope:ctx.scope,character:projectPublishedCharacter(ctx.scope,ctx.published),
    history:projectTextHistory(initial.history),memberProfile:profile.memberProfile,characterMemory:profile.characterMemory,
    appearance:initial.appearance,currentText:event.text});
  payload.systemInstruction.parts.push({text:petPhotoChoiceInstruction(role,'requested')+
    (event.replyQuote?' 引用只供理解當前要求。'+JSON.stringify(event.replyQuote):'')});
  payload.generationConfig.responseJsonSchema=petPhotoChoiceSchema(caps);
  const response=await store.callPetPhotoChoice({scope:ctx.scope,payload},caps);
  const choice=parsePetPhotoChoice(response.content,caps);
  const current=await native.current(claim.handle);
  if(current.phase!=='prepared'||!same(current.scope,ctx.scope)||!same(current.worldSnapshot,ctx.worldSnapshot)||
     (choice.media==='pet'&&!same(current.reference,ctx.reference)))throw Error('PET_PHOTO_NATIVE_CONTEXT_STALE');
  const accepted=await native.accept(claim.handle,choice);
  if(accepted.action!=='accepted')return {status:'unconfirmed',sent:false};
  if(accepted.media!==choice.media||accepted.caption!==choice.reply||!same(accepted.scope,ctx.scope))throw Error('PET_PHOTO_ACCEPTANCE_UNKNOWN');
  if(choice.media==='text')return channel.routing.consumePetDecision(event,accepted.caption,initial.appearance.petReference??null);
  const latest=await native.current(claim.handle);
  if(latest.phase!=='accepted'||!same(latest.worldSnapshot,accepted.worldSnapshot)||
     (choice.media==='pet'&&!same(latest.reference,ctx.reference)))throw Error('PET_PHOTO_NATIVE_CONTEXT_STALE');
  const photo=compileAcceptedPetPhoto({...latest,choice,worldSnapshot:accepted.worldSnapshot});
  const enqueue=recordDestination();
  return enqueue({scope:latest.scope,operationId:op,route:latest.route,event,message:latest.requestMessage,
    requestDigest:accepted.proposalDigest,worldSnapshot:latest.worldSnapshot,sceneClock:latest.sceneClock,
    result:{kind:'requested_pet_photo_v1',replyParts:[accepted.caption]},photoChoice:choice.media,petPhoto:photo,
    modelLog:{...response.evidence,account:ctx.scope.accountId,operationId:op,inbound:event.eventRef}},
    runtime,instance,{assertCurrent:check});
}
module.exports={consumePetPhoto};
