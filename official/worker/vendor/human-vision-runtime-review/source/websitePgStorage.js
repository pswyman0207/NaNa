'use strict';
const {createWebsiteRuntime}=require('./websiteEntry');
const failure=code=>Object.assign(new Error(code),{code});
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
function bindActor(actor){
 if(!actor||!uuid(actor.accountId)||!['local_synthetic','supabase_jwt'].includes(actor.authOrigin))throw failure('PG_ACTOR_REQUIRED');
 return Object.freeze({accountId:actor.accountId,authOrigin:actor.authOrigin});
}
function sameScope(expected,actual){return expected&&actual&&['accountId','characterId','epoch','configVersion'].every(key=>expected[key]===actual[key])&&actual.accountStatus==='active'&&actual.identityStatus==='ready';}
function scopeParams(scope,actor){
 if(scope?.accountId!==actor.accountId||!uuid(scope.characterId)||typeof scope.epoch!=='string'||!/^[1-9][0-9]*$/.test(scope.epoch)||!Number.isInteger(scope.configVersion)||scope.configVersion<1||scope.configVersion>2147483647)throw failure('PG_SCOPE_STALE');
 return [scope.characterId,scope.epoch,scope.configVersion];
}
function exact(value,keys){if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==keys.length||keys.some(key=>!Object.hasOwn(value,key)))throw failure('MEMORY_INPUT_INVALID');}
function text(value,max){if(typeof value!=='string'||!value.trim()||!value.isWellFormed()||value.length>max)throw failure('MEMORY_INPUT_INVALID');}

// Instantiate only with a server-verified actor, never request.body or model output.
function createWebsitePgAdapters({actorQuery,actor,appearanceRuntime,operationId,operationKind}={}){
 if(typeof actorQuery!=='function')throw failure('PG_QUERY_REQUIRED');
 const bound=bindActor(actor);
 async function resolveVerifiedScope(){
  const scope=await actorQuery(bound,'select local_sandbox.whoami_v6($1::text) as state',[bound.authOrigin],true);
  if(scope?.accountId!==bound.accountId||scope.authOrigin!==bound.authOrigin||scope.accountStatus!=='active'||scope.identityStatus!=='ready')throw failure('PG_SCOPE_STALE');
  return Object.freeze(scope);
 }
 async function readPublishedCharacter(scope){
  if(scope?.accountId!==bound.accountId)throw failure('PG_SCOPE_STALE');
  const result=await actorQuery(bound,"select jsonb_build_object('actor',local_sandbox.whoami_v6($1::text),'published',local_sandbox.read_state_v2()) as state",[bound.authOrigin],true);
  if(!sameScope(scope,result?.actor))throw failure('PG_SCOPE_STALE');
  return result.published;
 }
 async function readProfileContext(scope){return actorQuery(bound,'select local_sandbox.website_read_profile_context($1,$2,$3) as state',scopeParams(scope,bound),true);}
 async function readRuntimeAppearance(scope,expected){if(!appearanceRuntime||!operationId||!operationKind)throw failure('APPEARANCE_RUNTIME_UNAVAILABLE');return appearanceRuntime.readContext(bound,scope,operationId,operationKind,expected);}
 return Object.freeze({resolveVerifiedScope,readPublishedCharacter,readProfileContext,readRuntimeAppearance});
}
// The verified request resolver and actorQuery are supplied by the existing server.
// Approval capability is deliberately absent from this model-facing composition.
function createWebsitePgRuntime({actorQuery,verifyRequestContext,callModel,readRecentHistory}={}){
 if(typeof verifyRequestContext!=='function'||typeof actorQuery!=='function')throw failure('PG_ACTOR_REQUIRED');
 async function boundAdapters(context){
  let actor;try{actor=await verifyRequestContext(context);}catch{throw failure('PG_ACTOR_REQUIRED');}
  return createWebsitePgAdapters({actorQuery,actor});
 }
 async function respondPrivateMessage(context,message){
  const captured=message&&typeof message==='object'&&!Array.isArray(message)?Object.freeze({...message}):message;
  const adapters=await boundAdapters(context);
  return createWebsiteRuntime({...adapters,callModel,readRecentHistory}).respondPrivateMessage(context,captured);
 }
 return Object.freeze({respondPrivateMessage});
}
function createWebsiteCharacterMemoryHandlers({actorQuery,decisionQuery,verifyRequestContext,verifyExplicitCharacterMemoryProposal,verifyExplicitDecision}={}){
 const {captureProfileContext,projectMemberProfile}=require('../../quota-runtime-review/source/websiteMemberProfile'),{projectPublishedCharacter}=require('./websiteChat'),{projectTextHistory}=require('../../member-profile-runtime-review/source/websiteOperationTypes');
 const unavailable=()=>{throw failure('CHARACTER_MEMORY_ADMISSION_UNAVAILABLE');};
 function requireCapabilities(approval){if([actorQuery,decisionQuery,verifyRequestContext,verifyExplicitCharacterMemoryProposal,...(approval?[verifyExplicitDecision]:[])].some(f=>typeof f!=='function'))unavailable();}
 async function bind(context){return bindActor(await verifyRequestContext(context));}
 async function full(actor){
  const ad=createWebsitePgAdapters({actorQuery,actor}),s=await ad.resolveVerifiedScope(),c=captureProfileContext(s,await ad.readProfileContext(s));
  const history=projectTextHistory(await actorQuery(actor,'select local_sandbox.website_recent_profile_text_history($1,$2,$3,$4,$5,null) as state',[s.characterId,s.epoch,s.configVersion,c.scope.approvedMemoryVersion,c.scope.profileVersion],true));
  return{scope:c.scope,character:projectPublishedCharacter(c.scope,await ad.readPublishedCharacter(c.scope)),memberProfile:c.memberProfile,history};
 }
 function candidate(scope,input){exact(input,['sourceId','proposalKey','kind','text']);text(input.sourceId,200);text(input.proposalKey,200);text(input.text,1000);if(!['preference','habit','self_fact'].includes(input.kind)||/[\u0000-\u0009\u000b-\u001f\u007f]/u.test(input.text))throw failure('MEMORY_INPUT_INVALID');return Object.freeze({...input,purpose:'character_self_v1',subjectCharacterId:scope.characterId});}
 async function admit(context,packet){let d;try{d=await verifyExplicitCharacterMemoryProposal(context,Object.freeze(packet));}catch{unavailable();}if(!d||Object.keys(d).length!==1||d.decision!=='allow_character_self')throw failure('CHARACTER_MEMORY_REJECTED');}
 async function proposal(context,input){
  requireCapabilities(false);exact(input,['sourceId','proposalKey','kind','text']);input=Object.freeze({...input});const actor=await bind(context),c=await full(actor),captured=candidate(c.scope,input);
  await admit(context,{purpose:'character_self_memory_v1',...c,candidate:captured,request:Object.freeze({kind:'proposal',expectedProfileVersion:c.scope.profileVersion})});
  return decisionQuery(actor,'select local_sandbox.website_propose_character_memory($1,$2,$3,$4,$5,$6,$7,$8) as state',[c.scope.characterId,c.scope.epoch,c.scope.configVersion,c.scope.profileVersion,captured.sourceId,captured.proposalKey,captured.kind,captured.text]);
 }
 async function approval(context,input){
  requireCapabilities(true);exact(input,['proposalId','expectedRowVersion','requestId','confirmedText','proposedProfileVersion']);
  if(!uuid(input.proposalId)||!uuid(input.requestId)||input.expectedRowVersion!==1||typeof input.proposedProfileVersion!=='string'||!/^[1-9][0-9]{0,18}$/.test(input.proposedProfileVersion)||BigInt(input.proposedProfileVersion)>9223372036854775807n)throw failure('MEMORY_INPUT_INVALID');text(input.confirmedText,1000);input=Object.freeze({...input});
  const actor=await bind(context),row=await actorQuery(actor,"select jsonb_build_object('sourceId',source_message_id,'proposalKey',proposal_key,'kind',kind,'purpose',memory_purpose,'subjectCharacterId',subject_character_id,'status',status,'approvalRequestId',approval_request_id,'text',proposed_text,'confirmedText',confirmed_text,'proposedProfileVersion',proposed_profile_version::text,'characterId',character_id,'epoch',epoch::text,'configVersion',proposed_config_version) as state from local_sandbox.website_memory_entries where account_id=auth.uid() and id=$1",[input.proposalId],true);
  if(!row||row.purpose!=='character_self_v1')throw failure('CHARACTER_MEMORY_REJECTED');
  let c;
  if(row.status==='approved'&&row.approvalRequestId===input.requestId){
   // Historical metadata replay does not reclassify/reapply a previously approved observation.
   const ad=createWebsitePgAdapters({actorQuery,actor}),s=await ad.resolveVerifiedScope(),profile=projectMemberProfile(actor,await actorQuery(actor,'select local_sandbox.website_read_my_member_profile() as state',[],true));
   if(s.characterId!==row.characterId||s.epoch!==row.epoch||s.configVersion!==row.configVersion)throw failure('CHAT_SCOPE_STALE');
   c={scope:{accountId:actor.accountId,characterId:s.characterId,epoch:s.epoch,configVersion:s.configVersion,profileVersion:profile.profileVersion,memberPolicyVersion:profile.memberPolicyVersion},character:projectPublishedCharacter(s,await ad.readPublishedCharacter(s)),memberProfile:profile,history:null};
  }else c=await full(actor);
  const captured=candidate(c.scope,{sourceId:row.sourceId,proposalKey:row.proposalKey,kind:row.kind,text:input.confirmedText}),packet={purpose:'character_self_memory_v1',...c,candidate:captured,request:Object.freeze({kind:'approval',...input})};
  if(row.status!=='approved'||row.approvalRequestId!==input.requestId)await admit(context,packet);
  let d;try{d=await verifyExplicitDecision(context,Object.freeze(packet));}catch{unavailable();}if(!d||Object.keys(d).length!==1||d.decision!=='approve')throw failure('CHARACTER_MEMORY_REJECTED');
  return decisionQuery(actor,'select local_sandbox.website_approve_character_memory_with_quota_fence($1,$2,$3,$4,$5,$6,$7,$8) as state',[row.characterId,row.epoch,row.configVersion,input.proposedProfileVersion,input.proposalId,input.expectedRowVersion,input.requestId,input.confirmedText]);
 }
 return Object.freeze({proposeCharacterMemory:proposal,approveCharacterMemory:approval});
}
module.exports={createWebsitePgAdapters,createWebsitePgRuntime,createWebsiteCharacterMemoryHandlers};
