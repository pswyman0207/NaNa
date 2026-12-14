'use strict';
const {createHash}=require('node:crypto');
const {canonical}=require('./worker/generated/ownedComfyPhotoClient.cjs');
const hash=b=>createHash('sha256').update(b).digest('hex');
const plain=x=>x&&typeof x==='object'&&!Array.isArray(x);
function need(ok,why){if(!ok)throw Error(why);}

// Same template admission as ownedComfyPhotoClient.createOwnedComfyPhotoClient (constructor only).
function assertTemplate(template,workflowHash){
  let copy;try{copy=plain(template)?JSON.parse(canonical(template)):null;}catch{copy=null;}
  need(copy && copy['4']?.class_type==='TextEncodeQwenImage21' && copy['6']?.class_type==='KSampler' &&
    copy['8']?.class_type==='SaveImage' && copy['10']?.class_type==='LoadImage' &&
    typeof workflowHash==='string' && /^[a-f0-9]{64}$/.test(workflowHash) &&
    hash(Buffer.from(canonical(copy)))===workflowHash,'GENERATED_WORKFLOW_REQUIRED');
  return copy;
}

function workflowHashOf(template){
  return hash(Buffer.from(canonical(template)));
}

function seedFromGenerationId(generationId){
  // Exact production formula from generatedPhotoRuntime.generate():
  // parseInt(createHash('sha256').update(prepared.generationId).digest('hex').slice(0,12),16)
  return parseInt(createHash('sha256').update(generationId).digest('hex').slice(0,12),16);
}

// Fill the Comfy graph at prepare time from the plan + the real generationId.
// Graph-assembly steps are the existing ownedComfyPhotoClient.run() body mutations
// (clone template, set prompt, optional negative_prompt, set seed, filename_prefix,
// wire or delete reference, graphHash=sha256(canonical(body)), output node 8).
// This does not call run(), does not change production ownedComfyPhotoClient, and
// never invents a placeholder generationId.
function assembleGraph(plan,generationId){
  need(typeof generationId==='string' && generationId && generationId.isWellFormed(),'GENERATION_ID_REQUIRED');
  const template=assertTemplate(plan?.template,plan?.workflowHash);
  const prompt=plan.generationPrompt;
  need(typeof prompt==='string' && prompt.trim() && prompt.length<=8000 && prompt.isWellFormed(),
    'GENERATED_PROMPT_REQUIRED');
  const referenceFree=plan.inputMode==='object_without_reference_v1';
  const wireReference=plan.wireReference!==false && !referenceFree;
  const negativePrompt=plan.negativePrompt;
  const seed=seedFromGenerationId(generationId);
  need(Number.isSafeInteger(seed) && seed>=0,'GENERATED_SEED_INVALID');
  const body=structuredClone(template);
  body['4'].inputs.prompt=prompt;
  body['6'].inputs.seed=seed;
  if(typeof negativePrompt==='string'&&negativePrompt.trim()&&negativePrompt.length<=2000&&negativePrompt.isWellFormed())
    body['4'].inputs.negative_prompt=negativePrompt;
  body['8'].inputs.filename_prefix='NANA_WEBSITE_'+generationId;
  if(wireReference){
    const mime=plan.referenceMime;
    need(['image/png','image/jpeg','image/webp'].includes(mime),'GENERATED_REFERENCE_MIME_REQUIRED');
    const extension=mime==='image/png'?'.png':mime==='image/jpeg'?'.jpg':'.webp';
    // Existing upload-name construction from ownedComfyPhotoClient.run() (pre-computed here
    // because assembly is specified at prepare time, before the later submit POST).
    body['10'].inputs.image='nana-website-'+generationId+extension;
  }else{
    delete body['4'].inputs['images.image_1'];
    delete body['10'];
  }
  const graph=canonical(body),graphHash=hash(Buffer.from(graph));
  return Object.freeze({graph:JSON.parse(graph),graphHash,outputNode:'8',seed,
    filenamePrefix:'NANA_WEBSITE_'+generationId});
}

async function planOriginal(event){
  const {plan:p,runtime,instance}=require('./completed-photo-turn.cjs').readCompleted(event);
  const {isDeepStrictEqual:same}=require('node:util');
  const scenes=require('./worker/media/r3/photoScene.cjs');
  const account=p.scope.accountId, operationId=p.operationId, inbound=p.message.id;
  const recipient=p.route.peerRef;
  need(account===event.account && operationId===event.scope.operationId && inbound===event.id &&
    p.event.eventRef===inbound && recipient===event.scope.peer && same(p.scope,event.scope.scope) &&
    p.route.bindingId===event.scope.binding.bindingId && String(p.route.bindingVersion)===String(event.scope.binding.bindingVersion) &&
    p.route.serviceAccountRef===event.scope.binding.serviceAccountRef,'ORIGINAL_ORDER_MISMATCH');
  if(p.petPhoto){
    const plan=p.petPhoto;
    const {inputMode,petContext,publicationExpectation:expectation,generationPrompt}=plan;
    const scope=p.scope;
    const seed=runtime.readQueuedSeed({inputMode,petContext,scope});
    const {template,workflowHash}=runtime.readRecordTemplate();
    const referenceIdentity=petContext?{...petContext.reference,mime:seed.mime,byteLength:seed.byteLength}:null;
    return {recipe:{op:operationId,account,inbound,origin:'requested',recipient,character:scope.characterId,
      epoch:scope.epoch,workflow:template,outputNode:'8'},modelLog:p.modelLog,
      context:{account,operationId,inbound,recipient,scope,instance,world:p.worldSnapshot,proposalDigest:p.requestDigest,
        originalReply:{...p.result,media:p.photoChoice,instance},expectation,referenceMime:seed.mime,
        referenceLength:seed.byteLength,referenceIdentity,workflowHash,inputMode,generationPrompt,
        negativePrompt:scenes.compileGeneratedPhotoNegative({scope,worldSnapshot:p.worldSnapshot})}};
  }
  const object=p.result.kind==='generated_object_photo_v1';
  const inputMode=object?'object_without_reference_v1':undefined;
  const {shot,inFrame}=scenes.takePhotoPlan(account,operationId);
  if(object && (inFrame!==false||!shot))throw Error('GENERATED_OBJECT_SUBJECT_REQUIRED');
  const appearance=object?null:await runtime.readAppearancePrompt({scope:p.scope});
  const seed=runtime.readQueuedSeed({inputMode,selectedImage:p.nativeSelectedImage});
  const {template,workflowHash}=runtime.readRecordTemplate();
  const scene={scope:p.scope,worldSnapshot:p.worldSnapshot,sceneClock:p.sceneClock,inFrame,inputMode};
  const generationPrompt=scenes.compileGeneratedPhotoScene({...scene,requestText:p.message.text,
    replyParts:p.result.replyParts,photoShot:shot,appearancePrompt:appearance?.appearancePrompt});
  const expectation=scenes.compilePhotoPublicationContext({...scene,operationId,
    replyTurnRef:p.result.world?.turnRef,subject:shot});
  const referenceIdentity=object?null:{
    kind:'selected_human_reference_photo_v1',referenceOnly:true,sourceKind:appearance.sourceKind,
    galleryAssetId:appearance.galleryAssetId,assetId:appearance.assetId,imageVersion:appearance.imageVersion,
    contentHash:appearance.contentHash,byteLength:seed.byteLength,mime:seed.mime,caption:p.result.replyParts.join('\n\n')
  };
  scenes.stageRecentPhotoShot(p.scope,operationId,shot,inFrame);
  return {recipe:{op:operationId,account,inbound,origin:'requested',recipient,
    character:p.scope.characterId,epoch:p.scope.epoch,workflow:template,outputNode:'8'},
    context:{account,operationId,inbound,recipient,scope:p.scope,instance,world:p.worldSnapshot,
      proposalDigest:p.requestDigest,originalReply:{kind:p.result.kind,replyParts:[...p.result.replyParts]},expectation,referenceMime:seed.mime,referenceLength:seed.byteLength,
      referenceIdentity,workflowHash,generationPrompt,negativePrompt:scenes.compileGeneratedPhotoNegative(scene),
      ...(object?{inputMode}:{})}};
}
// Construct from the worker's already-scoped reference catalog and transport query.
// Each read owns its source and releases the native artifact after copying the bytes.
function createReferenceReader({instance,catalog,galleryRoot,query}){
  const {createReferencePhotoSource,readPhotoArtifact}=require('./worker/media/photo/referencePhotoSource.cjs');
  return async function readReference(scope,payload,operationId,petReference){
    const source=createReferencePhotoSource({instance,catalog,galleryRoot,query:(sql,args)=>{
      if(sql!=='select local_sandbox.website_read_human_photo_private($1,$2,$3) state')
        throw Error('GENERATED_REFERENCE_QUERY_REQUIRED');
      return query('select local_sandbox.website_read_generated_reference_v2($1,$2,$3) state',args);
    }});
    let handle;
    try {
      handle=petReference ? source.capturePet({scope,operationId,payload,reference:petReference})
        : await source.capture({scope,operationId,payload});
      return readPhotoArtifact(source,handle,{scope,operationId,mediaPayload:payload});
    } finally {
      if(handle)source.release(handle);
      await source.close();
    }
  };
}
module.exports={planOriginal,createReferenceReader,assembleGraph,assertTemplate,workflowHashOf,seedFromGenerationId,canonical,hash};
