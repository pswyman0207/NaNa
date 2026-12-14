'use strict';
const {createHash} = require('node:crypto');
const {isDeepStrictEqual: same} = require('node:util');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hex = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const requireMatch = (ok, reason) => { if (!ok) throw Error(reason); };

// The sender never consumes this result directly. Its native artifact store
// still owns prepareSend, claim construction, caption and current-output checks.
async function reviewLocalClaim({source,claim}, first, terminal, takeClaim) {
  const c = takeClaim(source,claim);
  try {
    requireMatch(terminal?.completed === true && terminal.status === 'success' &&
      terminal.generationId === first.generationId && terminal.promptId === first.prompt &&
      terminal.workflowHash === first.workflowHash && terminal.graphHash === first.graphHash &&
      terminal.referenceHash === first.referenceHash && c.referenceHash === first.referenceHash &&
      (first.referenceHash === null ? c.referenceBytes === null : Buffer.isBuffer(c.referenceBytes) &&
        sha(c.referenceBytes) === first.referenceHash) &&
      first.operationId === c.operationId && same(first.scope,c.scope) && same(first.expectation,c.expectation) &&
      Buffer.isBuffer(c.bytes) && c.bytes.length > 0 && c.bytes.length === terminal.byteLength &&
      c.mime === terminal.mime && sha(c.bytes) === c.contentHash && c.contentHash === terminal.contentHash &&
      sha(Buffer.from(c.caption,'utf8')) === c.captionHash &&
      sha(Buffer.from(JSON.stringify(c.expectation),'utf8')) === c.expectationHash,
      'FRESH_OUTPUT_PROVENANCE_MISMATCH');
    requireMatch(await c.assertCurrent() === true,'FRESH_OUTPUT_NOT_CURRENT');
    return {allowed:true,contentHash:c.contentHash,captionHash:c.captionHash,expectationHash:c.expectationHash};
  } finally { c.bytes?.fill(0); c.referenceBytes?.fill(0); }
}
module.exports={reviewLocalClaim};
