'use strict';const {logCaught:__wLog,prefix8,classify}=require('../errorTaxonomy.cjs');
const {randomUUID,createHash}=require('node:crypto');
const {createReferencePhotoSource,readPhotoArtifact}=require('../media/photo/referencePhotoSource.cjs');
const {createGeneratedPhotoArtifacts}=require('./ownedGeneratedPhotoArtifacts.cjs');
const {createRealGeneratedPhotoSender}=require('./realGeneratedPhotoSender.cjs');
const {createOwnedComfyPhotoClient}=require('./ownedComfyPhotoClient.cjs');
const {isComfyOwnedLeaseProvider}=require('./comfyOwnedLeaseProvider.cjs');
const {isGeneratedPhotoReviewResources}=require('./generatedPhotoReviewResources.cjs');
const W=require('../world/worldProtocol.cjs'),{isDeepStrictEqual}=require('node:util');
const {compileGeneratedPhotoNegative}=require('../media/r3/photoScene.cjs');
const {capturePetPhotoReference,matchesPetPhotoReference}=require('../media/photo/petPhotoReference.cjs');
const {createPhotoClock}=require('../proactive/v43PhotoClock.cjs');
const runtimes=new WeakSet(),fail=(c,execution='unknown')=>Object.assign(Error(c),{code:c,execution});
const sha256=v=>createHash('sha256').update(v,'utf8').digest('hex'),hex64=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function appearanceReader(query, instance, available) {
 return async function readAppearancePrompt({scope}={}){
  if(!available()||typeof scope?.accountId!=='string')throw fail('GENERATED_APPEARANCE_PROMPT_REQUIRED','not_started');
  const r=await query('select local_sandbox.website_read_generated_appearance_prompt_v2($1,$2) state',[scope.accountId,instance]);
  const text=typeof r?.appearancePrompt==='string'&&r.appearancePrompt.isWellFormed()?r.appearancePrompt.trim():'';
  const sourceKind=r.sourceKind==='gallery'||(r.galleryId&&!r.assetId)?'gallery':r.sourceKind==='upload'||r.assetId?'upload':null;
  if(r?.action!=='read'||!text||!hex64(r.promptSha256)||sha256(r.appearancePrompt)!==r.promptSha256||!hex64(r.contentHash)||!Number.isInteger(r.imageVersion)||(sourceKind==='upload'&&typeof r.assetId!=='string')||(sourceKind==='gallery'&&typeof r.galleryId!=='string')||!sourceKind)throw fail('GENERATED_APPEARANCE_PROMPT_REQUIRED','not_started');
  return Object.freeze({appearancePrompt:r.appearancePrompt,promptSha256:r.promptSha256,promptId:r.promptId,assetId:r.assetId||null,galleryAssetId:r.galleryId||null,contentHash:r.contentHash,imageVersion:r.imageVersion,sourceKind});
 };
}
 function queuedSeed(inputs, input){
  if(input.inputMode==='object_without_reference_v1')return {mime:null,byteLength:null};
  if(input.inputMode==='pet_selected_reference_v1'){
   const reference=capturePetPhotoReference({published:input.petContext?.published,reference:input.petContext?.reference,scope:input.scope});
   return inputs.seedPet(reference);
  }
  return inputs.seed(input.selectedImage.selection);
 }

// Planning peer for the existing record sender. Only the canonical module brands it.
function createRecordGeneratedPhotoPeer({native, approvedPeer, galleryRoot, serviceCurrent, driveRespond=null}) {
  const {recordOwnerFor} = require('../../standalone-native-generation.cjs');
  const owner = recordOwnerFor(native);
  const config = require('./generatedConfiguration.cjs').readGeneratedConfiguration();
  if (!owner || !config) throw fail('GENERATED_RUNTIME_REQUIRED', 'not_started');
  const {assertTemplate} = require('../../protected-photo-inputs.cjs');
  const workflowHash = config.workflowHash;
  const template = assertTemplate(config.workflow, workflowHash);
  const {store, instance, serviceAccountRef} = owner;
  const query = (sql, args) => store.authority.query(sql, args);
  const inputs = createReferencePhotoSource({
    instance, galleryRoot, catalog: require('../vendor/dog-registry-review/data/public-catalogs.json'),
    query: (_sql, args) => query('select local_sandbox.website_read_generated_reference_v2($1,$2,$3) state', args)
  });
  let closed = false, publishedScope = null, revision = 0;
  const available = () => !closed && serviceCurrent() === true && owner.reviewReady();
  const offerReady = () => publishedScope !== null && available();
  const canStartForScope = scope => offerReady() && isDeepStrictEqual(scope, publishedScope);
  const readAppearance = appearanceReader(query, instance, offerReady);
  const peer = Object.freeze({
    async publish(turn = {}) {
      const request = ++revision;
      publishedScope = null;
      if (!available()) return false;
      await owner.assertCurrent();
      const {scope, route, operationId} = turn;
      const bound = {serviceAccountRef, peerRef: approvedPeer, operationId};
      if (route) Object.assign(bound, {bindingId: route.bindingId, bindingVersion: route.bindingVersion, scope});
      const current = store.appearance.project(await store.authority.resolve(bound), scope ?? {});
      if (!available() || request !== revision || !current.scope?.accountId ||
          current.route?.peerRef !== approvedPeer || current.route.serviceAccountRef !== serviceAccountRef ||
          (scope && !isDeepStrictEqual(scope, current.scope)) ||
          (route && (route.bindingId !== current.route.bindingId || route.bindingVersion !== current.route.bindingVersion))) return false;
      const result = await query('select local_sandbox.website_publish_generated_runtime_v2($1,$2,$3) state',
        [instance, serviceAccountRef, workflowHash]);
      await owner.assertCurrent();
      if (request !== revision || !available() || result?.registered !== true) return false;
      publishedScope = structuredClone(current.scope);
      return true;
    },
    inspect: () => ({closed, offerReady: offerReady()}),
    canStartForScope,
    async readAppearancePrompt({scope}) {
      if (!canStartForScope(scope)) throw fail('GENERATED_APPEARANCE_PROMPT_REQUIRED','not_started');
      const binding = await readAppearance({scope});
      if (!canStartForScope(scope)) throw fail('GENERATED_CONTEXT_STALE','not_started');
      return binding;
    },
    readQueuedSeed(input) { return queuedSeed(inputs, input); },
    readRecordTemplate() { return {template: structuredClone(template), workflowHash}; },
    async respond(input, deliveryFence, source) {
      // Proactive runConvertedPhoto requires respond(). User-requested photos keep using
      // recordDestination -> native queue and do not call this method.
      if (typeof driveRespond !== 'function') {
        throw Object.assign(Error('PHOTO_RUNTIME_REQUIRED'), {code:'PHOTO_RUNTIME_REQUIRED', execution:'not_started'});
      }
      if (closed || serviceCurrent() !== true) {
        throw Object.assign(Error('GENERATED_RUNTIME_BUSY'), {code:'GENERATED_RUNTIME_BUSY', execution:'not_started'});
      }
      return driveRespond({
        input, deliveryFence, source,
        query, instance, serviceAccountRef, approvedPeer,
        inputs, template, workflowHash, native,
        serviceCurrent, readPhotoArtifact,
        seedFor: (x) => queuedSeed(inputs, x),
      });
    },
    async close() {
      if (closed) return;
      closed = true;
      publishedScope = null;
      await inputs.close();
    }
  });
  runtimes.add(peer);
  return peer;
}

function createGeneratedPhotoRuntime({query,instance,catalog,galleryRoot,workflow,workflowHash,leaseProvider,client,MessageMedia,serviceAccountRef,approvedPeer,serviceCurrent,onSafeDecision,onSdkHung=null,onSdkPromise=null,producerEnrollment,fetchFn,ackWaitMs,reviewResources,enqueueGeneration,photoIngress}={}){
 if(typeof query!=='function'||!isComfyOwnedLeaseProvider(leaseProvider)||typeof serviceCurrent!=='function'||typeof enqueueGeneration!=='function')throw fail('GENERATED_RUNTIME_REQUIRED');
 const photoClock=createPhotoClock();
 let receiptObservationsSealed=false;
 const receiptJournal=require('./photoReceiptJournal.cjs').createPhotoReceiptJournal(),receiptHandles=new Map(),receiptObservationWork=new Set();
 function receiptHandleFor(request){
  const h=receiptHandles.get(request.operationId);if(!h)throw fail('PHOTO_JOURNAL_ORIGINAL_REQUEST_REQUIRED');
  const b=receiptJournal.bindingOf(h);
  if(b.operationId!==request.operationId||b.sendToken!==request.attemptId||b.accountId!==request.scope?.accountId||b.serviceAccountRef!==request.route?.serviceAccountRef||b.peerRef!==request.route?.peerRef||b.contentHash!==request.mediaPayload?.contentHash)throw fail('PHOTO_JOURNAL_ORIGINAL_REQUEST_REQUIRED');
  return h;
 }
 async function flushReceiptEvidence(h){
  const b=receiptJournal.bindingOf(h);
  for(const proof of receiptJournal.pendingEvidence(h)){
   const r=await query('select local_sandbox.website_record_photo_delivery_evidence_v1($1,$2,$3,$4,$5,$6::jsonb) state',[b.accountId,b.operationId,b.originalWorker,b.quotaAttempt,b.dispatchToken,JSON.stringify(proof)]);
   receiptJournal.markEvidenceRecorded(h,proof,r);
  }
 }
 function persistObservedReceipt(h){
  const work=receiptJournal.serialize(h,async()=>{await flushReceiptEvidence(h);await recordSdkTerminal(h);}).catch(error=>__wLog('photo_receipt_observation_persist',error));
  receiptObservationWork.add(work);work.finally(()=>receiptObservationWork.delete(work));
 }
 async function recordSdkTerminal(h){
  const proof=receiptJournal.sdkTerminalProof(h);if(!proof)return;
  const b=receiptJournal.bindingOf(h),r=await query('select local_sandbox.website_record_photo_sdk_terminal_v1($1,$2,$3,$4,$5,$6::jsonb) state',[b.accountId,b.operationId,b.originalWorker,b.quotaAttempt,b.dispatchToken,JSON.stringify(proof)]);
  if(r?.recorded===true&&r.eventId===proof.eventId&&r.sdkPromiseSettled===true&&r.deliveryProven===false)receiptJournal.markSdkTerminalRecorded(h,proof.eventId);
  else if(r?.recorded!==false||r.reason!=='native_unknown_required')throw fail('PHOTO_JOURNAL_SDK_TERMINAL_UNCONFIRMED');
 }
 const inputs=createReferencePhotoSource({instance,catalog,galleryRoot,query:(sql,args)=>{if(!sql.includes('website_read_human_photo_private'))throw fail('GENERATED_REFERENCE_QUERY_REQUIRED');return query('select local_sandbox.website_read_generated_reference_v2($1,$2,$3) state',args);}});
 const canReview=()=>isGeneratedPhotoReviewResources(reviewResources)&&reviewResources.inspect().ready;
 // APPEARANCE-SOL 20261111: the stored identity description for the current reference imageVersion (S3). Callers read it before
 // compiling the scene; respond() re-binds it to the prepared reference. Missing -> GENERATED_APPEARANCE_PROMPT_REQUIRED (not_started).
 const readAppearancePrompt = appearanceReader(query, instance, () => !closed);
 async function readPetReference({scope,published}={}){
  if(closed||typeof scope?.accountId!=='string')throw fail('PET_PHOTO_REFERENCE_STALE','not_started');
  const r=await query('select local_sandbox.website_read_generated_pet_reference_v1($1,$2,$3::jsonb) state',[scope.accountId,instance,JSON.stringify(scope)]);
  if(r?.action!=='read')throw fail('PET_PHOTO_REFERENCE_STALE','not_started');
  return capturePetPhotoReference({scope,published,reference:r.reference});
 }
 function assertAppearanceBinding(captured){const b=captured.appearanceBinding;if(!b||typeof b.appearancePrompt!=='string'||!b.appearancePrompt.trim()||sha256(b.appearancePrompt)!==b.promptSha256||typeof captured.generationPrompt!=='string'||(captured.publicationExpectation?.inFrame!==false&&!captured.generationPrompt.includes(b.appearancePrompt.trim())))throw fail('GENERATED_APPEARANCE_PROMPT_REQUIRED','not_started');return b;}/* NONSELFIE 20261112: the stored description is still required; a not-in-frame photo does not carry it in its prompt. */
 const artifacts=createGeneratedPhotoArtifacts({query,instance,reviewOutput:args=>{if(!canReview())throw fail('GENERATED_REVIEW_UNAVAILABLE','not_started');return reviewResources.review(args);}}),generator=createOwnedComfyPhotoClient({workflow,workflowHash,timeoutMs:540000,...(fetchFn?{fetchFn}:{})});
 let closed=false,busy=false,registered=false,recoveryRunning=false;const jobs=new Set(),deliveryFences=new Map(),publicationExpectations=new Map(),executionOwners=new Map();
 const sender=createRealGeneratedPhotoSender({client,MessageMedia,source:artifacts,serviceAccountRef,approvedPeer,onSafeDecision,onSdkHung,onSdkPromise,canSubmit:()=>!receiptObservationsSealed&&!closed&&serviceCurrent(),receiptObserver:{
  sdkCallReturned(request,value){if(receiptObservationsSealed)return;const h=receiptHandleFor(request);receiptJournal.stageSdkResolved(h,value);persistObservedReceipt(h);},
  sdkReturned(request,value){if(receiptObservationsSealed)return;const h=receiptHandleFor(request);receiptJournal.stageSdkReturned(h,value);persistObservedReceipt(h);},
  sdkRejected(request){if(receiptObservationsSealed)return;const h=receiptHandleFor(request);receiptJournal.stageSdkRejected(h);persistObservedReceipt(h);},
  ack(request,value){if(receiptObservationsSealed)return;const h=receiptHandleFor(request);receiptJournal.stageAck(h,value);persistObservedReceipt(h);},
 },...(ackWaitMs?{ackWaitMs}:{}),beforePart:async(request,ordinal)=>{
  const deliveryFence=deliveryFences.get(request.operationId);if(!deliveryFences.has(request.operationId))throw fail('GENERATED_SEND_SCOPE_STALE');deliveryFence?.assertCurrent();if(receiptObservationsSealed||closed||!serviceCurrent()||ordinal!==1)throw fail('GENERATED_SEND_SCOPE_STALE');
  const owner=executionOwners.get(request.operationId);if(typeof owner!=='string')throw fail('GENERATED_SEND_SCOPE_STALE');
  const r=await query('select local_sandbox.website_assert_human_photo_send($1,$2,$3,$4,$5) state',[request.scope.accountId,request.operationId,owner,request.attemptId,request.mediaPayload.contentHash]);
  const expected=publicationExpectations.get(request.operationId);if(!expected||request.mediaPayload.inputMode!==expected.inputMode)throw fail('GENERATED_REVIEW_CONTEXT_STALE');const current=await query('select local_sandbox.website_assert_generated_output_current_v1($1,$2,$3,$4,$5,$6) state',[request.scope.accountId,request.operationId,owner,request.mediaPayload.contentHash,createHash('sha256').update(request.mediaPayload.caption,'utf8').digest('hex'),expected.worldStateDigest]);
  deliveryFence?.assertCurrent();if(current?.authorized!==true||current.contentHash!==request.mediaPayload.contentHash||current.worldStateDigest!==expected.worldStateDigest||current.inputMode!==expected.inputMode||(expected.inputMode==='pet_selected_reference_v1'&&!matchesPetPhotoReference(expected.petReference,current.petReference)))throw fail('GENERATED_REVIEW_CONTEXT_STALE');
  deliveryFence?.assertCurrent();if(receiptObservationsSealed||closed||!serviceCurrent()||r?.action!=='send_authorized')throw fail('GENERATED_SEND_SCOPE_STALE');
 }});
 const read=input=>query('select local_sandbox.website_read_human_photo($1,$2,$3::jsonb) state',[input.scope.accountId,input.operationId,JSON.stringify(input.message)]);
 async function respond(input,deliveryFence,dispatched,recovery=null){
  const workInstance=recovery?recovery.claim.originalWorkerInstance:instance;
  const referenceSource=recovery?createReferencePhotoSource({instance:workInstance,catalog,galleryRoot,query:(sql,args)=>{if(!sql.includes('website_read_human_photo_private'))throw fail('GENERATED_REFERENCE_QUERY_REQUIRED');return query('select local_sandbox.website_read_generated_reference_v2($1,$2,$3) state',args);}}):inputs;
  deliveryFence?.assertCurrent();
  if(receiptObservationsSealed||closed||busy||!serviceCurrent()||(!recovery&&!(dispatched?leaseProvider.owns(dispatched.lease):leaseProvider.inspect().ready))||!sender.inspect().ready||!canReview()||typeof input?.scope?.accountId!=='string')throw fail('GENERATED_RUNTIME_BUSY','not_started');
  /* pp-v1 photoconvert 20261111: a function cannot be structuredClone'd (DataCloneError code 25 -> MEDIA_FAILED); keep preSendCheck out of the clone. */const inputPreSendCheck=typeof input?.preSendCheck==='function'?input.preSendCheck:null;const {preSendCheck:_omitPreSendCheck,...cloneableInput}=input||{};const captured=structuredClone(cloneableInput);if(captured.publicationExpectation?.operationId!==captured.operationId||captured.publicationExpectation?.worldStateDigest!==captured.worldSnapshot?.stateDigest||!isDeepStrictEqual(captured.publicationExpectation?.scope,captured.scope))throw fail('GENERATED_REVIEW_CONTEXT_REQUIRED','not_started');
  const objectMode=captured.inputMode==='object_without_reference_v1';
  const petMode=captured.inputMode==='pet_selected_reference_v1';
  const petReference=petMode?capturePetPhotoReference({published:captured.petContext?.published,reference:captured.petContext?.reference,scope:captured.scope}):null;
  if(petMode&&(captured.appearanceBinding!==null||captured.publicationExpectation?.inFrame!==true||
    captured.publicationExpectation.inputMode!==captured.inputMode||
    !matchesPetPhotoReference(petReference,captured.publicationExpectation.petReference)))throw fail('PET_PHOTO_REFERENCE_STALE','not_started');
   if(objectMode&&((captured.origin==='proactive'&&captured.petPhoto!==true)||captured.appearanceBinding!==null||captured.publicationExpectation?.inFrame!==false||captured.publicationExpectation?.inputMode!==captured.inputMode))
    throw fail('GENERATED_OBJECT_SCOPE_REQUIRED','not_started');
   const appearanceBinding=objectMode||petMode?null:assertAppearanceBinding(captured);
  const preSendCheck=inputPreSendCheck;
  const recordClock=kind=>{try{photoClock.record(captured.scope,kind,Date.now());}catch(__wErr){__wLog('generated/generatedPhotoRuntime.cjs:46',__wErr);}};
  const messageIdOf=(result,proof)=>{const walk=v=>{if(!v||typeof v!=='object')return null;if(typeof v.messageId==='string'&&v.messageId.trim())return v.messageId;if(Array.isArray(v.parts)){for(const part of v.parts){const f=walk(part);if(f)return f;}}for(const k of ['outcome','deliveryReceipt','receipt']){if(v[k]){const f=walk(v[k]);if(f)return f;}}return null;};let id=walk(result);if(!id&&proof){try{id=walk(sender.readReceipt(proof));}catch(__wErr){__wLog('generated/generatedPhotoRuntime.cjs:47',__wErr);}}return id;};
  async function assertPreSend(stage){if(!preSendCheck)return;const decision=await preSendCheck({stage,started});if(captured.origin==='proactive'&&decision!==true&&decision?.ok!==true)throw fail(decision?.code||'PROACTIVE_PHOTO_CANCELLED',started?'unknown':'not_started');}
  busy=true;let reference,lease,artifact,leaseCancelOff=null,started=Boolean(recovery),startAttempted=false;
  const account=captured.scope.accountId,id=captured.operationId;deliveryFences.set(id,deliveryFence);publicationExpectations.set(id,captured.publicationExpectation);executionOwners.set(id,workInstance);
  let prepared,prepareAttempted=false,notSubmittedRecorded=false,cancelAttempted=false,executionPrepared=false,phase='prepare';
   const photoFailure=(error,cleanup,execution)=>{const code=classify(error).code||'GENERATED_PHOTO_FAILED';const reason=code==='GENERATED_LEASE_UNAVAILABLE'&&typeof error?.leaseReason==='string'&&/^COMFY_[A-Z_]{1,48}$/.test(error.leaseReason)?error.leaseReason:code;console.log(JSON.stringify({event:'PUBLIC_GENERATED_PHOTO_FAILURE',operationId:prefix8(id),origin:captured.origin==='proactive'?'proactive':'requested',phase,code:reason,cleanup,execution}));};
  try{
   await assertPreSend('start');
   const seed=objectMode?{mime:null,byteLength:null}:petMode?inputs.seedPet(petReference):inputs.seed(captured.selectedImage.selection);
   prepareAttempted=!dispatched&&!recovery;prepared=recovery?{action:'prepared',generationId:recovery.claim.generationId,worldSnapshot:recovery.claim.worldSnapshot,referencePayload:objectMode?null:recovery.claim.referencePayload,...(captured.inputMode?{inputMode:captured.inputMode}:{})}:dispatched?.prepared ?? await query('select local_sandbox.website_prepare_generated_photo_v2($1,$2,$3,$4,$5,$6,$7) state',[account,id,instance,captured.proposalDigest,workflowHash,seed.mime,seed.byteLength]);
   if(captured.worldSnapshot&&!isDeepStrictEqual(W.captureSnapshot(prepared?.worldSnapshot,captured.scope),W.captureSnapshot(captured.worldSnapshot,captured.scope)))throw fail('GENERATED_WORLD_SNAPSHOT_STALE','not_started');
   if(prepared?.action!=='prepared'){recordClock('not_started');return Object.freeze({operationId:id,status:'unknown',sent:false});}
   {const ref=prepared.referencePayload,bind=appearanceBinding;if(objectMode?prepared.inputMode!==captured.inputMode||ref!==null:petMode?prepared.inputMode!==captured.inputMode||ref?.mime!==seed.mime||ref?.byteLength!==seed.byteLength||!matchesPetPhotoReference(petReference,ref&&Object.fromEntries(Object.entries(ref).filter(([k])=>k!=='mime'&&k!=='byteLength'))):!ref||ref.contentHash!==bind.contentHash||ref.imageVersion!==bind.imageVersion||(ref.sourceKind==='upload'?(ref.assetId!==bind.assetId||bind.sourceKind!=='upload'):ref.sourceKind==='gallery'?(ref.galleryAssetId!==bind.galleryAssetId||bind.sourceKind!=='gallery'):true))throw fail('GENERATED_APPEARANCE_PROMPT_STALE','not_started');}
   phase='reference';
    let bytes=null;
    if(!objectMode){
    const referenceInput={scope:captured.scope,operationId:id,payload:prepared.referencePayload};
    reference=petMode?referenceSource.capturePet({...referenceInput,reference:petReference}):await referenceSource.capture(referenceInput);
     bytes=readPhotoArtifact(referenceSource,reference,{scope:captured.scope,operationId:id,mediaPayload:prepared.referencePayload});
    }
   try{
    phase='lease_acquire';
     lease=recovery?null:dispatched?.lease ?? await leaseProvider.acquire({generationId:prepared.generationId,workflowHash,signal:deliveryFence?.signal});
     leaseCancelOff=lease?.bindCancellation(deliveryFence?.signal);
    const metadata={generationId:prepared.generationId,workflowHash,referenceHash:objectMode?null:prepared.referencePayload.contentHash};
    phase='comfy_generate';
     const out=recovery?{...recovery.claim.terminal,dispatchId:recovery.claim.generationId,bytes:null}:await generator.generate({signal:deliveryFence?.signal,dispatchId:prepared.generationId,prompt:captured.generationPrompt,negativePrompt:compileGeneratedPhotoNegative({scope:captured.scope,worldSnapshot:captured.worldSnapshot}),referenceBytes:bytes,...(objectMode?{inputMode:captured.inputMode}:{}),referenceHash:metadata.referenceHash,referenceMime:seed.mime,wireReference:captured.publicationExpectation?.inFrame!==false,seed:parseInt(createHash('sha256').update(prepared.generationId).digest('hex').slice(0,12),16),authority:{
     remainingMs:()=>lease.remainingMs(),cancel:()=>lease.cancel(),
     async beforeSubmit(v){
      deliveryFence?.assertCurrent();
      await assertPreSend(v.stage==='generation_submit'?'before_start':'before_submit');
      if(closed||!serviceCurrent())throw fail('GENERATED_CLOSED','not_started');
      if(v.stage==='reference_upload'||v.stage==='reference_free_prepare'){
       const r=await query('select local_sandbox.website_assert_generated_prepared_v2($1,$2,$3,$4) state',[account,id,instance,prepared.generationId]);
       deliveryFence?.assertCurrent();if(r?.authorized!==true||r.referenceHash!==metadata.referenceHash||((objectMode||petMode)&&r.inputMode!==captured.inputMode)||(petMode&&!matchesPetPhotoReference(petReference,r.petReference))||closed||!serviceCurrent())throw fail('GENERATED_CONTEXT_STALE','not_started');
      }else{
       const bindingId=randomUUID(),ticketEventId=randomUUID(),original=producerEnrollment?.enrollment;
       if(!original||original.workerInstance!==instance||original.serviceAccountRef!==serviceAccountRef)throw fail('GENERATED_EXECUTION_PRODUCER_REQUIRED');
       const binding=lease.executionBinding(v.graphHash,{enrollmentId:original.enrollmentId,workerCreation:original.workerCreation,enrollmentDigest:producerEnrollment.enrollmentDigest});
       if(typeof dispatched?.recordExecutionBinding!=='function')throw fail('GENERATED_EXECUTION_JOURNAL_REQUIRED');
       dispatched.recordExecutionBinding({bindingId,ticketEventId,generationId:prepared.generationId,workflowHash,graphHash:v.graphHash,originalWorkerInstance:instance,binding});
       const readBinding=()=>query('select local_sandbox.website_read_generation_execution_binding_v1($1,$2,$3,$4,$5) state',[account,id,prepared.generationId,instance,bindingId]);
       const validateRead=b=>{if(b?.found!==true||b.bindingId!==bindingId||b.accountId!==account||b.operationId!==id||b.generationId!==prepared.generationId||b.originalWorkerInstance!==instance||b.serviceAccountRef!==serviceAccountRef||b.graphHash!==v.graphHash||b.workflowHash!==workflowHash||!isDeepStrictEqual(b.binding,binding)||!isDeepStrictEqual(b.scope,captured.scope)||b.requestDigest!==prepared.requestDigest||typeof b.readObservedAt!=='string'||!Number.isFinite(Date.parse(b.readObservedAt))||b.retirement!==null||b.sendAuthorized!==false||b.generationAuthorized!==false||b.resourceReleaseAuthorized!==false)throw fail('GENERATED_EXECUTION_BINDING_UNKNOWN');return b;};
       let bindingAck,bindingReadback;
       try{bindingAck=await query('select local_sandbox.website_bind_generation_execution_v1($1,$2,$3,$4,$5,$6,$7::jsonb) state',[account,id,instance,prepared.generationId,v.graphHash,bindingId,JSON.stringify(binding)]);}
       catch{const b=bindingReadback=validateRead(await readBinding());if(b.generationState!=='prepared'||b.ticket!==null)throw fail('GENERATED_EXECUTION_BINDING_UNKNOWN');bindingAck={recorded:true,bindingId,bindingDigest:b.bindingDigest,quotaAttempt:b.quotaAttempt,originalWorkerInstance:b.originalWorkerInstance,noSendAuthority:true};}
       lease.confirmExecutionBinding(binding,bindingId,instance,bindingAck);
       bindingReadback=validateRead(bindingReadback??await readBinding());
       if(bindingReadback.generationState!=='prepared'||bindingReadback.ticket!==null||bindingReadback.bindingDigest!==bindingAck.bindingDigest||bindingReadback.quotaAttempt!==bindingAck.quotaAttempt)throw fail('GENERATED_EXECUTION_BINDING_UNKNOWN');
       await lease.publishDatabasePrepared(binding,'acquired',bindingReadback);executionPrepared=true;
       deliveryFence?.assertCurrent();if(closed||!serviceCurrent())throw fail('GENERATED_CLOSED','not_started');
       startAttempted=true;const r=await query('select local_sandbox.website_start_generated_photo_v2($1,$2,$3,$4,$5) state',[account,id,instance,prepared.generationId,v.graphHash]);
       deliveryFence?.assertCurrent();if(r?.authorized!==true||r.referenceHash!==metadata.referenceHash||((objectMode||petMode)&&r.inputMode!==captured.inputMode)||(petMode&&!matchesPetPhotoReference(petReference,r.petReference))||r.workflowHash!==workflowHash)throw fail('GENERATED_DISPATCH_REQUIRED');started=true;if(captured.worldSnapshot&&!isDeepStrictEqual(W.captureSnapshot(r.worldSnapshot,captured.scope),captured.worldSnapshot))throw fail('GENERATED_WORLD_SNAPSHOT_STALE');const published=await lease.publishExecution(v.graphHash);
       let ticketAck,ticketReadback;
       try{ticketAck=await query('select local_sandbox.website_append_generation_execution_ticket_v1($1,$2,$3,$4,$5,$6,$7,$8::jsonb) state',[account,id,instance,prepared.generationId,bindingId,ticketEventId,published.ticketRaw,JSON.stringify(published.comfyIdentity)]);}
       catch{const b=ticketReadback=validateRead(await readBinding()),t=b.ticket;if(b.generationState!=='started'||!t||t.eventId!==ticketEventId||t.ticketRaw!==published.ticketRaw||t.ticketHash!==published.ticketHash||!isDeepStrictEqual(t.comfyIdentity,published.comfyIdentity))throw fail('GENERATED_EXECUTION_TICKET_UNKNOWN');ticketAck={recorded:true,bindingId,eventId:ticketEventId,ticketHash:t.ticketHash,noSendAuthority:true};}
       lease.confirmExecutionTicket(published,ticketEventId,ticketAck);
       ticketReadback=validateRead(ticketReadback??await readBinding());
       if(ticketReadback.generationState!=='started'||ticketReadback.ticket?.eventId!==ticketEventId||ticketReadback.ticket.ticketRaw!==published.ticketRaw||ticketReadback.ticket.ticketHash!==published.ticketHash||!isDeepStrictEqual(ticketReadback.ticket.comfyIdentity,published.comfyIdentity))throw fail('GENERATED_EXECUTION_TICKET_UNKNOWN');
       await lease.publishDatabasePrepared(published,'published',ticketReadback);
       deliveryFence?.assertCurrent();if(closed||!serviceCurrent())throw fail('GENERATED_CLOSED');
       await lease.dispatch(v.graphHash);if(dispatched)dispatched.recordDispatchBinding(lease.dispatchProof());return {binding:lease.handoffSubmission(),comfyIdentity:lease.handoffIdentity()};
      }
     },
     async submitted(v){const r=await query('select local_sandbox.website_note_generated_job_v2($1,$2,$3,$4,$5) state',[account,id,instance,prepared.generationId,v.promptId]);if(r?.recorded!==true)throw fail('GENERATED_BOOKKEEPING_UNKNOWN');},
     async terminal(v){await lease.terminal({...v,workflowHash});if(dispatched)dispatched.recordGenerationTerminal({...v,workflowHash});},
     async unknown(){const done=await Promise.allSettled([query('select local_sandbox.website_unknown_generated_photo_v2($1,$2,$3,$4) state',[account,id,instance,prepared.generationId]),lease.unknown()]);if(done.some(x=>x.status==='rejected')||done[0].value?.recorded!==true||done[0].value?.state!=='unknown')throw fail('GENERATED_BOOKKEEPING_UNKNOWN','unknown');},
     async notStarted(){if(started){let proof;try{proof=lease.notStartedProof();}catch{const unresolved=await Promise.allSettled([query('select local_sandbox.website_unknown_generated_photo_v2($1,$2,$3,$4) state',[account,id,instance,prepared.generationId]),lease.unknown()]);if(unresolved.some(x=>x.status==='rejected')||unresolved[0].value?.recorded!==true||unresolved[0].value?.state!=='unknown')throw fail('GENERATED_BOOKKEEPING_UNKNOWN','unknown');throw fail('GENERATED_NATIVE_SUBMISSION_UNKNOWN','unknown');}cancelAttempted=true;const r=await query('select local_sandbox.website_cancel_generated_native_not_started_v2($1,$2,$3,$4::jsonb) state',[account,id,instance,JSON.stringify(proof)]);if(r?.recorded!==true||r.knownNotSubmitted!==true)throw fail('GENERATED_PRIOR_SUBMISSION_HELD');lease.confirmNotStartedSettlement(proof);notSubmittedRecorded=true;return;}cancelAttempted=true;
       if(startAttempted){
        const r=await query('select local_sandbox.website_unknown_generated_photo_v2($1,$2,$3,$4) state',[account,id,instance,prepared.generationId]);
        if(r?.recorded!==true||r.state!=='unknown')throw fail('GENERATED_BOOKKEEPING_UNKNOWN');
        await lease.notStarted();throw fail('GENERATED_BOOKKEEPING_UNKNOWN');
       }
       const done=await Promise.allSettled([query('select local_sandbox.website_cancel_generated_before_submit_v2($1,$2,$3,$4) state',[account,id,instance,prepared.generationId]),lease.notStarted()]);if(done.some(x=>x.status==='rejected')||done[0].value?.recorded!==true||done[0].value?.state!=='not_started')throw fail('GENERATED_BOOKKEEPING_UNKNOWN');if(executionPrepared){const proof=lease.notStartedProof();lease.confirmNotStartedSettlement(proof);}notSubmittedRecorded=true;}
    }});
    try{
     if(deliveryFence?.signal.aborted){if(recovery)deliveryFence.assertCurrent();await query('select local_sandbox.website_unknown_generated_photo_v2($1,$2,$3,$4) state',[account,id,instance,prepared.generationId]);deliveryFence.assertCurrent();}
     const terminal={purpose:'website_comfy_owned_terminal_v1',generationId:out.dispatchId,promptId:out.promptId,workflowHash:out.workflowHash,graphHash:out.graphHash,referenceHash:out.referenceHash,contentHash:out.contentHash,mime:out.mime,byteLength:recovery?out.byteLength:out.bytes.length,status:'success',completed:true,...(petMode?{inputMode:captured.inputMode}:objectMode?{inputMode:out.inputMode}:{})};
     phase='output_review';
      const bound=recovery?await artifacts.prepareRecoveredSend({scope:captured.scope,operationId:id,generationId:prepared.generationId,terminalDigest:recovery.claim.terminalDigest,recoveryEventId:recovery.eventId,originalMessage:captured.message,referenceBytes:bytes,referenceMime:seed.mime,expectation:captured.publicationExpectation,signal:deliveryFence?.signal}):await artifacts.prepareSend({scope:captured.scope,operationId:id,terminal,bytes:out.bytes,referenceBytes:bytes,referenceMime:seed.mime,expectation:captured.publicationExpectation});
     if(bound.action!=='dispatch'){const withheld=bound.action==='output_withheld'&&bound.disposition==='cancelled';recordClock(withheld?'review_block':'attempt');return Object.freeze({operationId:id,status:bound.action==='output_orphaned'||withheld?'cancelled':'unknown',sent:false,...(withheld?{reviewWithheld:true,...(captured.origin==='proactive'?{deliveryNotSubmitted:true}: {})}:{})});}/* F2 20261110: reviewWithheld marks review allowed:false -> website_cancel_human_photo cancelled; preparedReply.cjs then sends a text-only fallback. Proactive origin never uses that fallback. */
     artifact=bound.artifact;const fence=artifacts.fence(artifact),unknownEvent=randomUUID();let receiptHandle=null;
     const settle=proof=>receiptJournal.serialize(receiptHandle,async()=>{let outcome;if(proof){const r=sender.readReceipt(proof);if(r.operationId!==id||r.attemptId!==fence.sendToken)throw fail('GENERATED_ORIGINAL_RECEIPT_REQUIRED');outcome=r.outcome;}else outcome={schemaVersion:1,purpose:'whatsapp_linked_device_outcome_v1',eventId:unknownEvent,parts:[{ordinal:1,disposition:'unknown',messageId:null,ack:null}]};if(receiptHandle){await flushReceiptEvidence(receiptHandle);outcome=receiptJournal.stageOutcome(receiptHandle,outcome);}return query('select local_sandbox.website_settle_human_photo($1,$2,$3,$4,$5,$6::jsonb) state',[fence.accountId,id,workInstance,fence.quotaAttempt,fence.dispatchToken,JSON.stringify(outcome)]).then(async r=>{if(r?.receiptRecorded!==true||r.action!=='receipt_recorded')throw fail('GENERATED_BOOKKEEPING_UNKNOWN');if(receiptHandle){receiptJournal.markSettled(receiptHandle,outcome.eventId);if(outcome.parts[0].disposition==='accepted')receiptJournal.markSdkTerminalNotNeeded(receiptHandle);else if(outcome.parts[0].disposition==='unknown')try{await recordSdkTerminal(receiptHandle);}catch(error){__wLog('photo_sdk_terminal_record',error);}}
 if(dispatched)try{await dispatched.recordDelivery(r,outcome);}catch(error){__wLog('photo_local_delivery_pending',error);}return r;});});
     phase='before_send';
      try{await assertPreSend('before_send');}catch(e){recordClock(started?'attempt':'not_started');let recorded=false;try{if(recovery)throw fail('GENERATED_RECOVERED_REVIEW_HELD');const unknown=await query('select local_sandbox.website_unknown_generated_photo_v2($1,$2,$3,$4) state',[account,id,instance,prepared.generationId]);recorded=unknown?.recorded===true&&unknown.state==='unknown';}catch(error){__wLog('generated/generatedPhotoRuntime.cjs:89',error);}photoFailure(e,recorded?'recorded_unknown':'unconfirmed','unknown');return Object.freeze({operationId:id,status:'unknown',execution:'unknown',sent:false,code:recorded?(typeof e?.code==='string'?e.code:'PROACTIVE_PHOTO_CANCELLED'):'GENERATED_BOOKKEEPING_UNKNOWN'});}
     receiptHandle=receiptJournal.stageIntent({accountId:fence.accountId,operationId:id,sendToken:fence.sendToken,quotaAttempt:fence.quotaAttempt,dispatchToken:fence.dispatchToken,originalWorker:workInstance,generationId:prepared.generationId,serviceAccountRef,peerRef:approvedPeer,contentHash:terminal.contentHash,producer:{enrollmentId:producerEnrollment.enrollment.enrollmentId,workerCreation:producerEnrollment.enrollment.workerCreation,enrollmentDigest:producerEnrollment.enrollmentDigest}});receiptHandles.set(id,receiptHandle);await flushReceiptEvidence(receiptHandle);if(!receiptJournal.intentRecorded(receiptHandle))throw fail('PHOTO_JOURNAL_DB_INTENT_REQUIRED');
     phase='whatsapp_send';
      if(dispatched)dispatched.beginDelivery(prepared.generationId,fence.dispatchToken);
      let proof=null;try{proof=await sender.send(artifact);}catch(__wErr){photoFailure(__wErr,'unknown','unknown');__wLog('generated/generatedPhotoRuntime.cjs:90',__wErr);}
      phase='settlement';
     const initial=settle(proof);if(proof)sender.subscribe(proof,async late=>{await initial.catch(()=>{});await settle(late);sender.complete(late);});await initial;if(proof)sender.complete(proof);
     const readBack=await read(captured);const mid=messageIdOf(readBack,proof);recordClock(mid?'success':'attempt');return readBack;
    }finally{out.bytes?.fill(0);}
   }finally{bytes?.fill(0);}
  }catch(e){
   let cleanup=cancelAttempted&&!notSubmittedRecorded?'unconfirmed':'not_required';
   if(prepareAttempted&&!prepared&&!(e?.pgQueryContract==='wa-pg-query-v1'&&e.safeKind==='statement_rolled_back'&&e.transactionOutcome==='rolled_back'))cleanup='unconfirmed';
   if(prepared?.action==='prepared'&&!started&&!startAttempted&&!notSubmittedRecorded&&!cancelAttempted){
    try{const result=await query('select local_sandbox.website_cancel_generated_before_submit_v2($1,$2,$3,$4) state',[account,id,instance,prepared.generationId]);if(result?.recorded!==true||result.state!=='not_started')throw fail('GENERATED_BOOKKEEPING_UNKNOWN');if(executionPrepared){await lease.notStarted();const proof=lease.notStartedProof();lease.confirmNotStartedSettlement(proof);}notSubmittedRecorded=true;}
    catch(error){__wLog('generated/generatedPhotoRuntime.cjs:cleanup',error);cleanup='unconfirmed';}
   }
   if(notSubmittedRecorded)cleanup='recorded_not_started';
   const known=e?.execution==='not_started'&&cleanup!=='unconfirmed'&&(!started||notSubmittedRecorded)&&phase!=='whatsapp_send'&&phase!=='settlement';
   photoFailure(e,cleanup,known?'not_started':'unknown');
   if(cleanup==='unconfirmed')throw fail('GENERATED_BOOKKEEPING_UNKNOWN');
   recordClock(started?'attempt':'not_started');
   if(known&&notSubmittedRecorded)throw Object.assign(fail(e.code,'not_started'),{photoNotSubmittedRecorded:true});
   if(e?.execution==='not_started'&&!known)throw fail('GENERATED_BOOKKEEPING_UNKNOWN');
   throw e;
  }
  finally{try{leaseCancelOff?.();if(artifact)artifacts.release(artifact);if(reference)referenceSource.release(reference);if(recovery)await referenceSource.close();if(lease&&!dispatched)await lease.close();}finally{deliveryFences.delete(id);publicationExpectations.delete(id);executionOwners.delete(id);busy=false;}}
 }
 async function runPreparedPhoto(input,{prepared,lease,fence,deliveryLedger,claim,recordExecutionBinding,onDelivered}){
  if(!photoIngress||!deliveryLedger||typeof recordExecutionBinding!=='function'||input.operationId!==claim.operationId||
     (input.origin==='proactive'&&typeof input.preSendCheck!=='function'))throw fail('PHOTO_DURABLE_RUNTIME_NOT_READY');
  let sending, result, generationTerminal=false;
  const terminalReceipt=()=>Object.freeze({kind:'generation_terminal_no_delivery',operationId:input.operationId,
   generationId:prepared.generationId,attemptToken:claim.token});
  try{
   result=await respond(input,fence,{
    prepared:{...prepared.nativeReceipt,action:'prepared',generationId:prepared.generationId,requestDigest:prepared.requestDigest,worldSnapshot:input.worldSnapshot,
     ...(input.inputMode?{inputMode:input.inputMode}:{})},
    lease,
    recordExecutionBinding,
    recordDispatchBinding(proof){deliveryLedger.recordDispatchBinding(claim,proof);},
   recordGenerationTerminal(proof){deliveryLedger.recordGenerationTerminal(claim,proof);generationTerminal=true;},
    beginDelivery(generationId,dispatchToken){sending=deliveryLedger.begin(claim,{generationId,dispatchToken});},
    async recordDelivery(nativeSettlement,outcome){
     const state=deliveryLedger.record(sending,{nativeSettlement,outcome});
     if(state.phase==='delivered'&&onDelivered)try{await onDelivered();}catch(error){__wLog('photo_queue_parent_settlement',error);}
    },
   });
  }catch(error){
   if(!sending){
    if(generationTerminal)return terminalReceipt();
    // Native cancellation ACK is stronger than a generic not_started error.
    // Preserve its same-attempt identity across the durable dispatcher boundary.
    if(error?.execution==='not_started'&&error.photoNotSubmittedRecorded===true){
     return Object.freeze({kind:'cancelled_not_submitted',operationId:input.operationId,
      generationId:prepared.generationId,attemptToken:claim.token});
    }
    throw error;
   }
  }finally{
   if(sending)deliveryLedger.record(sending,{});
  }
  if(!sending&&generationTerminal)return terminalReceipt();
  return {kind:sending?'tracked_delivery':'unknown',result};
 }
 async function runRecoveredPhoto(input,{generationId,terminalDigest,recoveryEventId,fence,deliveryLedger,claim,onDelivered}={}){
  if(!photoIngress||typeof deliveryLedger?.beginRecovered!=='function'||typeof deliveryLedger?.record!=='function'||typeof fence?.assertCurrent!=='function'||!fence.signal||!claim||input?.operationId!==claim.operationId||claim.preparation?.generationId!==generationId||typeof recoveryEventId!=='string'||(input.origin==='proactive'&&typeof input.preSendCheck!=='function'))throw fail('PHOTO_RECOVERED_RUNTIME_NOT_READY');
  fence?.assertCurrent();if(receiptObservationsSealed||closed||busy||!serviceCurrent())throw fail('GENERATED_RUNTIME_BUSY');
  const c=await query('select local_sandbox.website_claim_completed_output_review_v1($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7) state',[input.scope.accountId,input.operationId,generationId,terminalDigest,JSON.stringify(input.scope),JSON.stringify(input.message),recoveryEventId]);
  fence?.assertCurrent();
  if(c?.terminal?.inputMode!==input.inputMode||c?.terminal?.workflowHash!==workflowHash||c?.action!=='review_only'||c.sendAuthorized!==false||c.generationAuthorized!==false||c.resourceReleaseAuthorized!==false||c.recoveryEventId!==recoveryEventId||c.generationId!==generationId||c.terminalDigest!==terminalDigest||typeof c.originalWorkerInstance!=='string'||!isDeepStrictEqual(c.scope,input.scope)||!isDeepStrictEqual(c.originalMessage,input.message)||!isDeepStrictEqual(c.worldSnapshot,input.worldSnapshot)||c.route?.serviceAccountRef!==serviceAccountRef||c.route?.peerRef!==approvedPeer)throw fail('PHOTO_RECOVERED_NATIVE_CLAIM_REQUIRED');
  let sending=null;
  try{
   const result=await respond(input,fence,{
    beginDelivery(gid,dispatchToken){if(gid!==generationId)throw fail('PHOTO_RECOVERED_NATIVE_CLAIM_REQUIRED');sending=deliveryLedger.beginRecovered(claim,{generationId:gid,dispatchToken});},
    async recordDelivery(nativeSettlement,outcome){const state=deliveryLedger.record(sending,{nativeSettlement,outcome});if(state.phase==='delivered'&&onDelivered)try{await onDelivered();}catch(error){__wLog('photo_queue_parent_settlement',error);}},
   },{claim:c,eventId:recoveryEventId});
   return {kind:sending?'tracked_delivery':'review_held',result};
  }finally{if(sending)deliveryLedger.record(sending,{});}
 }
 const readQueuedSeed = input => queuedSeed(inputs, input);
 const runtime=Object.freeze({readRecordTemplate(){return {template:structuredClone(workflow),workflowHash};},sealReceiptObservations(){receiptObservationsSealed=true;sender.sealReceiptObservations();},async producerStopEvidence(){
  if(!receiptObservationsSealed)throw fail('PHOTO_PRODUCER_OBSERVATIONS_NOT_SEALED');await sender.drainSealedReceiptCallbacks();
  while(receiptObservationWork.size)await Promise.allSettled([...receiptObservationWork]);
  const result=[];
  for(const [id,h] of [...receiptHandles].sort((a,b)=>a[0].localeCompare(b[0]))){
   const item=await receiptJournal.serialize(h,async()=>{
    await flushReceiptEvidence(h);const b=receiptJournal.bindingOf(h);
    const r=await query('select local_sandbox.website_read_photo_delivery_evidence_v1($1,$2,$3,$4,$5) state',[b.accountId,b.operationId,b.originalWorker,b.quotaAttempt,b.dispatchToken]);
    const imported=receiptJournal.importVerified(r);if(!isDeepStrictEqual(receiptJournal.bindingOf(imported),b))throw fail('PHOTO_PRODUCER_DB_IDENTITY_CHANGED');
    const intent=r.observations.find(x=>x.kind==='intent'),outcome=r.nativeOutcomes.find(x=>x.proof?.parts?.[0]?.disposition==='accepted')||r.nativeOutcomes.find(x=>x.proof?.eventId===r.identity.nativeUnknownEventId)||r.nativeOutcomes.find(x=>x.proof?.parts?.[0]?.disposition==='not_submitted');
    if(!intent||!outcome||!outcome.proof?.eventId||!/^[a-f0-9]{64}$/.test(outcome.requestDigest))throw fail('PHOTO_PRODUCER_DB_OUTCOME_UNCONFIRMED');
    return{binding:b,evidence:{operationId:id,intentEventId:intent.eventId,intentEvidenceDigest:intent.evidenceDigest,nativeOutcomeEventId:outcome.proof.eventId,nativeOutcomeRequestDigest:outcome.requestDigest,nativeDisposition:outcome.proof.parts[0].disposition,readbackVerified:true}};
   });result.push(item);
  }return result;
 },runPreparedPhoto,runRecoveredPhoto(input,options){if(closed||recoveryRunning)return Promise.reject(fail('PHOTO_RECOVERED_RUNTIME_NOT_READY'));let capturedInput,capturedOptions;try{const {preSendCheck,...data}=input||{};capturedInput=structuredClone(data);if(typeof preSendCheck==='function')capturedInput.preSendCheck=preSendCheck;const {generationId,terminalDigest,recoveryEventId,fence,deliveryLedger,claim,onDelivered}=options||{};if(!Object.isFrozen(claim)||!Object.isFrozen(claim.preparation))throw fail('PHOTO_RECOVERED_RUNTIME_NOT_READY');capturedOptions={generationId,terminalDigest,recoveryEventId,fence,deliveryLedger,claim,onDelivered};}catch(error){return Promise.reject(error);}recoveryRunning=true;const work=Promise.resolve().then(()=>runRecoveredPhoto(capturedInput,capturedOptions));jobs.add(work);const done=()=>{jobs.delete(work);recoveryRunning=false;};work.then(done,done);return work;},readQueuedSeed,canStartForScope:scope=>!closed&&leaseProvider.canOffer()&&canReview()&&typeof scope?.accountId==='string',async publish(){if(closed||!leaseProvider.canOffer()||!canReview()){registered=false;return false;}const r=await query('select local_sandbox.website_publish_generated_runtime_v2($1,$2,$3) state',[instance,serviceAccountRef,workflowHash]);registered=!closed&&leaseProvider.canOffer()&&r?.registered===true;return registered;},readAppearancePrompt,readPetReference,respond(input,deliveryFence,source){
   if(closed||!leaseProvider.canOffer())return Promise.reject(Object.assign(Error('GENERATED_PHOTO_OFFER_UNAVAILABLE'),{code:'GENERATED_PHOTO_OFFER_UNAVAILABLE',offerAdmission:'not_admitted'}));
   if(photoIngress)return photoIngress.offer(input,deliveryFence,source);
   const work=Promise.resolve().then(()=>enqueueGeneration(()=>respond(input,deliveryFence)));jobs.add(work);work.then(()=>jobs.delete(work),()=>jobs.delete(work));return work;},readExisting:read,
  inspect:()=>({closed,busy:busy||recoveryRunning,configured:true,offerReady:registered&&!closed&&leaseProvider.canOffer()&&canReview(),ready:registered&&!closed&&!busy&&!recoveryRunning&&leaseProvider.inspect().ready&&sender.inspect().ready&&canReview(),handsetDisplayVerified:false}),async close(){closed=true;await generator.close();await Promise.allSettled([...jobs]);await sender.close();while(receiptObservationWork.size)await Promise.allSettled([...receiptObservationWork]);await artifacts.close();await inputs.close();}});
 runtimes.add(runtime);return runtime;
}
module.exports={createRecordGeneratedPhotoPeer,createGeneratedPhotoRuntime,isGeneratedPhotoRuntime:x=>runtimes.has(x)};
