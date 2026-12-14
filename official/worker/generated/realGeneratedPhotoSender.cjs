'use strict';
const {randomUUID}=require('node:crypto');
const {createRealWaTransport}=require('../vendor/model-real-wa-review/websiteRealWaTransport.cjs');
const {isGeneratedPhotoArtifacts,takeGeneratedPhotoArtifact}=require('./ownedGeneratedPhotoArtifacts.cjs');
const fail=c=>Object.assign(Error(c),{code:c});
function createRealGeneratedPhotoSender({client,MessageMedia,source,serviceAccountRef,approvedPeer,beforePart,onSafeDecision,receiptObserver=null,onSdkHung=null,onSdkPromise=null,canSubmit=null,ackWaitMs=30000}={}){
 if(!isGeneratedPhotoArtifacts(source)||typeof MessageMedia!=='function'||typeof beforePart!=='function'||typeof client?.getContactLidAndPhone!=='function')throw fail('GENERATED_NATIVE_SENDER_REQUIRED');
 let closed=false;const pending=new Map(),proofs=new WeakMap(),cleanup=new Set(),sends=new Set();
 const proxy={on:(...x)=>client.on(...x),off:(...x)=>client.off(...x),getContactLidAndPhone:(...x)=>client.getContactLidAndPhone(...x),async sendMessage(peer,opaque,options){
  const r=pending.get(opaque);if(closed||!r||r.cancelled||r.submitted||peer!==approvedPeer)throw fail('GENERATED_SUBMISSION_UNAVAILABLE');r.submitted=true;
  const media=new MessageMedia(r.request.mediaPayload.mime,r.bytes.toString('base64'),'nana-generated-image');
  let response;const timer=typeof onSdkHung==='function'?setTimeout(()=>{try{onSdkHung(r.request);}catch{}},300000):null;timer?.unref?.();
  if(typeof canSubmit==='function'&&canSubmit()!==true){clearTimeout(timer);throw Object.assign(Error('GENERATED_SEND_FENCED'),{code:'GENERATED_SEND_FENCED'});}r.sdkPending=true;try{response=client.sendMessage(peer,media,{...options,caption:r.request.mediaPayload.caption,sendMediaAsDocument:false});}
  catch(error){r.sdkPending=false;clearTimeout(timer);receiptObserver?.sdkRejected(r.request);throw error;}
  try{onSdkPromise?.(response);}catch(error){__wLog('photo_sdk_tracker',error);}return Promise.resolve(response).then(value=>{r.sdkPending=false;clearTimeout(timer);receiptObserver?.sdkCallReturned?.(r.request,value);return value;},error=>{r.sdkPending=false;clearTimeout(timer);receiptObserver?.sdkRejected(r.request);throw error;});
 }};
 const base=createRealWaTransport({client:proxy,serviceAccountRef,approvedPeer,onSafeDecision,receiptObserver,ackWaitMs,minimumAck:2,beforePart:async(req,n)=>{const r=pending.get(req.replyParts?.[0]);if(closed||!r||r.cancelled||n!==1)throw fail('GENERATED_NATIVE_SEND_REQUIRED');await beforePart(r.request,n);if(closed||r.cancelled||pending.get(req.replyParts[0])!==r)throw fail('GENERATED_NATIVE_SEND_REQUIRED');}});
 function retire(key,r){const work=(async()=>{while(r.sdkPending===true)await new Promise(resolve=>setTimeout(resolve,20));if(pending.get(key)===r)pending.delete(key);r.bytes.fill(0);})();cleanup.add(work);work.then(()=>cleanup.delete(work),()=>cleanup.delete(work));}
 return Object.freeze({send(handle){const work=(async()=>{
  if(closed)throw fail('GENERATED_SENDER_CLOSED');const {request,bytes}=takeGeneratedPhotoArtifact(source,handle);
  if(request.route.serviceAccountRef!==serviceAccountRef||request.route.peerRef!==approvedPeer||!(request.mediaPayload.kind==='generated_human_photo_v1'||(request.mediaPayload.kind==='generated_pet_photo_v1'&&request.mediaPayload.inputMode==='pet_selected_reference_v1'))||request.mediaPayload.contentOrigin!=='generated'){bytes.fill(0);throw fail('GENERATED_SEND_SCOPE_REQUIRED');}
  const r={request,bytes,submitted:false,cancelled:false},key='private-generated-photo:'+randomUUID();pending.set(key,r);
  try{const original=await base.send({...request,replyParts:[key]}),proof=Object.freeze({kind:'whatsapp_native_generated_photo_receipt'});proofs.set(proof,original);return proof;}
  finally{if(!r.submitted)r.cancelled=true;retire(key,r);}
 })();sends.add(work);work.then(()=>sends.delete(work),()=>sends.delete(work));return work;},
 readReceipt(proof){const p=proofs.get(proof);if(!p)throw fail('GENERATED_RECEIPT_REQUIRED');return base.readReceipt(p);},
 subscribe(proof,fn){const p=proofs.get(proof);if(!p)throw fail('GENERATED_RECEIPT_REQUIRED');return base.subscribe(p,late=>{const wrapped=Object.freeze({kind:'whatsapp_native_generated_photo_receipt'});proofs.set(wrapped,late);return fn(wrapped);});},
 sealReceiptObservations:()=>base.sealReceiptObservations(),drainSealedReceiptCallbacks:()=>base.drainSealedReceiptCallbacks(),complete(proof){const p=proofs.get(proof);if(p)base.complete(p);},inspect:()=>({...base.inspect(),pendingGeneratedSources:pending.size,handsetDisplayVerified:false}),
 async close(){closed=true;for(const r of pending.values())if(!r.submitted)r.cancelled=true;await base.close();await Promise.allSettled([...sends]);await Promise.allSettled([...cleanup]);await base.drainReceiptCallbacks();for(const r of pending.values())r.bytes.fill(0);pending.clear();}});
}
module.exports={createRealGeneratedPhotoSender};
