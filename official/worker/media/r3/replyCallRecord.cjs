'use strict';

// Evidence from the original call only. A failed or late tag read leaves the digest unknown.
// A fresh photo reply can wait for its existing pre-call observation within its turn budget.
const pending = new Map();
const keyFor = (account, operationId, inbound) => JSON.stringify([account, operationId, inbound]);

function sample(readTags, name) {
  const point = {digest: null};
  const done = Promise.resolve().then(readTags).then(tags => {
    const rows = tags?.models?.filter(row => row.name === name) ?? [];
    if (rows.length === 1 && /^[0-9a-f]{64}$/.test(rows[0].digest)) point.digest = rows[0].digest;
  }).catch(() => {});
  return {point, done};
}

function startTurn(grant, name, readTags) {
  const {account, operationId, inbound} = grant;
  const key = keyFor(account, operationId, inbound);
  pending.delete(key);
  let before = sample(readTags, name);
  let draft = null;
  return {
    prime() { before = sample(readTags, name); },
    async waitBeforeReply(remainingMs) {
      if (before.point.digest || !(remainingMs > 0)) return;
      let timer;
      try {
        await Promise.race([
          before.done,
          new Promise(resolve => { timer = setTimeout(resolve, remainingMs); })
        ]);
      } finally { clearTimeout(timer); }
    },
    startReply() {
      draft = null;
      const digest = before.point.digest;
      const startedAt = new Date().toISOString();
      return () => {
        const completedAt = new Date().toISOString();
        const after = sample(readTags, name);
        draft = after.done.then(() => Object.freeze({
          name, digest: digest && after.point.digest === digest ? digest : null,
          startedAt, completedAt, account, operationId, inbound
        }));
      };
    },
    accepted() {
      if (!draft || !inbound) return;
      pending.set(key, draft);
      if (pending.size > 64) pending.delete(pending.keys().next().value);
    }
  };
}

async function takeReplyCall(event) {
  const key = keyFor(event.account, event.scope.operationId, event.id);
  const draft = pending.get(key);
  pending.delete(key);
  return draft ? await draft : null;
}

module.exports = {startTurn, takeReplyCall};
