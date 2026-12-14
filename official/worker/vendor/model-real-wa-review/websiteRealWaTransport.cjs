'use strict';
const {logCaught:__wLog}=require('../../errorTaxonomy.cjs');
const {randomUUID,createHash}=require('node:crypto');
const {withSdkSendLock}=require('../../media/voice/preparedReply.cjs');
const transports=new WeakSet(),receipts=new WeakMap();
const fail=code=>Object.assign(Error(code),{code}),uuid=x=>typeof x==='string'&&/^[a-f0-9-]{36}$/.test(x),id=x=>typeof x==='string'&&/^[A-Za-z0-9_@.:-]{1,255}$/.test(x);
function createRealWaTransport({client,serviceAccountRef,approvedPeer,beforePart,assertServiceCurrent,onSdkSubmit=null,receiptObserver=null,onSafeDecision=()=>{},ackWaitMs=30000,minimumAck=1}={}){
 if(!client||typeof client.sendMessage!=='function'||typeof client.on!=='function'||typeof beforePart!=='function'||typeof serviceAccountRef!=='string'||typeof approvedPeer!=='string'||!approvedPeer.endsWith('@c.us')||!Number.isInteger(ackWaitMs)||ackWaitMs<1||ackWaitMs>60000)throw fail('WA_REAL_TRANSPORT_REQUIRED');
 const partKeys=new WeakMap(),pending=new Map(),earlyAcks=new Map(),ackWork=new Set(),sdkWork=new Set(),listenerWork=new Set(),records=new Set();let sending=false,closed=false,closePromise,receiptDrainPromise,receiptObservationSealed=false;
 function makeProof(record,parts){const proof=Object.freeze({kind:'whatsapp_native_receipt'});receipts.set(proof,{transport,record,outcome:{schemaVersion:1,purpose:'whatsapp_linked_device_outcome_v1',eventId:randomUUID(),parts:structuredClone(parts)}});return proof;}
 function notify(record,part){if(!record.initialProof||!record.listeners.size||part.disposition!=='accepted'||record.reported.has(part.ordinal))return;record.reported.add(part.ordinal);const proof=makeProof(record,[part]);for(const fn of record.listeners){const work=Promise.resolve().then(()=>fn(proof)).catch(()=>{record.bookkeepingUnknown=true;});listenerWork.add(work);work.then(()=>listenerWork.delete(work),()=>listenerWork.delete(work));}}
 let observed=0;const counters={sdkReturns:0,sdkAcks:0,matched:0};
 function observe(stage,message,matched=false){if(stage==='sdk_return')counters.sdkReturns=Math.min(2147483647,counters.sdkReturns+1);else counters.sdkAcks=Math.min(2147483647,counters.sdkAcks+1);if(matched)counters.matched=Math.min(2147483647,counters.matched+1);if(observed>=64){try{onSafeDecision({stage:'aggregate',capReached:true,counters:{...counters}});}catch(__wErr){__wLog('vendor/model-real-wa-review/websiteRealWaTransport.cjs:12',__wErr);}return;}observed++;const x=message?.id,v=x?._serialized,r=typeof x?.remote==='string'?x.remote:x?.remote?._serialized;try{onSafeDecision({stage,idKind:x==null?'null':typeof x==='object'&&!Array.isArray(x)?'object':typeof x==='string'?'string':'other',serializedKind:typeof v==='string'?'string':v===undefined?'missing':'other',serializedLengthBand:typeof v!=='string'?'not_string':v.length===0?'empty':v.length<=200?'1_200':v.length<=255?'201_255':'over_255',nativeIdTokenValid:typeof x?.id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x.id),remoteKind:typeof r!=='string'?'other':r.endsWith('@c.us')?'c_us':r.endsWith('@lid')?'lid':r.endsWith('@g.us')?'group':'other',idFromMe:x?.fromMe===true?'true':x?.fromMe===false?'false':'unknown',matched,capReached:observed===64,counters:{...counters}});}catch(__wErr){__wLog('vendor/model-real-wa-review/websiteRealWaTransport.cjs:12',__wErr);}}
 async function messageKey(message,fromReturn=false){
  const x=message?.id;if(!x||typeof x!=='object'||Array.isArray(x))return null;
  if('id' in x||'remote' in x||'fromMe' in x){
   const remote=typeof x.remote==='string'?x.remote:x.remote?._serialized;
   if(x.fromMe!==true||message.fromMe===false||typeof x.id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(x.id)||typeof remote!=='string')return null;
   let peer=remote;if(remote!==approvedPeer){if(!/^[0-9]{1,32}@lid$/.test(remote)||typeof client.getContactLidAndPhone!=='function')return null;let timer;const lookup=client.getContactLidAndPhone([remote]);let map;try{map=receiptObserver?await Promise.race([lookup,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),3000);})]):await lookup;}finally{clearTimeout(timer);}if(!Array.isArray(map)||!map.some(p=>p.lid===remote&&p.pn===approvedPeer))return null;peer=approvedPeer;}
   return 'sdk-out-v1:'+createHash('sha256').update(JSON.stringify(['website_outgoing_sdk_msgkey_v1',serviceAccountRef,peer,true,x.id])).digest('hex');
  }
  // Legacy SDK return values are registered only by this exact sendMessage promise.
  if(!id(x._serialized)||message.fromMe===false)return null;
  return fromReturn||message.fromMe===true?x._serialized:null;
 }
 function detachIfSettled(){if(closed&&!sdkWork.size&&!pending.size&&!ackWork.size)client.off('message_ack',onAck);}
 function accepted(record,part,key,ack){if(receiptObservationSealed||part.disposition==='accepted'||!Number.isInteger(ack)||ack<minimumAck||ack>4||!id(key)||partKeys.get(part)!==key)return;receiptObserver?.ack(record.request,{key,ack});part.disposition='accepted';part.messageId=key;part.ack=ack;pending.delete(key);earlyAcks.delete(key);for(const wake of record.waiters.splice(0))wake();notify(record,part);detachIfSettled();}
 async function attach(record,part,message){const key=await messageKey(message,true);if(receiptObservationSealed)return;observe('sdk_return',message,Boolean(key));if(!key)return;part.disposition='unknown';partKeys.set(part,key);pending.set(key,{record,part});if(receiptObserver){const x=message.id,remote=typeof x.remote==='string'?x.remote:x.remote?._serialized;receiptObserver.sdkReturned(record.request,{key,nativeToken:x.id,remote,serialized:typeof x._serialized==='string'?x._serialized:null});}const early=earlyAcks.get(key);if(Number.isInteger(message.ack)&&message.ack>=minimumAck)accepted(record,part,key,message.ack);else if(early)accepted(record,part,key,early);}
 const onAck=(message,ack)=>{if(receiptObservationSealed||closed&&!sdkWork.size&&!pending.size||!Number.isInteger(ack)||ack<(receiptObserver?-1:minimumAck)||ack>4)return;const work=(async()=>{const key=await messageKey(message);if(receiptObservationSealed)return;if(closed&&!sdkWork.size&&!pending.size)return;const p=key?pending.get(key):null;observe('sdk_ack',message,Boolean(p));if(!key)return;if(p){if(receiptObserver&&ack<minimumAck)receiptObserver.ack(p.record.request,{key,ack});accepted(p.record,p.part,key,ack);}else if(ack>=minimumAck&&(sending||sdkWork.size)&&earlyAcks.size<64)earlyAcks.set(key,ack);})();ackWork.add(work);work.catch(__wErr=>{__wLog('vendor/model-real-wa-review/websiteRealWaTransport.cjs:28',__wErr);}).finally(()=>{ackWork.delete(work);detachIfSettled();});};client.on('message_ack',onAck);
 async function send(request){
  if(closed||sending||sdkWork.size>=64||records.size>=4096)throw Object.assign(fail('WA_REAL_TRANSPORT_BUSY'),{submission:'not_submitted'});
  const voiceNote=request.sendAudioAsVoice===true;
  const isImagePart=t=>!!(t&&typeof t==='object'&&!Array.isArray(t)&&typeof t.mimetype==='string'&&/^image\/(jpeg|png|webp)$/.test(t.mimetype)&&typeof t.data==='string'&&t.data.length>0&&t.data.length<=7000000);
  const partOk=t=>{
    if(voiceNote){
      return t&&typeof t==='object'&&typeof t.mimetype==='string'&&t.mimetype.startsWith('audio/ogg')&&typeof t.data==='string'&&t.data.length>0;
    }
    if(isImagePart(t))return true;
    return typeof t==='string'&&!!t.trim()&&t.length<=8000;
  };
  if(!request||!uuid(request.operationId)||!uuid(request.attemptId)||request.route?.serviceAccountRef!==serviceAccountRef||request.route?.peerRef!==approvedPeer||!Array.isArray(request.replyParts)||request.replyParts.length<1||request.replyParts.length>64||(voiceNote&&request.replyParts.length!==1)||request.replyParts.some(t=>!partOk(t)))throw fail('WA_REAL_SEND_SCOPE_REQUIRED');
  sending=true;const record={request,parts:request.replyParts.map((_,i)=>({ordinal:i+1,disposition:'not_submitted',messageId:null,ack:null})),listeners:new Set(),waiters:[],reported:new Set(),initialProof:null,confirmedTerminalOrdinals:new Set()};records.add(record);const deadline=Date.now()+ackWaitMs;
  try{
   for(let i=0;i<record.parts.length;i++){
    if(closed||Date.now()>=deadline)break;
    const part=record.parts[i];let resolveOutcome;const outcome=new Promise(r=>resolveOutcome=r);let work;
    work=withSdkSendLock(serviceAccountRef,async lease=>{lease.assertCurrent();if(closed||Date.now()>=deadline)throw fail('WA_SEND_DEADLINE');await beforePart(request,i+1);lease.assertCurrent();if(closed||Date.now()>=deadline)throw fail('WA_SEND_DEADLINE');assertServiceCurrent?.(request);part.disposition='unknown';const submittedAt=typeof onSdkSubmit==='function'?new Date().toISOString():null;try{const partPayload=request.replyParts[i];let sendContent=partPayload;let imageOpts={};if(!voiceNote&&isImagePart(partPayload)){const {MessageMedia}=require('../../../node_modules/whatsapp-web.js');sendContent=new MessageMedia(partPayload.mimetype,partPayload.data,typeof partPayload.filename==='string'&&partPayload.filename.trim()?partPayload.filename:'nana-news-thumb.png');imageOpts={sendMediaAsDocument:false,...(typeof request.imageCaption==='string'&&request.imageCaption.trim()&&request.imageCaption.length<=8000?{caption:request.imageCaption}:{})};}return {response:client.sendMessage(approvedPeer,sendContent,{sendSeen:false,waitUntilMsgSent:true,...(voiceNote?{sendAudioAsVoice:true}:{}),...imageOpts,...(request.operatorTestTrace===request.operationId?{nanaOperatorTrace:request.operationId}:{})})};}finally{if(typeof onSdkSubmit==='function')try{onSdkSubmit(Object.freeze({operationId:request.operationId,attemptId:request.attemptId,ordinal:i+1,submittedAt}));}catch(__wErr){__wLog('vendor/model-real-wa-review/websiteRealWaTransport.cjs:37',__wErr);}}},{deadline}).then(submitted=>submitted.response);
    const tracked=work.then(async message=>{try{await attach(record,part,message);resolveOutcome({message});}catch{resolveOutcome({error:true});}},()=>{if(part.disposition!=='not_submitted')part.disposition='unknown';resolveOutcome({error:true});});sdkWork.add(tracked);tracked.finally(()=>{sdkWork.delete(tracked);if(!sending&&!sdkWork.size)earlyAcks.clear();detachIfSettled();});
    let timer;const settled=await Promise.race([outcome,new Promise(r=>{timer=setTimeout(()=>r({timeout:true}),Math.max(1,deadline-Date.now()));})]);clearTimeout(timer);
    if(settled.timeout||settled.error){if(part.disposition!=='not_submitted')part.disposition='unknown';break;}
   }
   while(record.parts.some(p=>p.disposition==='unknown')&&Date.now()<deadline&&!closed){let timer;await Promise.race([new Promise(r=>record.waiters.push(r)),new Promise(r=>{timer=setTimeout(r,Math.max(1,deadline-Date.now()));})]);clearTimeout(timer);}
   record.initialProof=makeProof(record,record.parts);for(const p of record.parts)if(p.disposition==='accepted')record.reported.add(p.ordinal);return record.initialProof;
  }finally{sending=false;if(!sdkWork.size)earlyAcks.clear();}
 }
 const transport=Object.freeze({kind:'whatsapp_linked_device_transport',send,
  readReceipt(proof){const p=receipts.get(proof);if(!p||p.transport!==transport)throw fail('WA_REAL_RECEIPT_REQUIRED');return{operationId:p.record.request.operationId,attemptId:p.record.request.attemptId,outcome:structuredClone(p.outcome)};},
  subscribe(proof,fn){if(receiptObservationSealed)throw fail('WA_RECEIPT_OBSERVATION_CLOSED');const p=receipts.get(proof);if(!p||p.transport!==transport||typeof fn!=='function')throw fail('WA_REAL_RECEIPT_REQUIRED');p.record.listeners.add(fn);for(const part of p.record.parts)notify(p.record,part);return()=>p.record.listeners.delete(fn);},
  markReceiptUncertain(proof){const p=receipts.get(proof);if(!p||p.transport!==transport)throw fail('WA_REAL_RECEIPT_REQUIRED');p.record.bookkeepingUnknown=true;records.add(p.record);},
  complete(proof){const p=receipts.get(proof);if(!p||p.transport!==transport)return;for(const part of p.outcome.parts){if(part.disposition==='accepted'||part.disposition==='not_submitted')p.record.confirmedTerminalOrdinals.add(part.ordinal);}if(!p.record.bookkeepingUnknown&&p.record.parts.every(x=>p.record.confirmedTerminalOrdinals.has(x.ordinal))){p.record.listeners.clear();records.delete(p.record);}},
  // Generated-photo shutdown opts in after send/SDK source cleanup. Pending
  // acknowledgements stay unknown; sealing is not cancellation or delivery.
  sealReceiptObservations(){if(!receiptObserver)throw fail('WA_PHOTO_RECEIPT_OBSERVER_REQUIRED');receiptObservationSealed=true;client.off('message_ack',onAck);},
  async drainSealedReceiptCallbacks(){if(!receiptObserver||!receiptObservationSealed)throw fail('WA_PHOTO_RECEIPT_SEAL_REQUIRED');await Promise.allSettled([...ackWork]);while(listenerWork.size)await Promise.allSettled([...listenerWork]);},
  async drainReceiptCallbacks(){
   if(receiptDrainPromise)return receiptDrainPromise;
   if(!closed||sending||sdkWork.size)throw fail('WA_RECEIPT_DRAIN_NOT_READY');
   receiptObservationSealed=true;
   client.off('message_ack',onAck);
   receiptDrainPromise=(async()=>{
    // ACK work admitted before sealing may still create listener work.
    await Promise.allSettled([...ackWork]);
    while(listenerWork.size)await Promise.allSettled([...listenerWork]);
    for(const record of records)record.listeners.clear();
    const bookkeepingUnknown=[...records].some(record=>record.bookkeepingUnknown===true);
    return Object.freeze({sealed:true,pendingAcknowledgements:pending.size,bookkeepingUnknown,unresolved:pending.size>0||bookkeepingUnknown,remoteCancelled:false});
   })();
   return receiptDrainPromise;
  },
  inspect:()=>({ready:!closed&&!sending&&sdkWork.size<64&&records.size<4096,pendingSdk:sdkWork.size,pendingAcknowledgements:pending.size,records:records.size,pendingReceiptCallbacks:ackWork.size+listenerWork.size,bookkeepingUnknown:[...records].some(r=>r.bookkeepingUnknown===true),ackObservation:{...counters,capReached:observed===64}}),
  close(){if(closePromise)return closePromise;closed=true;for(const r of records)for(const wake of r.waiters.splice(0))wake();closePromise=(async()=>{let timer;try{await Promise.race([Promise.allSettled([...sdkWork,...ackWork]),new Promise(resolve=>{timer=setTimeout(resolve,ackWaitMs);})]);}finally{clearTimeout(timer);}detachIfSettled();return Object.freeze({closed:true,pendingSdk:sdkWork.size,pendingAcknowledgements:pending.size,unresolved:sdkWork.size>0||pending.size>0,remoteCancelled:false});})();return closePromise;}
 });transports.add(transport);return transport;
}
module.exports={createRealWaTransport,isRealWaTransport:x=>transports.has(x)};
