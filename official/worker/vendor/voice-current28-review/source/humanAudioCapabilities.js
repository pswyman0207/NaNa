'use strict';
const {isProductionTtsAdapter,isIsolatedTtsAdapter}=require('./geminiTtsAdapter');
const {isTtsAdmission}=require('./ttsAdmission'),{buildGeminiTtsRequest}=require('../../gemini-tts-adapter-review/source/geminiTtsRequest'),{isRealHumanAudioSender}=require('./realHumanAudioSender');
const caps=new WeakMap(),fail=code=>Object.assign(Error(code),{code}),FLAGS=['transportParityVerified','stylePayloadVerified','runtimeDefinitionVerified'];
function createProductionHumanAudioCapabilities({profiles,admission,adapter,store,transport,installNativeGuard}={}){
 if(!isTtsAdmission(admission)||admission.inspect().mode!=='production'||!isProductionTtsAdapter(adapter)||typeof store?.readRecord!=='function'||!isRealHumanAudioSender(transport)||!Array.isArray(profiles)||!profiles.length||profiles.length>16)throw fail('VOICE_PRODUCTION_CAPABILITY_REQUIRED');
 const snapshot=structuredClone(profiles);for(const p of snapshot){buildGeminiTtsRequest(p,'ELIGIBILITY CHECK ONLY');if(p.synthetic!==false||!p.enabled||!p.supportedRoleTypes?.length||p.supportedRoleTypes.some(r=>!['male','female'].includes(r)))throw fail('VOICE_PARITY_UNVERIFIED');admission.authorize({purpose:'selected_human_tts_v1',model:p.definition.model,profileIdentity:{voiceProfileId:p.voiceProfileId,profileVersion:p.profileVersion,definitionHash:p.definitionHash}});}
 const cap=Object.freeze({});caps.set(cap,{mode:'production',profiles:snapshot,adapter,store,transport,installNativeGuard,pairings:new Map(snapshot.map(p=>[p.voiceProfileId+':'+p.profileVersion+':'+p.definitionHash,p]))});return cap;
}
function createIsolatedProductionVoiceFixture({mode,profiles,pairings,adapter,store,transport,installNativeGuard}={}){
 if(mode!=='isolated_test'||!Array.isArray(profiles)||profiles.length<1||profiles.length>2||profiles.some(p=>p.synthetic!==true||!p.voiceProfileId?.startsWith('local-test-voice-')||p.definition?.provider!=='LOCAL_SYNTHETIC_FAKE_TRANSPORT')||!Array.isArray(pairings)||pairings.length!==profiles.length||!isIsolatedTtsAdapter(adapter)||typeof store?.readRecord!=='function'||!isRealHumanAudioSender(transport))throw fail('VOICE_FIXTURE_DISABLED');
 const mapped=new Map();for(let i=0;i<profiles.length;i++){const p=profiles[i],q=pairings[i];if(q.selectedProfileId!==p.voiceProfileId||q.selectedDefinitionHash!==p.definitionHash)throw fail('VOICE_FIXTURE_DISABLED');buildGeminiTtsRequest(q.candidate,'FIXTURE ELIGIBILITY ONLY');mapped.set(p.voiceProfileId+':'+p.profileVersion+':'+p.definitionHash,structuredClone(q.candidate));}
 const cap=Object.freeze({});caps.set(cap,{mode:'isolated_test',profiles:structuredClone(profiles),pairings:mapped,adapter,store,transport,installNativeGuard});return cap;
}
function getHumanAudioCapability(cap,mode){const c=caps.get(cap);if(!c||c.mode==='isolated_test'&&mode!=='isolated_test')throw fail('VOICE_PRODUCTION_CAPABILITY_REQUIRED');return c;}
module.exports={isRegisteredHumanAudioCapability:x=>caps.has(x),isProductionHumanAudioCapability:x=>caps.get(x)?.mode==='production',createProductionHumanAudioCapabilities,createIsolatedProductionVoiceFixture,getHumanAudioCapability};
