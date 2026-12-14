'use strict';
// Broadcast schedule authority (7080). Own campaign/recipient tables only.
// Does not call website_proactive_* or website_pp_rw_claim_v1. Does not openQueue/fresh-wa-queue.
const fail = c => Object.assign(Error(c), { code: c });
const uuid = x => typeof x === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(x)
  && x !== '00000000-0000-0000-0000-000000000000';

function createBroadcastStore({ query, instance, serviceAccountRef } = {}) {
  if (typeof query !== 'function' || !uuid(instance) || typeof serviceAccountRef !== 'string' || !serviceAccountRef.trim())
    throw fail('BC_STORE_REQUIRED');
  let closed = false;
  const invoke = (name, args) => query(
    'select local_sandbox.' + name + '(' + args.map((_, i) => '$' + (i + 1)).join(',') + ') state',
    args
  );
  return Object.freeze({
    async claimNext() {
      if (closed) throw fail('BC_STORE_CLOSED');
      const v = await invoke('website_broadcast_claim_next_v1', [instance, serviceAccountRef]);
      if (v === null) return null;
      if (v?.kind !== 'broadcast_claim_v1' || !uuid(v.recipientId) || !uuid(v.claimToken) || !uuid(v.campaignId)
        || typeof v.peerRef !== 'string' || !/^\d{8,15}@c\.us$/.test(v.peerRef)
        || typeof v.body !== 'string' || !v.body.trim())
        throw fail('BC_CLAIM_INVALID');
      return Object.freeze(v);
    },
    async markSending(claim) {
      const v = await invoke('website_broadcast_mark_sending_v1', [claim.recipientId, instance, claim.claimToken]);
      if (v?.recorded !== true) throw fail('BC_MARK_SENDING_UNKNOWN');
      return v;
    },
    async noteSdk(claim, submittedAt) {
      const v = await invoke('website_broadcast_sdk_invoked_v1', [claim.recipientId, instance, claim.claimToken, submittedAt]);
      if (v?.recorded !== true) throw fail('BC_SDK_BOOKKEEPING_UNKNOWN');
      return v;
    },
    async result(claim, outcome, messageId = null, reason = null) {
      const v = await invoke('website_broadcast_result_v1', [
        claim.recipientId, instance, claim.claimToken, outcome, messageId, reason
      ]);
      if (v?.recorded !== true) throw fail('BC_RESULT_UNKNOWN');
      return v;
    },
    close() { closed = true; }
  });
}

module.exports = { createBroadcastStore };
