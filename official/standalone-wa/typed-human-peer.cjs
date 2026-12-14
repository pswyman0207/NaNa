'use strict';
const {createConcreteHumanReplyProducer} = require('./worker/media/r3/concreteHumanReplyProducer.cjs');
const {dispatchPreparedReply} = require('./worker/media/voice/preparedReply.cjs');

// openResources belongs to the protected composition root: per-peer sidecar,
// provider, admission, media peers and original text/fallback policy. It must
// use the SDK client supplied by the caller, never construct another client.
async function openTypedHumanPeer(channel, openResources) {
  const {store, owner, ref, peer, isCurrent, withPreparedReply} = channel;
  const resources = await openResources(channel);
  let typed;
  try {
    typed = createConcreteHumanReplyProducer({
      ...resources.producerOptions, instance:owner.instance, appearanceRuntime:store.appearance,
      query:(sql,args)=>store.authority.query(sql,args), serviceAccountRef:ref,
      approvedPeer:peer, serviceCurrent:isCurrent
    });
  } catch (error) {
    await resources.close();
    throw error;
  }
  return {
    consume(event, initial, arrival, markStage) {
      const scheduled = {...typed,
        async respondGeneratedPhoto(plan, fence) {
          markStage?.('photo_handoff');
          try { return await typed.respondGeneratedPhoto(plan, fence); }
          catch (error) {
            const diagnostic = require('./worker/errorTaxonomy.cjs').safeErrorFields(error);
            markStage?.('photo_handoff', diagnostic.sqlState || diagnostic.code || diagnostic.constantMessage);
            throw error;
          }
        },
        prepare:(original, snapshot)=>
        resources.generationTurns.run('human-reply', async () => {
          if (snapshot.existingOperation) return typed.prepare(original, snapshot);
          markStage?.('classify');
          const route = await resources.classifyTurn(original, snapshot);
          if (!isCurrent()) throw Error('WA_OWNER_NO_LONGER_CURRENT');
          markStage?.('prepare');
          const intake = route === 'conversation' ? null : resources.photoIntake.read(original);
          return typed.prepare(original, snapshot, intake, false, route);
        })};
      return dispatchPreparedReply({
        event, initial, producer:scheduled, photoTextFallback:false,
        scheduleMedia: task => resources.mediaTurns.admit(peer, task),
        onMediaState: resources.onMediaState,
        sendText(plan, options = {}) {
          // The original legacy projection and exceptional non-delivery policy
          // belong to the peer; do not synthesize text or invoke a second reply.
          markStage?.('send_text');
          if (options.legacy || options.photoWithheldFallback)
            return resources.originalTextBranch({event,initial,plan,options,typed,arrival});
          return withPreparedReply(request => typed.cachedText(plan,request), event);
        }
      });
    },
    async close() {
      try { await typed.close(); } finally { await resources.close(); }
    }
  };
}
module.exports = {openTypedHumanPeer};
