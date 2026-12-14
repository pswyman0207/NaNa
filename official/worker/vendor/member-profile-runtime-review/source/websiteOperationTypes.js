'use strict';
const failure=code=>Object.assign(Error(code),{code});
function assertOperationKind(operation,kind,code='LEDGER_OPERATION_KIND_MISMATCH'){
 if(!operation||operation.operationKind!==kind)throw failure(code);
 return operation;
}
function projectTextHistory(history){
 if(history?.turns?.some(t=>t?.deliveryStatus!==undefined&&(t.role!=='model'||!['platform_accepted','submitted_unconfirmed'].includes(t.deliveryStatus))))throw failure('HISTORY_DELIVERY_INVALID');
 if(!history||history.projectionVersion!==3||!Array.isArray(history.turns)||history.turns.some(t=>!t||t.operationKind!=='text_v1'||!((t.profileVersion===null&&t.memberPolicyVersion===null)||(typeof t.profileVersion==='string'&&/^[1-9][0-9]*$/.test(t.profileVersion)&&t.memberPolicyVersion==='explicit_member_profile_v1'))))throw failure('HISTORY_KIND_INVALID');
 return{accountId:history.accountId,characterId:history.characterId,epoch:history.epoch,conversationType:history.conversationType,projectionVersion:3,turns:history.turns.map(t=>({operationKind:'text_v1',role:t.role,parts:t.parts,profileVersion:t.profileVersion,memberPolicyVersion:t.memberPolicyVersion,...(t.deliveryStatus===undefined?{}:{deliveryStatus:t.deliveryStatus})}))};
}
module.exports={assertOperationKind,projectTextHistory};
