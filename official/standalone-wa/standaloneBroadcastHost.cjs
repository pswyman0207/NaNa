'use strict';
/**
 * Broadcast host (7080). Started from wa-session after createBoundText (alongside proactive).
 * Own campaign/recipient claim loop. RealWa send inherits withSdkSendLock.
 */
const { createBroadcastRuntime } = require('./worker/broadcast/broadcastRuntime.cjs');
const fail = c => Object.assign(Error(c), { code: c });

async function startStandaloneBroadcast({
  client, owner, serviceAccountRef, isCurrent, store, onSafeState = () => {}, signal = null
} = {}) {
  if (!client || !owner?.instance || typeof serviceAccountRef !== 'string' || !store?.authority?.query)
    throw fail('STANDALONE_BROADCAST_HOST_REQUIRED');
  const runtime = createBroadcastRuntime({
    query: store.authority.query,
    instance: owner.instance,
    serviceAccountRef,
    client,
    isCurrent: () => isCurrent() === true && !(signal && signal.aborted),
    onSafeState
  });
  await runtime.start();
  return Object.freeze({
    runtime,
    async close() { await runtime.close(); },
    inspect: () => runtime.inspect()
  });
}

module.exports = { startStandaloneBroadcast };
