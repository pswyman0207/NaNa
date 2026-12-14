// messageDeduper.js  (owner-scoped candidate)
'use strict';
function createMessageDeduper({now = Date.now, ttlMs = 24 * 3600000, maxEntries = 10000} = {}) {
  const seen = new Map();
  return {
    accept(id, verifiedContext) {
      if (!id || typeof id !== 'string' || id.trim() === '') return false;
      if (!verifiedContext || typeof verifiedContext !== 'object') return false;
      const {accountId, characterId} = verifiedContext;
      if (typeof accountId !== 'string' || accountId.trim() === '') return false;
      if (typeof characterId !== 'string' || characterId.trim() === '') return false;
      const time = now();
      for (const [key, at] of seen) {
        if (time - at >= ttlMs) seen.delete(key);
        else break;
      }
      const key = JSON.stringify([accountId, characterId, id]);
      if (seen.has(key)) return false;
      seen.set(key, time);
      while (seen.size > maxEntries) seen.delete(seen.keys().next().value);
      return true;
    }
  };
}
module.exports = {createMessageDeduper};
