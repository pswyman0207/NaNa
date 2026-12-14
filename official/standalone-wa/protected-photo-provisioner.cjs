'use strict';

const {createReferencePhotoSource} = require('./worker/media/photo/referencePhotoSource.cjs');
const {createRealHumanPhotoSender} = require('./worker/media/photo/realHumanPhotoSender.cjs');
const {createHumanPhotoRuntime} = require('./worker/media/photo/humanPhotoRuntime.cjs');
const {logCaught} = require('./worker/errorTaxonomy.cjs');

// The original peerChannel already owns these per-peer media handles.
// openTypedHumanPeer supplies the account, owner, appearance and query separately.
function originalProducerOptions({
  humanReplyOptions, voicePeer, photoRuntime,
  job010Intake, pool, assertTextLanguageCapability
}) {
  return {
    sidecar: humanReplyOptions.sidecar,
    provider: humanReplyOptions.provider,
    admission: humanReplyOptions.admission,
    voicePeer,
    photoRuntime,
    semanticPhotoRuntime: job010Intake,
    pool,
    assertTextLanguageCapability
  };
}

// Construct only resources that the standalone service can own from config.
async function createConfiguredServiceResources(input, textRoute) {
  const {createHumanReplyAdmission} = require('./worker/media/r3/humanReplyAdmission.cjs');
  const {createSidecar} = require('./worker/media/nativeSidecar.cjs');
  const {createPeerTurnScheduler} = require('./worker/media/voice/preparedReply.cjs');
  const {createPhotoIntake} = require('./worker/media/r3/photoIntake.cjs');
  const {operationIdFor} = require('./worker/vendor/model-real-wa-review/websiteRealWaRouting.cjs');
  const {MessageMedia} = require('./node_modules/whatsapp-web.js');
  const catalog = require('./worker/vendor/dog-registry-review/data/public-catalogs.json');
  const {openai, openaiUnavailable, ...provider} = input.provider;
  const photoSource = input.media?.enabled === true
    ? {catalog, galleryRoot: input.media.galleryRoot}
    : null;
  const owned = [];
  function own(resource) { owned.push(resource); return resource; }
  let closing;
  function close() {
    if (!closing) {
      closing = (async () => {
        const errors = [];
        for (const resource of owned.splice(0).reverse()) {
          try { await resource.close(); } catch (error) { errors.push(error); }
        }
        if (errors.length) throw new AggregateError(errors, 'Service resource cleanup failed');
      })();
    }
    return closing;
  }
  try {
    const admission = own(createHumanReplyAdmission());
    const sidecar = own(await createSidecar({...provider, visionEnabled: false}, {humanReplyAdmission: admission, route: textRoute, standaloneRunner: require('./local-text.cjs')}));
    const generationTurns = own(createPeerTurnScheduler({maxQueued: 100}));
    const mediaTurns = own(createPeerTurnScheduler({maxQueued: 100}));
    const photoIntake = own(createPhotoIntake({operationIdFor}));
    if(!sidecar.routeEnabled)throw Error('OPENAI_TEXT_ROUTE_UNAVAILABLE');
    return {provider, photoSource, admission, sidecar, generationTurns, mediaTurns, photoIntake, MessageMedia, close};
  } catch (error) {
    try { await close(); } catch (cleanup) { throw new AggregateError([error, cleanup], 'Service resource startup failed'); }
    throw error;
  }
}


// The originating service must supply the real schedulers, fallback and SDK
// callbacks, all bound to this same current service. These are not serializable.
async function openOriginalHumanResources(channel, host) {
  const {client, store, ref, peer, isCurrent} = channel;
  const {humanReplyOptions, MessageMedia, onSafeState} = host;
  const common = {
    query: store.authority.query, instance: humanReplyOptions.instance,
    serviceAccountRef: ref, approvedPeer: peer
  };
  let source, sender, photoRuntime, voicePeer;
  async function closeResources(resources) {
    const errors = [];
    for (const resource of resources) {
      try { await resource?.close(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, 'WA_CHANNEL_CLOSE_UNCONFIRMED');
  }
  if (humanReplyOptions.photoSource) {
    try {
      source = createReferencePhotoSource({
        query: common.query, instance: common.instance,
        catalog: humanReplyOptions.photoSource.catalog, galleryRoot: humanReplyOptions.photoSource.galleryRoot
      });
      sender = createRealHumanPhotoSender({
        client, MessageMedia, source, serviceAccountRef: ref, approvedPeer: peer,
        beforePart: (request, ordinal) => photoRuntime.assertBeforePart(request, ordinal),
        onSafeDecision: decision => onSafeState({phase: 'outgoing_photo_receipt_observation', ...decision})
      });
      photoRuntime = createHumanPhotoRuntime({...common, source, sender, serviceCurrent: isCurrent});
    } catch {
      photoRuntime = null;
      await closeResources([sender, source]).catch(error => logCaught('standalone/provision/reference', error));
      sender = source = null;
      onSafeState({phase: 'optional_photo_unavailable'});
    }
  }
  try {
    voicePeer = humanReplyOptions.voiceResources?.createPeer({
      client, MessageMedia, serviceAccountRef: ref, approvedPeer: peer, assertServiceCurrent: isCurrent,
      onSafeDecision: decision => onSafeState({phase: 'outgoing_audio_receipt_observation', ...decision})
    });
  } catch { onSafeState({phase: 'human_audio_sealed'}); }
  const resources = [voicePeer, photoRuntime, sender, source];
  if (!isCurrent()) {
    await closeResources(resources);
    throw Error('WA_SERVICE_UNAVAILABLE');
  }
  return {
    producerOptions: originalProducerOptions({...host, voicePeer, photoRuntime}),
    generationTurns: host.generationTurns, mediaTurns: host.mediaTurns, photoIntake: host.photoIntake,
    onMediaState: outcome => onSafeState({
      phase: 'optional_media_finished', kind: outcome.kind, status: outcome.status, code: outcome.code, sent: outcome.sent
    }),
    classifyTurn: host.classifyTurn,
    originalTextBranch: args => host.originalTextBranch(channel, args),
    close: () => closeResources(resources)
  };
}

// Per-channel callback used by the existing typed-peer constructor.
function bindRecordHumanResources(openResources, runtime, galleryRoot) {
  return async function openRecordHumanResources(channel) {
    const ordinary = await openResources(channel);
    let generatedPhotoRuntime;
    try {
      generatedPhotoRuntime = runtime.createRecordPeer({
        approvedPeer: channel.peer, galleryRoot, serviceCurrent: channel.isCurrent,
        client: channel.client
      });
    } catch (error) {
      logCaught('standalone/provision/record-peer', error);
    }
    async function close() {
      try { await generatedPhotoRuntime?.close(); } finally { await ordinary.close(); }
    }
    if (!channel.isCurrent()) {
      await close();
      throw Error('WA_SERVICE_UNAVAILABLE');
    }
    return {
      ...ordinary,
      producerOptions: {...ordinary.producerOptions, generatedPhotoRuntime},
      close
    };
  };
}

// descriptor is resolved by the child's service-scoped configuration reader.
async function createHumanServiceSupplier(descriptor, identity, pool, textRoute) {
  const configured = await createConfiguredServiceResources(descriptor,textRoute);
  const {sidecar, provider, admission, photoSource, MessageMedia,
    generationTurns, mediaTurns, photoIntake} = configured;
  const owned = [configured];
  let closing;
  function close() {
    return closing ??= (async () => {
      const errors = [];
      for (const resource of owned.splice(0).reverse()) {
        try { await resource.close(); } catch (e) { errors.push(e); }
      }
      if (errors.length) throw new AggregateError(errors, 'Human service cleanup failed');
    })();
  }
  function own(resource) { owned.push(resource); return resource; }
  try {
    const {createLocalServerBinding} = require('./worker/vendor/model-sidecar-review/source/websiteLocalQwenBinding.js');
    const {compileConnectionPolicy} = require('./worker/vendor/node-https-transport-review/source/websiteQwenConnectionPolicy.js');
    const {createNodeHttpsTransport} = require('./worker/vendor/node-https-transport-review/source/websiteNodeHttpsTransport.js');
    const {createPeerTurnScheduler} = require('./worker/media/voice/preparedReply.cjs');
    const profile = {source:'existing_local_qwen',location:'local_node',endpoint:sidecar.endpoint,
      apiModelId:provider.model,authMode:'bearer',verification:{endpoint:true,model:true,auth:true,tls:true},
      timeoutMs:120000,capacity:{maxConcurrentTurns:1,maxQueuedTurns:0}};
    const policyOptions = {mode:'production',deployment:'local_node'};
    const policy = compileConnectionPolicy(profile, policyOptions);
    const transport = own(createNodeHttpsTransport({endpoint:policy.endpoint,
      timeoutMs:policy.timeoutMs,tls:{caPem:provider.ca}}));
    const binding = own(await createLocalServerBinding({profile,policyOptions,transport,
      resolveServerAuth:async()=>({kind:'bearer',token:provider.apiKey})}));
    const bindingTurns = own(createPeerTurnScheduler({maxQueued:100}));
    let voiceResources;
    if (descriptor.voice?.enabled === true) {
      try {
        const {createPooledVoiceResources} = require('./worker/media/pooledVoiceResources.cjs');
        const {poolMetadata,qualificationReceipts,profiles,parityEvidence,catalogId} = descriptor.voice;
        voiceResources = own(await createPooledVoiceResources({pool,instance:identity.instance,
          poolMetadata,qualificationReceipts,profiles,parityEvidence,catalogId}));
      } catch { console.log('PUBLIC_HUMAN_AUDIO_SEALED qualification_or_private_pool_unavailable=true'); }
    }
    const humanReplyOptions = {sidecar,provider,admission,photoSource,voiceResources,
      instance:identity.instance,producerEnrollment:globalThis[Symbol.for('nana.wa.producer.enrollment')]};
    return {
      close,
      // reconnect 20261205: expose for proactive photoSupport (sidecar/provider/instance)
      humanReplyOptions,
      capturePhotoArrival:event=>photoIntake.capture(event),
      openHumanResources(channel) {
        return openOriginalHumanResources(channel, {humanReplyOptions,MessageMedia,
          generationTurns,mediaTurns,photoIntake,pool,onSafeState:channel.onSafeState,
          assertTextLanguageCapability:channel.assertTextLanguageCapability,
          classifyTurn:(event,snapshot)=>bindingTurns.run('inbound-route',
            ()=>require('./standalone-turn-route.cjs').selectTurnRoute(
              request=>channel.store.callTextModel({...request,scope:snapshot.scope}),event,snapshot)),
          originalTextBranch:(current,args)=>bindingTurns.run('original-binding',
            ()=>binding.runTurn(call=>current.originalTextBranch(call,args)))});
      }
    };
  } catch (error) {
    try { await close(); } catch (cleanup) { throw new AggregateError([error,cleanup],'Human service startup failed'); }
    throw error;
  }
}

module.exports = {createConfiguredServiceResources, createHumanServiceSupplier, bindRecordHumanResources};

