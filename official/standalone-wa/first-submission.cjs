'use strict';
const {createHash}=require('node:crypto');
const {isDeepStrictEqual:same}=require('node:util');
const {matchesInput}=require('./input-contract.cjs');
const {assembleGraph,assertTemplate,hash}=require('./protected-photo-inputs.cjs');
const hex=s=>typeof s==='string' && /^[a-f0-9]{64}$/.test(s);
function need(ok,why){if(!ok)throw Error(why);}
const version='nana_photo_execution_record_v2';

// Called at the trusted decision writer, with the original SDK event, not an inbound recipe.
// Two-phase: the recipe.workflow is the PLAN template, not the filled graph. graphHash is
// not required here; it is assembled after website_prepare_generated_photo_v2 assigns the
// real generationId.
function newRecord(event,r,c,log){
  need(event.scope?.operationId===r.op && event.id===r.inbound && event.account===r.account &&
    event.scope.peer===r.recipient && r.origin==='requested' && c.account===r.account &&
    c.operationId===r.op && c.inbound===r.inbound && c.recipient===r.recipient &&
    c.scope?.accountId===r.account && c.scope.characterId===r.character && c.scope.epoch===r.epoch &&
    same(event.scope.scope,c.scope) && same(c.scope,c.expectation?.scope) &&
    c.expectation.operationId===r.op && c.world?.stateDigest===c.expectation.worldStateDigest &&
    hex(c.world.stateDigest) && hex(c.proposalDigest) && hex(c.workflowHash) &&
    !Object.hasOwn(c,'graphHash') && r.outputNode==='8' &&
    typeof c.generationPrompt==='string' && c.generationPrompt.trim() && c.generationPrompt.isWellFormed() &&
    event.scope.binding?.serviceAccountRef && event.scope.binding.peerRef===r.recipient,'ORIGINAL_ORDER_MISMATCH');
  need(!Object.hasOwn(c,'referencePayload') && (c.inputMode==='object_without_reference_v1'
    ? c.referenceIdentity===null && c.referenceMime===null && c.referenceLength===null
    : matchesInput({...c,referencePayload:c.referenceIdentity},c.inputMode?{inputMode:c.inputMode}:{}) && !Object.hasOwn(c.referenceIdentity,'photoInputDigest')),
    'ORIGINAL_REFERENCE_SELECTION_REQUIRED');
  assertTemplate(r.workflow,c.workflowHash);
  need(log?.operationId===r.op && log.account===r.account && log.inbound===r.inbound &&
    typeof log.name==='string' && log.name.length && (c.originalReply?.kind==='requested_pet_photo_v1'
      ? log.kind==='openai_completion_v1' && hex(log.completionSha256) : hex(log.digest)) &&
    Number.isFinite(Date.parse(log.startedAt)) && Date.parse(log.completedAt)>=Date.parse(log.startedAt),
    'MODEL_CALL_RECORD_MISMATCH');
  // Select context fields explicitly. The original accepted reply is retained; raw inbound chat and image bytes are not copied.
  // graphHash is omitted at decision; it is stored on the record at the prepared stage.
  const context={};
  for(const k of ['instance','scope','expectation','referenceMime','referenceLength','referenceIdentity',
    'world','proposalDigest','originalReply','workflowHash','inputMode','generationPrompt','negativePrompt'])if(Object.hasOwn(c,k))context[k]=c[k];
  need(typeof context.instance==='string' && context.instance,'ORIGINAL_WORKER_REQUIRED');
  return structuredClone({version,phase:'decision',op:r.op,account:r.account,inbound:r.inbound,
    recipient:r.recipient,service:event.scope.binding.serviceAccountRef,binding:event.scope.binding,context,model:log});
}

function adapter({queue,query,comfy,assertOwner,readReference,clock=()=>new Date().toISOString()}){
  function record(r){
    const row=queue.read(r.op);
    need(row && row.account===r.account && row.inbound===r.inbound && same(JSON.parse(row.recipe),r),'ORIGINAL_QUEUE_MISMATCH');
    const rec=JSON.parse(row.record_v2??'null');
    need(rec?.version===version && rec.op===r.op && rec.account===r.account && rec.inbound===r.inbound,'ORIGINAL_RECORD_REQUIRED');
    return rec;
  }
  function stage(r,before,next,fields){
    const value={...before,...fields,phase:next};
    need(queue.advanceRecord(r,before,value),'RECORD_ALREADY_ADVANCED');
    return value;
  }
  async function submitFresh(r){
    let s=record(r);
    need(s.phase==='decision' && queue.read(r.op).phase==='submit_intent','ORIGINAL_FIRST_CLAIM_REQUIRED');
    const c=s.context;
    await assertOwner(c.instance);
    s=stage(r,s,'preparing',{prepareRequestedAt:clock()});
    const p=await query('select local_sandbox.website_prepare_generated_photo_v2($1,$2,$3,$4,$5,$6,$7) state',
      [r.account,r.op,c.instance,c.proposalDigest,c.workflowHash,c.referenceMime,c.referenceLength]);
    need(p?.action==='prepared' && typeof p.generationId==='string' && p.generationId && p.generationId.isWellFormed() &&
      hex(p.requestDigest) &&
      same(p.scope,c.scope) && p.route?.peerRef===r.recipient && p.route.serviceAccountRef===s.service &&
      p.route.bindingId===s.binding.bindingId && String(p.route.bindingVersion)===String(s.binding.bindingVersion) &&
      same(p.worldSnapshot,c.world),'PREPARE_UNCONFIRMED');
    const ref=p.referencePayload;
    if(Object.hasOwn(c,'referenceIdentity')){
      if(c.referenceIdentity===null)need(ref===null,'PREPARE_REFERENCE_MISMATCH');
      else if(c.inputMode==='pet_selected_reference_v1')need(same(ref,c.referenceIdentity),'PREPARE_REFERENCE_MISMATCH');
      else {
        const {photoInputDigest,...actual}=ref??{};
        need(photoInputDigest===p.requestDigest && same(actual,c.referenceIdentity),'PREPARE_REFERENCE_MISMATCH');
      }
    }else need(same(ref,c.referencePayload),'PREPARE_REFERENCE_MISMATCH');
    const preparedContext={...c,referencePayload:ref};
    need(matchesInput(preparedContext,p),'PREPARE_UNCONFIRMED');
    const referenceFree=c.inputMode==='object_without_reference_v1';
    const assembled=assembleGraph({template:r.workflow,workflowHash:c.workflowHash,generationPrompt:c.generationPrompt,
      negativePrompt:c.negativePrompt,wireReference:referenceFree?false:c.expectation?.inFrame!==false,
      referenceMime:c.referenceMime,inputMode:c.inputMode},p.generationId);
    need(assembled.outputNode===r.outputNode,'ORIGINAL_OUTPUT_NODE_MISMATCH');
    s=stage(r,s,'prepared',{generationId:p.generationId,requestDigest:p.requestDigest,route:p.route,context:preparedContext,
      referenceHash:ref?.contentHash??null,preparedReadAt:clock(),
      filledGraph:assembled.graph,graphHash:assembled.graphHash});
    await assertOwner(c.instance);
    const start=await query('select local_sandbox.website_start_generated_photo_v2($1,$2,$3,$4,$5) state',
      [r.account,r.op,c.instance,s.generationId,s.graphHash]);
    need(start?.authorized===true && start.generationId===s.generationId && start.graphHash===s.graphHash &&
      start.workflowHash===c.workflowHash && start.referenceHash===s.referenceHash && same(start.worldSnapshot,c.world) &&
      matchesInput(preparedContext,start),'START_UNCONFIRMED');
    await assertOwner(c.instance);
    s=stage(r,s,'submit_intent',{startReadAt:clock()});
    let reference=null, id;
    try {
      if(!referenceFree){
        reference=await readReference(c.scope,p.referencePayload,r.op,c.expectation.petReference);
        need(Buffer.isBuffer(reference) && reference.length===c.referenceLength &&
          hash(reference)===s.referenceHash,'REFERENCE_BYTES_CHANGED');
      }
      await assertOwner(c.instance);
      id=await comfy.submit(r,s.generationId,s.filledGraph,reference,c.referenceMime);
    } finally { reference?.fill(0); }
    need(id===s.generationId,'ORIGINAL_PROMPT_UNCONFIRMED');
    s=stage(r,s,'prompt_received',{prompt:id,promptReadAt:clock()});
    const note=await query('select local_sandbox.website_note_generated_job_v2($1,$2,$3,$4,$5) state',
      [r.account,r.op,c.instance,s.generationId,id]);
    need(note?.recorded===true,'NOTE_UNCONFIRMED');
    stage(r,s,'noted',{noteReadAt:clock()});
    return id;
  }
  async function readFreshOutput(r,id){
    const s=record(r),c=s.context;
    if(!['noted','output'].includes(s.phase) || !id || id!==s.prompt || id!==s.generationId)return null;
    await assertOwner(c.instance);
    const h=await comfy.history(r,id,s.filledGraph);
    if(!h)return null;
    const b=h.bytes;
    need(h.prompt===id && Buffer.isBuffer(b) && b.length && b.length<=5242880,'ORIGINAL_IMAGE_INVALID');
    const mime=b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':
      b.length>=3 && b[0]===255 && b[1]===216 && b[2]===255?'image/jpeg':null;
    need(mime,'ORIGINAL_IMAGE_MIME_INVALID');
    const terminal={purpose:'website_comfy_owned_terminal_v1',generationId:id,promptId:id,workflowHash:c.workflowHash,
      graphHash:s.graphHash,referenceHash:s.referenceHash,contentHash:hash(b),byteLength:b.length,mime,status:'success',completed:true};
    if(Object.hasOwn(c,'inputMode'))terminal.inputMode=c.inputMode;
    if(s.phase==='output'){
      need(same(s.terminal,terminal) && same(s.output,h.output),'ORIGINAL_OUTPUT_CHANGED');
    }else stage(r,s,'output',{terminal,output:h.output,completedAt:h.completedAt,historyReadAt:clock()});
    return {prompt:id,bytes:b};
  }
  return {submitFresh,readFreshOutput,record};
}
module.exports={adapter,newRecord,hash,need,version};
