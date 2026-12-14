'use strict';const {logCaught:__wLog}=require('../../../errorTaxonomy.cjs');
const {randomUUID,createHash}=require('node:crypto');
const adapterModes=new WeakMap();
const {isTtsPoolDispatchOwner}=require('../../../media/ttsPoolDispatch.cjs');
const {buildGeminiTtsRequest,MODEL}=require('../../gemini-tts-adapter-review/source/geminiTtsRequest'),{normalizeAudio,TTS_MAX_RESPONSE_BYTES,TTS_MAX_WIRE_BASE64_CHARS}=require('../../gemini-tts-adapter-review/source/audioArtifact')/*v7 nocap: provider 512 s bound*/,{isRealTtsTransport,isFixtureTtsTransport}=require('./geminiTtsTransport');
const {strictJson}=require('../../human-vision-caller-review/source/websiteQwenVisionAdapter');
const fail=(code,execution='not_started')=>Object.assign(Error(code),{code,execution,retryable:false}),hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x),uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x)&&x!=='00000000-0000-0000-0000-000000000000',exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const version=x=>typeof x==='string'&&/^[1-9][0-9]{0,18}$/.test(x)&&BigInt(x)<=9223372036854775807n;
const validScope=x=>exact(x,['accountId','characterId','epoch','configVersion','approvedMemoryVersion','profileVersion','memberPolicyVersion'])&&uuid(x.accountId)&&uuid(x.characterId)&&version(x.epoch)&&Number.isSafeInteger(x.configVersion)&&x.configVersion>=1&&x.configVersion<=2147483647&&(x.approvedMemoryVersion==='0'||version(x.approvedMemoryVersion))&&version(x.profileVersion)&&x.memberPolicyVersion==='explicit_member_profile_v1';
function syncTrue(value){if(value&&typeof value.then==='function'){Promise.resolve(value).catch(__wErr=>{__wLog('vendor/voice-current28-review/source/geminiTtsAdapter.js:10',__wErr);});return false;}return value===true;}
function decodeAudio(body){
 let v;try{v=strictJson(new TextDecoder('utf-8',{fatal:true}).decode(body),TTS_MAX_RESPONSE_BYTES);}catch{throw fail('TTS_RESPONSE_INVALID','unknown');}
 if(v.status!=='completed'||v.model!==undefined&&v.model!==MODEL||!Array.isArray(v.steps)||v.steps.length<1||v.steps.length>32)throw fail('TTS_RESPONSE_INVALID','unknown');
 const audio=[];for(let i=0;i<v.steps.length;i++){const step=v.steps[i];if(step.type!=='model_output')continue;if(!Array.isArray(step.content)||step.content.length>16)throw fail('TTS_RESPONSE_INVALID','unknown');for(let j=0;j<step.content.length;j++){const a=step.content[j];if(a.type==='audio')audio.push({a,path:`steps[${i}].content[${j}].data`});}}
 if(audio.length!==1)throw fail('TTS_RESPONSE_INVALID','unknown');const {a,path}=audio[0];
 if(a.uri!==undefined||typeof a.mime_type!=='string'||typeof a.data!=='string'||!a.data||a.data.length>TTS_MAX_WIRE_BASE64_CHARS||a.channels!==undefined&&a.channels!==1||a.sample_rate!==undefined&&a.sample_rate!==24000||a.data.length%4!==0||! /^[A-Za-z0-9+/]*={0,2}$/.test(a.data)/*v7: linear, no V8 regex stack overflow on 512 s audio*/)throw fail('TTS_RESPONSE_INVALID','unknown');
 const bytes=Buffer.from(a.data,'base64');if(bytes.toString('base64')!==a.data)throw fail('TTS_RESPONSE_INVALID','unknown');return{...normalizeAudio({bytes,mimeType:a.mime_type}),path};
}
function createGeminiTtsAdapter({mode='sealed',authorize,resolveCredential,transport,artifactStore,dispatchOwner,timeoutMs=600000}={}){ // v6 nocap: Gemini non-streaming server limit 10 min
 if(dispatchOwner!==undefined&&(mode!=='production'||!isTtsPoolDispatchOwner(dispatchOwner)))throw fail('TTS_POOL_CONFIG_REQUIRED');
 if(!['sealed','production','isolated_test','parity_acceptance'].includes(mode)||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>600000)throw fail('TTS_CONFIG_INVALID');
 let closed=false,active=null,quarantined=false,calls=0;const owned=new Map();
 function preflight(profile){
  if(mode==='parity_acceptance'&&calls>=1)throw fail('TTS_ACCEPTANCE_BUDGET_EXHAUSTED');
  if(closed||active||quarantined)throw fail(closed?'TTS_CLOSED':quarantined?'TTS_UNKNOWN_HELD':'TTS_BUSY');
  buildGeminiTtsRequest(profile,'ELIGIBILITY CHECK ONLY');
  if(mode==='sealed'||typeof authorize!=='function'||typeof resolveCredential!=='function'||!artifactStore||artifactStore.kind!=='private_atomic_voice_artifacts_v1'||typeof artifactStore.put!=='function'||typeof artifactStore.read!=='function'||(['production','parity_acceptance'].includes(mode)?!isRealTtsTransport(transport):!isFixtureTtsTransport(transport)))throw fail('TTS_PROVIDER_UNAVAILABLE');
  if(mode==='production'&&(profile.enabled!==true||profile.synthetic!==false))throw fail('TTS_PROVIDER_UNAVAILABLE');
  let authority;try{authority=authorize({purpose:'selected_human_tts_v1',model:MODEL,profileIdentity:{voiceProfileId:profile.voiceProfileId,profileVersion:profile.profileVersion,definitionHash:profile.definitionHash}});}catch{throw fail('TTS_PROVIDER_UNAVAILABLE');}
  if(authority&&typeof authority.then==='function'){Promise.resolve(authority).catch(__wErr=>{__wLog('vendor/voice-current28-review/source/geminiTtsAdapter.js:30',__wErr);});throw fail('TTS_PROVIDER_UNAVAILABLE');}
  if(!authority||!(mode==='production'?['server_verified_free_tts_project_v1','server_verified_paid_tts_project_v1'].includes(authority.kind):authority.kind===(mode==='parity_acceptance'?'server_one_call_parity_acceptance_v1':'isolated_test_only'))||authority.definitionHash!==profile.definitionHash||!Number.isSafeInteger(authority.expiresAt)||authority.expiresAt<=Date.now()||authority.expiresAt>Date.now()+3600000||typeof authority.assertCurrent!=='function')throw fail('TTS_PROVIDER_UNAVAILABLE');
  try{const current=authority.assertCurrent();if(!syncTrue(current))throw Error();}catch{throw fail('TTS_PROVIDER_UNAVAILABLE');}return authority;
 }
 async function synthesize(input,{signal}={}){
  if(signal?.aborted)throw fail('TTS_CLOSED');
  if(!exact(input,['operationId','voiceInputDigest','text','profile','scope'])||!uuid(input.operationId)||!hex(input.voiceInputDigest)||!validScope(input.scope))throw fail('TTS_INPUT_INVALID');
  input=structuredClone(input);
  const authority=preflight(input.profile);if(mode==='parity_acceptance'&&(authority.acceptanceText!==input.text||typeof authority.reserveDispatch!=='function'))throw fail('TTS_ACCEPTANCE_INPUT_REQUIRED');const request=buildGeminiTtsRequest(input.profile,input.text),controller=new AbortController(),op={cancelled:false,dispatched:false,work:null,abort:()=>controller.abort()};active=op;let timer,rejectExternal;const cancel=()=>{op.cancelled=true;controller.abort();rejectExternal?.(fail('TTS_CANCELLED',op.dispatched||op.poolBegun?'unknown':'not_started'));};const externalAbort=new Promise((_,reject)=>{rejectExternal=reject;});signal?.addEventListener('abort',cancel,{once:true});
  const work=(async()=>{
   try{
   if(dispatchOwner)op.poolClaim=await dispatchOwner.prepare(input,()=>op.cancelled||closed);
   let credential;try{credential=dispatchOwner?await dispatchOwner.resolveCredential(op.poolClaim):await resolveCredential();}catch{throw fail('TTS_CREDENTIAL_UNAVAILABLE');}
   if(op.cancelled||closed)throw fail('TTS_CLOSED');
   if(!exact(credential,['kind','value'])||credential.kind!=='api_key'||!require('./keyFormat').isCredentialText(credential.value))throw fail('TTS_CREDENTIAL_UNAVAILABLE');
   const currentAuthority=authority.assertCurrent();if(authority.expiresAt<=Date.now()||!syncTrue(currentAuthority))throw fail('TTS_PROVIDER_UNAVAILABLE');
   if(mode==='parity_acceptance'){await authority.reserveDispatch();if(op.cancelled||closed||authority.expiresAt<=Date.now()||!syncTrue(authority.assertCurrent()))throw fail('TTS_PROVIDER_UNAVAILABLE');}
   if(dispatchOwner){await dispatchOwner.begin(op.poolClaim);op.poolBegun=true;if(op.cancelled||closed)throw fail('TTS_CLOSED');}
   op.dispatched=true;calls++;const response=await transport.request({url:request.url,body:request.body,apiKey:credential.value,signal:controller.signal});credential=null;op.responseStatus=Number.isInteger(response?.status)?response.status:null;
   if(op.cancelled||closed)throw fail('TTS_EXECUTION_UNKNOWN','unknown');
   if(!response||!Number.isInteger(response.status)||!Buffer.isBuffer(response.body)||response.body.length>TTS_MAX_RESPONSE_BYTES)throw fail('TTS_RESPONSE_INVALID','unknown');
   if(response.status!==200)throw fail(response.status===401||response.status===403?'TTS_AUTH_FAILED':response.status===429?'TTS_RATE_LIMITED':'TTS_HTTP_FAILED','unknown');
   const audio=decodeAudio(response.body);if(op.cancelled||closed)throw fail('TTS_EXECUTION_UNKNOWN','unknown');
   const receipt=Object.freeze({...audio.receipt,extractedJsonPath:audio.path,profileIdentity:request.profileIdentity,providerResponseCompleted:true,remoteQuiescenceVerified:false});
   let stored;try{stored=await artifactStore.put({operationId:input.operationId,voiceInputDigest:input.voiceInputDigest,scope:structuredClone(input.scope),bytes:Buffer.from(audio.wav),receipt});}catch{throw fail('TTS_ARTIFACT_UNCONFIRMED','unknown');}
   if(op.cancelled||closed)throw fail('TTS_EXECUTION_UNKNOWN','unknown');
   if(!stored||!uuid(stored.artifactRef))throw fail('TTS_ARTIFACT_UNCONFIRMED','unknown');
   let bytes;try{bytes=await artifactStore.read(stored.artifactRef,input.scope);}catch{throw fail('TTS_ARTIFACT_UNCONFIRMED','unknown');}if(!Buffer.isBuffer(bytes)||!bytes.equals(audio.wav))throw fail('TTS_ARTIFACT_UNCONFIRMED','unknown');
   if(op.cancelled||closed)throw fail('TTS_EXECUTION_UNKNOWN','unknown');
   const artifact=Object.freeze({artifactRef:stored.artifactRef,contentHash:audio.receipt.canonicalWavSha256,byteLength:audio.wav.length,mime:'audio/wav',encoding:'pcm_s16le',sampleRate:24000,channels:1,durationMs:audio.receipt.durationMs,voiceInputDigest:input.voiceInputDigest});owned.set(stored.artifactRef,{scope:structuredClone(input.scope),hash:artifact.contentHash});op.completed=true;return Object.freeze({outcome:'completed',artifact,wireReceipt:receipt,retryable:false,realTransport:['production','parity_acceptance'].includes(mode)});
   }finally{if(dispatchOwner&&op.poolClaim)try{await dispatchOwner.finish(op.poolClaim,{outcome:op.completed?'completed':op.dispatched||op.poolBegun?'unknown':'not_started',httpStatus:op.responseStatus});}catch{op.poolUnknown=true;throw fail('TTS_POOL_BOOKKEEPING_UNKNOWN',op.dispatched?'unknown':'not_started');}}
  })();op.work=work;
  work.then(()=>{if(active===op)active=null;},()=>{if(op.dispatched||op.poolUnknown||op.poolBegun)quarantined=true;if(active===op)active=null;});
  try{return await Promise.race([work,externalAbort,new Promise((_,reject)=>{timer=setTimeout(()=>{op.cancelled=true;controller.abort();reject(fail('TTS_TIMEOUT',op.dispatched?'unknown':'not_started'));},timeoutMs);})]);}
  catch(e){op.cancelled=true;controller.abort();if(op.dispatched||op.poolUnknown||op.poolBegun)quarantined=true;const allowed=new Set(['TTS_CANCELLED','TTS_POOL_BOOKKEEPING_UNKNOWN','TTS_POOL_CAPACITY_UNAVAILABLE','TTS_POOL_OPERATION_ALREADY_CLAIMED','TTS_UNKNOWN_HELD','TTS_POOL_CLOSED','TTS_CREDENTIAL_UNAVAILABLE','TTS_CLOSED','TTS_PROVIDER_UNAVAILABLE','TTS_TIMEOUT','TTS_RESPONSE_INVALID','TTS_AUTH_FAILED','TTS_RATE_LIMITED','TTS_HTTP_FAILED','TTS_ARTIFACT_UNCONFIRMED','TTS_EXECUTION_UNKNOWN','TTS_WAV_CONTAINER_INVALID','TTS_WAV_FORMAT_INVALID','TTS_PCM_BOUND','TTS_AUDIO_INVALID','TTS_RAW_FORMAT_UNPROVEN','TTS_ACCEPTANCE_BUDGET_EXHAUSTED','TTS_ACCEPTANCE_RESERVATION_UNCONFIRMED']);throw fail(allowed.has(e?.code)?e.code:'TTS_REQUEST_FAILED',op.dispatched?'unknown':'not_started');}
  finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
 }
 const adapter=Object.freeze({preflight,synthesize,async readArtifact(ref){if(closed)throw fail('TTS_CLOSED');const x=owned.get(ref);if(!x)throw fail('TTS_ARTIFACT_UNAVAILABLE');let b;try{b=await artifactStore.read(ref,x.scope);}catch{throw fail('TTS_ARTIFACT_UNAVAILABLE');}if(closed)throw fail('TTS_CLOSED');if(!Buffer.isBuffer(b)||createHash('sha256').update(b).digest('hex')!==x.hash)throw fail('TTS_ARTIFACT_UNAVAILABLE');return Buffer.from(b);},inspect:()=>({active:active!==null,quarantined,closed,calls,realEligibilityVerified:false,real16ParityVerified:false,remoteQuiescenceVerified:false}),async close(){closed=true;if(active){active.cancelled=true;active.abort();await Promise.allSettled([active.work]);}await transport?.close?.();}});adapterModes.set(adapter,mode);return adapter;
}
module.exports={createGeminiTtsAdapter,decodeAudio,isProductionTtsAdapter:x=>adapterModes.get(x)==='production',isIsolatedTtsAdapter:x=>adapterModes.get(x)==='isolated_test'};
