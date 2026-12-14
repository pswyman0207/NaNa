'use strict';

const {createHash} = require('node:crypto');
const phone = /^[1-9][0-9]{7,14}@c\.us$/;
const record = 'select local_sandbox.website_record_text_device_ack_v1($1,$2,$3,$4,$5::smallint) as state';

// Listen once for the lifetime of the linked SDK, including after individual
// send promises have completed. This module has no send or quota dependency.
function observeTextDeviceAcks({client, instance, service, isCurrent, query, report, sleep = ms => new Promise(r => setTimeout(r, ms))}) {
  let closed = false;
  const running = new Set();

  async function observe(message, ack) {
    const id = message?.id;
    if (closed || !isCurrent() || !['chat','ptt','audio'].includes(message?.type) || !Number.isInteger(ack) ||
        ack < 2 || ack > 4 || id?.fromMe !== true || message.fromMe === false ||
        typeof id.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id.id)) return;
    const remote = typeof id.remote === 'string' ? id.remote : id.remote?._serialized;
    if (typeof remote !== 'string') return;
    let peer = remote;
    if (!phone.test(peer)) {
      if (!/^\d{1,32}@lid$/.test(remote)) return;
      const matches = (await client.getContactLidAndPhone([remote])).filter(x => x.lid === remote && phone.test(x.pn));
      if (matches.length !== 1) return;
      peer = matches[0].pn;
    }
    const input = JSON.stringify(['website_outgoing_sdk_msgkey_v1', service, peer, true, id.id]);
    const key = 'sdk-out-v1:' + createHash('sha256').update(input).digest('hex');
    // Retrying this evidence write cannot invoke the sender or the quota settler.
    for (const delay of [0, 250, 1000, 4000]) {
      if (delay) await sleep(delay);
      if (closed || !isCurrent()) return;
      try {
        const result = await query(record, [instance, service, peer, key, ack]);
        if (result?.action === 'ambiguous') report('ambiguous');
        if (!['recorded','awaiting_original','unmatched','ambiguous','stale'].includes(result?.action)) throw Error('Unexpected acknowledgement result');
        return;
      } catch (error) {
        if (delay === 4000) throw error;
      }
    }
  }

  function listener(message, ack) {
    const work = observe(message, ack).catch(() => report('observation_failed'));
    running.add(work);
    work.then(() => running.delete(work));
  }
  client.on('message_ack', listener);
  return async function stopObserving() {
    closed = true;
    client.off('message_ack', listener);
    await Promise.allSettled([...running]);
  };
}
module.exports = {observeTextDeviceAcks};

