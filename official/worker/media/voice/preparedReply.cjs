'use strict';const {logCaught:__wLog}=require('../../errorTaxonomy.cjs');const TAX=require('../../errorTaxonomy.cjs');
const {canFallbackToText,claimTextFallback,receiptMessageId}=require('../../outboundSendSaga.cjs');
const {createHash}=require('node:crypto');
const {capturePrepareIdentity,confirmBeforeDispatchFailure}=require('../r3/humanReplyTerminalEvidence.cjs');
const records=new WeakMap(),sdkTails=new Map(),fail=code=>Object.assign(Error(code),{code});
function semanticEqual(a,b){
 if(a===b)return true;if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
 const ak=Object.keys(a).sort(),bk=Object.keys(b).sort();return ak.length===bk.length&&ak.every((k,i)=>k===bk[i]&&semanticEqual(a[k],b[k]));
}
function textChildOperationId(parent){
 const b=createHash('sha256').update(JSON.stringify(['website_wa_primary_text_v1',parent])).digest().subarray(0,16);b[6]=(b[6]&15)|128;b[8]=(b[8]&63)|128;const h=b.toString('hex');return[h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');
}
function createPreparedTranscript({operationId,scope,route,voiceInput,replyParts,verify}={}){
 if(typeof operationId!=='string'||!scope||!route||!voiceInput||typeof verify!=='function'||!Array.isArray(replyParts)||replyParts.length<1||replyParts.some(x=>typeof x!=='string'||!x.trim()||!x.isWellFormed()))throw fail('VOICE_PREPARED_REPLY_REQUIRED');
 const h=Object.freeze({});records.set(h,{operationId,scope:structuredClone(scope),route:structuredClone(route),voiceInput:structuredClone(voiceInput),text:replyParts.join('\n'),verify});return h;
}
function executionVoice(v,profiles){
 const p=profiles.find(p=>p.voiceProfileId===v.voiceProfileId&&p.sourceIdentity?.voiceProfileId===v.voiceProfileId&&p.sourceIdentity.profileVersion===v.definitionProfileVersion&&p.sourceIdentity.definitionHash===v.definitionHash);
 return p?{...v,definitionProfileVersion:p.profileVersion,definitionHash:p.definitionHash}:v;
}
async function readPreparedTranscript(h,{operationId,scope,route,voice,profiles=[]}={}){
 const r=records.get(h);if(!r)throw fail('VOICE_PREPARED_REPLY_REQUIRED');
 const routeIdentity=x=>Object.fromEntries(['serviceAccountRef','peerRef','bindingId','bindingVersion'].map(k=>[k,x?.[k]]));
 if(r.operationId!==operationId||!semanticEqual(r.scope,scope)||!semanticEqual(routeIdentity(r.route),routeIdentity(route))||!semanticEqual(executionVoice(r.voiceInput,profiles),voice))throw fail('VOICE_CONTEXT_STALE');
 await r.verify();return r.text;
}
function createMediaFence(){
 const controller=new AbortController();let expired=false;
 return Object.freeze({signal:controller.signal,assertCurrent(){if(expired)throw fail('MEDIA_TURN_EXPIRED');},expire(){if(!expired){expired=true;controller.abort();}}});
}
async function optionalMedia(item,timeoutMs){
 const fence=createMediaFence();let timer;
 const work=Promise.resolve().then(()=>{fence.assertCurrent();return item.run(fence);});
 // This is a delivery fence, not a claim that abort proves remote cancellation.
 // Real media runners must check the fence again at their native before-send boundary.
 try{return await Promise.race([work.then(value=>({kind:item.kind,status:typeof value?.status==='string'&&value.status!=='completed'?value.status:value?.sent===true?'sent':'unknown',sent:value?.sent===true,execution:value?.execution,messageId:receiptMessageId(value)||null,value}),e=>({kind:item.kind,status:e?.execution==='unknown'?'unknown':(e?.execution==='not_started'?'cancelled':'failed'),sent:false,code:typeof e?.code==='string'?e.code:'MEDIA_FAILED',execution:e?.execution,value:{execution:e?.execution,reviewWithheld:e?.reviewWithheld===true,photoNotSubmittedRecorded:e?.photoNotSubmittedRecorded===true}})),new Promise(resolve=>{timer=setTimeout(()=>{fence.expire();resolve({kind:item.kind,status:'unknown',sent:false,code:'MEDIA_TURN_TIMEOUT'});},timeoutMs);})]);}
 finally{clearTimeout(timer);fence.expire();work.catch(__wErr=>{__wLog('media/voice/preparedReply.cjs:35',__wErr);});}
}
async function deliverReply({sendText,media=[],mediaTimeoutMs=60000,scheduleMedia,onMediaState=()=>{}}={}){
 if(typeof sendText!=='function'||!Number.isSafeInteger(mediaTimeoutMs)||mediaTimeoutMs<1||mediaTimeoutMs>600000)throw fail('PRIMARY_TEXT_REQUIRED');
 const text=await sendText();if(text?.sent!==true||text.replayed===true)return text;
 const run=async()=>{const outcomes=[];for(const item of media)outcomes.push(await optionalMedia(item,mediaTimeoutMs));return outcomes;};
 const report=o=>{try{onMediaState({kind:o.kind,status:o.status,code:o.code,sent:o.sent===true});}catch(__wErr){__wLog('media/voice/preparedReply.cjs:41',__wErr);}};
 if(media.length&&typeof scheduleMedia==='function'){
  let admission;try{admission=scheduleMedia(run);if(admission?.admitted!==true||typeof admission.completion?.then!=='function')throw fail('MEDIA_QUEUE_ADMISSION_REQUIRED');}
  catch(e){const outcomes=media.map(x=>({kind:x.kind,status:'rejected',sent:false,code:e?.code||'MEDIA_QUEUE_REJECTED'}));outcomes.forEach(report);return Object.freeze({...text,media:outcomes});}
  admission.completion.then(outcomes=>outcomes.forEach(report),e=>media.forEach(x=>report({kind:x.kind,status:'failed',code:e?.code||'MEDIA_QUEUE_FAILED',sent:false})));
  return Object.freeze({...text,media:media.map(x=>({kind:x.kind,status:'queued',sent:false}))});
 }
 return Object.freeze({...text,media:await run()});
}
function createPeerTurnScheduler({maxQueued=100}={}){
 const tails=new Map();let pending=0,closed=false;
 function admit(peer,fn){if(closed||typeof peer!=='string'||typeof fn!=='function')throw fail('WA_SERVICE_UNAVAILABLE');if(pending>=maxQueued)throw fail('WA_SERVICE_BUSY');pending++;
  const prior=tails.get(peer)||Promise.resolve(),work=prior.catch(__wErr=>{__wLog('media/voice/preparedReply.cjs:53',__wErr);}).then(fn);let tail;tail=work.catch(__wErr=>{__wLog('media/voice/preparedReply.cjs:53',__wErr);}).finally(()=>{pending--;if(tails.get(peer)===tail)tails.delete(peer);});tails.set(peer,tail);return Object.freeze({admitted:true,completion:work});
 }
 function run(peer,fn){try{return admit(peer,fn).completion;}catch(e){return Promise.reject(e);}}
 return Object.freeze({run,admit,inspect:()=>({pending,peers:tails.size,closed}),async close(){closed=true;await Promise.allSettled([...tails.values()]);}});
}
function withSdkSendLock(service,work,{deadline}={}){
 let expired=false;const fence=Object.freeze({assertCurrent(){if(expired||deadline!==undefined&&Date.now()>=deadline)throw fail('WA_SEND_DEADLINE');}});
 const prior=sdkTails.get(service)||Promise.resolve(),result=prior.catch(__wErr=>{__wLog('media/voice/preparedReply.cjs:60',__wErr);}).then(()=>work(fence)),settled=result.then(()=>{},()=>{});
 // The shared lease is bounded; the operation's real guard/SDK result stays attached to that operation.
 // Expiry is not cancellation. The transport must recheck its deadline after every awaited guard.
 const lease=prior.catch(__wErr=>{__wLog('media/voice/preparedReply.cjs:63',__wErr);}).then(async()=>{if(deadline===undefined)return settled;if(!Number.isSafeInteger(deadline))throw fail('WA_SEND_DEADLINE_REQUIRED');let timer;try{await Promise.race([settled,new Promise(resolve=>{timer=setTimeout(()=>{expired=true;resolve();},Math.max(0,deadline-Date.now()));})]);}finally{clearTimeout(timer);}});
 let tail;tail=lease.catch(__wErr=>{__wLog('media/voice/preparedReply.cjs:64',__wErr);}).finally(()=>{if(sdkTails.get(service)===tail)sdkTails.delete(service);});sdkTails.set(service,tail);return result;
}
async function dispatchPreparedReply({event,initial,producer,sendText,mediaTimeoutMs=60000,scheduleMedia,onMediaState,photoTextFallback=true}){
 const prepareIdentity=capturePrepareIdentity(event,initial);
 let plan;
 try{plan=await producer.prepare(event,initial);}
 catch(error){confirmBeforeDispatchFailure(error,prepareIdentity);throw error;}
 // Legacy/unknown media is only projected. Never backfill a new text child for an old sent/held operation.
 if(plan.existingOperation){
  if(plan.kind==='human_audio_v1')return producer.readExistingAudio(event,initial);
  if(plan.kind==='human_photo_v1'||['generated_human_photo_v1','generated_object_photo_v1'].includes(plan.kind))return producer.readExistingPhoto(event,initial);
  return sendText(null,{legacy:true});
 }
 const kind=producer.kind(plan),media=[];
 if(producer.isSemanticPhoto?.(plan)===true){
  if(kind!=='generated_human_photo_v1'||typeof producer.respondSemanticPhoto!=='function')throw fail('HUMAN_REPLY_SEMANTIC_MODE_INVALID');
  // The immutable native plan already owns the caption and the single photo
  // reservation. A pre-send HOLD or uncertain SDK outcome cannot create a text
  // child, call the old producer, or start another photo on this event.
  const run=()=>optionalMedia({kind:'photo',run:f=>producer.respondSemanticPhoto(plan,f)},600000);
  let outcome;
  if(typeof scheduleMedia==='function'){
   let admission;try{admission=scheduleMedia(run);if(admission?.admitted!==true||typeof admission.completion?.then!=='function')throw fail('MEDIA_QUEUE_ADMISSION_REQUIRED');}
   catch(e){outcome={kind:'photo',status:'rejected',sent:false,code:e?.code||'MEDIA_QUEUE_REJECTED'};}
   if(!outcome)try{outcome=await admission.completion;}catch(e){outcome={kind:'photo',status:'unknown',sent:false,code:e?.code||'MEDIA_QUEUE_FAILED'};}
  }else outcome=await run();
  try{onMediaState?.({kind:outcome.kind,status:outcome.status,code:outcome.code,sent:outcome.sent===true});}catch(__wErr){__wLog('media/voice/preparedReply.cjs:semantic',__wErr);}
  return outcome.value||Object.freeze({status:outcome.status,sent:outcome.sent===true,...(outcome.code?{code:outcome.code}:{})});
 }
 if(kind==='human_audio_v1')media.push({kind:'audio',run:f=>producer.respondAudio(plan,f)});
 else if(kind==='human_photo_v1')media.push({kind:'photo',run:f=>producer.respondPhoto(plan,f)});
 else if(['generated_human_photo_v1','generated_object_photo_v1'].includes(kind))media.push({kind:'photo',run:f=>producer.respondGeneratedPhoto(plan,f)});
 else if(kind!=='text_v1')throw fail('HUMAN_REPLY_ORIGINAL_MODE_UNAVAILABLE');
 // A photo's native payload already owns its caption. Keep this peer's turn until
 // that exact image settles: a follow-up must not turn an in-flight new photo
 // into a separate reference-photo request while generated capacity is withheld.
 // Old photo receipts above are projection-only. No caption-only success, retry or substitute image.
 if(kind==='human_photo_v1'||['generated_human_photo_v1','generated_object_photo_v1'].includes(kind)){
  const run=async()=>optionalMedia(media[0],['generated_human_photo_v1','generated_object_photo_v1'].includes(kind)?600000:mediaTimeoutMs);
  let outcome;
  if(typeof scheduleMedia==='function'){
   let admission;try{admission=scheduleMedia(run);if(admission?.admitted!==true||typeof admission.completion?.then!=='function')throw fail('MEDIA_QUEUE_ADMISSION_REQUIRED');}
   catch(e){admission=null;outcome={kind:'photo',status:'rejected',sent:false,code:e?.code||'MEDIA_QUEUE_REJECTED'};}
   if(admission)try{outcome=await admission.completion;}catch(e){outcome={kind:'photo',status:'unknown',sent:false,code:e?.code||'MEDIA_QUEUE_FAILED'};}
  }else outcome=await run();
  try{onMediaState?.({kind:outcome.kind,status:outcome.status,code:outcome.code,sent:outcome.sent===true});}catch(__wErr){__wLog('media/voice/preparedReply.cjs:91',__wErr);}
  // F2 20261110: triggers when generated photo review allowed:false -> photo cancelled (generatedPhotoRuntime.cjs reviewWithheld:true);
  // sends text-only fallback via the existing sendText -> routing.consumePreparedText text_v1 child-operation path (websitePublicWaService.cjs).
  // Fixed short text, never the photo caption; no photo retry, no SQL/DB change. Only this one branch; other photo outcomes unchanged.
  // CHANGE-04 C 20261111: any requested photo that was withheld by review, rejected, cancelled or failed (never an unknown
  // send) gets one in-character text reply: one extra model call through the normal text child-operation path. No fixed text.
  // Step 4: same rule as proactive — original generated text once, only when the photo is PROVEN not sent.
  // unknown / MEDIA_TURN_TIMEOUT never fall back. Unique claim key fallback:v1:<op> prevents a second send.
  const generated=['generated_human_photo_v1','generated_object_photo_v1'].includes(kind);
  const knownGenerated=outcome.execution==='not_started'||outcome.value?.execution==='not_started'||outcome.value?.reviewWithheld===true||outcome.status==='rejected';
  if(photoTextFallback&&(!generated||knownGenerated)&&canFallbackToText(outcome)){ 
   const op=typeof producer.operationId==='function'?producer.operationId(plan):plan?.operationId||plan?.shareId||null;
   const claim=claimTextFallback(op||('event:'+String(event?.eventRef||'unknown')));
   let fb={status:'skipped',sent:false,code:claim.granted?null:'FALLBACK_ALREADY_CLAIMED'};
   if(claim.granted){
    try{const t=await sendText(plan,{photoWithheldFallback:true,preparedStatusAllowed:generated&&(outcome.value?.photoNotSubmittedRecorded===true||outcome.value?.reviewWithheld===true)});fb={status:typeof t?.status==='string'?t.status:'unknown',sent:t?.sent===true,messageId:receiptMessageId(t)||null,result:t};if(fb.messageId)claim.complete(fb.messageId);else claim.release();}
    catch(e){claim.release();fb={status:'failed',sent:false,code:typeof e?.code==='string'?e.code:'TEXT_FALLBACK_FAILED'};}
   }
   try{console.log(JSON.stringify({event:'PUBLIC_PHOTO_TEXT_FALLBACK',origin:'user_requested',photoStatus:outcome.status,reviewWithheld:outcome.value?.reviewWithheld===true,status:fb.status,sent:fb.sent===true,code:fb.code||null,photoCode:['GENERATED_LEASE_UNAVAILABLE','GENERATED_RESOURCE_BUSY','GENERATED_REVIEW_UNAVAILABLE','GENERATED_APPEARANCE_PROMPT_REQUIRED','MEDIA_QUEUE_ADMISSION_REQUIRED'].includes(outcome.code)?outcome.code:null,operationId:TAX.prefix8(op)}));}catch(__wErr){__wLog('media/voice/preparedReply.cjs:97',__wErr);}
   if(fb.result?.deliveryReceipt?.platformAccepted===true)return fb.result;
  }
  return outcome.value||Object.freeze({status:outcome.status,sent:outcome.sent===true,...(outcome.code?{code:outcome.code}:{})});
 }
 // VOICE-ONLY 20261112 (Wyman 17:58 HKT "改埋2先"): human_audio_v1 = voice only, like 私人NANA whatsapp-ai/index.js:1194-1213
 // (voice branch sends only the voice note; text bubbles only in the else branch :1234). No text child operation, so no
 // second text bubble and no text quota for this turn. The pre-generation check (voiceCanStart + DB claim) is unchanged:
 // if voice cannot start, the plan is already text_v1. Mid-way voice failure: log only, no text make-up, no retry
 // (Wyman t327u; existing 60s DB cooldown stays). Memory: the audio op's replyParts are recorded by its own operation.
 if(kind==='human_audio_v1'){
  const run=async()=>optionalMedia(media[0],mediaTimeoutMs);
  let outcome;
  if(typeof scheduleMedia==='function'){
   let admission;try{admission=scheduleMedia(run);if(admission?.admitted!==true||typeof admission.completion?.then!=='function')throw fail('MEDIA_QUEUE_ADMISSION_REQUIRED');}
   catch(e){admission=null;outcome={kind:'audio',status:'rejected',sent:false,code:e?.code||'MEDIA_QUEUE_REJECTED'};}
   if(admission)try{outcome=await admission.completion;}catch(e){outcome={kind:'audio',status:'unknown',sent:false,code:e?.code||'MEDIA_QUEUE_FAILED'};}
  }else outcome=await run();
  try{onMediaState?.({kind:outcome.kind,status:outcome.status,code:outcome.code,sent:outcome.sent===true});}catch(__wErr){__wLog('media/voice/preparedReply.cjs:113',__wErr);}
  if(outcome.sent!==true)try{console.log(JSON.stringify({event:'PUBLIC_HUMAN_AUDIO_VOICE_ONLY_NOT_SENT',status:outcome.status,code:outcome.code||null,textFallback:false}));}catch(__wErr){__wLog('media/voice/preparedReply.cjs:114',__wErr);}
  return outcome.value||Object.freeze({status:outcome.status,sent:outcome.sent===true,...(outcome.code?{code:outcome.code}:{})});
 }
 return deliverReply({sendText:()=>sendText(plan),media,mediaTimeoutMs:['generated_human_photo_v1','generated_object_photo_v1'].includes(kind)?600000:mediaTimeoutMs,scheduleMedia,onMediaState});
}
module.exports={semanticEqual,textChildOperationId,createPreparedTranscript,readPreparedTranscript,createMediaFence,deliverReply,createPeerTurnScheduler,withSdkSendLock,dispatchPreparedReply};
