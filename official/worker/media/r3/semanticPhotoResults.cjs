'use strict';
// A short-lived provider-to-caller data bridge inside the same admitted model
// process. It conveys NO image, send or quota authority. The caller must persist
// it through native finish and read back a matching immutable native plan.
const {createHash}=require('node:crypto'),{isDeepStrictEqual}=require('node:util');
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v),hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),digest=s=>createHash('sha256').update(s).digest('hex');
const fail=()=>Error('SEMANTIC_MODEL_RESULT_INVALID');
function key(i){if(!i||!uuid(i.accountId)||!uuid(i.operationId)||!uuid(i.workerInstance)||!uuid(i.dispatchId)||!hex(i.requestDigest))throw fail();return JSON.stringify([i.accountId,i.operationId,i.workerInstance,i.dispatchId,i.requestDigest]);}
function createSemanticPhotoResults({capacity=64}={}){
 if(!Number.isInteger(capacity)||capacity<1||capacity>1024)throw fail();const pending=new Map();
 return Object.freeze({
  stage(grant,outcome){
   if(grant?.semanticPhotoMode!=='bound_reference_v1')return false;
   const native={accountId:grant.account,operationId:grant.operationId,workerInstance:grant.instance,dispatchId:grant.dispatchId,requestDigest:grant.requestDigest},k=key(native),m=outcome?.semanticPhoto,t=m?.intent;
   if(typeof grant.currentUserText!=='string'||!grant.currentUserText.trim()||!grant.currentUserText.isWellFormed()||!t||!['new_photo','original_photo','follow_up','status','other','unclear'].includes(t.action)||!['explicit','ambiguous'].includes(t.certainty)||!['current_user','none'].includes(t.evidenceRef)||!outcome.reply||!Array.isArray(outcome.reply.replyParts))throw fail();
   let photoRequest=null;
   if(m.photoRequest!==null){const p=m.photoRequest;if(outcome.reply.kind!=='generated_human_photo_v1'||t.action!=='new_photo'||t.certainty!=='explicit'||t.evidenceRef!=='current_user'||!p||(typeof p.inFrame!=='boolean'||Object.keys(p).sort().join(',')!=='caption,composition,inFrame')||typeof p.composition!=='string'||!p.composition.trim()||!p.composition.isWellFormed()||Buffer.byteLength(p.composition)>2048||typeof p.caption!=='string'||!p.caption.trim()||!p.caption.isWellFormed()||Buffer.byteLength(p.caption)>2000||p.caption!==outcome.reply.replyParts.join('\n\n'))throw fail();photoRequest=Object.freeze({...p});}
   if(outcome.reply.kind==='generated_human_photo_v1'&&!photoRequest)throw fail();
   if(m.modelFailure!==undefined&&(m.modelFailure!=='PHOTO_REPLY_SEMANTIC_REJECTED'||photoRequest!==null))throw fail();
   const value=Object.freeze({native:Object.freeze(native),currentTextSha256:digest(grant.currentUserText),intent:Object.freeze({...t}),photoRequest,...(m.modelFailure?{modelFailure:m.modelFailure}:{})});
   const existing=pending.get(k);if(existing){if(!isDeepStrictEqual(existing,value))throw Error('SEMANTIC_MODEL_RESULT_CONFLICT');return false;}
   pending.set(k,value);while(pending.size>capacity)pending.delete(pending.keys().next().value);return true;
  },
  take(identity){const k=key(identity),value=pending.get(k);if(!value)return null;if(typeof identity.currentText!=='string'||digest(identity.currentText)!==value.currentTextSha256)throw Error('SEMANTIC_MODEL_SOURCE_CHANGED');pending.delete(k);return value;},
  inspect:()=>({pending:pending.size})
 });
}
const shared=createSemanticPhotoResults();
module.exports={createSemanticPhotoResults,stageSemanticPhotoResult:shared.stage,takeSemanticPhotoResult:shared.take};
