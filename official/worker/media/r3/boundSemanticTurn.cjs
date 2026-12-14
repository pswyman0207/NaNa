'use strict';
const {takeSemanticPhotoResult}=require('./semanticPhotoResults.cjs');
const fail=(code,execution)=>Object.assign(Error(code),{code,...(execution?{execution}:{})});
function createBoundSemanticTurn({native,runtime,readProviderResult=takeSemanticPhotoResult}={}){
 if(typeof native?.snapshot!=='function'||typeof native?.finish!=='function'||runtime?.semanticReady!==true||typeof runtime.prepareSemantic!=='function'||typeof runtime.readSemantic!=='function'||typeof readProviderResult!=='function')throw fail('HUMAN_REPLY_SEMANTIC_RUNTIME_REQUIRED');
 function source(claim,event){const s=native.snapshot(claim);if(!s.semanticCaller||event?.kind!=='private_text'||event.eventRef!==s.message.id||event.text!==s.currentUserText||event.serviceAccountRef!==s.route.serviceAccountRef||event.peerRef!==s.route.peerRef)throw fail('HUMAN_REPLY_SEMANTIC_SOURCE_CHANGED');return s;}
 const context=(s,worldSnapshot)=>({scope:s.scope,route:s.route,requestDigest:s.claim.requestDigest,modelDigest:s.modelDigest,worldSnapshot});
 async function plan(s,event,worldSnapshot,digest,sourceName,photoRequest){
  const handle=await runtime.prepareSemantic(event,{...context(s,worldSnapshot),photoRequest}),p=runtime.readSemantic(handle);
  if(p.planDigest!==digest||p.source!==sourceName)throw fail('HUMAN_REPLY_BOOKKEEPING_UNKNOWN');return handle;
 }
 return Object.freeze({
  async complete({claim,event,result}){
   const s=source(claim,event);let photoRequest=null;
   if(s.semanticPhotoAdmitted){
    const m=readProviderResult({accountId:s.account,operationId:s.operationId,workerInstance:s.instance,dispatchId:s.claim.dispatchId,requestDigest:s.claim.requestDigest,currentText:s.currentUserText});
    if(!m)throw fail('HUMAN_REPLY_SEMANTIC_RESULT_MISSING','completed');
    if(m.modelFailure)throw Object.assign(fail('PHOTO_REPLY_SEMANTIC_REJECTED','completed'),{modelFailure:true});
    photoRequest=m.photoRequest;
   }
   const finished=await native.finish(claim,result,'completed',{photoRequest});
   const semanticPlan=result.kind==='generated_human_photo_v1'?await plan(s,event,finished.acceptedWorld,finished.planDigest,'llm',photoRequest):null;
   return {finished,result:finished.result,semanticPlan,source:semanticPlan?'llm':null,worldSnapshot:finished.acceptedWorld};
  },
  async recover({claim,event,execution}){
   const s=source(claim,event);
   // A recorded/uncertain DB adoption is not a model failure and can never be
   // converted into another route, even if a later local plan-read fails.
   if(!['prepared','started'].includes(s.phase))return{finished:null,result:null,semanticPlan:null,source:null};
   const finished=await native.finish(claim,null,execution);
   return {finished,result:null,semanticPlan:null,source:null};
  }
 });
}
module.exports={createBoundSemanticTurn};
