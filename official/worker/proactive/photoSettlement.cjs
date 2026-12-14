'use strict';
const {PHOTO_LIFECYCLE_STAGE}=require('../photoLifecycleEvents.cjs');
const {photoLifecycle}=require('../runtimeObservability.cjs');

// PostgreSQL owns parent/child evidence, quota and slot changes atomically.
// Both direct and queued callers use this boundary. Never retry an unknown
// query outcome, synthesize delivery proof, or turn pending into not_submitted.
const FINISH = 'select local_sandbox.website_pp_rw_photo_finish_v1($1,$2,$3,$4,$5) state';
const STATES = new Set(['accepted', 'text_only', 'not_submitted', 'pending', 'administratively_closed']);
function unknown() {
  return Object.assign(new Error('PHOTO_PARENT_SETTLEMENT_UNKNOWN'), {code:'PHOTO_PARENT_SETTLEMENT_UNKNOWN'});
}
async function finishPhotoSettlement(query, identity, allowText=false) {
  if (typeof query !== 'function' || !Array.isArray(identity) || identity.length !== 4 ||
      typeof allowText !== 'boolean') throw unknown();
  const value = await query(FINISH, [...identity, allowText]);
  if (value?.recorded !== true || !STATES.has(value.state) ||
      (value.dispatchAuthorized !== undefined && typeof value.dispatchAuthorized !== 'boolean') ||
      (value.dispatchAuthorized === true && (value.state !== 'text_only' || !allowText)) ||
      (value.state === 'administratively_closed' && (value.administrativelyClosed !== true || value.dispatchAuthorized !== false))) throw unknown();
  photoLifecycle({stage:PHOTO_LIFECYCLE_STAGE.PARENT_SETTLEMENT,parentOperationId:identity[0],state:value.state});
  return value;
}
module.exports = {finishPhotoSettlement};