 'use strict';
const {createMessageDeduper}=require('../../wa-routing-review/source/messageDeduper');
const {captureProfileContext,SCOPE_KEYS}=require('../../quota-runtime-review/source/websiteMemberProfile');
const {projectPublishedCharacter,buildChatPayload,parseChatReply,repairChatPayload}=require('./websiteChat');
const {modelFailureFrom,modelFailure}=require('../../wa-routing-review/source/websiteModelDiagnostics');
const failure=code=>Object.assign(Error(code),{code});
function createWebsiteRuntime({resolveVerifiedScope,readProfileContext,readPublishedCharacter,readRecentHistory,callModel,assertTextLanguageCapability,readAppearanceContext,deduperOptions}={}){
 const deduper=createMessageDeduper(deduperOptions);
 async function prepare(context,message){
  if(!message||typeof message!=='object'||Array.isArray(message)||Object.keys(message).length!==4||!['id','conversationType','kind','text'].every(k=>Object.hasOwn(message,k))||message.conversationType!=='private'||message.kind!=='text'||!['id','text'].every(k=>typeof message[k]==='string'&&message[k].trim()&&message[k].isWellFormed()))throw failure('WEBSITE_MESSAGE_INVALID');
  if(typeof resolveVerifiedScope!=='function'||typeof readProfileContext!=='function')throw failure('MEMBER_PROFILE_UNAVAILABLE');
  const a=await resolveVerifiedScope(context);
  if(!a||a.accountStatus!=='active'||a.identityStatus!=='ready'||a.authOrigin!=='supabase_jwt')throw failure('CHAT_SCOPE_STALE');
  const snapshot=captureProfileContext(a,await readProfileContext(a));if(typeof readAppearanceContext!=='function')throw failure('APPEARANCE_RUNTIME_UNAVAILABLE');const appearance=await readAppearanceContext(snapshot.scope);
  return Object.freeze({status:'prepared',scope:snapshot.scope,message:Object.freeze({id:message.id,text:message.text}),snapshot,appearance});
 }
 async function preparePrivateMessage(context,message){const p=await prepare(context,message);if(!deduper.accept(JSON.stringify([p.scope.epoch,p.scope.profileVersion,p.scope.memberPolicyVersion,p.message.id,p.appearance.input]),p.scope))return Object.freeze({status:'duplicate',scope:p.scope});return p;}
 async function respondPrivateMessage(context,message){
  if(typeof readPublishedCharacter!=='function'||typeof callModel!=='function')throw failure('CHAT_UNAVAILABLE');
  const prepared=await prepare(context,message),{scope,snapshot,appearance}=prepared;
  async function revalidate(){
   const a=await resolveVerifiedScope(context);if(!a||a.accountStatus!=='active'||a.identityStatus!=='ready'||a.authOrigin!=='supabase_jwt'||!['accountId','characterId','epoch','configVersion'].every(k=>a[k]===scope[k]))throw failure('CHAT_SCOPE_STALE');
   const current=captureProfileContext(scope,await readProfileContext(scope));const currentAppearance=await readAppearanceContext(scope);if(JSON.stringify(currentAppearance.input)!==JSON.stringify(appearance.input)||JSON.stringify(currentAppearance.petReference??null)!==JSON.stringify(appearance.petReference??null))throw failure('APPEARANCE_CONTEXT_STALE');
   if(SCOPE_KEYS.some(k=>current.scope[k]!==scope[k]))throw failure('MEMBER_PROFILE_STALE');
   if(typeof assertTextLanguageCapability!=='function')throw failure('TEXT_LANGUAGE_UNAVAILABLE');
   await assertTextLanguageCapability(Object.freeze({choice:current.memberProfile.profile.languageChoice,mappingVersion:'member-language-map-v1',memberPolicyVersion:scope.memberPolicyVersion}));
  }
  const character=projectPublishedCharacter(scope,await readPublishedCharacter(scope)),history=typeof readRecentHistory==='function'?await readRecentHistory(scope):undefined;
  let payload=buildChatPayload({scope,character,history,memberProfile:snapshot.memberProfile,characterMemory:snapshot.characterMemory,appearance,currentText:prepared.message.text}),reply;
  for(let attempt=0;attempt<2;attempt++){
   await revalidate();let raw;
   try{raw=await callModel({scope,payload,appearanceInput:appearance.input});}catch(error){throw modelFailureFrom(error,attempt===0?'initial':'format_repair');}
   try{reply=parseChatReply(raw);break;}catch{if(attempt===1)throw modelFailure('MODEL_REPLY_INVALID',{phase:'content',requestStage:'format_repair'});payload=repairChatPayload(payload,raw);}
  }
  projectPublishedCharacter(scope,await readPublishedCharacter(scope));await revalidate();
  return Object.freeze({status:'generated',scope,messageId:message.id,...reply,sent:false});
 }
 return Object.freeze({preparePrivateMessage,respondPrivateMessage});
}
module.exports={createWebsiteRuntime};
