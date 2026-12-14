'use strict';
// Independent broadcast loop. Concurrency 1. Claim -> send -> result.
// Bookkeeping fix 20261207-r2: outer watchdog so a hung send cannot leave phase=sending forever;
// durable log tick/result outcomes when rwDurableLog is available.
const { createBroadcastStore } = require('./broadcastStore.cjs');
const { sendBroadcastText } = require('./broadcastSender.cjs');
const fail = c => Object.assign(Error(c), { code: c });
const CHECK_EVERY_MS = 5000;
// Must exceed sender SEND_HARD_TIMEOUT_MS (40s) + late-ack + close caps.
const TICK_SEND_WATCHDOG_MS = 55000;
const NOTE_SDK_CAP_MS = 8000;

function durable(event, fields) {
  try {
    const { rwDurableLog } = require('../proactive/rwDurableLog.cjs');
    rwDurableLog(event, fields && typeof fields === 'object' ? fields : {});
  } catch {}
}

function createBroadcastRuntime({
  query, instance, serviceAccountRef, client, isCurrent, onSafeState = () => {}
} = {}) {
  if (typeof query !== 'function' || !instance || !serviceAccountRef || !client || typeof isCurrent !== 'function')
    throw fail('BC_RUNTIME_REQUIRED');
  const store = createBroadcastStore({ query, instance, serviceAccountRef });
  let timer = null, closed = false, running = false;

  async function settle(claim, outcome, messageId, reason, phaseEvent, sent) {
    await store.result(claim, outcome, messageId, reason);
    try {
      onSafeState({
        phase: phaseEvent,
        campaignId: claim.campaignId,
        recipientId: claim.recipientId,
        sent: !!sent,
        code: reason || null
      });
    } catch {}
    durable('broadcast_result', {
      outcome,
      hasMessageId: typeof messageId === 'string' && !!messageId,
      reason: reason || null,
      campaignId: claim.campaignId,
      recipientId: claim.recipientId
    });
  }

  async function tick() {
    if (closed || running || isCurrent() !== true) return;
    running = true;
    let claim = null;
    let marked = false;
    let settled = false;
    try {
      claim = await store.claimNext();
      if (!claim) return;
      await store.markSending(claim);
      marked = true;
      try {
        onSafeState({ phase: 'broadcast_sending', campaignId: claim.campaignId, recipientId: claim.recipientId, sent: false });
      } catch {}
      durable('broadcast_sending', { campaignId: claim.campaignId, recipientId: claim.recipientId });

      const sdkNotes = [];
      const sendPromise = sendBroadcastText({
        client, serviceAccountRef, isCurrent, claim,
        onSdkSubmit: ev => {
          const submittedAt = typeof ev?.submittedAt === 'string' ? ev.submittedAt : new Date().toISOString();
          sdkNotes.push(store.noteSdk(claim, submittedAt));
        }
      });

      const raced = await Promise.race([
        sendPromise.then(outcome => ({ kind: 'outcome', outcome })),
        new Promise(resolve => setTimeout(() => resolve({ kind: 'watchdog' }), TICK_SEND_WATCHDOG_MS))
      ]);

      // Never block settle on noteSdk / a still-running send.
      try {
        await Promise.race([
          Promise.allSettled(sdkNotes),
          new Promise(r => setTimeout(r, NOTE_SDK_CAP_MS))
        ]);
      } catch {}

      if (raced.kind === 'watchdog') {
        durable('broadcast_send_watchdog', { campaignId: claim.campaignId, recipientId: claim.recipientId });
        await settle(claim, 'unknown', null, 'BC_SEND_WATCHDOG', 'broadcast_unknown', false);
        settled = true;
        // If send later recovers a real message id, upgrade unknown -> succeeded.
        sendPromise.then(async late => {
          if (!late || !late.sent || typeof late.messageId !== 'string' || !late.messageId) return;
          try {
            await store.result(claim, 'succeeded', late.messageId, null);
            durable('broadcast_result_late_upgrade', {
              campaignId: claim.campaignId,
              recipientId: claim.recipientId,
              hasMessageId: true
            });
          } catch (e) {
            durable('broadcast_result_late_upgrade_failed', {
              code: typeof e?.code === 'string' ? e.code : 'BC_RESULT_UNKNOWN'
            });
          }
        }).catch(() => {});
        return;
      }

      const outcome = raced.outcome;
      if (outcome.sent) {
        await settle(claim, 'succeeded', outcome.messageId, null, 'broadcast_succeeded', true);
        settled = true;
      } else if (outcome.notSubmitted) {
        await settle(claim, 'failed', null, outcome.code || 'BC_NOT_SUBMITTED', 'broadcast_failed', false);
        settled = true;
      } else if (outcome.unknown || outcome.submitted) {
        await settle(claim, 'unknown', outcome.messageId, outcome.code || 'BC_DISPATCH_UNKNOWN', 'broadcast_unknown', false);
        settled = true;
      } else {
        await settle(claim, 'failed', null, outcome.code || 'BC_SEND_FAILED', 'broadcast_failed', false);
        settled = true;
      }
    } catch (error) {
      const code = typeof error?.code === 'string' ? error.code : 'BC_TICK_ERROR';
      try {
        onSafeState({ phase: 'broadcast_tick_error', code, sent: false });
      } catch {}
      durable('broadcast_tick_error', { code });
      if (marked && claim && !settled) {
        try {
          await settle(claim, 'unknown', null, code, 'broadcast_unknown', false);
          settled = true;
        } catch (e2) {
          durable('broadcast_result_failed', {
            code: typeof e2?.code === 'string' ? e2.code : 'BC_RESULT_UNKNOWN'
          });
        }
      }
    } finally {
      running = false;
    }
  }

  return Object.freeze({
    async start() {
      if (timer) return;
      try { onSafeState({ phase: 'broadcast_runtime_started', sent: false }); } catch {}
      durable('broadcast_runtime_started', {});
      timer = setInterval(() => { tick().catch(() => {}); }, CHECK_EVERY_MS);
      if (typeof timer.unref === 'function') timer.unref();
      await tick();
    },
    async close() {
      closed = true;
      if (timer) clearInterval(timer);
      timer = null;
      store.close();
    },
    inspect: () => ({ closed, running })
  });
}

module.exports = { createBroadcastRuntime, CHECK_EVERY_MS, TICK_SEND_WATCHDOG_MS };
