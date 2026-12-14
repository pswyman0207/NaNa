'use strict';
const {bindRecordHumanResources} = require('./protected-photo-provisioner.cjs');
const inputs = require('./protected-photo-inputs.cjs');

// Called by the protected composition root with provisioned resources for this service.
function bindProtectedPhotoInputs({store, identity, freshQueueFile, galleryRoot}) {
  const catalog = require('./worker/vendor/dog-registry-review/data/public-catalogs.json');
  const readReference = inputs.createReferenceReader({
    instance: identity.instance,
    catalog,
    galleryRoot,
    query: (sql, args) => store.authority.query(sql, args)
  });
  let sessionOwner;
  let assertSoleOwner;
  function bindAcquiredSession(owner, assertCurrent) {
    sessionOwner = owner;
    assertSoleOwner = assertCurrent;
  }
  async function assertCurrentWorker(instance) {
    if (sessionOwner?.instance !== instance || instance !== identity.instance)
      throw Error('ORIGINAL_WORKER_CHANGED');
    await assertSoleOwner();
  }
  const photoInputs = Object.freeze({
    freshQueueFile,
    assertCurrentWorker,
    readReference,
    planOriginal: inputs.planOriginal,
    currentOriginal: require('./current-original.cjs').createCurrentOriginal(store)
  });
  return {photoInputs, bindAcquiredSession};
}

// The existing verified caller already owns the store and stop lifecycle.
// Use these two returned capabilities with its one existing connectWebsite call.
async function openWithProtectedResources({store, signal, identity, freshQueueFile, galleryRoot, openHumanResources}) {
  const {photoInputs, bindAcquiredSession} = bindProtectedPhotoInputs({
    store, identity, freshQueueFile, galleryRoot
  });
  const photoRuntime = require('./standalone-photo-runtime.cjs');
  const runtime = await photoRuntime.open({store, signal, identity, photoInputs});
  return {...runtime, bindAcquiredSession, openHumanResources: openHumanResources &&
    bindRecordHumanResources(openHumanResources, runtime, galleryRoot)};
}
async function openConfiguredStandalone({store,signal,identity,descriptor}) {
  const supplier = await store.openHumanService(descriptor,identity);
  try {
    const runtime = await openWithProtectedResources({store,signal,identity,
      freshQueueFile:descriptor.freshQueueFile,galleryRoot:descriptor.media.galleryRoot,
      openHumanResources:supplier.openHumanResources});
    return {...runtime, capturePhotoArrival:supplier.capturePhotoArrival,
      humanReplyOptions:supplier.humanReplyOptions||null,
      async close() { try { await runtime.close(); } finally { await supplier.close(); } }};
  } catch (error) {
    try { await supplier.close(); } catch (cleanup) { throw new AggregateError([error,cleanup],'Photo service startup failed'); }
    throw error;
  }
}
module.exports = {bindProtectedPhotoInputs, openWithProtectedResources, openConfiguredStandalone};
