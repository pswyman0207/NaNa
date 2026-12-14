'use strict';
const W=require('../../world/worldProtocol.cjs'),{isDeepStrictEqual}=require('node:util');
const deferredClaims=new WeakMap(),terminalFinishes=new WeakMap(),claims=new WeakMap();
const fail=code=>Object.assign(Error(code),{code});
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
function content(p,result){
 if(typeof p?.inFrame!=='boolean')throw fail('PHOTO_COMPOSITION_REQUIRED');
 const fields=['composition','caption','inFrame'];
 if(!exact(p,fields)||typeof p.composition!=='string'||!p.composition.trim()||!p.composition.isWellFormed()||Buffer.byteLength(p.composition)>2048||typeof p.caption!=='string'||!p.caption.trim()||!p.caption.isWellFormed()||Buffer.byteLength(p.caption)>2000||p.caption!==result.replyParts.join('\n\n'))throw fail('HUMAN_REPLY_SEMANTIC_CONTENT_REQUIRED');return p.inFrame ? {composition:p.composition,caption:p.caption} : structuredClone(p);
}
function createHumanReplyNativeStore({query,instance,appearanceTuple,modelDigest}={}){
 if(typeof query!=='function'||!Array.isArray(appearanceTuple)||appearanceTuple.length!==3)throw fail('HUMAN_REPLY_NATIVE_REQUIRED');
 let store;
 const scoped=(sql,args,enabled)=>query("with native_generated_mode as materialized(select set_config('nana.generated.worker_instance',$"+(args.length+1)+"::text,true)) "+sql+" from native_generated_mode",[...args,enabled?instance:'']);
 const get=h=>{const r=claims.get(h);if(!r||r.store!==store)throw fail('HUMAN_REPLY_NATIVE_CLAIM_REQUIRED');return r;};
 store=Object.freeze({
  async prepare({route,scope,operationId,message,appearanceInput,audioConfigured=false,photoConfigured=false,generatedConfigured=false,semanticConfigured=false,photoIntake=null,proactivePhotoLink=null,replyQuote=null,objectPhotoConfigured=false}){
   const originalMessage=structuredClone(message);if(typeof originalMessage?.text!=='string'||!originalMessage.text.trim()||!originalMessage.text.isWellFormed())throw fail('HUMAN_REPLY_NATIVE_CLAIM_REQUIRED');
   const nativeCaller=semanticConfigured===true&&proactivePhotoLink===null;
   const args=[route.serviceAccountRef,route.peerRef,route.bindingId,route.bindingVersion,JSON.stringify(scope),operationId,JSON.stringify(originalMessage),...appearanceTuple,JSON.stringify(appearanceInput),instance,modelDigest,audioConfigured,photoConfigured];
   const claimName=nativeCaller?'website_claim_bound_photo_reply_v1':proactivePhotoLink!==null?(
      typeof originalMessage?.id==='string'&&originalMessage.id.startsWith('proactive-share-rw-v1:')
        ? 'website_pp_rw_claim_photo_child_v1'
        : 'website_claim_proactive_photo_child_v1'
    ):objectPhotoConfigured===true?'website_claim_object_enabled_human_reply_v1':'website_claim_human_reply';
   const sql='select local_sandbox.'+claimName+'($1,$2,$3,$4,$5::jsonb,$6,$7::jsonb,$8,$9,$10,$11::jsonb,$12,$13,$14,$15'+(proactivePhotoLink===null?'':',$16')+') state';
   const v=await scoped(sql,proactivePhotoLink===null?args:[...args,proactivePhotoLink],nativeCaller||generatedConfigured).catch(error=>{
    if(error?.pgQueryContract==='wa-pg-query-v1'&&error.stage==='execute'&&error.sqlState==='55P03'&&error.pgMessage==='HUMAN_REPLY_UNKNOWN_HELD'&&error.transactionOutcome==='rolled_back')deferredClaims.set(error,Object.freeze({operationId,scope:structuredClone(scope),route:structuredClone(route)}));throw error;
   });
   if(v?.action==='existing')return Object.freeze({existing:true,state:v.state,result:v.state==='completed'?(v.originalResult||{kind:v.replyKind,replyParts:v.replyParts}):null,worldSnapshot:v.worldSnapshot||null,acceptedWorld:v.acceptedWorld||null,requestDigest:v.requestDigest,nativeVoiceInput:v.voiceInput,nativeSelectedImage:v.selectedImage,semanticCaller:nativeCaller,semanticPhotoAdmitted:v.semanticPhotoAdmitted===true});
   if(v?.action!=='prepared'||!Array.isArray(v.allowedKinds)||v.semanticPhotoAdmitted===true&&(!nativeCaller||!v.allowedKinds.includes('generated_human_photo_v1')))throw fail('HUMAN_REPLY_NATIVE_CLAIM_REQUIRED');
   const h=Object.freeze({});claims.set(h,{store,account:scope.accountId,operationId,instance,modelDigest,currentUserText:originalMessage.text,message:originalMessage,route:structuredClone(route),replyQuote:replyQuote===null?null:structuredClone(replyQuote),claim:structuredClone(v),scope:structuredClone(scope),photoIntake:photoIntake===null?null:structuredClone(photoIntake),semanticCaller:nativeCaller,semanticPhotoAdmitted:nativeCaller&&v.semanticPhotoAdmitted===true,phase:'prepared'});return h;
  },
  snapshot(h){const {store:ignored,...r}=get(h);return structuredClone(r);},
  async begin(h){const r=get(h);if(r.phase!=='prepared')throw fail('HUMAN_REPLY_NATIVE_CLAIM_REQUIRED');const v=await scoped('select local_sandbox.website_begin_human_reply($1,$2,$3,$4,$5,$6,$7,$8,$9) state',[r.account,r.operationId,instance,r.claim.claimToken,r.claim.dispatchId,r.claim.requestDigest,...appearanceTuple],r.claim.allowedKinds.includes('generated_human_photo_v1'));if(v?.authorized!==true)throw fail('HUMAN_REPLY_NATIVE_DISPATCH_REQUIRED');r.phase='started';return v;},
  assertDispatch(h){const r=get(h);if(r.phase!=='started')throw fail('HUMAN_REPLY_NATIVE_DISPATCH_REQUIRED');return scoped('select local_sandbox.website_assert_human_reply($1,$2,$3,$4,$5,$6) state',[r.account,r.operationId,instance,r.claim.claimToken,r.claim.dispatchId,r.claim.requestDigest],r.claim.allowedKinds.includes('generated_human_photo_v1'));},
  readPhotoFacts(h){const r=get(h);if(r.phase!=='started')throw fail('HUMAN_REPLY_NATIVE_DISPATCH_REQUIRED');return scoped('select local_sandbox.website_read_photo_facts_v1($1,$2,$3,$4,$5,$6::timestamptz) state',[r.account,r.operationId,instance,r.claim.claimToken,r.photoIntake?.predecessorOperationId||null,r.photoIntake?.arrivedAt||null],r.claim.allowedKinds.includes('generated_human_photo_v1'));},
  async finish(h,result,execution,{photoRequest=null}={}){
   const r=get(h);if(!['prepared','started'].includes(r.phase))throw fail('HUMAN_REPLY_ORIGINAL_RESULT_REQUIRED');
   let wire=result;
   if(r.semanticCaller&&result!==null){if(result.kind==='generated_human_photo_v1'){if(!r.semanticPhotoAdmitted)throw fail('HUMAN_REPLY_SEMANTIC_CONTENT_REQUIRED');wire={...result,photoRequest:content(photoRequest,result)};}else{if(photoRequest!==null)throw fail('HUMAN_REPLY_SEMANTIC_CONTENT_REQUIRED');wire={...result,photoRequest:null};}}
   r.phase='finish_pending';
   let v;try{v=await query('select local_sandbox.'+(r.semanticCaller?'website_finish_bound_photo_reply_v1':'website_finish_human_reply')+'($1,$2,$3,$4,$5::jsonb,$6) state',[r.account,r.operationId,instance,r.claim.claimToken,wire===null?null:JSON.stringify(wire),execution]);}catch{r.phase='bookkeeping_unknown';throw fail('HUMAN_REPLY_BOOKKEEPING_UNKNOWN');}
   if(v?.recorded!==true){r.phase='held';throw fail('HUMAN_REPLY_BOOKKEEPING_UNKNOWN');}
   if(r.semanticCaller&&result!==null&&(!isDeepStrictEqual(v.result,result)||v.state!=='completed'||v.routeDecision!==(result.kind==='generated_human_photo_v1'?'model_photo':'ordinary'))){r.phase='bookkeeping_unknown';throw fail('HUMAN_REPLY_BOOKKEEPING_UNKNOWN');}
   r.phase=v.state;
   if(result===null&&['not_started','refused'].includes(v.state))terminalFinishes.set(v,{scope:structuredClone(r.scope),operationId:r.operationId,nativeState:v.state});return v;
  },
  readSemanticPlan(h){const r=get(h);if(!r.semanticCaller)throw fail('HUMAN_REPLY_NATIVE_CLAIM_REQUIRED');return query('select local_sandbox.website_read_bound_photo_reply_plan_v1($1,$2,$3,$4) state',[r.account,r.operationId,instance,r.claim.requestDigest]);}
 });return store;
}
function inspectHumanReplyClaim(h){const r=claims.get(h);if(!r||r.phase!=='started')throw fail('HUMAN_REPLY_NATIVE_DISPATCH_REQUIRED');return Object.freeze({account:r.account,inbound:r.message.id,scope:Object.freeze(structuredClone(r.scope)),operationId:r.operationId,instance:r.instance,modelDigest:r.modelDigest,dispatchId:r.claim.dispatchId,requestDigest:r.claim.requestDigest,allowedKinds:Object.freeze([...r.claim.allowedKinds]),currentUserText:r.currentUserText,replyQuote:r.replyQuote===null?null:Object.freeze({...r.replyQuote}),worldSnapshot:W.captureSnapshot(r.claim.context.worldSnapshot,r.scope),...(r.semanticPhotoAdmitted?{semanticPhotoMode:'bound_reference_v1'}:{})});}
function terminalFinishFor(receipt){const r=receipt&&typeof receipt==='object'?terminalFinishes.get(receipt):null;return r?structuredClone(r):null;}
module.exports={createHumanReplyNativeStore,inspectHumanReplyClaim,deferredClaimFor:error=>deferredClaims.get(error),terminalFinishFor};
