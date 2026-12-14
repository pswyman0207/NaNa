'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {terminalFinishFor}=require('./humanReplyNativeStore.cjs');
// Provenance is process-local and cannot be recreated from JSON or an error code.
const preparedFailures=new WeakMap(),beforeDispatchFailures=new WeakMap(),outcomes=new WeakMap();
const object=x=>x!==null&&(typeof x==='object'||typeof x==='function');
function eventIdentity(event){
 if(!event||typeof event.serviceAccountRef!=='string'||typeof event.peerRef!=='string'||typeof event.eventRef!=='string'||typeof event.text!=='string')return null;
 return {serviceAccountRef:event.serviceAccountRef,peerRef:event.peerRef,eventRef:event.eventRef,text:event.text,replyQuote:event.replyQuote??null};
}
function capturePrepareIdentity(event,initial){
 const identity=eventIdentity(event);
 return identity&&initial?.scope&&initial?.route?structuredClone({scope:initial.scope,route:initial.route,event:identity}):null;
}
function matchesRecord(evidence,record){
 const event=eventIdentity(record?.event);
 return record?.durableText===true&&record.phase==='waiting'&&event!==null&&evidence.operationId===record.operationId&&evidence.scope.accountId===record.accountId&&same(evidence.scope,record.scope)&&same(evidence.route,record.binding)&&same(evidence.event,event);
}
function recordTerminalPrepareFailure(error,receipt,{scope,route,operationId,event}){
 const native=terminalFinishFor(receipt),identity=eventIdentity(event);
 if(!object(error)||!native||!identity||native.operationId!==operationId||!same(native.scope,scope))return;
 preparedFailures.set(error,structuredClone({scope,route,operationId,event:identity,nativeState:native.nativeState}));
}
function confirmBeforeDispatchFailure(error,identity){
 if(!object(error))return;
 const evidence=preparedFailures.get(error);
 if(!evidence||!identity||!same(evidence.scope,identity.scope)||!same(evidence.route,identity.route)||!same(evidence.event,identity.event))return;
 beforeDispatchFailures.set(error,evidence);
}
function terminalFailureOutcome(error,record){
 const evidence=object(error)?beforeDispatchFailures.get(error):null;
 if(!evidence||!matchesRecord(evidence,record))return null;
 const outcome=Object.freeze({outcome:'failed_no_send'});
 outcomes.set(outcome,evidence);
 return outcome;
}
function terminalResolutionFor(outcome,record){
 const evidence=object(outcome)?outcomes.get(outcome):null;
 if(!evidence||!matchesRecord(evidence,record))return null;
 return {version:1,outcome:'failed',dispatchEvidence:'not_submitted',nativeState:evidence.nativeState,source:'new_claim_finish_ack_before_dispatch'};
}
module.exports={capturePrepareIdentity,recordTerminalPrepareFailure,confirmBeforeDispatchFailure,terminalFailureOutcome,terminalResolutionFor};
