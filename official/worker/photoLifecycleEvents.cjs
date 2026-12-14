'use strict';
// The diagnostic vocabulary and privacy projection are one contract. This module
// has no IO and grants no execution, retry, delivery or resource authority.
const {createHash}=require('node:crypto');
const PHOTO_LIFECYCLE_STAGE=Object.freeze({
 PREPARE_CLAIMED:'prepare_claimed',DISPATCH_CLAIMED:'dispatch_claimed',DISPATCH_RECORDED:'dispatch_recorded',
 PARENT_SETTLEMENT:'parent_settlement',QUEUED_PARENT_SETTLEMENT:'queued_parent_settlement',
 GENERATION_TERMINAL_RECONCILED:'generation_terminal_reconciled',QUEUE_DEFERRED:'queue_deferred',
});
const stages=new Set(Object.values(PHOTO_LIFECYCLE_STAGE));
const states=new Set(['generating','sending','unknown_generation','generation_review','administratively_closed','unknown_delivery','accepted','delivered','not_submitted','pending','text_only','ready_to_send','waiting_gen']);
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function safeUuidRef(value){
 if(typeof value!=='string'||!UUID.test(value))return null;
 const normalized=value.toLowerCase();
 return Object.freeze({prefix:normalized.slice(0,8),digest:createHash('sha256').update(normalized).digest('hex').slice(0,16)});
}
function projectPhotoLifecycle({stage,operationId,parentOperationId,childOperationId,attemptId,state}={},releaseId=null,now=Date.now()){
 if(!stages.has(stage))return null;
 return Object.freeze({event:'PUBLIC_PHOTO_LIFECYCLE',releaseId,stage,state:states.has(state)?state:null,
  operation:safeUuidRef(operationId),parent:safeUuidRef(parentOperationId),child:safeUuidRef(childOperationId),attempt:safeUuidRef(attemptId),atUtc:new Date(now).toISOString()});
}
module.exports={PHOTO_LIFECYCLE_STAGE,projectPhotoLifecycle,safeUuidRef};
