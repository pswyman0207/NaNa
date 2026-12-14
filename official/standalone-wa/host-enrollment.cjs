'use strict';
const {createHash}=require('node:crypto');
// Called only after service-host.py --verify-parent has validated the SCM
// ancestry, original process birth, executable, instance and Windows Job.
function accept(frame,packet) {
  const e=packet?.enrollment, key=Symbol.for('nana.wa.producer.enrollment');
  const names=['bridgeKeyId','enrollmentId','serviceAccountRef','supervisorPid','version','workerCreation','workerInstance','workerPid'];
  if (!e || Object.keys(e).sort().join(',')!==names.join(',') || e.version!==1 ||
      e.workerPid!==process.pid || e.supervisorPid!==process.ppid || e.workerPid!==frame.workerPid ||
      e.supervisorPid!==frame.hostPid || e.workerCreation!==frame.workerCreation ||
      !/^\d{17,18}$/.test(e.workerCreation) || e.workerInstance!==frame.instance ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(e.enrollmentId) ||
      !/^wwebjs:[a-f0-9]{64}$/.test(e.serviceAccountRef) || !/^[a-f0-9]{64}$/.test(e.bridgeKeyId))
    throw Error('STANDALONE_ENROLLMENT_BINDING_INVALID');
  const digest=createHash('sha256').update(JSON.stringify(e,names)).digest('hex');
  if (digest!==packet.enrollmentDigest || Object.hasOwn(globalThis,key)) throw Error('STANDALONE_ENROLLMENT_CONFLICT');
  const signed=Object.freeze({enrollment:Object.freeze({...e}),enrollmentDigest:digest});
  Object.defineProperty(globalThis,key,{value:signed});
  return signed;
}
module.exports={accept};
