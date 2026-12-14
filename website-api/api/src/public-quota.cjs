'use strict';
const {HttpError}=require('../vendor/wa-routing-review/source/websiteSettingsValidation.js');
function createPublicQuota({actorQuery,bridge}){return Object.freeze({async readOwn(actor){
 const [state,service,binding,media]=await Promise.all([actorQuery(actor,'select local_sandbox.website_read_my_runtime_quota() as state',[],true),bridge.readService(actor),bridge.owner.readBinding(actor),actorQuery(actor,'select local_sandbox.website_read_my_output_capabilities() state',[],true)]);
 if(!state||!['active','no_entitlement','expired','revoked'].includes(state.state)||!state.buckets||typeof state.buckets.text?.remaining!=='string'||!/^[0-9]+$/.test(state.buckets.text.remaining))throw new HttpError(503,'QUOTA_UNAVAILABLE');
 if(!media||['audioProducerReady','photoProducerReady','audioReady','photoReady'].some(k=>typeof media[k]!=='boolean'))throw new HttpError(503,'QUOTA_UNAVAILABLE');
 const enforcementReady=service.ready===true&&service.modelReady===true;
 const realBound=binding.bindingStatus==='bound'&&binding.verifiedReal===true&&binding.serviceReady===true;
 const canUse=state.state==='active'&&enforcementReady&&realBound&&BigInt(state.buckets.text.remaining)>0n;
 const unavailableReason=canUse?null:state.state!=='active'?'NO_ACTIVE_ENTITLEMENT':!realBound?'WA_BINDING_REQUIRED':!enforcementReady?'WA_SERVICE_UNAVAILABLE':'OUTBOUND_QUOTA_EXCEEDED';
 return Object.freeze({...state,contractVersion:1,accountingMode:'whatsapp_linked_device',enforcement:{ready:enforcementReady,scope:'native_real_wa_dispatch',realDeliveryVerified:false},canUse,unavailableReason,audioEnforcement:{ready:media.audioProducerReady,reason:media.audioReason},photoEnforcement:{ready:media.photoProducerReady,reason:media.photoReason,referenceOnly:true},capabilities:{text:canUse,photo:media.photoReady&&enforcementReady&&realBound,audio:media.audioReady&&enforcementReady&&realBound}});
 }});}
module.exports={createPublicQuota};
