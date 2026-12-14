'use strict';const {logCaught:__wLog}=require('../errorTaxonomy.cjs');
const {matchesPetPhotoReference}=require('../media/photo/petPhotoReference.cjs');
const {createHash}=require('node:crypto');
const {createCompletedPhotoOutputReader}=require('./completedPhotoOutputReader.cjs');
const stores=new WeakSet(),artifacts=new WeakMap(),reviews=new WeakMap();
const fail=c=>Object.assign(Error(c),{code:c});
const sha=b=>createHash('sha256').update(b).digest('hex');
// PostgreSQL jsonb orders object keys independently of JavaScript insertion
// order. Compare complete values, retaining exact keys/types and array order.
const same=require('node:util').isDeepStrictEqual;
const SAFE_REVIEW_CODES=new Set(['GENERATED_REVIEW_REQUIRED','GENERATED_REVIEW_CONTEXT_REQUIRED','GENERATED_REVIEW_CLAIM_REQUIRED','GENERATED_REVIEW_HASH_MISMATCH','GENERATED_REVIEW_UNAVAILABLE','GENERATED_REVIEW_OWNER_NOT_ALLOWED','GENERATED_REVIEW_DAILY_CAP','GENERATED_REVIEW_UNKNOWN','GENERATED_REVIEW_REJECTED','GENERATED_REVIEW_INVALID','GENERATED_REVIEW_UNCONFIRMED','GENERATED_REVIEW_CONTEXT_STALE','GENERATED_REVIEW_ORIGINAL_OUTPUT_REQUIRED','GENERATED_REVIEW_ORIGINAL_REPLY_REQUIRED','GENERATED_REVIEW_SEALED_CAPTION_REQUIRED','GENERATED_REVIEW_NATIVE_PHASE_REQUIRED','GENERATED_REVIEW_WORLD_STALE']);
function createGeneratedPhotoArtifacts({query,instance,reviewOutput}={}){
 if(typeof query!=='function'||typeof instance!=='string')throw fail('GENERATED_NATIVE_STORE_REQUIRED');
 let closed=false;const owned=new Set(),jobs=new Set();
 let store;const readCompletedOutput=createCompletedPhotoOutputReader();
 const recoverySql='select local_sandbox.website_claim_completed_output_review_v1($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7) state';
 async function prepareSend({scope,operationId,terminal,bytes,referenceBytes,referenceMime,expectation},recovery=null){
  const workInstance=recovery?recovery.claim.originalWorkerInstance:instance;
  const ownedBytes=Buffer.isBuffer(bytes)?Buffer.from(bytes):null,ownedReference=Buffer.isBuffer(referenceBytes)?Buffer.from(referenceBytes):null;let ownedExpectation;try{ownedExpectation=structuredClone(expectation);}catch{ownedExpectation=null;}
  try{
   if(closed||!ownedBytes||ownedBytes.length<1||ownedBytes.length>5242880||terminal?.contentHash!==sha(ownedBytes)||terminal.byteLength!==ownedBytes.length||!['image/png','image/jpeg'].includes(terminal.mime))throw fail('GENERATED_OUTPUT_BYTES_REQUIRED');
   const mime=ownedBytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':ownedBytes[0]===255&&ownedBytes[1]===216&&ownedBytes[2]===255?'image/jpeg':null;
   if(mime!==terminal.mime)throw fail('GENERATED_OUTPUT_BYTES_REQUIRED');
   // Own all mutable inputs before either database await. Only native output
   // metadata can become a capability; a typed model proposal cannot mint it.
   const capturedScope=structuredClone(scope),proof=structuredClone(terminal),id=operationId;
   const bindSql='select local_sandbox.website_bind_generated_output_v2($1,$2,$3,$4::jsonb) state';
   const bindArgs=[capturedScope.accountId,id,instance,JSON.stringify(proof)];
   let binding;
   try{binding=recovery?{action:'stored',generationComplete:true,scope:recovery.claim.scope,payload:recovery.claim.payload,petReference:recovery.claim.review.petReference}:await query(bindSql,bindArgs);}
   catch(error){
    // The owned adapter has not opened a transaction or submitted this statement at connect.
    if(recovery||error?.pgQueryContract!=='wa-pg-query-v1'||error.safeKind!=='outcome_unknown'||error.stage!=='connect')throw error;
    await new Promise(resolve=>setTimeout(resolve,250));
    if(closed)throw error;
    binding=await query(bindSql,bindArgs);
   }
   const bound=structuredClone(binding);
   if(closed)throw fail('GENERATED_ARTIFACT_CLOSED');
   const objectMode=proof.inputMode==='object_without_reference_v1';
   const petMode=proof.inputMode==='pet_selected_reference_v1';
   if(bound?.action==='existing'||bound?.action==='output_orphaned')return Object.freeze({action:bound.action});
   if(bound?.action!=='stored'||bound.generationComplete!==true||!same(bound.scope,capturedScope)||bound.payload?.kind!==(petMode?'generated_pet_photo_v1':'generated_human_photo_v1')||bound.payload.contentOrigin!=='generated'||bound.payload.contentHash!==sha(ownedBytes)||bound.payload.byteLength!==ownedBytes.length||bound.payload.mime!==proof.mime||['generationId','workflowHash','graphHash','referenceHash'].some(k=>bound.payload[k]!==proof[k]))throw fail('GENERATED_NATIVE_OUTPUT_REQUIRED');
   if(objectMode
    ?bound.payload.inputMode!==proof.inputMode||bound.payload.referenceHash!==null||referenceBytes!==null||referenceMime!==null
    :petMode?bound.payload.inputMode!==proof.inputMode||referenceBytes===null
    :Object.hasOwn(proof,'inputMode')||Object.hasOwn(bound.payload,'inputMode'))throw fail('GENERATED_NATIVE_OUTPUT_REQUIRED');
   // The native bind records the actual completed generation first. Review
   // cannot create a completion, change its sealed caption or begin a send.
   let reviewAllowed=false,claim=null,reviewBytes=null,reviewReference=null;
   try{
    if(typeof reviewOutput!=='function'||(!objectMode&&(!ownedReference||ownedReference.length>5242880||sha(ownedReference)!==proof.referenceHash||!['image/png','image/jpeg'].includes(referenceMime))))throw fail('GENERATED_REVIEW_REQUIRED');
    const x=ownedExpectation;
    if(!x||Object.keys(x).sort().join(',')!==(objectMode?'clock,clockKnown,inFrame,inputMode,kind,operationId,scene,scope,subject,worldStateDigest':petMode?'clock,clockKnown,inFrame,inputMode,kind,operationId,petReference,scene,scope,worldStateDigest':'clock,clockKnown,inFrame,kind,operationId,scene,scope,worldStateDigest')||typeof x.inFrame!=='boolean'||x.kind!=='same_turn_generated_photo_expectation_v1'||x.operationId!==id||!same(x.scope,capturedScope)||typeof x.scene!=='string'||!x.scene.trim()||typeof x.clock!=='string'||typeof x.clockKnown!=='boolean'||!/^[a-f0-9]{64}$/.test(x.worldStateDigest||''))throw fail('GENERATED_REVIEW_CONTEXT_REQUIRED');
    if(objectMode&&(x.inFrame!==false||x.inputMode!==proof.inputMode||typeof x.subject!=='string'||!x.subject.trim()||
      !x.subject.isWellFormed()||Buffer.byteLength(x.subject)>2048))throw fail('GENERATED_REVIEW_CONTEXT_REQUIRED');
    if(petMode&&(x.inFrame!==true||x.inputMode!==proof.inputMode||x.petReference?.contentHash!==proof.referenceHash||
      !matchesPetPhotoReference(x.petReference,bound.petReference)))throw fail('GENERATED_REVIEW_CONTEXT_STALE');
    reviewBytes=Buffer.from(ownedBytes);reviewReference=objectMode?null:Buffer.from(ownedReference);claim=Object.freeze({kind:'native_generated_output_review_claim'});
    const captured={store,used:false,scope:capturedScope,operationId:id,bytes:reviewBytes,referenceBytes:reviewReference,mime:proof.mime,referenceMime,contentHash:proof.contentHash,referenceHash:proof.referenceHash,caption:bound.payload.caption,captionHash:sha(Buffer.from(bound.payload.caption,'utf8')),expectation:x,expectationHash:sha(Buffer.from(JSON.stringify(x),'utf8'))};
    captured.assertCurrent=async()=>{
     if(reviews.get(claim)!==captured||closed||recovery?.signal?.aborted)throw fail('GENERATED_REVIEW_CLAIM_REQUIRED');
     const current=await query('select local_sandbox.website_assert_generated_output_current_v1($1,$2,$3,$4,$5,$6) state',[capturedScope.accountId,id,workInstance,captured.contentHash,captured.captionHash,x.worldStateDigest]);
     if(current?.authorized!==true||!same(current.scope,capturedScope)||current.contentHash!==captured.contentHash||current.captionHash!==captured.captionHash||current.worldStateDigest!==x.worldStateDigest||current.inputMode!==x.inputMode||(petMode&&!matchesPetPhotoReference(x.petReference,current.petReference)))throw fail('GENERATED_REVIEW_CONTEXT_STALE');
     return true;
    };
    reviews.set(claim,captured);
    const assessment=await reviewOutput({source:store,claim});
    reviewAllowed=!closed&&captured.used&&assessment?.allowed===true&&assessment.contentHash===captured.contentHash&&assessment.captionHash===captured.captionHash&&assessment.expectationHash===captured.expectationHash;
    if(reviewAllowed)await captured.assertCurrent();
   }catch(e){reviewAllowed=false;/* no dispatch on absent, failed, unknown or mismatched review */
    const code=[e?.code,e?.message].find(x=>SAFE_REVIEW_CODES.has(x))||'GENERATED_REVIEW_UNCONFIRMED';
    try{console.log(JSON.stringify({event:'PUBLIC_GENERATED_PHOTO_REVIEW',phase:'withheld',operation:String(id).slice(0,8),code,sqlState:typeof e?.code==='string'&&/^[0-9A-Z]{5}$/.test(e.code)?e.code:null}));}catch(__wErr){__wLog('generated/ownedGeneratedPhotoArtifacts.cjs:48',__wErr);}
   }
   finally{if(claim)reviews.delete(claim);reviewBytes?.fill(0);reviewReference?.fill(0);}
   if(!reviewAllowed){
    // At this seam website_start_human_photo has never been called. Use its
    // existing owner-fenced cancellation; never manufacture a delivery receipt.
    const withheld=await query('select local_sandbox.website_cancel_human_photo($1,$2,$3) state',[capturedScope.accountId,id,workInstance]);
    return Object.freeze({action:'output_withheld',disposition:withheld?.status==='cancelled'?'cancelled':'unknown'});
   }
   // The review-only claim is revalidated in the SAME statement/transaction as
   // the original start function. Its account lock spans both; no JS gap grants send.
   if(recovery?.signal?.aborted)throw fail('GENERATED_RECOVERED_CLAIM_REQUIRED');
   const dispatch=structuredClone(recovery?await query(
    `with c as materialized (${recoverySql.replace(' state',' as r')}) select local_sandbox.website_start_human_photo($1,$2,(r->>'originalWorkerInstance')::uuid) state from c where r->>'action'='review_only' and r->'sendAuthorized'='false'::jsonb and r->'generationAuthorized'='false'::jsonb and r->'resourceReleaseAuthorized'='false'::jsonb and r->>'generationId'=$3::text and r->>'terminalDigest'=$4 and r->>'claimDigest'=$8 and r->>'originalWorkerInstance'=$9`,
    [...recovery.args,recovery.claim.claimDigest,workInstance]):await query('select local_sandbox.website_start_human_photo($1,$2,$3) state',[capturedScope.accountId,id,instance]));
   if(closed)throw fail('GENERATED_ARTIFACT_CLOSED');
   if(dispatch?.action!=='dispatch')return Object.freeze({action:'existing'});
   if(!same(dispatch.scope,capturedScope)||!same(dispatch.payload,bound.payload)||typeof dispatch.route?.serviceAccountRef!=='string'||typeof dispatch.route?.peerRef!=='string'||typeof dispatch.sendToken!=='string'||typeof dispatch.quotaAttempt!=='string'||typeof dispatch.dispatchToken!=='string')throw fail('GENERATED_NATIVE_DISPATCH_REQUIRED');
   const handle=Object.freeze({kind:'owned_generated_photo_artifact'});
   artifacts.set(handle,{store,bytes:Buffer.from(ownedBytes),taken:false,request:{scope:structuredClone(dispatch.scope),operationId:id,attemptId:dispatch.sendToken,route:structuredClone(dispatch.route),mediaPayload:structuredClone(dispatch.payload)},fence:{accountId:capturedScope.accountId,operationId:id,instance:workInstance,sendToken:dispatch.sendToken,quotaAttempt:dispatch.quotaAttempt,dispatchToken:dispatch.dispatchToken}});
   owned.add(handle);return Object.freeze({action:'dispatch',artifact:handle});
  }finally{ownedBytes?.fill(0);ownedReference?.fill(0);}
 }
 async function prepareRecoveredSend({scope,operationId,generationId,terminalDigest,recoveryEventId,originalMessage,referenceBytes,referenceMime,expectation,signal}={}){
  const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
  const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
  if(closed||!uuid(scope?.accountId)||!uuid(operationId)||!uuid(generationId)||!uuid(recoveryEventId)||!hex(terminalDigest)||signal?.aborted)throw fail('GENERATED_RECOVERED_CLAIM_REQUIRED');
  const capturedScope=structuredClone(scope),capturedMessage=structuredClone(originalMessage),capturedExpectation=structuredClone(expectation),capturedReference=Buffer.isBuffer(referenceBytes)?Buffer.from(referenceBytes):null,capturedReferenceMime=referenceMime;
  let bytes;try{
  const args=[capturedScope.accountId,operationId,generationId,terminalDigest,JSON.stringify(capturedScope),JSON.stringify(capturedMessage),recoveryEventId];
  const c=structuredClone(await query(recoverySql,args));
  const keys=['action','sendAuthorized','generationAuthorized','resourceReleaseAuthorized','recoveryEventId','claimDigest','originalWorkerInstance','generationId','quotaAttempt','terminalDigest','terminal','payload','scope','referencePayload','worldSnapshot','review','originalMessage','route'];
  if(closed||signal?.aborted||!c||Object.keys(c).length!==keys.length||keys.some(k=>!Object.hasOwn(c,k))||c.action!=='review_only'||c.sendAuthorized!==false||c.generationAuthorized!==false||c.resourceReleaseAuthorized!==false||c.recoveryEventId!==recoveryEventId||c.generationId!==generationId||c.terminalDigest!==terminalDigest||!hex(c.claimDigest)||!uuid(c.originalWorkerInstance)||!uuid(c.quotaAttempt)||!same(c.scope,capturedScope)||!same(c.originalMessage,capturedMessage)||c.terminal?.generationId!==generationId||c.review?.authorized!==true||c.review.contentHash!==c.terminal.contentHash||c.worldSnapshot?.stateDigest!==capturedExpectation?.worldStateDigest||!same(c.review.scope,capturedScope))throw fail('GENERATED_RECOVERED_CLAIM_REQUIRED');
   bytes=await readCompletedOutput({terminal:c.terminal,signal});
   if(closed||signal?.aborted)throw fail('GENERATED_RECOVERED_CLAIM_REQUIRED');
   return await prepareSend({scope:capturedScope,operationId,terminal:c.terminal,bytes,referenceBytes:capturedReference,referenceMime:capturedReferenceMime,expectation:capturedExpectation},{claim:c,args,signal});
  }finally{bytes?.fill(0);capturedReference?.fill(0);}
 }
 store=Object.freeze({reviewAvailable:()=>!closed && typeof reviewOutput==='function',prepareRecoveredSend(input){const work=prepareRecoveredSend(input);jobs.add(work);work.then(()=>jobs.delete(work),()=>jobs.delete(work));return work;},prepareSend(input){const work=prepareSend(input);jobs.add(work);work.then(()=>jobs.delete(work),()=>jobs.delete(work));return work;},
  fence(handle){const a=artifacts.get(handle);if(a?.store!==store)throw fail('GENERATED_ORIGINAL_ARTIFACT_REQUIRED');return structuredClone(a.fence);},
  release(handle){const a=artifacts.get(handle);if(a?.store===store){a.bytes.fill(0);artifacts.delete(handle);owned.delete(handle);}},
  async close(){closed=true;await Promise.allSettled([...jobs]);for(const h of owned){artifacts.get(h)?.bytes.fill(0);artifacts.delete(h);}owned.clear();}});
 stores.add(store);return store;
}
function takeGeneratedPhotoArtifact(store,handle){const a=artifacts.get(handle);if(!stores.has(store)||a?.store!==store||a.taken)throw fail('GENERATED_ORIGINAL_ARTIFACT_REQUIRED');a.taken=true;return{request:structuredClone(a.request),bytes:Buffer.from(a.bytes)};}
function takeGeneratedReviewClaim(store,claim){
 const r=reviews.get(claim);if(!stores.has(store)||r?.store!==store||r.used)throw fail('GENERATED_REVIEW_CLAIM_REQUIRED');r.used=true;
 const {store:ignored,used,assertCurrent,...copy}=r;return{...structuredClone({...copy,bytes:undefined,referenceBytes:undefined}),assertCurrent,bytes:Buffer.from(r.bytes),referenceBytes:r.referenceBytes===null?null:Buffer.from(r.referenceBytes)};
}
module.exports={createGeneratedPhotoArtifacts,takeGeneratedPhotoArtifact,takeGeneratedReviewClaim,isGeneratedPhotoArtifacts:x=>stores.has(x)};
