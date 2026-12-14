'use strict';
const {adapter,newRecord,hash,need,version}=require('./first-submission.cjs');
const {recordComfy}=require('./record-comfy.cjs');
const {reviewLocalClaim}=require('./review-claim.cjs');
const {takeReplyCall}=require('./worker/media/r3/replyCallRecord.cjs');

// Only openFresh binds this production record reviewer and its verified store.
const peerOwners = new WeakMap();

// Dependencies come directly from the protected worker's composition root. The existing
// SDK lease and native artifact/transport checks keep their original owners.
function compose({store,signal,identity,queue,photoInputs,artifactApi,comfy=recordComfy()}){
  const enrollment=globalThis[Symbol.for('nana.wa.producer.enrollment')];
  const query=(sql,args)=>store.authority.query(sql,args);
  async function owner(instance){
    need(!signal.aborted && instance===identity.instance &&
      enrollment===globalThis[Symbol.for('nana.wa.producer.enrollment')],'ORIGINAL_WORKER_CHANGED');
    await photoInputs.assertCurrentWorker(instance);
    need(!signal.aborted && enrollment===globalThis[Symbol.for('nana.wa.producer.enrollment')],'ORIGINAL_WORKER_CHANGED');
  }
  const exec=adapter({queue,query,comfy,assertOwner:owner,readReference:photoInputs.readReference});
  const artifacts=artifactApi.createGeneratedPhotoArtifacts({instance:identity.instance,query,async reviewOutput(args){
    const c=artifactApi.takeGeneratedReviewClaim(artifacts,args.claim);
    try{
      const job=queue.read(c.operationId), r=JSON.parse(job.recipe), s=exec.record(r);
      need(s.phase==='output' && args.source===artifacts,'ORIGINAL_OUTPUT_REQUIRED');
      const first={...s.context,operationId:r.op,generationId:s.generationId,prompt:s.prompt,referenceHash:s.referenceHash,graphHash:s.graphHash};
      const result=await reviewLocalClaim(args,first,s.terminal,()=>c);
      const next={...s,review:{caption:c.caption,captionHash:c.captionHash,expectationHash:c.expectationHash}};
      need(queue.advanceRecord(r,s,next),'ORIGINAL_REVIEW_CHANGED');
      return result;
    }finally{c.bytes?.fill(0);c.referenceBytes?.fill(0);}
  }});
  async function decide(event){
    await owner(identity.instance);
    const raw=await require('./protected-photo-inputs.cjs').planOriginal(event);
    if(raw==null)return null;
    need(raw.context?.instance===identity.instance,'ORIGINAL_WORKER_CHANGED');
    return {recipe:raw.recipe,initialRecord:newRecord(event,raw.recipe,raw.context,raw.modelLog??await takeReplyCall(event))};
  }
  function plantProactiveOutput(r, record) {
    need(r?.origin === 'proactive', 'PROACTIVE_QUEUE_ORIGIN_REQUIRED');
    need(record?.version === version && record.phase === 'output' &&
      record.op === r.op && record.account === r.account && record.inbound === r.inbound,
      'PROACTIVE_OUTPUT_RECORD_REQUIRED');
    need(typeof record.prompt === 'string' && record.prompt &&
      record.prompt === record.generationId &&
      record.terminal?.completed === true && record.terminal.status === 'success' &&
      typeof record.terminal.contentHash === 'string' && record.output,
      'PROACTIVE_OUTPUT_TERMINAL_REQUIRED');
    need(typeof record.context?.instance === 'string' && record.context.instance &&
      record.context.scope && record.context.expectation &&
      typeof record.context.workflowHash === 'string' && record.context.workflowHash,
      'PROACTIVE_OUTPUT_CONTEXT_REQUIRED');
    return queue.plantProactiveOutput(r, record);
  }
  async function reviewFreshOutput(r,bytes,digest,prompt){
    const s=exec.record(r), c=s.context;
    await owner(c.instance);
    need(s.phase==='output' && s.prompt===prompt && s.terminal.contentHash===digest &&
      Buffer.isBuffer(bytes) && hash(bytes)===digest,'ORIGINAL_REVIEW_MISMATCH');
    const ref=s.referenceHash===null?null:await photoInputs.readReference(c.scope,c.referencePayload,r.op,c.expectation.petReference);
    try {
      need(s.referenceHash===null || Buffer.isBuffer(ref)&&hash(ref)===s.referenceHash,'REFERENCE_BYTES_CHANGED');
      const result=await artifacts.prepareSend({scope:c.scope,operationId:r.op,bytes,terminal:s.terminal,
        referenceBytes:ref,referenceMime:c.referenceMime,expectation:c.expectation});
      if(result?.action!=='dispatch')return {output:{allowed:false}};
      try{
        const reviewed=exec.record(r).review, f=artifacts.fence(result.artifact);
        need(reviewed && f.operationId===r.op && f.accountId===r.account && f.instance===c.instance,'ORIGINAL_NATIVE_FENCE_CHANGED');
        return {artifact:result.artifact,generationId:s.generationId,output:{allowed:true,operationId:r.op,
          recipient:r.recipient,prompt,scope:c.scope,contentHash:digest,caption:reviewed.caption,
          worldStateDigest:c.world.stateDigest,...(c.inputMode?{inputMode:c.inputMode}:{}),
          ...(c.expectation.petReference?{petReference:c.expectation.petReference}:{})}};
      }catch(err){artifacts.release(result.artifact);throw err;}
    }finally{ref?.fill(0);}
  }
  return {enrollment,bridgeKeyId:enrollment.enrollment.bridgeKeyId,freshQueueFile:photoInputs.freshQueueFile,
    artifacts,decide,submitFresh:exec.submitFresh,readFreshOutput:exec.readFreshOutput,plantProactiveOutput,reviewFreshOutput,
    async current(r){const s=exec.record(r);await owner(s.context.instance);return photoInputs.currentOriginal(r,s.context);},
    close:()=>artifacts.close()};
}
function openFresh(options){
  const {store, signal, identity, photoInputs} = options;
  const artifactApi = require('./worker/generated/ownedGeneratedPhotoArtifacts.cjs');
  const native = compose({...options, artifactApi});
  const signed = native.enrollment;
  const owner = Object.freeze({
    store, instance: identity.instance, serviceAccountRef: signed.enrollment.serviceAccountRef,
    assertCurrent: () => photoInputs.assertCurrentWorker(identity.instance),
    reviewReady: () => peerOwners.has(native) && !signal.aborted &&
      signed === globalThis[Symbol.for('nana.wa.producer.enrollment')] &&
      signed.enrollment.workerInstance === identity.instance &&
      artifactApi.isGeneratedPhotoArtifacts(native.artifacts) && native.artifacts.reviewAvailable()
  });
  const close = native.close;
  native.close = () => { peerOwners.delete(native); return close(); };
  peerOwners.set(native, owner);
  return Object.freeze(native);
}
module.exports={compose,openFresh,recordOwnerFor:native=>peerOwners.get(native)};
