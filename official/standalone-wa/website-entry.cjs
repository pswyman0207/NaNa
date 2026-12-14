'use strict';
const {bindTransportPools,isVerifiedStore}=require('./transport-store.cjs');
const {sessionLease}=require('./native-session-lease.cjs');
const {acquireExistingSession}=require('./wa-session.cjs');
const {checkModel,runCompute}=require('./local-text.cjs');
const {attach,comfyClient}=require('./route.cjs');

// Called in the enrolled child by the production host. No password, IPC message or
// JSON file supplied to this entry is accepted as proof of enrollment.
async function connectWebsite({phonePool,waPool,verifiedStore,bridgeKeyId,queue,photo,onLost,signal,bindAcquiredSession,openHumanResources,capturePhotoArrival,humanReplyOptions=null}) {
  const enrollment=globalThis[Symbol.for('nana.wa.producer.enrollment')];
  const e=enrollment?.enrollment;
  if(!Object.isFrozen(enrollment)||!Object.isFrozen(e)||e?.version!==1||e.workerPid!==process.pid||
     e.supervisorPid!==process.ppid||!e.workerInstance||!e.serviceAccountRef||
     !/^[a-f0-9]{64}$/.test(enrollment.enrollmentDigest)) throw Error('CURRENT_CHILD_ENROLLMENT_REQUIRED');
  for(const fn of ['decide','submitFresh','readFreshOutput','review','current','sendPhotoIfCurrent','deliveryEvidence','settle']){
    if(typeof photo?.[fn]!=='function')throw Error('PHOTO_RUNTIME_REQUIRED_'+fn);
  }
  if(queue?.freshSdkOnly!==true||typeof onLost!=='function'||['enqueue','pending','hasWaiting','retainInbound','beginInbound','finishInbound'].some(k=>typeof queue?.[k]!=='function'))
    throw Error('WA_FRESH_INTAKE_REQUIRED');
  if(signal?.aborted)throw Error('STANDALONE_STOP_REQUESTED');
  if(verifiedStore && !isVerifiedStore(verifiedStore))throw Error('STANDALONE_VERIFIED_STORE_REQUIRED');
  const store=verifiedStore??await bindTransportPools({phonePool,waPool});
  let session,closing,timer,cycle,unavailable=false;
  async function close(){
    unavailable=true;
    clearTimeout(timer);
    if(!closing)closing=(async()=>{try{await cycle;await session?.close();}finally{if(!verifiedStore)await store.close();}})();
    return closing;
  }
  function lost(){
    if(unavailable)return;
    unavailable=true;
    Promise.resolve().then(close).then(()=>onLost(),()=>onLost());
  }
  const lease=sessionLease({waQuery:store.authority.query,bridgeKeyId,instance:e.workerInstance,
    expectedServiceRef:e.serviceAccountRef,textReady:async()=>{await checkModel();return !unavailable;},onLost:lost});
  try {
    session=await attach({queue,comfy:comfyClient(fetch),decide:photo.decide.bind(photo),review:photo.review.bind(photo),
      submitFresh:photo.submitFresh.bind(photo),readFreshOutput:photo.readFreshOutput.bind(photo),
      current:photo.current.bind(photo),deliveryEvidence:photo.deliveryEvidence.bind(photo),settle:photo.settle.bind(photo),
      afterSettled:photo.afterSettled?.bind(photo),
      acquireExistingSession:()=>acquireExistingSession({...lease,store,signal,bindAcquiredSession,openHumanResources,capturePhotoArrival,humanReplyOptions,preflight:checkModel,inbox:queue,
        sendPhotoIfCurrent:request=>photo.sendPhotoIfCurrent({...request,lease}),onDisconnect:lost})});
    if(unavailable){await session.close();throw Error('WA_DISCONNECTED_DURING_START');}
    if(signal?.aborted)throw Error('STANDALONE_STOP_REQUESTED');
    async function processQueue(){
      for(const {op} of queue.pending()){
        if(unavailable)return;
        try{await session.reconcile(op);}catch{console.error('WA_PHOTO_RECONCILE_UNCONFIRMED',op);}
      }
      if(!unavailable&&queue.hasWaiting())await runCompute(()=>session.dispatch());
    }
    function schedule(){
      if(unavailable||signal?.aborted)return;
      timer=setTimeout(()=>{
        cycle=processQueue().catch(()=>console.error('WA_PHOTO_DISPATCH_UNCONFIRMED')).finally(schedule);
      },1000);
    }
    schedule();
    return {close};
  } catch(error){await close();throw error;}
}
module.exports={connectWebsite};
