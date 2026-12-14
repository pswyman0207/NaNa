'use strict';const {logCaught:__wLog}=require('../../../errorTaxonomy.cjs');
const {preserveCompensationFailure,tagGenerate}=require('../../../media/voice/safeAudioDiagnostic.cjs');
// Shared operation driver extracted from websiteLedgerRuntime. Authority and storage stay injected.
const {modelFailureFrom,controlledDiagnostic}=require('../../wa-routing-review/source/websiteModelDiagnostics');
const {isRealHumanAudioSender}=require('./realHumanAudioSender');
const {isRealWaTransport}=require('../../model-real-wa-review/websiteRealWaTransport.cjs');
const {assertOperationKind}=require('../../member-profile-runtime-review/source/websiteOperationTypes');
const failure=code=>Object.assign(Error(code),{code});
function captureInput(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==2||!Object.hasOwn(input,'operationId')||!Object.hasOwn(input,'message'))throw failure('LEDGER_INPUT_INVALID');
 const operationId=typeof input.operationId==='string'?input.operationId.toLowerCase():input.operationId,message=input.message&&Object.freeze({...input.message});
 if(typeof operationId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(operationId)||!message||Object.keys(message).length!==4||!['id','conversationType','kind','text'].every(k=>Object.hasOwn(message,k))||message.conversationType!=='private'||message.kind!=='text'||!['id','text'].every(k=>typeof message[k]==='string'&&message[k].trim()&&message[k].isWellFormed()))throw failure('LEDGER_INPUT_INVALID');
 return{operationId,message};
}
async function executeDelivery({scope,operationId,message,kind,store,generate,makeSendRequest,transport,prepareRequest=x=>x,project=x=>x}){
 if(!isRealWaTransport(transport)&&!isRealHumanAudioSender(transport))throw failure('WA_REAL_TRANSPORT_REQUIRED');
 if(typeof store?.beginDispatch!=='function'||typeof store?.finish!=='function')throw failure('QUOTA_DISPATCH_UNAVAILABLE');
 const claim=async()=>{const s=await store.begin(operationId,kind,message);assertOperationKind(s?.operation,kind);return s;};let step=await claim();
 if(step.action==='generate'){
  let generated;
  try{generated=await generate(step.generationToken);}catch(error){tagGenerate(error);
   if(error?.code?.startsWith('APPEARANCE_')||error?.code==='VISION_ENGINE_UNAVAILABLE')throw error;
   if(['40001','42501','23505','CHAT_SCOPE_STALE','MEMORY_SNAPSHOT_STALE','PG_SCOPE_STALE','LEDGER_SCOPE_STALE','WA_ROUTE_STALE','PET_AUDIO_OPERATION_STALE','MEMBER_PROFILE_STALE','MEMBER_PROFILE_REQUIRED','MEMBER_LANGUAGE_REQUIRED','TEXT_LANGUAGE_UNAVAILABLE'].includes(error.code))throw error;
   if(kind==='text_v1')return project(assertOperationKind(await store.storeDiagnostic(operationId,kind,step.generationToken,modelFailureFrom(error).diagnostic),kind));
   try{await store.storeGeneration(operationId,kind,step.generationToken,null,null,true);}catch(bookkeepingError){preserveCompensationFailure(error,bookkeepingError);throw bookkeepingError;}throw error;
  }
  await store.storeGeneration(operationId,kind,step.generationToken,generated.replyParts??null,generated.mediaPayload??null,false);step=await claim();
 }
 if(step.action!=='send'){
  if(step.operation.status==='failed'&&kind==='text_v1')return project({...step.operation,generationDiagnostic:controlledDiagnostic(await store.readDiagnostic(operationId,kind))});
  return project(['unknown','cancelled'].includes(step.operation.status)?{...step.operation,replyParts:null,testReceipt:null}:step.operation);
 }
 let request;
 try{
  request=makeSendRequest?await makeSendRequest(step.operation,step.sendToken):{operationId,attemptId:step.sendToken,scope,replyParts:Object.freeze([...step.operation.replyParts])};
  const current=await store.read(operationId,kind);
  if(current?.status!=='sending_test'||current.attemptId!==step.sendToken||!['accountId','characterId','epoch','configVersion','approvedMemoryVersion','profileVersion','memberPolicyVersion'].every(k=>current.scope?.[k]===scope[k]))throw failure('WA_ROUTE_STALE');
 }catch(error){await store.cancel(operationId,kind).catch(__wErr=>{__wLog('vendor/voice-current28-review/source/realHumanAudioDelivery.js:38',__wErr);});throw error;}
 const dispatch=await store.beginDispatch(operationId,kind,step.sendToken);
 if(dispatch.action==='blocked')throw failure(dispatch.code);
 if(dispatch.action!=='dispatch')return project(dispatch.operation);
 let received=null;try{received=await transport.send(prepareRequest(Object.freeze(request)));}catch(__wErr){/* Started uncertainty retains its liability; no resend or timer refund. */__wLog('vendor/voice-current28-review/source/realHumanAudioDelivery.js:42',__wErr);}
 // Persist only the original receipt capability; never replay an SDK send.
 const persistReceipt=async proof=>{try{const value=await store.finish(dispatch.capability,proof);if(value?.action!=='receipt_recorded'||value.receiptRecorded!==true||value.operationId!==operationId)throw failure('QUOTA_UNAVAILABLE');if(proof)transport.complete(proof);return value;}catch(error){if(proof)transport.markReceiptUncertain(proof);throw error;}};
 const initialReceipt=persistReceipt(received);let receiptTail=initialReceipt;if(received)transport.subscribe(received,proof=>{const next=receiptTail.catch(()=>{}).then(()=>persistReceipt(proof));receiptTail=next;return next;});const metadata=await initialReceipt;
 let current;try{current=await store.read(operationId,kind);}catch(e){e.receiptRecorded=true;throw e;}const o=assertOperationKind(current.operation,kind);return project(['unknown','cancelled'].includes(o.status)?{...o,replyParts:null,testReceipt:null}:o);
}
module.exports={captureInput,executeDelivery};
