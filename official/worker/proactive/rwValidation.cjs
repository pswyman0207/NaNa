'use strict';
// Operational acceptance scope only; not a product preference/frequency setting.
const {isDeepStrictEqual}=require('node:util');
const fail=()=>Object.assign(Error('RW_VALIDATION_RECIPIENT_FORBIDDEN'),{code:'RW_VALIDATION_RECIPIENT_FORBIDDEN'});
function assertValidation(ctx,request=null){
 const p=ctx?.validation,s=ctx?.scope,r=ctx?.route;
 if(r?.verificationKind!=='whatsapp_linked_device'||!['accountId','characterId','epoch'].every(k=>s?.[k]===p[k])||!['bindingId','serviceAccountRef','peerRef'].every(k=>r[k]===p[k])||String(r.bindingVersion)!==p.bindingVersion)throw fail();
 if(request&&(request.operationId!==ctx.shareId||!['accountId','characterId','epoch','configVersion','approvedMemoryVersion','profileVersion','memberPolicyVersion'].every(k=>request.scope?.[k]===s[k])||!isDeepStrictEqual(request.appearanceInput,ctx.appearance?.input)||!['bindingId','serviceAccountRef','peerRef'].every(k=>request.route?.[k]===p[k])||String(request.route.bindingVersion)!==p.bindingVersion))throw fail();
 return Object.freeze({...p});
}
module.exports={assertValidation};