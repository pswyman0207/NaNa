'use strict';
// Official RealWa text send for broadcast.
// Bookkeeping fix 20261207-r2: hard-timeout transport.send so sdk-submit cannot hang forever
// before the runtime can call website_broadcast_result_v1.
const { randomUUID } = require('node:crypto');
const { createRealWaTransport } = require('../vendor/model-real-wa-review/websiteRealWaTransport.cjs');
const fail = c => Object.assign(Error(c), { code: c });

// Transport ackWaitMs default is 30s; keep a hard outer cap above that.
const SEND_HARD_TIMEOUT_MS = 40000;
const LATE_ACK_MS = 8000;
const CLOSE_CAP_MS = 3000;

function messageIdFromProof(transport, proof) {
  try {
    const read = transport.readReceipt?.(proof);
    const parts = read?.outcome?.parts;
    if (!Array.isArray(parts)) return null;
    const accepted = parts.find(p => p && p.disposition === 'accepted' && typeof p.messageId === 'string' && p.messageId);
    return accepted ? accepted.messageId : null;
  } catch {
    return null;
  }
}

async function waitLateMessageId(transport, proof, budgetMs) {
  let messageId = messageIdFromProof(transport, proof);
  if (messageId || !proof || typeof transport.subscribe !== 'function' || !(budgetMs > 0)) return messageId;
  await new Promise(resolve => {
    let done = false;
    let unsub = null;
    const finish = () => {
      if (done) return;
      done = true;
      try { if (typeof unsub === 'function') unsub(); } catch {}
      resolve();
    };
    const timer = setTimeout(finish, budgetMs);
    try {
      unsub = transport.subscribe(proof, lateProof => {
        const id = messageIdFromProof(transport, lateProof) || messageIdFromProof(transport, proof);
        if (id) {
          messageId = id;
          clearTimeout(timer);
          finish();
        }
      });
    } catch {
      clearTimeout(timer);
      finish();
    }
  });
  return messageId || messageIdFromProof(transport, proof);
}

async function cappedClose(transport, capMs) {
  try {
    await Promise.race([
      Promise.resolve().then(() => transport.close()).catch(() => {}),
      new Promise(r => setTimeout(r, capMs))
    ]);
  } catch {}
}

async function sendBroadcastText({
  client, serviceAccountRef, isCurrent, claim, onSdkSubmit = null
} = {}) {
  if (!client || typeof serviceAccountRef !== 'string' || typeof isCurrent !== 'function' || !claim?.peerRef || !claim?.body)
    throw fail('BC_SEND_REQUIRED');
  if (isCurrent() !== true) throw fail('BC_SERVICE_NOT_CURRENT');

  const attemptId = randomUUID();
  const operationId = claim.recipientId;
  let sdkSubmitted = false;
  const transport = createRealWaTransport({
    client,
    serviceAccountRef,
    approvedPeer: claim.peerRef,
    assertServiceCurrent: () => { if (isCurrent() !== true) throw fail('BC_SERVICE_NOT_CURRENT'); },
    beforePart: async () => {
      if (isCurrent() !== true) throw fail('BC_SERVICE_NOT_CURRENT');
    },
    onSdkSubmit: event => {
      sdkSubmitted = true;
      try { onSdkSubmit && onSdkSubmit(event); } catch {}
    }
  });

  const request = Object.freeze({
    operationId,
    attemptId,
    scope: Object.freeze({
      accountId: claim.accountId,
      characterId: claim.characterId,
      epoch: claim.epoch
    }),
    replyParts: Object.freeze([claim.body]),
    route: Object.freeze({
      serviceAccountRef,
      peerRef: claim.peerRef,
      bindingId: claim.bindingId,
      bindingVersion: claim.bindingVersion
    }),
    appearanceInput: null
  });

  let proof = null;
  let hardTimedOut = false;
  try {
    const raced = await Promise.race([
      transport.send(request).then(p => ({ kind: 'ok', proof: p })),
      new Promise(resolve => setTimeout(() => resolve({ kind: 'timeout' }), SEND_HARD_TIMEOUT_MS))
    ]);
    if (raced.kind === 'timeout') {
      hardTimedOut = true;
      await cappedClose(transport, CLOSE_CAP_MS);
      return Object.freeze({
        sent: false,
        submitted: sdkSubmitted,
        notSubmitted: !sdkSubmitted,
        unknown: !!sdkSubmitted,
        code: sdkSubmitted ? 'BC_SEND_HARD_TIMEOUT' : 'BC_SEND_HARD_TIMEOUT_BEFORE_SUBMIT',
        messageId: null
      });
    }
    proof = raced.proof;
  } catch (error) {
    const code = typeof error?.code === 'string' ? error.code : 'BC_SEND_FAILED';
    const notSubmitted = error?.submission === 'not_submitted' || code === 'WA_REAL_TRANSPORT_BUSY';
    const didSubmit = sdkSubmitted;
    await cappedClose(transport, CLOSE_CAP_MS);
    return Object.freeze({
      sent: false,
      submitted: didSubmit,
      notSubmitted: !didSubmit && !!notSubmitted,
      unknown: didSubmit,
      code,
      messageId: null
    });
  }

  let messageId = messageIdFromProof(transport, proof);
  if (!messageId) messageId = await waitLateMessageId(transport, proof, LATE_ACK_MS);

  try { if (proof) transport.complete?.(proof); } catch {}
  await cappedClose(transport, CLOSE_CAP_MS);

  return Object.freeze({
    sent: typeof messageId === 'string' && !!messageId,
    submitted: true,
    notSubmitted: false,
    unknown: !(typeof messageId === 'string' && !!messageId),
    code: hardTimedOut ? 'BC_SEND_HARD_TIMEOUT' : null,
    messageId,
    proof
  });
}

module.exports = { sendBroadcastText, messageIdFromProof, SEND_HARD_TIMEOUT_MS };
