'use strict';
const {createPetAudioTools}=require('../../member-profile-runtime-review/source/websitePetAudioTools');const fail=code=>Object.assign(Error(code),{code});
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
function createPetSemanticTools({mode,resolveSemanticIntent,verifySemanticIntent,...catalog}={}){
 if(!['isolated_test','production'].includes(mode))throw fail('PET_AUDIO_MODE_REQUIRED');
 // No production semantic authority/rights/listening/activation receipt has been accepted. A caller cannot enable this by editing catalog flags.
 if(mode==='production')return Object.freeze({available:false,assertAdmission(){throw fail('PET_AUDIO_PRODUCTION_SEALED');},async generate(){throw fail('PET_AUDIO_PRODUCTION_SEALED');},async makeSendRequest(){throw fail('PET_AUDIO_PRODUCTION_SEALED');}});
 if(typeof resolveSemanticIntent!=='function'||typeof verifySemanticIntent!=='function')throw fail('PET_AUDIO_SEMANTIC_AUTHORITY_REQUIRED');
 const tools=createPetAudioTools({...catalog,resolveSemanticIntent:async input=>{
  if(input.purpose!=='predefined_pet_audio_intent_v1'||!['cat','dog'].includes(input.character?.roleType)||!input.scope||!input.memberProfile?.profile||!Array.isArray(input.characterMemory?.entries)||!Array.isArray(input.history?.turns)||input.history.turns.length>30||input.currentMessage?.conversationType!=='private'||input.currentMessage?.kind!=='text'||typeof input.currentMessage?.text!=='string'||!Array.isArray(input.availableContexts)||!Array.isArray(input.previousMedia))throw fail('PET_AUDIO_FULL_CONTEXT_REQUIRED');
  // The complete published/member/memory/recent/current/available/previous context is supplied to the independent server-private verifier, not a model kind tag.
  const resolved=await resolveSemanticIntent(input);
  if(!exact(resolved,['kind','species','context']))throw fail('PET_AUDIO_INTENT_INVALID');
  const rawContext=resolved.context;
  const candidate=Object.freeze({kind:resolved.kind,species:resolved.species,context:Array.isArray(rawContext)?Object.freeze([...rawContext]):null});
  if(!exact(candidate,['kind','species','context'])||candidate.kind!=='predefined_pet_audio'||candidate.species!==input.character.roleType||!Array.isArray(candidate.context)||!input.availableContexts.some(x=>JSON.stringify([...x].sort())===JSON.stringify([...candidate.context].sort())))throw fail('PET_AUDIO_INTENT_INVALID');
  const verdict=await verifySemanticIntent(input,candidate);
  if(!exact(verdict,['decision','reason'])||verdict.decision!=='allow'||verdict.reason!=='full_context_confirmed')throw fail('PET_AUDIO_SEMANTIC_REJECTED');
  return candidate;
 }});
 return Object.freeze({available:true,authorityScope:'isolated_test_only',assertAdmission(){return Object.freeze({production:false});},generate:tools.generate,makeSendRequest:tools.makeSendRequest});
}
module.exports={createPetSemanticTools};
