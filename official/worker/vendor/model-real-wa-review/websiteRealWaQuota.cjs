'use strict';
const {randomUUID}=require('node:crypto'),{isAcceptedWaTransport:isRealWaTransport}=require('../pet-audio-native-review/source/websitePetWaTransport.cjs');
const failure=code=>Object.assign(Error(code),{code}),uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x)&&x!=='00000000-0000-0000-0000-000000000000';
function createRealWaQuota({transport,instance=randomUUID()}={}){
 if(!isRealWaTransport(transport)||!uuid(instance))throw failure('WA_REAL_QUOTA_REQUIRED');const caps=new WeakMap();
 function captureDispatch({channel,query}={},start){if(channel!=='website_wa'||typeof query!=='function'||start?.action!=='dispatch'||![start.quotaAttempt,start.dispatchToken,start.sendToken,start.operation?.operationId].every(uuid)||!['text_v1','pet_audio_v1'].includes(start.operation.operationKind)||!Array.isArray(start.manifest)||!start.manifest.length||start.manifest.length>64)throw failure('QUOTA_DISPATCH_UNAVAILABLE');const cap=Object.freeze({});caps.set(cap,{query,start:structuredClone(start),unknownEvent:randomUUID(),normalized:new Map()});return cap;}
 async function settle(cap,proof){const c=caps.get(cap);if(!c)throw failure('QUOTA_DISPATCH_UNAVAILABLE');let outcome;
  if(proof&&proof.kind==='quota_not_submitted_v1'){outcome={schemaVersion:1,purpose:'whatsapp_linked_device_outcome_v1',eventId:typeof proof.eventId==='string'?proof.eventId:randomUUID(),parts:(Array.isArray(proof.parts)&&proof.parts.length?proof.parts:c.start.manifest).map((p,i)=>({ordinal:Number.isInteger(p?.ordinal)?p.ordinal:(c.start.manifest[i]?.ordinal||i+1),disposition:'not_submitted',messageId:null,ack:null}))};}
  else if(proof===null||proof===undefined)outcome={schemaVersion:1,purpose:'whatsapp_linked_device_outcome_v1',eventId:c.unknownEvent,parts:c.start.manifest.map(p=>({ordinal:p.ordinal,disposition:'unknown',messageId:null,ack:null}))};
  else{const value=transport.readReceipt(proof);if(value.operationId!==c.start.operation.operationId||value.attemptId!==c.start.sendToken)throw failure('WA_REAL_RECEIPT_SCOPE');outcome=value.outcome;}
  const encoded=JSON.stringify(outcome),prior=c.normalized.get(outcome.eventId);if(prior&&prior!==encoded)throw failure('QUOTA_OUTCOME_CONFLICT');c.normalized.set(outcome.eventId,encoded);
  const value=await c.query('select local_sandbox.website_settle_real_wa_dispatch($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb) as state',[c.start.operation.operationId,c.start.operation.operationKind,c.start.quotaAttempt,c.start.dispatchToken,instance,JSON.stringify(outcome),JSON.stringify(c.start.operation.appearanceInput)]);if(value?.action!=='receipt_recorded'||value.receiptRecorded!==true||value.operationId!==c.start.operation.operationId)throw failure('QUOTA_UNAVAILABLE');return value;
 }
 return Object.freeze({kind:'isolated_runtime_quota_v1',instance,ready:true,captureDispatch,settle});
}
module.exports={createRealWaQuota};
