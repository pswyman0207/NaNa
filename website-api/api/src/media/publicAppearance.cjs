'use strict';
const {summarize}=require('./visionObservations.cjs'),hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x),uuid=x=>typeof x==='string'&&/^[a-f0-9-]{36}$/.test(x);
function createPublicAppearance({actorQuery}={}){
 function visible(raw){const {image,scope,analysis}=raw;if(!image||!scope||!analysis)throw Error('APPEARANCE_STATE_UNAVAILABLE');let a={...analysis,displaySummary:null};
  if(a.status==='completed'){
   const complete=a.sourceEvidence==='pixels'&&hash(a.originalHash)&&hash(a.normalizedHash)&&uuid(a.analysisVersion)&&a.originalHash===image.selection?.contentHash&&a.imageVersion===scope.imageVersion&&a.imageVersion===image.imageVersion&&a.epoch===scope.epoch&&a.claimDraftVersion===scope.draftVersion&&a.claimConfigVersion===scope.configVersion;
   if(complete){try{a.displaySummary=summarize(raw.internalObservations);}catch{a={...a,status:'unknown',availability:'execution_unknown',sourceEvidence:null,originalHash:null,normalizedHash:null,analysisVersion:null,displaySummary:null,retry:{allowed:false,mode:'needs_attention',reason:'VISION_RESPONSE_INVALID'}};}}
   else a={...a,status:'unknown',availability:'execution_unknown',sourceEvidence:null,originalHash:null,normalizedHash:null,analysisVersion:null,displaySummary:null,retry:{allowed:false,mode:'needs_attention',reason:'VISION_STORED_EVIDENCE_INVALID'}};
  }
  return Object.freeze({...image,appearanceFragment:null,scope,analysis:Object.freeze(a),generationPromptReady:raw.generationPromptReady===true});
 }
 async function project(actor){return visible(await actorQuery(actor,'select local_sandbox.website_project_public_image() state',[],true));}
 return Object.freeze({project,async queueAnalysis(actor,{requestId,imageVersion,draftVersion,configVersion,epoch}){await actorQuery(actor,'select local_sandbox.website_enqueue_public_image($1::uuid,$2::integer,$3::integer,$4::integer,$5::bigint) state',[requestId,imageVersion,draftVersion,configVersion,epoch],false);return project(actor);},async afterSelection({actor,image,requestId}){let enqueueError=null;if(image.selection!==null)try{await actorQuery(actor,'select local_sandbox.website_enqueue_public_image($1,$2) state',[requestId,image.imageVersion],false);}catch(e){enqueueError=e;}
  try{const current=await project(actor);if(enqueueError&&current.imageVersion===image.imageVersion&&current.analysis.status==='not_requested'&&!['40001','23505'].includes(enqueueError.code)){return{...current,analysis:{...current.analysis,status:enqueueError.code==='55P03'?'not_requested':'unknown',availability:enqueueError.code==='55P03'?'busy':'execution_unknown',code:enqueueError.code==='55P03'?'MEDIA_QUEUE_BUSY':'VISION_INPUT_UNAVAILABLE',retry:{allowed:false,mode:'needs_attention',reason:'VISION_ENGINE_UNAVAILABLE'}}};}return current;}catch{throw Object.assign(Error('APPEARANCE_STATE_UNKNOWN'),{code:'APPEARANCE_STATE_UNKNOWN',operationRecorded:true});}
 }});
}
module.exports={createPublicAppearance};
