'use strict';
// Read the already settled native outcome. No function in this file can send or settle.
function confirmedDelivery(row,r,job,s){
  if(!row || !s?.sender || row.id!==s.sender.journalId || !job.digest || s.terminal?.contentHash!==job.digest)return null;
  const {binding:b,record:j}=row;
  if(!b || b.accountId!==r.account || b.operationId!==r.op || b.peerRef!==r.recipient ||
    b.serviceAccountRef!==s.service || b.contentHash!==job.digest || b.quotaAttempt!==s.sender.quotaAttempt ||
    b.generationId!==s.generationId || b.originalWorker!==s.context.instance)return null;
  const matches=j.outcomes.filter(x=>x.confirmed===true && !x.superseded && x.outcome?.parts?.length===1 &&
    x.outcome.parts[0].disposition==='accepted');
  if(matches.length!==1)return null;
  const outcome=matches[0].outcome, part=outcome.parts[0], key=part.messageId;
  if(!/^sdk-out-v1:[a-f0-9]{64}$/.test(key) || j.identity?.key!==key || j.ack?.key!==key ||
     !Number.isInteger(part.ack) || part.ack<2 || part.ack>4 || !(j.ack.ack>=part.ack) ||
     (job.message && job.message!==key))return null;
  const ack=j.evidence.find(x=>x.confirmed===true && x.proof.kind==='ack' && x.proof.eventId===outcome.eventId &&
    x.proof.payload.key===key && x.proof.payload.ack===part.ack);
  if(!ack || !j.evidence.some(x=>x.confirmed===true && ['sdk_returned','sdk_history'].includes(x.proof.kind) &&
     x.proof.payload.key===key))return null;
  return {account:r.account,op:r.op,recipient:r.recipient,digest:job.digest,key,deviceAccepted:true,
    journalId:row.id,quotaAttempt:b.quotaAttempt,eventId:outcome.eventId,ack:part.ack};
}
module.exports={confirmedDelivery};
