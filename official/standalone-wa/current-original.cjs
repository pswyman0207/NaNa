'use strict';
const {isDeepStrictEqual: same} = require('node:util');
const verifySql = 'select local_sandbox.website_verify_human_reply_result($1,$2,$3,$4::jsonb) state';

// Read only the accepted reply underlying this queue record. Native generation,
// review, sender and ACK retain their separate phase-specific checks.
function createCurrentOriginal(store) {
  return async function currentOriginal(recipe, context) {
    const original = context.originalReply;
    if (!original || !Array.isArray(original.replyParts) || !context.world ||
        context.scope?.accountId !== recipe.account ||
        context.scope.characterId !== recipe.character || context.scope.epoch !== recipe.epoch ||
        context.expectation?.operationId !== recipe.op)
      throw Error('ORIGINAL_REPLY_EVIDENCE_UNAVAILABLE');
    const v = await store.authority.query(verifySql, [
      recipe.account, recipe.op, context.proposalDigest, JSON.stringify(original)
    ]);
    if (v?.verified !== true || v.kind !== original.kind ||
        !same(v.replyParts, original.replyParts) || !v.scope || !v.acceptedWorld)
      throw Error('ORIGINAL_REPLY_VERIFICATION_UNCONFIRMED');
    return same(v.scope, context.scope) && same(v.acceptedWorld, context.world);
  };
}
module.exports = {createCurrentOriginal};
