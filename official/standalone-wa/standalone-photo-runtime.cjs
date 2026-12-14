'use strict';

const {isVerifiedStore} = require('./transport-store.cjs');

// Settlement half of the standalone runtime. The enrolled sender owns the
// journal and hands its original opaque handle to recordConfirmedIntent.
// This module supplies neither enrollment nor authority to dispatch.
function bindSenderJournal({store, identity, journal, lease, owner, signal}) {
  const enrollmentKey = Symbol.for('nana.wa.producer.enrollment');
  const signed = globalThis[enrollmentKey];
  const e = signed?.enrollment;
  if (!isVerifiedStore(store) || !signal || !owner || typeof lease?.assertCurrent !== 'function')
    throw Error('STANDALONE_SCOPED_RUNTIME_REQUIRED');
  if (!e || !Object.isFrozen(e) || !Object.isFrozen(signed) || e.version !== 1 ||
      !identity || identity.workerPid !== process.pid || identity.hostPid !== process.ppid ||
      e.workerPid !== process.pid || e.supervisorPid !== process.ppid ||
      typeof e.workerInstance !== 'string' || e.workerInstance !== identity.instance ||
      !/^\d{17,18}$/.test(e.workerCreation ?? '') || e.workerCreation !== identity.workerCreation ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(e.enrollmentId ?? '') ||
      !/^[a-f0-9]{64}$/.test(signed.enrollmentDigest ?? '') ||
      !/^wwebjs:[a-f0-9]{64}$/.test(e.serviceAccountRef ?? ''))
    throw Error('STANDALONE_CURRENT_ENROLLMENT_REQUIRED');

  function assertOwner() {
    if (signal.aborted || globalThis[enrollmentKey] !== signed ||
        lease.assertCurrent(owner, e.serviceAccountRef) !== true)
      throw Error('STANDALONE_PHOTO_OWNER_LOST');
  }
  assertOwner();
  const intents = new Map();
  const proofs = new WeakMap();
  signal.addEventListener('abort', () => intents.clear(), {once:true});

  function matchesRecipe(b, recipe, digest) {
    return b.operationId === recipe.op && b.accountId === recipe.account &&
      b.peerRef === recipe.recipient && b.contentHash === digest;
  }
  return Object.freeze({
    async recordConfirmedIntent(handle) {
      assertOwner();
      // bindingOf authenticates by this journal's private WeakMap. A copied
      // handle or a database operation ID cannot identify the original intent.
      const binding = journal.bindingOf(handle);
      const {producer} = binding;
      if (producer?.enrollmentId !== e.enrollmentId || producer.workerCreation !== e.workerCreation ||
          producer.enrollmentDigest !== signed.enrollmentDigest)
        throw Error('STANDALONE_PHOTO_PRODUCER_MISMATCH');
      if (binding.originalWorker !== e.workerInstance || binding.serviceAccountRef !== e.serviceAccountRef ||
          !journal.intentRecorded(handle)) throw Error('STANDALONE_ORIGINAL_INTENT_REQUIRED');
      const prior = intents.get(binding.operationId);
      if (prior && prior.handle !== handle) throw Error('STANDALONE_ORIGINAL_HANDLE_CONFLICT');
      if (!prior) intents.set(binding.operationId, {handle, binding, accepted:null});
    },
    recordNativeSettlement(handle, outcome, db) {
      assertOwner();
      const binding = journal.bindingOf(handle);
      const entry = intents.get(binding.operationId);
      if (!entry || entry.handle !== handle) throw Error('STANDALONE_ORIGINAL_INTENT_REQUIRED');
      const part = outcome.parts[0];
      if (part.disposition !== 'accepted') return;
      const saved = journal.inspect(handle).record.outcomes.find(x =>
        x.confirmed === true && !x.superseded && x.outcome.eventId === outcome.eventId);
      if (db?.action !== 'receipt_recorded' || db.receiptRecorded !== true ||
          db.deliveryReceipt?.platformAccepted !== true || db.deliveryReceipt.allPartsAccepted !== true ||
          saved?.outcome.parts.length !== 1 || saved.outcome.parts[0].disposition !== 'accepted' ||
          saved.outcome.parts[0].messageId !== part.messageId || saved.outcome.parts[0].ack !== part.ack ||
          !Number.isInteger(part.ack) || part.ack < 2 || part.ack > 4 ||
          !/^sdk-out-v1:[a-f0-9]{64}$/.test(part.messageId))
        throw Error('STANDALONE_ACCEPTED_SETTLEMENT_UNCONFIRMED');
      if (entry.accepted && (entry.accepted.key !== part.messageId || entry.accepted.event !== outcome.eventId))
        throw Error('STANDALONE_SETTLEMENT_CONFLICT');
      entry.accepted = {key:part.messageId,event:outcome.eventId};
    },
    deliveryEvidence(recipe, job) {
      assertOwner();
      const entry = intents.get(recipe.op);
      if (!entry?.accepted || !matchesRecipe(entry.binding, recipe, job.digest) ||
          (job.message && job.message !== entry.accepted.key)) return null;
      const proof = Object.freeze({account:recipe.account, op:recipe.op, recipient:recipe.recipient,
        digest:job.digest, key:entry.accepted.key, deviceAccepted:true});
      proofs.set(proof, entry);
      return proof;
    },
    settle(recipe, proof) {
      // Generated sender owns the only native settlement. Queue acknowledgement is read-only.
      assertOwner();
      const entry = intents.get(recipe.op);
      if (!entry?.accepted || proofs.get(proof) !== entry ||
          !matchesRecipe(entry.binding, recipe, proof.digest) || proof.key !== entry.accepted.key)
        throw Error('STANDALONE_SENDER_SETTLEMENT_REQUIRED');
    },
    afterSettled(recipe, proof) {
      const entry = intents.get(recipe.op);
      if (entry?.accepted?.key===proof.key && entry.accepted.event===proof.eventId && matchesRecipe(entry.binding,recipe,proof.digest)) intents.delete(recipe.op);
      proofs.delete(proof);
    }
  });
}

// Loaded by the verified child before connectWebsite acquires its SDK session.
// The fixed wiring module supplies the native resources. Its owner and journal
// become available later, after that same session acquires its lease.
async function open({store, signal, identity, photoInputs}) {
  const {createHash} = require('node:crypto');
  const {isDeepStrictEqual} = require('node:util');
  const path = require('node:path');
  const {openQueue} = require('./queue.cjs');
  const enrollmentKey = Symbol.for('nana.wa.producer.enrollment');
  const signed = globalThis[enrollmentKey];
  const e = signed?.enrollment;
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  if (!isVerifiedStore(store) || typeof store.authority?.query !== 'function' ||
      !(signal instanceof AbortSignal) || !identity || identity.workerPid !== process.pid ||
      identity.hostPid !== process.ppid) throw Error('STANDALONE_SCOPED_RUNTIME_REQUIRED');
  if (!e || !Object.isFrozen(e) || !Object.isFrozen(signed) || e.version !== 1 ||
      !hex(signed.enrollmentDigest) || e.workerPid !== process.pid || e.supervisorPid !== process.ppid ||
      !e.workerInstance || identity.instance !== e.workerInstance ||
      !/^\d{17,18}$/.test(e.workerCreation) || identity.workerCreation !== e.workerCreation ||
      !/^wwebjs:[a-f0-9]{64}$/.test(e.serviceAccountRef)) throw Error('STANDALONE_CURRENT_ENROLLMENT_REQUIRED');

  let producer, queue, bound, closing, closed = false;
  const reviewed = new Map();
  function active() {
    if (closed || signal.aborted || globalThis[enrollmentKey] !== signed)
      throw Error('STANDALONE_PHOTO_OWNER_LOST');
  }
  function bindOriginalJournal({journal, lease, owner}) {
    active();
    if (bound) {
      if (bound.owner !== owner || bound.lease !== lease || bound.journal !== journal)
        throw Error('STANDALONE_PHOTO_OWNER_CHANGED');
      return bound.adapter;
    }
    const adapter = bindSenderJournal({store, identity, journal, lease, owner, signal});
    bound = {owner, lease, journal, adapter};
    return adapter;
  }
  function close() {
    closed = true;
    if (!closing) closing = Promise.resolve().then(async () => {
      try { await producer?.close?.(); }
      finally { reviewed.clear(); bound = undefined; queue?.close(); }
    });
    return closing;
  }
  try {
    active();
    // Fixed protected-bundle import. A missing producer is a wiring blocker.
    const wiringPath = path.join(__dirname, 'standalone-photo-wiring.cjs');
    if (!require('node:fs').existsSync(wiringPath)) throw Error('STANDALONE_PHOTO_WIRING_REQUIRED');
    const {openDispatchOnlyProducer} = require(wiringPath);
    queue = openQueue(photoInputs.freshQueueFile, {freshSdkOnly:true});
    producer = await openDispatchOnlyProducer({store, signal, identity, bindOriginalJournal,queue,photoInputs});
    active();
    for (const method of ['decide','submitFresh','readFreshOutput','current','reviewToOutput','bindCurrentSender','dispatchReviewed','close']) {
      if (typeof producer?.[method] !== 'function') throw Error('STANDALONE_PHOTO_WIRING_INCOMPLETE');
    }
    if (!hex(producer.bridgeKeyId) || !path.isAbsolute(producer.freshQueueFile))
      throw Error('STANDALONE_PHOTO_WIRING_INCOMPLETE');
    const photo = Object.freeze({
      decide(event) { active(); return producer.decide(event); },
      submitFresh(recipe) { active(); return producer.submitFresh(recipe); },
      readFreshOutput(recipe,prompt) { active(); return producer.readFreshOutput(recipe,prompt); },
      async current(recipe) {
        active();
        const current = await producer.current(recipe);
        active();
        if (current !== true) reviewed.delete(recipe.op);
        return current === true;
      },
      async review(recipe, bytes, digest, prompt) {
        active();
        if (!Buffer.isBuffer(bytes) || hash(bytes) !== digest) throw Error('STANDALONE_OUTPUT_DIGEST_MISMATCH');
        const out = await producer.reviewToOutput(recipe, bytes, digest, prompt);
        active();
        if (out?.allowed !== true) return false;
        if (out.operationId !== recipe.op || out.contentHash !== digest || out.prompt !== prompt ||
            out.recipient !== recipe.recipient || out.scope?.accountId !== recipe.account ||
            out.scope.characterId !== recipe.character || out.scope.epoch !== recipe.epoch ||
            typeof out.caption !== 'string' || !hex(out.worldStateDigest))
          throw Error('STANDALONE_REVIEW_BINDING_MISMATCH');
        if (reviewed.has(recipe.op)) throw Error('STANDALONE_DUPLICATE_OUTPUT');
        reviewed.set(recipe.op, {recipe:structuredClone(recipe), output:structuredClone(out)});
        return true;
      },
      async sendPhotoIfCurrent(request) {
        active();
        const {recipe, bytes, digest, owner, serviceRef} = request;
        const saved = reviewed.get(recipe.op);
        if (!saved || !isDeepStrictEqual(saved.recipe, recipe) || serviceRef !== e.serviceAccountRef ||
            !owner || !Buffer.isBuffer(bytes) || hash(bytes) !== digest || saved.output.contentHash !== digest)
          throw Error('STANDALONE_REVIEWED_SEND_REQUIRED');
        // Consume before the first await. An ambiguous result cannot resend.
        reviewed.delete(recipe.op);
        const out = saved.output;
        const captionHash = hash(Buffer.from(out.caption, 'utf8'));
        // connectWebsite acquires the real client and owner after open returns.
        // Bind that existing session's original journal before the first DB assertion.
        await producer.bindCurrentSender(request.client, owner, serviceRef, request.lease, request.sdkEvents);
        async function assertOutputCurrent() {
          active();
          if (!bound || bound.owner !== owner || bound.lease.assertCurrent(owner, serviceRef) !== true)
            throw Error('STANDALONE_PHOTO_OWNER_LOST');
          const row = await store.authority.query(
            'select local_sandbox.website_assert_generated_output_current_v1($1,$2,$3,$4,$5,$6) state',
            [recipe.account, recipe.op, e.workerInstance, digest, captionHash, out.worldStateDigest]);
          active();
          if (bound.lease.assertCurrent(owner, serviceRef) !== true || row?.authorized !== true ||
              row.contentHash !== digest || row.captionHash !== captionHash || row.worldStateDigest !== out.worldStateDigest ||
              !isDeepStrictEqual(row.scope,out.scope) || row.inputMode !== out.inputMode ||
              (out.inputMode === 'pet_selected_reference_v1' && !isDeepStrictEqual(row.petReference,out.petReference)))
            throw Error('STANDALONE_OUTPUT_NOT_CURRENT');
        }
        await assertOutputCurrent();
        return producer.dispatchReviewed(request, out, assertOutputCurrent);
      },
      deliveryEvidence(recipe, job) {
        active();
        const s=JSON.parse(job.record_v2);
        if(!s?.sender)return null;
        const journal=bound?.journal ?? require('./worker/generated/photoReceiptJournal.cjs').createStandalonePhotoReceiptJournal();
        return require('./record-delivery.cjs').confirmedDelivery(journal.inspectRecordedId(s.sender.journalId),recipe,job,s);
      },
      afterSettled(recipe, proof) {
        bound?.adapter.afterSettled(recipe, proof);
        require('./worker/media/r3/photoScene.cjs').confirmRecentPhotoShot({accountId:recipe.account,characterId:recipe.character,epoch:recipe.epoch},recipe.op);
      },
      settle(recipe, proof) {
        active();
        // Native settlement is already confirmed in the original sender journal.
        const confirmed=photo.deliveryEvidence(recipe,queue.read(recipe.op));
        if(!confirmed || !isDeepStrictEqual(confirmed,proof))throw Error('ORIGINAL_SETTLEMENT_UNCONFIRMED');
      }
    });
    return Object.freeze({bridgeKeyId:producer.bridgeKeyId, queue, photo, close, createRecordPeer: options => producer.createRecordPeer(options)});
  } catch (error) { await close(); throw error; }
}
module.exports = {open, bindSenderJournal};
