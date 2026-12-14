'use strict';
const {createHash, randomUUID} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const {assembleGraph} = require('../../protected-photo-inputs.cjs');
const {recordComfy} = require('../../record-comfy.cjs');
const {compileGeneratedPhotoNegative} = require('../media/r3/photoScene.cjs');
const {MessageMedia} = require('../../node_modules/whatsapp-web.js');
const {createRealGeneratedPhotoSender} = require('./realGeneratedPhotoSender.cjs');
const {createStandalonePhotoReceiptJournal} = require('./photoReceiptJournal.cjs');
const {rwDurableLog} = require('../proactive/rwDurableLog.cjs');

// Log only runtime diagnostic tags, never error text, payload, or full operation ID.
const PRE_NOTE_REASONS = new Set([
  'GENERATED_DISPATCH_REQUIRED', 'RW_SERVICE_DRAINING', 'PROACTIVE_INBOUND_CHANGED',
  'CONTEXT_ACCEPTED_WORLD_STALE', 'OUTSIDE_PHOTO_WINDOW', 'PROACTIVE_PHOTO_CANCELLED',
  'MEDIA_TURN_EXPIRED', 'WA_SEND_DEADLINE', 'WA_PHOTO_OWNER_LOST', 'ENOTFOUND',
  'ENOENT', 'EACCES', 'EPERM', 'COMFY_RESPONSE_UNCONFIRMED',
  'GENERATED_REFERENCE_UPLOAD_INVALID', 'ORIGINAL_FILLED_GRAPH_REQUIRED',
  'ORIGINAL_PROMPT_UNCONFIRMED', 'NOTE_UNCONFIRMED',
]);
function notePhotoPreNoteFailure(operationId, stage, error) {
  try {
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(operationId)) return;
    const reason = PRE_NOTE_REASONS.has(error?.code) ? error.code
      : PRE_NOTE_REASONS.has(error?.message) ? error.message : 'UNCLASSIFIED';
    rwDurableLog('proactive_photo_pre_note_failed', {operationPrefix: operationId.slice(0, 8).toLowerCase(), stage, reason});
  } catch {} // Diagnostics must not replace the original result.
}

/**
 * Tight bridge onto the working user-requested generation primitives:
 * website_prepare/start + recordComfy, then plant into fresh-wa-queue (phase=output) and
 * reviewFreshOutput → prepareSend → real sender (same path as requested reviewToOutput).
 * Same Comfy HTTP client and SQL as submitFresh; no third stack; no inbound forge.
 * Does not reintroduce createGeneratedPhotoRuntime lease/photoIngress (not live-wired).
 */
function createProactiveRespondDriver(ctx) {
  const comfy = recordComfy();
  return async function driveRespond(args) {
    const {
      input, deliveryFence, source,
      query, instance, serviceAccountRef, approvedPeer,
      inputs, template, workflowHash, native,
      serviceCurrent, readPhotoArtifact, seedFor,
    } = args;
    const {
      currentOwner, requireOwner, track, client, e, signed, signal,
    } = ctx;

    // Proactive respond never goes through sendPhotoIfCurrent, so producer.bindCurrentSender
    // (which arms currentOwner via session.lease) usually never ran. Prefer the lease when
    // present; otherwise accept live channel.client + serviceCurrent + enrollment — same WA
    // ownership the proactive host already uses. Driver keeps its own receipt journal.
    function liveOwner() {
      if (typeof currentOwner === 'function' && currentOwner() === true) return true;
      return Boolean(client) && !signal?.aborted && serviceCurrent() === true &&
        globalThis[Symbol.for('nana.wa.producer.enrollment')] === signed;
    }
    function requireLiveOwner() {
      if (!liveOwner()) throw Object.assign(Error('WA_PHOTO_OWNER_LOST'), {code: 'WA_PHOTO_OWNER_LOST'});
    }

    deliveryFence?.assertCurrent();
    if (!liveOwner()) {
      throw Object.assign(Error('WA_PHOTO_OWNER_LOST'), {code: 'WA_PHOTO_OWNER_LOST', execution: 'not_started'});
    }
    if (!client) {
      throw Object.assign(Error('PHOTO_RUNTIME_REQUIRED'), {code: 'PHOTO_RUNTIME_REQUIRED', execution: 'not_started'});
    }

    const route = source?.route;
    const scope = input?.scope;
    const operationId = input?.operationId;
    const message = input?.message;
    if (!route || typeof scope?.accountId !== 'string' || typeof operationId !== 'string' || !message?.id ||
        route.peerRef !== approvedPeer || route.serviceAccountRef !== serviceAccountRef) {
      throw Object.assign(Error('PHOTO_RUNTIME_REQUIRED'), {code: 'PHOTO_RUNTIME_REQUIRED', execution: 'not_started'});
    }

    const preSend = typeof input.preSendCheck === 'function' ? input.preSendCheck : null;
    async function assertPre(stage, started) {
      deliveryFence?.assertCurrent();
      if (!preSend) return;
      const gate = await preSend({stage, started: started === true});
      if (input.origin === 'proactive' && gate !== true && gate?.ok !== true) {
        throw Object.assign(Error(gate?.code || 'PROACTIVE_PHOTO_CANCELLED'), {
          code: gate?.code || 'PROACTIVE_PHOTO_CANCELLED',
          execution: started ? 'unknown' : 'not_started',
        });
      }
    }

    await assertPre('before_generate', false);

    const objectMode = input.inputMode === 'object_without_reference_v1';
    const petMode = input.inputMode === 'pet_selected_reference_v1';
    const seed = seedFor({
      inputMode: input.inputMode,
      selectedImage: input.selectedImage,
      petContext: input.petContext,
      scope,
    });
    if (!objectMode && !petMode) {
      const appearance = input.appearanceBinding;
      if (!appearance || typeof appearance.appearancePrompt !== 'string' || !appearance.appearancePrompt.trim()) {
        throw Object.assign(Error('GENERATED_APPEARANCE_PROMPT_REQUIRED'), {
          code: 'GENERATED_APPEARANCE_PROMPT_REQUIRED', execution: 'not_started',
        });
      }
    }
    const generationPrompt = input.generationPrompt;
    if (typeof generationPrompt !== 'string' || !generationPrompt.trim() || !generationPrompt.isWellFormed()) {
      throw Object.assign(Error('GENERATED_PROMPT_REQUIRED'), {code: 'GENERATED_PROMPT_REQUIRED', execution: 'not_started'});
    }
    const expectation = input.publicationExpectation;
    if (!expectation || expectation.operationId !== operationId || !isDeepStrictEqual(expectation.scope, scope)) {
      throw Object.assign(Error('GENERATED_REVIEW_CONTEXT_REQUIRED'), {
        code: 'GENERATED_REVIEW_CONTEXT_REQUIRED', execution: 'not_started',
      });
    }
    if (!native?.artifacts?.reviewAvailable?.()) {
      throw Object.assign(Error('GENERATED_REVIEW_UNAVAILABLE'), {
        code: 'GENERATED_REVIEW_UNAVAILABLE', execution: 'not_started',
      });
    }

    const account = scope.accountId;
    const prepared = await query(
      'select local_sandbox.website_prepare_generated_photo_v2($1,$2,$3,$4,$5,$6,$7) state',
      [account, operationId, instance, input.proposalDigest, workflowHash, seed.mime, seed.byteLength],
    );
    if (prepared?.action !== 'prepared') {
      return Object.freeze({operationId, scope, status: 'unknown', sent: false, execution: 'not_started'});
    }
    deliveryFence?.assertCurrent();
    requireLiveOwner();

    const assembled = assembleGraph({
      template,
      workflowHash,
      generationPrompt,
      negativePrompt: compileGeneratedPhotoNegative({scope, worldSnapshot: input.worldSnapshot}),
      wireReference: objectMode ? false : expectation.inFrame !== false,
      referenceMime: seed.mime,
      inputMode: input.inputMode,
    }, prepared.generationId);

    let recipe;
    let promptId;
    let stage = 'start_registration';
    try {
      const start = await query(
        'select local_sandbox.website_start_generated_photo_v2($1,$2,$3,$4,$5) state',
        [account, operationId, instance, prepared.generationId, assembled.graphHash],
      );
      if (start?.authorized !== true || start.generationId !== prepared.generationId || start.graphHash !== assembled.graphHash) {
        throw Object.assign(Error('GENERATED_DISPATCH_REQUIRED'), {code: 'GENERATED_DISPATCH_REQUIRED', execution: 'not_started'});
      }
      stage = 'pre_submit_check';
      await assertPre('before_submit', true);

      recipe = {
        op: operationId, account, inbound: message.id, origin: 'proactive', recipient: approvedPeer,
        character: scope.characterId, epoch: scope.epoch, workflow: template, outputNode: '8',
      };

      let referenceBytes = null;
      try {
        if (!objectMode) {
          stage = 'reference_capture';
          const payload = prepared.referencePayload;
          const handle = petMode
            ? inputs.capturePet({
                scope, operationId, payload,
                reference: input.petContext?.reference || input.publicationExpectation?.petReference,
              })
            : await inputs.capture({scope, operationId, payload});
          try {
            stage = 'reference_artifact';
            referenceBytes = readPhotoArtifact(inputs, handle, {scope, operationId, mediaPayload: payload});
          } finally {
            inputs.release(handle);
          }
        }
        stage = 'pre_submit_owner';
        deliveryFence?.assertCurrent();
        requireLiveOwner();
        // THIS is the Comfy start — same recordComfy client as native submitFresh.
        stage = 'comfy_submit';
        promptId = await comfy.submit(recipe, prepared.generationId, assembled.graph, referenceBytes, seed.mime);
      } finally {
        referenceBytes?.fill?.(0);
      }
      stage = 'prompt_confirmation';
      if (promptId !== prepared.generationId) {
        throw Object.assign(Error('ORIGINAL_PROMPT_UNCONFIRMED'), {code: 'ORIGINAL_PROMPT_UNCONFIRMED', execution: 'unknown'});
      }

      stage = 'record_prompt';
      const noted = await query(
        'select local_sandbox.website_note_generated_job_v2($1,$2,$3,$4,$5) state',
        [account, operationId, instance, prepared.generationId, promptId],
      );
      if (noted?.recorded !== true) {
        throw Object.assign(Error('NOTE_UNCONFIRMED'), {code: 'NOTE_UNCONFIRMED', execution: 'unknown'});
      }
    } catch (error) {
      notePhotoPreNoteFailure(operationId, stage, error);
      throw error;
    }

    const deadline = Date.now() + 540000;
    let history = null;
    while (Date.now() < deadline) {
      deliveryFence?.assertCurrent();
      requireLiveOwner();
      history = await comfy.history(recipe, promptId, assembled.graph);
      if (history) break;
      await new Promise(r => setTimeout(r, 1500));
    }
    if (!history || !Buffer.isBuffer(history.bytes) || !history.bytes.length) {
      throw Object.assign(Error('GENERATED_OUTPUT_BYTES_REQUIRED'), {
        code: 'GENERATED_OUTPUT_BYTES_REQUIRED', execution: 'unknown',
      });
    }

    const bytes = history.bytes;
    const mime = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      ? 'image/png'
      : (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) ? 'image/jpeg' : null;
    if (!mime) {
      bytes.fill(0);
      throw Object.assign(Error('ORIGINAL_IMAGE_MIME_INVALID'), {code: 'ORIGINAL_IMAGE_MIME_INVALID', execution: 'unknown'});
    }
    const contentHash = createHash('sha256').update(bytes).digest('hex');
    const terminalProof = {
      purpose: 'website_comfy_owned_terminal_v1',
      generationId: promptId,
      promptId,
      workflowHash,
      graphHash: assembled.graphHash,
      referenceHash: prepared.referencePayload?.contentHash ?? null,
      contentHash,
      byteLength: bytes.length,
      mime,
      status: 'success',
      completed: true,
      ...(objectMode || petMode ? {inputMode: input.inputMode} : {}),
    };

    let artifact = null;
    try {
      await assertPre('before_send', true);

      // Reuse the user-requested review path: land Comfy completion into fresh-wa-queue
      // at record phase=output, then reviewFreshOutput → prepareSend. reviewOutput can
      // then queue.read the job. No inbound forge; origin stays proactive.
      if (typeof native.plantProactiveOutput !== 'function' || typeof native.reviewFreshOutput !== 'function') {
        throw Object.assign(Error('PHOTO_RUNTIME_REQUIRED'), {code: 'PHOTO_RUNTIME_REQUIRED', execution: 'unknown'});
      }
      if (!history.output) {
        throw Object.assign(Error('GENERATED_OUTPUT_BYTES_REQUIRED'), {
          code: 'GENERATED_OUTPUT_BYTES_REQUIRED', execution: 'unknown',
        });
      }
      const outputRecord = {
        version: 'nana_photo_execution_record_v2',
        phase: 'output',
        op: operationId,
        account,
        inbound: message.id,
        recipient: approvedPeer,
        service: serviceAccountRef,
        binding: {
          serviceAccountRef,
          peerRef: approvedPeer,
          ...(route.bindingId != null ? {bindingId: route.bindingId, bindingVersion: route.bindingVersion} : {}),
        },
        prompt: promptId,
        generationId: promptId,
        graphHash: assembled.graphHash,
        referenceHash: prepared.referencePayload?.contentHash ?? null,
        terminal: terminalProof,
        output: history.output,
        completedAt: history.completedAt ?? null,
        context: {
          instance,
          scope,
          expectation,
          workflowHash,
          referenceMime: seed.mime,
          referenceLength: seed.byteLength,
          referencePayload: prepared.referencePayload ?? null,
          world: input.worldSnapshot,
          generationPrompt,
          ...(input.inputMode ? {inputMode: input.inputMode} : {}),
        },
      };
      native.plantProactiveOutput(recipe, outputRecord);
      const reviewed = await native.reviewFreshOutput(recipe, bytes, contentHash, promptId);
      if (!reviewed?.output?.allowed) {
        return Object.freeze({
          operationId, scope,
          status: 'cancelled',
          sent: false,
          reviewWithheld: true,
          deliveryNotSubmitted: true,
          execution: 'not_started',
        });
      }
      artifact = reviewed.artifact;
      requireLiveOwner();

      const fence = native.artifacts.fence(artifact);
      const journal = createStandalonePhotoReceiptJournal();
      const receiptJobs = new Set();
      function trackReceipt(p) {
        receiptJobs.add(p);
        p.then(() => receiptJobs.delete(p), () => receiptJobs.delete(p));
        return p;
      }
      async function flushEvidence(h) {
        const b = journal.bindingOf(h);
        for (const proof of journal.pendingEvidence(h)) {
          const db = await query(
            'select local_sandbox.website_record_photo_delivery_evidence_v1($1,$2,$3,$4,$5,$6::jsonb) state',
            [b.accountId, b.operationId, b.originalWorker, b.quotaAttempt, b.dispatchToken, JSON.stringify(proof)],
          );
          journal.markEvidenceRecorded(h, proof, db);
        }
      }
      async function recordSdkTerminal(h) {
        const proof = journal.sdkTerminalProof(h);
        if (!proof) return;
        const b = journal.bindingOf(h);
        const db = await query(
          'select local_sandbox.website_record_photo_sdk_terminal_v1($1,$2,$3,$4,$5,$6::jsonb) state',
          [b.accountId, b.operationId, b.originalWorker, b.quotaAttempt, b.dispatchToken, JSON.stringify(proof)],
        );
        if (db?.recorded && db.eventId === proof.eventId && db.sdkPromiseSettled === true && db.deliveryProven === false) {
          journal.markSdkTerminalRecorded(h, proof.eventId);
        } else if (db?.recorded !== false || db.reason !== 'native_unknown_required') {
          throw Error('SDK_TERMINAL_UNCONFIRMED');
        }
      }

      const sender = createRealGeneratedPhotoSender({
        client,
        MessageMedia,
        source: native.artifacts,
        serviceAccountRef,
        approvedPeer,
        canSubmit: () => liveOwner(),
        receiptObserver: {
          sdkCallReturned(r, v) {
            const h = intentHandle;
            if (!h) return;
            journal.stageSdkResolved(h, v);
            trackReceipt(journal.serialize(h, async () => { await flushEvidence(h); await recordSdkTerminal(h); }));
          },
          sdkReturned(r, v) {
            const h = intentHandle;
            if (!h) return;
            journal.stageSdkReturned(h, v);
            trackReceipt(journal.serialize(h, async () => { await flushEvidence(h); await recordSdkTerminal(h); }));
          },
          sdkRejected() {
            const h = intentHandle;
            if (!h) return;
            journal.stageSdkRejected(h);
            trackReceipt(journal.serialize(h, async () => { await flushEvidence(h); await recordSdkTerminal(h); }));
          },
          ack(r, v) {
            const h = intentHandle;
            if (!h) return;
            journal.stageAck(h, v);
            trackReceipt(journal.serialize(h, async () => { await flushEvidence(h); await recordSdkTerminal(h); }));
          },
        },
        async beforePart(request, ordinal) {
          requireLiveOwner();
          if (ordinal !== 1 || request.operationId !== operationId || request.mediaPayload.contentHash !== contentHash) {
            throw Error('ORIGINAL_OUTPUT_MISMATCH');
          }
          const result = await query(
            'select local_sandbox.website_assert_human_photo_send($1,$2,$3,$4,$5) state',
            [account, operationId, e.workerInstance, request.attemptId, contentHash],
          );
          if (result?.action !== 'send_authorized') throw Error('NATIVE_SEND_NOT_AUTHORIZED');
          requireLiveOwner();
        },
      });

      let intentHandle = journal.stageIntent({
        ...fence,
        originalWorker: fence.instance,
        generationId: prepared.generationId,
        serviceAccountRef,
        peerRef: approvedPeer,
        contentHash,
        producer: {
          enrollmentId: e.enrollmentId,
          enrollmentDigest: signed.enrollmentDigest,
          workerCreation: e.workerCreation,
        },
      });
      await flushEvidence(intentHandle);
      if (!journal.intentRecorded(intentHandle)) throw Error('NATIVE_INTENT_NOT_CONFIRMED');

      async function settle(proof) {
        return journal.serialize(intentHandle, async () => {
          let result = {
            schemaVersion: 1,
            purpose: 'whatsapp_linked_device_outcome_v1',
            eventId: randomUUID(),
            parts: [{ordinal: 1, disposition: 'unknown', messageId: null, ack: null}],
          };
          if (proof) {
            const receipt = sender.readReceipt(proof);
            if (receipt.operationId !== operationId || receipt.attemptId !== fence.sendToken) {
              throw Error('SDK_RECEIPT_MISMATCH');
            }
            result = receipt.outcome;
          }
          await flushEvidence(intentHandle);
          const saved = journal.stageOutcome(intentHandle, result);
          if (journal.inspect(intentHandle).record.outcomes.some(x => x.confirmed && x.outcome.eventId === saved.eventId)) {
            return saved.parts[0].messageId;
          }
          const db = await query(
            'select local_sandbox.website_settle_human_photo($1,$2,$3,$4,$5,$6::jsonb) state',
            [fence.accountId, fence.operationId, fence.instance, fence.quotaAttempt, fence.dispatchToken, JSON.stringify(saved)],
          );
          if (db?.action !== 'receipt_recorded' || db.receiptRecorded !== true) {
            throw Error('NATIVE_SETTLEMENT_UNKNOWN');
          }
          journal.markSettled(intentHandle, saved.eventId);
          if (saved.parts[0].disposition === 'accepted') journal.markSdkTerminalNotNeeded(intentHandle);
          else if (saved.parts[0].disposition === 'unknown') await recordSdkTerminal(intentHandle);
          return saved.parts[0].messageId;
        });
      }

      let proof;
      try { proof = await sender.send(artifact); } catch { /* leave unknown */ }
      const first = settle(proof);
      if (proof) {
        sender.subscribe(proof, late => trackReceipt((async () => {
          await first.catch(() => {});
          await settle(late);
          sender.complete(late);
        })()));
      }
      await first;
      if (proof) sender.complete(proof);
      while (receiptJobs.size) await Promise.allSettled([...receiptJobs]);
      await sender.close().catch(() => {});
    } finally {
      if (artifact) native.artifacts.release(artifact);
      bytes.fill(0);
    }

    // Same readback shape createGeneratedPhotoRuntime.respond returns for runConvertedPhoto.
    return query(
      'select local_sandbox.website_read_human_photo($1,$2,$3::jsonb) state',
      [account, operationId, JSON.stringify(message)],
    );
  };
}

module.exports = {createProactiveRespondDriver};
