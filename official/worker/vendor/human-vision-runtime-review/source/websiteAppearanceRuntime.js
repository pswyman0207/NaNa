'use strict';
const {createHumanImageInput}=require('../../human-vision-caller-review/source/websiteHumanImageInput'),{isIsolatedVisionAuthority,validateObservations}=require('../../human-vision-caller-review/source/websiteQwenVisionAdapter');
const {captureProfileContext}=require('../../quota-runtime-review/source/websiteMemberProfile');
const failure=(code,recorded=false)=>Object.assign(Error(code),{code,operationRecorded:recorded}),hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const {getPublicImageWorkerEvidence}=require('../../../media/publicImageWorker.cjs');
const frozen=x=>{if(x&&typeof x==='object'){Object.values(x).forEach(frozen);Object.freeze(x);}return x;};
function createAppearanceRuntime({pool,actorQuery,mode,catalog,humanVision,nativeHumanVision,allowSelectedImageTextOnly=false}={}){
 const input=createHumanImageInput({catalog,...humanVision}),nativeEvidence=mode==='production'?getPublicImageWorkerEvidence(nativeHumanVision):undefined,isolated=mode==='isolated_test'&&isIsolatedVisionAuthority(humanVision?.authority)&&input.configured&&hex(humanVision?.engineFingerprint)&&hex(humanVision?.policyHash),admitted=Boolean(nativeEvidence)||isolated,tuple=nativeEvidence?Object.freeze([nativeEvidence.normalizerFingerprint,nativeEvidence.engineFingerprint,nativeEvidence.policyHash]):isolated?Object.freeze([input.normalizerFingerprint,humanVision.engineFingerprint,humanVision.policyHash]):Object.freeze([null,null,allowSelectedImageTextOnly?'b8c0494e23aa70d6414de8ae0b14c7e60faf78456051a94c837cd912b973bb40':null]);
 let closing=false;const active=new Set();
 function assertInput(value){if(!value||!['human_image','human_none','pet_not_applicable','human_image_unobserved'].includes(value.mode)||value.schemaVersion!==1)throw failure('APPEARANCE_INPUT_INVALID');if(value.mode==='human_image_unobserved'&&(!allowSelectedImageTextOnly||value.policyHash!=='b8c0494e23aa70d6414de8ae0b14c7e60faf78456051a94c837cd912b973bb40'||Object.keys(value).sort().join(',')!=='assetId,galleryAssetId,imageVersion,mode,originalHash,policyHash,schemaVersion,sourceKind'))throw failure('APPEARANCE_INPUT_INVALID');if(value.mode==='human_image'&&(!admitted||value.normalizerFingerprint!==tuple[0]||value.engineFingerprint!==tuple[1]||value.policyHash!==tuple[2]||value.decoderVersion!==(nativeEvidence?.decoderVersion||input.decoderVersion)))throw failure('APPEARANCE_RUNTIME_UNAVAILABLE');return value;}
 function afterCommit(r){if(r?.action==='blocked')throw failure(['APPEARANCE_CONTEXT_STALE','VISION_ENGINE_UNAVAILABLE','APPEARANCE_ANALYSIS_UNAVAILABLE','APPEARANCE_RUNTIME_UNAVAILABLE'].includes(r.code)?r.code:'APPEARANCE_RUNTIME_UNAVAILABLE',r.operationRecorded===true);return r;}
 async function query(actor,sql,args,role='website_chat_worker'){
  if(!actor||actor.authOrigin!=='supabase_jwt'||typeof actor.accountId!=='string'||!['website_chat_worker','authenticated'].includes(role))throw failure('PG_ACTOR_REQUIRED');
  const c=await pool.connect();let poison;try{await c.query('begin isolation level read committed');await c.query(role==='authenticated'?'set local role authenticated':'set local role website_chat_worker');await c.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claim.auth_origin','supabase_jwt',true)",[actor.accountId]);const r=await c.query(sql,args);await c.query('commit');return r.rows[0]?.state;}catch(e){try{await c.query('rollback');}catch{poison=failure('APPEARANCE_TRANSACTION_UNUSABLE');}throw e;}finally{c.release(poison);}
 }
 function project(result,scope){afterCommit(result);if(result?.action!=='ready')throw failure('APPEARANCE_RUNTIME_UNAVAILABLE');const snapshot=captureProfileContext(scope,{scope:result.scope,memberProfile:result.memberProfile,characterMemory:result.characterMemory}),a=result.appearance;if(!a||!['input,observations','input,observations,petReference'].includes(Object.keys(a).sort().join(',')))throw failure('APPEARANCE_INPUT_INVALID');assertInput(a.input);let observations=null;if(a.input.mode==='human_image')observations=validateObservations(a.observations);else if(a.observations!==null)throw failure('APPEARANCE_INPUT_INVALID');let petReference=null;
 if(a.petReference!==undefined){
  const ref=a.petReference;
  if(a.input.mode!=='pet_not_applicable'||!ref||!Number.isInteger(ref.imageVersion)||ref.imageVersion<1||!hex(ref.sourceHash)||
    !['cat','dog'].includes(ref.subject)||!Object.hasOwn(ref,'observations'))throw failure('APPEARANCE_INPUT_INVALID');
  if(ref.observations!==null){
   const v=ref.observations;
   if(!v||Object.keys(v).sort().join(',')!=='build,coatColor,coatPattern,ears,schemaVersion,subject'||v.schemaVersion!==1||v.subject!==ref.subject||
    ['coatColor','coatPattern','ears','build'].some(k=>typeof v[k]!=='string'||!v[k].isWellFormed()||!v[k]||v[k].trim()!==v[k]||v[k].length>120||/[\p{Cc}\p{Cf}]/u.test(v[k])))throw failure('APPEARANCE_INPUT_INVALID');
  }
  petReference=structuredClone(ref);
 }
 return frozen({...result,scope:snapshot.scope,appearance:{input:structuredClone(a.input),observations,...(petReference?{petReference}:{})}});}
 async function readContext(actor,scope,id,kind,expected){
  if(closing)throw failure('HOST_DRAINING');
  // A missing production authority cannot turn a completed-looking DB row into real admission.
  const preview=await actorQuery(actor,"select jsonb_build_object('state',local_sandbox.read_state_v2(),'image',local_sandbox.appearance_state()) state",[],true);
  if(['male','female'].includes(preview.state?.publishedConfig?.roleType)&&preview.image?.selection&&!admitted&&!allowSelectedImageTextOnly)throw failure('APPEARANCE_RUNTIME_UNAVAILABLE');
  const result=project(await query(actor,'select local_sandbox.website_read_appearance_runtime_context($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) state',[scope.characterId,scope.epoch,scope.configVersion,scope.approvedMemoryVersion,scope.profileVersion,id,kind,...tuple]),scope);
  if(expected&&!same(expected,result.appearance.input))throw failure('APPEARANCE_CONTEXT_STALE',true);return result;
 }
 function read(...args){const p=readContext(...args);active.add(p);p.then(()=>active.delete(p),()=>active.delete(p));return p;}
 return Object.freeze({query,readContext:read,project,assertInput,afterCommit,tuple,selectedHumanConfigured:admitted,async close(){closing=true;await Promise.allSettled([...active]);await input.close();}});
}
module.exports={createAppearanceRuntime};
