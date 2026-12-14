'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {createHumanImageInput}=require('../vendor/human-vision-caller-review/source/websiteHumanImageInput');
const {SCHEMA}=require('./openaiVisionAdapter.cjs');
const {isOpenAIVisionResources}=require('./openaiVisionResources.cjs');
const {createNativeVisionAuthority}=require('./nativeVisionAuthority.cjs');
const runtimeResources=new WeakMap();
// Closed v1 shape accepted by website_finish_appearance_analysis; every identity field unknown (identity is the stored prompt).
const COMPAT_OBSERVATIONS=Object.freeze({schemaVersion:1,subject:'single_human',face:{visibility:'unknown',shape:'unknown',expression:'unknown',features:['unknown']},hair:{visibility:'unknown',length:'unknown',texture:'unknown',colors:['unknown']},eyes:{visibility:'unknown',colors:['unknown']},outfit:{visibility:'unknown',items:[]},accessories:[],pose:'unknown'});
const sha=b=>createHash('sha256').update(b).digest('hex'),fail=c=>Object.assign(Error(c),{code:c});
function nativeFailureCode(code,execution){const codes=execution==='completed'?['VISION_RESPONSE_INVALID','VISION_SUBJECT_UNCLEAR','VISION_SUBJECT_INCOMPATIBLE']:execution==='not_started'?['VISION_IMAGE_INVALID','VISION_IMAGE_UNAVAILABLE','VISION_HASH_MISMATCH','VISION_AUTH_FAILED','VISION_RATE_LIMITED','VISION_UPSTREAM_UNAVAILABLE','VISION_TRANSPORT_FAILED']:['VISION_AUTH_FAILED','VISION_RATE_LIMITED','VISION_UPSTREAM_UNAVAILABLE','VISION_TRANSPORT_FAILED','VISION_TIMEOUT','VISION_RESPONSE_INVALID','VISION_SUBJECT_UNCLEAR','VISION_SUBJECT_INCOMPATIBLE'];return codes.includes(code)?code:execution==='completed'?'VISION_RESPONSE_INVALID':'VISION_TRANSPORT_FAILED';}
function createPublicImageWorker({store,visionResources,instance,catalog,galleryRoot,pythonExecutable,pythonSha256,decoderVersion}={}){
 if(!store||!isOpenAIVisionResources(visionResources)||typeof instance!=='string'||!path.isAbsolute(galleryRoot||'')||!path.isAbsolute(pythonExecutable||'')||!/^Pillow-12\.3\.0$/.test(decoderVersion||'')||!/^[a-f0-9]{64}$/.test(pythonSha256||''))throw fail('VISION_NOT_CONFIGURED');
 const exe=fs.lstatSync(pythonExecutable);if(!exe.isFile()||exe.isSymbolicLink()||exe.nlink!==1||sha(fs.readFileSync(pythonExecutable))!==pythonSha256)throw fail('VISION_NOT_CONFIGURED');
 const root=path.resolve(galleryRoot),assets=new Map((catalog?.gallery?.assets||[]).filter(x=>(['male','female'].includes(x.roleType)&&x.petBreedId===null)||(['cat','dog'].includes(x.roleType)&&typeof x.petBreedId==='string')).map(x=>[x.galleryAssetId,x]));
 function regularAncestors(file){let p=path.resolve(file);for(;;){const s=fs.lstatSync(p);if(s.isSymbolicLink()||p!==file&&!s.isDirectory())throw fail('VISION_IMAGE_INVALID');const parent=path.dirname(p);if(parent===p)break;p=parent;}}
 regularAncestors(root);
 const readGalleryAsset=async asset=>{const a=assets.get(asset.galleryAssetId);if(!a||a.contentHash!==asset.contentHash)throw fail('VISION_IMAGE_INVALID');const f=path.resolve(root,a.publicSrc);if(!f.startsWith(root+path.sep))throw fail('VISION_IMAGE_INVALID');regularAncestors(f);const st=fs.lstatSync(f);if(!st.isFile()||st.nlink!==1||st.size>5242880)throw fail('VISION_IMAGE_INVALID');const bytes=fs.readFileSync(f);if(sha(bytes)!==a.contentHash){bytes.fill(0);throw fail('VISION_HASH_MISMATCH');}return bytes;};
 const template=createHumanImageInput({catalog,readGalleryAsset,pythonExecutable,decoderVersion});
 const engine=sha(JSON.stringify(['openai_responses_single_human_v1',visionResources.model,visionResources.modelDigest])),policyHash=sha(JSON.stringify(['visible_only_human_openai_v1',SCHEMA]));
 let closing=false,active=null;const late=new Set();
 async function publish(){return store.publish({modelDigest:visionResources.modelDigest,normalizer:template.normalizerFingerprint,decoder:decoderVersion,engine,policy:policyHash,ready:!closing&&visionResources.inspect().ready});}
 async function runOne(){if(closing||active||!visionResources.inspect().ready)return false;const claim=await store.claim();if(!claim)return false;active=(async()=>{const row=store.snapshot(claim),originals=[],pet=['cat','dog'].includes(row.role_type);let input,adapter,authority,dispatch,started=false;
  const normalizer=createHumanImageInput({catalog,readGalleryAsset:async a=>{const v=await readGalleryAsset(a);originals.push(v);return v;},readPrivateAsset:async d=>{if(d.assetId!==row.asset_id||d.accountId!==row.account_id||d.contentHash!==row.original_hash)throw fail('VISION_IMAGE_INVALID');const v=await store.readPrivate(claim);if(Buffer.isBuffer(v))originals.push(v);return v;},pythonExecutable,decoderVersion,allowPet:pet});
  try{
   const actor={accountId:row.account_id},state={characterId:row.character_id,draftConfig:{roleType:row.role_type}},selection={kind:row.source_kind,contentHash:row.original_hash,...(row.source_kind==='gallery'?{galleryAssetId:row.gallery_id}:{assetId:row.asset_id})};
   input=await normalizer.prepare({actor,state,image:{characterId:row.character_id,selection},readDescriptor:async(a,id)=>a.accountId===row.account_id&&id===row.asset_id?{assetId:id,characterId:row.character_id,contentHash:row.original_hash}:null});
   if(closing)throw fail('WORKER_CLOSED');await store.start(claim,input.normalizedHash);started=true;
   authority=createNativeVisionAuthority({nativeStore:store,claim,modelDigest:visionResources.modelDigest});const native=store.snapshot(claim);
   dispatch=authority.admit({accountId:row.account_id,characterId:row.character_id,workerInstanceId:instance,...input});authority.bind(dispatch,{analysisId:native.analysis_id,attemptToken:native.analysis_token});
   adapter=visionResources.createAdapter({authority,claim});
   // APPEARANCE-SOL 20261111: the model returns one stored identity description. The closed v1 analysis row is settled with the
   // all-unknown compatibility observations (identity now lives in the stored prompt), then the prompt is stored once per imageVersion.
   const identity=await adapter({input,dispatch});await store.finish(claim,pet?identity.observations:COMPAT_OBSERVATIONS,null,'completed');authority.release(dispatch);
   if(pet)return;
   try{const stored=await store.storePrompt(claim,identity.status,identity.appearancePrompt);process.stdout.write('PUBLIC_IMAGE_PROMPT '+JSON.stringify({action:stored?.action||null,version:stored?.version??null,code:stored?.code||null})+'\n');}
   catch(e){process.stderr.write('PUBLIC_IMAGE_PROMPT_STORE_FAILED '+JSON.stringify({code:typeof e?.code==='string'?e.code:null})+'\n');}
  }catch(error){
   if(!started){const reason=['VISION_IMAGE_UNAVAILABLE','VISION_IMAGE_INVALID','VISION_HASH_MISMATCH','WORKER_CLOSED'].includes(error?.code)?error.code:'VISION_SCOPE_STALE';await store.abandon(claim,reason);}
   else{const execution=authority&&dispatch?(authority.disposition(dispatch)||(authority.hasDispatched(dispatch)?'unknown':'not_started')):'not_started';
    const code=nativeFailureCode(error?.code,execution);
    await store.finish(claim,null,code,execution);
    if(execution==='unknown'&&authority&&dispatch){authority.markUnknown(dispatch);authority.watch(dispatch).then(disposition=>{const work=store.finish(claim,null,null,disposition).then(()=>authority.release(dispatch));late.add(work);work.then(()=>late.delete(work),()=>{late.delete(work);process.stderr.write('PUBLIC_IMAGE_LATE_BOOKKEEPING_UNKNOWN\n');});}).catch(()=>process.stderr.write('PUBLIC_IMAGE_LATE_BOOKKEEPING_UNKNOWN\n'));}
    else if(authority&&dispatch&&authority.disposition(dispatch))authority.release(dispatch);
   }
  }finally{if(adapter)await adapter.close();await normalizer.close();for(const v of originals)v.fill(0);input?.bytes?.fill(0);}
 })();try{await active;return true;}finally{active=null;}}
 const resource=Object.freeze({publish,runOne,inspect:()=>({active:Boolean(active),closing,lateBookkeeping:late.size,engine,policyHash,normalizerFingerprint:template.normalizerFingerprint,decoderVersion}),async close(){closing=true;let failed=false;try{await publish();}catch{failed=true;}try{if(active)await active;}catch{failed=true;}try{await template.close();}catch{failed=true;}while(late.size){const results=await Promise.allSettled([...late]);if(results.some(x=>x.status==='rejected'))failed=true;}if(failed)throw fail('MEDIA_CLEANUP_OR_BOOKKEEPING_UNKNOWN');}});runtimeResources.set(resource,Object.freeze({normalizerFingerprint:template.normalizerFingerprint,engineFingerprint:engine,policyHash,decoderVersion}));return resource;
}
module.exports={createPublicImageWorker,getPublicImageWorkerEvidence:x=>runtimeResources.get(x),COMPAT_OBSERVATIONS};
