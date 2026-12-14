'use strict';

const {isDeepStrictEqual}=require('node:util');
const {operationIdFor}=require('../../vendor/model-real-wa-review/websiteRealWaRouting.cjs');
const {captureSnapshot}=require('../../world/worldProtocol.cjs');
const {captureSceneClock}=require('../r3/sceneClock.cjs');

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const sha=/^[a-f0-9]{64}$/;
const fail=code=>Object.assign(Error(code),{code});

function createPetPhotoNativeStore({query,instance,appearanceTuple,verifyTransportEvent,serviceCurrent}={}){
 if(typeof query!=='function'||!uuid.test(instance||'')||!Array.isArray(appearanceTuple)||appearanceTuple.length!==3||
    appearanceTuple.some(x=>x!==null&&(typeof x!=='string'||!sha.test(x)))||typeof serviceCurrent!=='function')throw fail('PET_PHOTO_NATIVE_AUTHORITY_REQUIRED');
 const tuple=Object.freeze([...appearanceTuple]),owned=new WeakMap();
 const get=handle=>{const row=owned.get(handle);if(!row)throw fail('PET_PHOTO_OWNED_HANDLE_REQUIRED');return row;};
 const assertService=()=>{if(serviceCurrent()!==true)throw fail('PET_PHOTO_SERVICE_STALE');};
 async function claim({scope,route,operationId,shareId,message,memberProfile}){
  assertService();
  // rewrite 20261205: proactive (shareId set) uses website_pp_rw_pet_photo_* against rewrite tables.
  // requested (shareId null) keeps live website_pet_photo_claim_v1 (no old-proactive parent fence).
  const rewrite=shareId!==null;
  const claimName=rewrite?'website_pp_rw_pet_photo_claim_v1':'website_pet_photo_claim_v1';
  const args=[scope.accountId,operationId,instance,route.serviceAccountRef,route.peerRef,route.bindingId,
   route.bindingVersion,JSON.stringify(scope),shareId,message===null?null:JSON.stringify(message),...tuple];
  const result=await query('select local_sandbox.'+claimName+'($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10::jsonb,$11,$12,$13) state',args);
  assertService();
  if(result?.action==='existing'&&result.operationId===operationId)return Object.freeze({action:'existing'});
  if(result?.action!=='prepared'||result.operationId!==operationId||!uuid.test(result.claimToken||''))throw fail('PET_PHOTO_ADMISSION_UNKNOWN');
  const handle=Object.freeze({});
  owned.set(handle,{scope:structuredClone(scope),route:structuredClone(route),operationId,shareId:shareId||null,claimToken:result.claimToken,
   origin:shareId===null?'requested':'proactive',rewrite,memberProfile:structuredClone(memberProfile),acceptAttempted:false});
  return Object.freeze({action:'prepared',handle});
 }
 async function claimRequested(event,initial,durableRecord){
  assertService();
  if(typeof verifyTransportEvent!=='function'||verifyTransportEvent(event)!==event||
     event.kind!=='private_text'||event.inputSource!=='sdk_received'||event.isPrivate!==true||event.fromMe!==false||
     event.verificationKind!=='whatsapp_linked_device'||event.serviceAccountRef!==initial?.route?.serviceAccountRef||
     event.peerRef!==initial.route.peerRef||typeof event.text!=='string'||!event.text.trim()||!event.text.isWellFormed())
   throw fail('PET_PHOTO_SDK_EVENT_REQUIRED');
  const operationId=operationIdFor(event);
  if(durableRecord?.durableText!==true||durableRecord.operationId!==operationId||
     !isDeepStrictEqual(durableRecord.scope,initial.scope)||!isDeepStrictEqual(durableRecord.binding,initial.route)||
     durableRecord.event?.eventRef!==event.eventRef||durableRecord.event.text!==event.text||
     !isDeepStrictEqual(durableRecord.event.replyQuote??null,event.replyQuote??null))
   throw fail('PET_PHOTO_DURABLE_EVENT_REQUIRED');
  const message={id:event.eventRef,conversationType:'private',kind:'text',text:event.text,
   ...(event.replyQuote?{replyQuote:structuredClone(event.replyQuote)}:{})};
  return claim({...initial,operationId,shareId:null,message});
 }
 async function claimProactive({scope,route,memberProfile,photoLink}={}){
  if(!uuid.test(photoLink?.shareId||'')||!uuid.test(photoLink?.childId||'')||photoLink.childId===photoLink.shareId)
   throw fail('PET_PHOTO_DURABLE_LINK_REQUIRED');
  return claim({scope,route,memberProfile,operationId:photoLink.childId,shareId:photoLink.shareId,message:null});
 }
 async function current(handle){
  const row=get(handle);assertService();
  const currentName=row.rewrite===true?'website_pp_rw_pet_photo_current_v1':'website_pet_photo_current_v1';
  const result=await query('select local_sandbox.'+currentName+'($1,$2,$3,$4,$5,$6,$7) state',
   [row.scope.accountId,row.operationId,instance,row.claimToken,...tuple]);
  assertService();
  if(!['prepared','accepted'].includes(result?.phase)||result.operationId!==row.operationId||
     result.claimToken!==row.claimToken||result.origin!==row.origin||!isDeepStrictEqual(row.scope,result.scope)||
     !isDeepStrictEqual(row.route,result.route))throw fail('PET_PHOTO_NATIVE_CONTEXT_STALE');
  // The native route scopes read_state_v2 to this account. Its published DTO omits accountId.
  const published=result.published;
  if(!published||typeof published!=='object'||Array.isArray(published)||
      (Object.hasOwn(published,'accountId')&&published.accountId!==row.scope.accountId))
    throw fail('PET_PHOTO_NATIVE_CONTEXT_STALE');
  const ownedPublished=Object.freeze({...published,accountId:row.scope.accountId});
  const worldSnapshot=captureSnapshot(result.worldSnapshot,row.scope);
  // TEMP 20261207 t2675u: rewrite context stamps turnRef as the child operation (pid), not the parent share. Also proactive requestMessage is null.
  if(worldSnapshot.turnRef!==row.operationId)throw fail('PET_PHOTO_WORLD_STALE');
  return Object.freeze({...result,published:ownedPublished,worldSnapshot,sceneClock:captureSceneClock({scope:row.scope,memberProfile:row.memberProfile}),
   requestText:result.requestMessage&&result.requestMessage.text||null});
 }
 async function accept(handle,proposal){
  const row=get(handle);assertService();
  if(row.acceptAttempted)throw fail('PET_PHOTO_ACCEPT_ALREADY_ATTEMPTED');
  row.acceptAttempted=true;
  // On an unconfirmed transaction, the handle is consumed. Never accept or send again.
  const acceptName=row.rewrite===true?'website_pp_rw_pet_photo_accept_v1':'website_pet_photo_accept_v1';
  const result=await query('select local_sandbox.'+acceptName+'($1,$2,$3,$4,$5::jsonb,$6,$7,$8) state',
   [row.scope.accountId,row.operationId,instance,row.claimToken,JSON.stringify(proposal),...tuple]);
  assertService();
  if(result?.action==='existing'&&result.operationId===row.operationId)return result;
  if(result?.action!=='accepted'||result.operationId!==row.operationId||!isDeepStrictEqual(row.scope,result.scope)||
     !sha.test(result.proposalDigest||''))throw fail('PET_PHOTO_ACCEPTANCE_UNKNOWN');
  return Object.freeze({...result,worldSnapshot:captureSnapshot(result.worldSnapshot,row.scope)});
 }
 async function abandon(handle){
  const row=get(handle);const r=await query('select local_sandbox.website_pet_photo_abandon_v1($1,$2,$3,$4) state',
   [row.scope.accountId,row.operationId,instance,row.claimToken]);
  return r?.recorded===true&&r.state==='not_started';
 }
 return Object.freeze({claimRequested,claimProactive,current,accept,abandon});
}

module.exports={createPetPhotoNativeStore};

