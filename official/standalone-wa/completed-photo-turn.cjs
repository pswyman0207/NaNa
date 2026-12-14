'use strict';
const {AsyncLocalStorage} = require('node:async_hooks');

// Carry the original SDK event through its ordinary handler. The producer supplies
// its verified plan only inside respondGeneratedPhoto, after accepting the reply.
const inbound = new AsyncLocalStorage();
const completed = new AsyncLocalStorage();

async function runInbound(event, ordinary, enqueue) {
  const turn = {event, enqueue};
  try {
    return await inbound.run(turn, () => ordinary(event));
  } finally {
    turn.enqueue = null;
  }
}

function recordDestination() {
  const turn = inbound.getStore();
  if (!turn) return null;
  return (plan, runtime, instance, fence) =>
    completed.run({event:turn.event, plan, runtime, instance}, async () => {
      fence.assertCurrent();
      return turn.enqueue(turn.event, fence);
    });
}

function readCompleted(event) {
  const value = completed.getStore();
  if (value?.event !== event) throw Error('ORIGINAL_COMPLETED_TURN_REQUIRED');
  return value;
}

module.exports = {runInbound, recordDestination, readCompleted};
