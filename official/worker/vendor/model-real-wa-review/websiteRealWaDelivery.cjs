'use strict';
const {logCaught:__wLog}=require('../../errorTaxonomy.cjs');const TAX=require('../../errorTaxonomy.cjs');
const {retryBusy,isNotSubmittedSendError,receiptMessageId,notSubmittedOutcome}=require('../../outboundSendSaga.cjs');
const genTokens=new Map();
// Shared operation driver extracted from websiteLedgerRuntime. Authority and storage stay injected.
const {modelFailureFrom,controlledDiagnostic}=require('../wa-routing-review/source/websiteModelDiagnostics');
const {isAcceptedWaTransport:isRealWaTransport}=require('../pet-audio-native-review/source/websitePetWaTransport.cjs');
const {assertOperationKind}=require('../member-profile-runtime-review/source/websiteOperationTypes');
const failure=code=>Object.assign(Error(code),{code});
function captureInput(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==2||!Object.hasOwn(input,'operationId')||!Object.hasOwn(input,'message'))throw failure('LEDGER_INPUT_INVALID');
 const operationId=typeof input.operationId==='string'?input.operationId.toLowerCase():input.operationId,message=input.message&&Object.freeze({...input.message});
 if(typeof operationId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(operationId)||!message||Object.keys(message).length!==4||!['id','conversationType','kind','text'].every(k=>Object.hasOwn(message,k))||message.conversationType!=='private'||message.kind!=='text'||!['id','text'].every(k=>typeof message[k]==='string'&&message[k].trim()&&message[k].isWellFormed()))throw failure('LEDGER_INPUT_INVALID');
 return{operationId,message};
}
async function executeDelivery({scope,operationId,message,kind,store,generate,makeSendRequest,transport,prepareRequest=x=>x,project=x=>x}){
 if(!isRealWaTransport(transport))throw failure('WA_REAL_TRANSPORT_REQUIRED');
 if(typeof store?.beginDispatch!=='function'||typeof store?.finish!=='function')throw failure('QUOTA_DISPATCH_UNAVAILABLE');
 const claim=async()=>{const s=await store.begin(operationId,kind,message);assertOperationKind(s?.operation,kind);return s;};let step=await claim();
 const cacheTok=(tok)=>{if(typeof tok==='string'&&tok)genTokens.set(operationId,tok);return tok||genTokens.get(operationId)||step.generationToken||step.operation?.generationToken||null;};
 const wantGenerate=step.action==='generate'||(step.action==='cached'&&step.operation?.status==='generating'&&(step.generationToken||genTokens.get(operationId)||step.operation?.generationToken));
 if(wantGenerate){
  const token=cacheTok(step.generationToken||step.operation?.generationToken);
  let generated;
  try{
   generated=await generate(token);
  }catch(error){__wLog('vendor/model-real-wa-review/websiteRealWaDelivery.cjs:19:generate',error,{operationKind:kind});
   const k=TAX.classify(error).kind;
   /* Step 4: busy / unknown must not take the diagnostic path (that records the op as failed and blocks retry). */
   if(k==='busy'||error?.code==='VISION_ENGINE_UNAVAILABLE'||error?.code?.startsWith('APPEARANCE_'))throw error;
   if(k==='unknown'||error?.code==='WA_PG_OUTCOME_UNKNOWN')throw error;
   if(error?.code==='WA_ROUTE_STALE'){await store.cancel(operationId,kind).catch(__wErr=>{__wLog('vendor/model-real-wa-review/websiteRealWaDelivery.cjs:21',__wErr);});throw error;}
   if(['40001','42501','23505','CHAT_SCOPE_STALE','MEMORY_SNAPSHOT_STALE','PG_SCOPE_STALE','LEDGER_SCOPE_STALE','PET_AUDIO_OPERATION_STALE','MEMBER_PROFILE_STALE','MEMBER_PROFILE_REQUIRED','MEMBER_LANGUAGE_REQUIRED','TEXT_LANGUAGE_UNAVAILABLE'].includes(error.code))throw error;
   if(kind==='text_v1'){try{return project(assertOperationKind(await store.storeDiagnostic(operationId,kind,token,modelFailureFrom(error).diagnostic),kind));}catch{await store.cancel(operationId,kind).catch(__wErr=>{__wLog('vendor/model-real-wa-review/websiteRealWaDelivery.cjs:23',__wErr);});throw error;}}
   await store.storeGeneration(operationId,kind,token,null,null,true);throw error;
  }
  await store.storeGeneration(operationId,kind,token,generated.replyParts??null,generated.mediaPayload??null,false);step=await claim();
 }
 if(step.action!=='send'){
  if(step.operation.status==='failed'&&kind==='text_v1')return project({...step.operation,generationDiagnostic:controlledDiagnostic(await store.readDiagnostic(operationId,kind))});
  return project(['unknown','cancelled'].includes(step.operation.status)?{...step.operation,replyParts:null,testReceipt:null,sent:false}:step.operation);
 }
 let request;
 try{
  request=makeSendRequest?await makeSendRequest(step.operation,step.sendToken):{operationId,attemptId:step.sendToken,scope,replyParts:Object.freeze([...step.operation.replyParts])};
  const current=await retryBusy(async()=>{
   try{return await store.read(operationId,kind);}catch(error){
    /* E5: a busy pre-send read must not cancel (that drops the already generated text). */
    if(TAX.classify(error).kind==='busy'||isNotSubmittedSendError(error))throw error;
    throw error;
   }
  },{site:'vendor/model-real-wa-review/websiteRealWaDelivery.cjs:39:read'});
  if(current?.status!=='sending_test'||current.attemptId!==step.sendToken||!['accountId','characterId','epoch','configVersion','approvedMemoryVersion','profileVersion','memberPolicyVersion'].every(k=>current.scope?.[k]===scope[k]))throw failure('WA_ROUTE_STALE');
 }catch(error){
  const k=TAX.classify(error).kind;
  if(k==='busy'||k==='unknown'||isNotSubmittedSendError(error)||error?.code==='WA_PG_OUTCOME_UNKNOWN')throw error;
  await store.cancel(operationId,kind).catch(__wErr=>{__wLog('vendor/model-real-wa-review/websiteRealWaDelivery.cjs:37',__wErr);});throw error;
 }
 const dispatch=await store.beginDispatch(operationId,kind,step.sendToken);
 if(dispatch.action==='blocked')throw failure(dispatch.code);
 if(dispatch.action!=='dispatch')return project(dispatch.operation);
 let received=null,sendError=null;
 try{
  received=await retryBusy(async()=>transport.send(prepareRequest(Object.freeze(request))),{site:'vendor/model-real-wa-review/websiteRealWaDelivery.cjs:41',shouldRetry:e=>isNotSubmittedSendError(e)||TAX.classify(e).kind==='busy'});
 }catch(__wErr){/* Step 4c: WA_REAL_TRANSPORT_BUSY is not_submitted (never reached the SDK). Other send throws stay unknown — no resend. */__wLog('vendor/model-real-wa-review/websiteRealWaDelivery.cjs:41',__wErr);sendError=__wErr;}
 const messageId=receiptMessageId(received);
 if(sendError&&isNotSubmittedSendError(sendError)){
  const settled=await store.finish(dispatch.capability,{kind:'quota_not_submitted_v1'});
  const err=Object.assign(sendError,{submission:'not_submitted',receiptRecorded:settled?.receiptRecorded===true});
  throw err;
 }
 // Persist only the original receipt capability; never replay an SDK send.
 const persistReceipt=async proof=>{try{const value=await store.finish(dispatch.capability,proof);if(value?.action!=='receipt_recorded'||value.receiptRecorded!==true||value.operationId!==operationId)throw failure('QUOTA_UNAVAILABLE');if(proof)transport.complete(proof);return value;}catch(error){if(proof)transport.markReceiptUncertain(proof);throw error;}};
 const initialReceipt=persistReceipt(received);let receiptTail=initialReceipt;if(received)transport.subscribe(received,proof=>{const next=receiptTail.catch(()=>{}).then(()=>persistReceipt(proof));receiptTail=next;return next;});const metadata=await initialReceipt;
 if(sendError){const e=Object.assign(sendError,{execution:'unknown',receiptRecorded:true,sent:false});throw e;}
 let current;try{current=await store.read(operationId,kind);}catch(e){e.receiptRecorded=true;throw e;}const o=assertOperationKind(current.operation,kind);
 // The linked SDK proof is opaque. Use the settled original operation for text.
 const sent=kind==='text_v1'
   ? o.operationId===operationId && o.status==='delivered_test' && o.sent===true &&
     o.deliveryReceipt?.kind==='whatsapp_live_test_receipt_v1' &&
     o.deliveryReceipt.platformAccepted===true && o.deliveryReceipt.allPartsAccepted===true
   : Boolean(messageId);
 return project(['unknown','cancelled'].includes(o.status)?{...o,replyParts:null,testReceipt:null,sent:false,messageId:null}:{...o,sent,messageId:messageId||null});
}

module.exports={captureInput,executeDelivery};
