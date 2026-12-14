'use strict';
// Arrival metadata only: no message text, cookies or delivery decisions. Captured
// before the per-peer queue, so queued follow-ups retain their causal predecessor.
function createPhotoIntake({operationIdFor,now=()=>new Date(),capacity=1024}={}){
 if(typeof operationIdFor!=='function'||!Number.isInteger(capacity)||capacity<1||capacity>1024)throw Error('PHOTO_INTAKE_REQUIRED');
 const events=new WeakMap(),peers=new Map();let closed=false;
 return Object.freeze({capture(event){
  if(closed||!event||typeof event.serviceAccountRef!=='string'||typeof event.peerRef!=='string')throw Error('PHOTO_INTAKE_REQUIRED');
  if(events.has(event))return events.get(event);
  const key=JSON.stringify([event.serviceAccountRef,event.peerRef]),operationId=operationIdFor(event);
  const predecessorOperationId=peers.get(key)||null,arrivedAt=now().toISOString();
  const value=Object.freeze({arrivedAt,predecessorOperationId});events.set(event,value);
  peers.delete(key);peers.set(key,operationId);if(peers.size>capacity)peers.delete(peers.keys().next().value);
  return value;
 },read:event=>events.get(event)||null,inspect:()=>({retainedPeers:peers.size,closed}),close(){closed=true;peers.clear();}});
}
module.exports={createPhotoIntake};
