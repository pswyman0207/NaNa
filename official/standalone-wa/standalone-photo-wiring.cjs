'use strict';

const {createHash, randomUUID} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const {isAbsolute} = require('node:path');

// One producer per verified worker. Native preparation retains the opaque
// artifact privately. Nothing received from SQLite or WhatsApp is an artifact.
async function openDispatchOnlyProducer({store, signal, identity, bindOriginalJournal, queue, photoInputs}) {
  if (!require('./transport-store.cjs').isVerifiedStore(store)) throw Error('VERIFIED_STORE_REQUIRED');
  const signed = globalThis[Symbol.for('nana.wa.producer.enrollment')];
  const e = signed?.enrollment;
  if (signal.aborted || !e || e.workerInstance !== identity.instance ||
      e.workerPid !== process.pid || e.supervisorPid !== process.ppid ||
      e.workerCreation !== identity.workerCreation) throw Error('CURRENT_ENROLLMENT_REQUIRED');

  // Fixed service-owned binding. Deployment requires the issuer and the
  // native decision/prepare/start/terminal producer identified in REVIEW.md.
  const native = await require('./standalone-native-generation.cjs').openFresh({store, signal, identity, queue, photoInputs});
  const staged = new Map(), senders = new Map(), jobs = new Set();
  let session, journal, observer, closed = false;
  const query = (sql,args) => store.authority.query(sql,args);
  function currentOwner() {
    return !closed && !signal.aborted && globalThis[Symbol.for('nana.wa.producer.enrollment')] === signed &&
      session?.lease.assertCurrent(session.owner, e.serviceAccountRef) === true;
  }
  function requireOwner() { if (!currentOwner()) throw Error('WA_PHOTO_OWNER_LOST'); }
  function track(promise) {
    jobs.add(promise);
    promise.then(()=>jobs.delete(promise),()=>jobs.delete(promise));
    return promise;
  }
  const handles = new Map();
  function requestEntry(r) {
    const entry = handles.get(r.operationId);
    if (!entry) throw Error('ORIGINAL_INTENT_REQUIRED');
    const b = journal.bindingOf(entry.handle);
    if (r.attemptId !== b.sendToken || r.scope?.accountId !== b.accountId ||
        r.route?.serviceAccountRef !== b.serviceAccountRef || r.route?.peerRef !== b.peerRef ||
        r.mediaPayload?.contentHash !== b.contentHash) throw Error('ORIGINAL_INTENT_MISMATCH');
    return entry;
  }
  async function flush(h) {
    const b = journal.bindingOf(h);
    for (const proof of journal.pendingEvidence(h)) {
      const db = await query('select local_sandbox.website_record_photo_delivery_evidence_v1($1,$2,$3,$4,$5,$6::jsonb) state',
        [b.accountId,b.operationId,b.originalWorker,b.quotaAttempt,b.dispatchToken,JSON.stringify(proof)]);
      journal.markEvidenceRecorded(h,proof,db);
    }
  }
  async function terminal(h) {
    const proof = journal.sdkTerminalProof(h);
    if (!proof) return;
    const b = journal.bindingOf(h);
    const db = await query('select local_sandbox.website_record_photo_sdk_terminal_v1($1,$2,$3,$4,$5,$6::jsonb) state',
      [b.accountId,b.operationId,b.originalWorker,b.quotaAttempt,b.dispatchToken,JSON.stringify(proof)]);
    if (db?.recorded && db.eventId === proof.eventId && db.sdkPromiseSettled === true && db.deliveryProven === false)
      journal.markSdkTerminalRecorded(h,proof.eventId);
    else if (db?.recorded !== false || db.reason !== 'native_unknown_required') throw Error('SDK_TERMINAL_UNCONFIRMED');
  }
  function observation(method,request,value) {
    const {handle} = requestEntry(request);
    journal[method](handle,value);
    track(journal.serialize(handle,async()=>{await flush(handle);await terminal(handle);})).catch(()=>console.error('PHOTO_EVIDENCE_UNCONFIRMED'));
  }
  function senderFor(peer) {
    if (!senders.has(peer)) {
      const {createRealGeneratedPhotoSender} = require('./worker/generated/realGeneratedPhotoSender.cjs');
      const sender = createRealGeneratedPhotoSender({
        client:session.client, MessageMedia:require('./node_modules/whatsapp-web.js').MessageMedia,
        serviceAccountRef:e.serviceAccountRef, approvedPeer:peer, source:native.artifacts, canSubmit:currentOwner,
        onSdkPromise:session.sdkEvents?.onGeneratedSdkPromise, onSdkHung:session.sdkEvents?.onSdkHung,
        receiptObserver:{
          sdkCallReturned:(r,v)=>observation('stageSdkResolved',r,v), sdkReturned:(r,v)=>observation('stageSdkReturned',r,v),
          sdkRejected:r=>observation('stageSdkRejected',r), ack:(r,v)=>observation('stageAck',r,v)
        },
        async beforePart(r,n) {
          requireOwner();
          const entry=requestEntry(r), view=entry.output;
          if (n!==1 || r.mediaPayload.caption!==view.caption || !isDeepStrictEqual(r.scope,view.scope) ||
              r.mediaPayload.inputMode!==view.inputMode) throw Error('ORIGINAL_OUTPUT_MISMATCH');
          const result=await query('select local_sandbox.website_assert_human_photo_send($1,$2,$3,$4,$5) state',
            [view.scope.accountId,r.operationId,e.workerInstance,r.attemptId,view.contentHash]);
          if (result?.action!=='send_authorized') throw Error('NATIVE_SEND_NOT_AUTHORIZED');
          await entry.assertCurrent();
          requireOwner();
        }
      });
      senders.set(peer,sender);
    }
    return senders.get(peer);
  }
  async function dispatch(request,output,assertCurrent) {
    requireOwner();
    const {recipe,bytes,digest}=request;
    const item=staged.get(recipe.op);
    if (!item || !isDeepStrictEqual(item.output,output) || request.owner!==session.owner ||
        request.client!==session.client || request.serviceRef!==e.serviceAccountRef ||
        !Buffer.isBuffer(bytes) || createHash('sha256').update(bytes).digest('hex')!==digest ||
        digest!==output.contentHash || handles.has(recipe.op)) throw Error('ORIGINAL_ARTIFACT_REQUIRED');
    staged.delete(recipe.op);
    try {
      await assertCurrent();
      requireOwner();
      const f=native.artifacts.fence(item.artifact);
      if (f.accountId!==recipe.account || f.operationId!==recipe.op || f.instance!==e.workerInstance)
        throw Error('NATIVE_FENCE_MISMATCH');
      const sender=senderFor(recipe.recipient);
      const h=journal.stageIntent({...f,originalWorker:f.instance,generationId:item.generationId,
        serviceAccountRef:e.serviceAccountRef,peerRef:recipe.recipient,contentHash:digest,
        producer:{enrollmentId:e.enrollmentId,enrollmentDigest:signed.enrollmentDigest,workerCreation:e.workerCreation}});
      handles.set(recipe.op,{handle:h,output,assertCurrent});
      await flush(h);
      if (!journal.intentRecorded(h)) throw Error('NATIVE_INTENT_NOT_CONFIRMED');
      await observer.recordConfirmedIntent(h);
      const original=JSON.parse(queue.read(recipe.op).record_v2);
      const ref={journalId:journal.inspect(h).id,quotaAttempt:f.quotaAttempt};
      if(original.generationId!==item.generationId || original.terminal?.contentHash!==digest ||
        !queue.advanceRecord(recipe,original,{...original,sender:ref}))throw Error('ORIGINAL_JOURNAL_REFERENCE_CHANGED');
      requireOwner();
      async function settle(proof) {
        return journal.serialize(h,async()=>{
          let result={schemaVersion:1,purpose:'whatsapp_linked_device_outcome_v1',eventId:randomUUID(),
            parts:[{ordinal:1,disposition:'unknown',messageId:null,ack:null}]};
          if (proof) {
            const receipt=sender.readReceipt(proof);
            if (receipt.operationId!==recipe.op || receipt.attemptId!==f.sendToken) throw Error('SDK_RECEIPT_MISMATCH');
            result=receipt.outcome;
          }
          await flush(h);
          const saved=journal.stageOutcome(h,result);
          if (journal.inspect(h).record.outcomes.some(x=>x.confirmed && x.outcome.eventId===saved.eventId))
            return saved.parts[0].messageId;
          const db=await query('select local_sandbox.website_settle_human_photo($1,$2,$3,$4,$5,$6::jsonb) state',
            [f.accountId,f.operationId,f.instance,f.quotaAttempt,f.dispatchToken,JSON.stringify(saved)]);
          if (db?.action!=='receipt_recorded' || db.receiptRecorded!==true) throw Error('NATIVE_SETTLEMENT_UNKNOWN');
          journal.markSettled(h,saved.eventId);
          if (saved.parts[0].disposition==='accepted') journal.markSdkTerminalNotNeeded(h);
          else if (saved.parts[0].disposition==='unknown') await terminal(h);
          observer.recordNativeSettlement(h,saved,db);
          return saved.parts[0].messageId;
        });
      }
      let proof;
      try {proof=await sender.send(item.artifact);} catch { /* original attempt remains unknown */ }
      const first=settle(proof);
      if (proof) sender.subscribe(proof,late=>track((async()=>{
        await first.catch(()=>{});
        await settle(late);
        sender.complete(late);
      })()));
      const key=await first;
      if (proof) sender.complete(proof);
      return key;
    } finally { native.artifacts.release(item.artifact); }
  }
  try {
    if (!require('./worker/generated/ownedGeneratedPhotoArtifacts.cjs').isGeneratedPhotoArtifacts(native.artifacts) ||
        native.enrollment!==signed || native.bridgeKeyId!==e.bridgeKeyId ||
        typeof native.submitFresh!=='function' || typeof native.readFreshOutput!=='function' || !/^[a-f0-9]{64}$/.test(native.bridgeKeyId) || !isAbsolute(native.freshQueueFile))
      throw Error('NATIVE_GENERATION_BINDING_REQUIRED');
    return Object.freeze({
      bridgeKeyId:native.bridgeKeyId,freshQueueFile:native.freshQueueFile,
      createRecordPeer({approvedPeer, galleryRoot, serviceCurrent, client=null}) {
        const {createProactiveRespondDriver}=require('./worker/generated/proactiveRespondDriver.cjs');
        const driveRespond=createProactiveRespondDriver({
          native, query, e, signed, signal, currentOwner, requireOwner, track, client
        });
        return require('./worker/generated/generatedPhotoRuntime.cjs').createRecordGeneratedPhotoPeer({
          native, approvedPeer, galleryRoot, serviceCurrent, driveRespond
        });
      },
      decide:event=>native.decide(event),current:recipe=>native.current(recipe),
      submitFresh:recipe=>native.submitFresh(recipe),readFreshOutput:(recipe,prompt)=>native.readFreshOutput(recipe,prompt),
      async reviewToOutput(recipe,bytes,digest,prompt) {
        const item=await native.reviewFreshOutput(recipe,bytes,digest,prompt);
        if (item?.output?.allowed!==true) return {allowed:false};
        try {
          const f=native.artifacts.fence(item.artifact);
          if (closed || signal.aborted || staged.has(recipe.op) || handles.has(recipe.op) ||
              f.accountId!==recipe.account || f.operationId!==recipe.op || f.instance!==e.workerInstance)
            throw Error('NATIVE_REVIEW_BINDING_REQUIRED');
          staged.set(recipe.op,{artifact:item.artifact,generationId:item.generationId,output:structuredClone(item.output)});
          return item.output;
        } catch (error) { native.artifacts.release(item.artifact);throw error; }
      },
      bindCurrentSender(client,owner,ref,lease,sdkEvents) {
        if (closed || signal.aborted || !client || !owner || ref!==e.serviceAccountRef ||
            lease?.assertCurrent(owner,ref)!==true) throw Error('CURRENT_SDK_OWNER_REQUIRED');
        if (session && (client!==session.client || owner!==session.owner || lease!==session.lease))
          throw Error('SDK_OWNER_CHANGED');
        if (!session) {
          journal=require('./worker/generated/photoReceiptJournal.cjs').createStandalonePhotoReceiptJournal();
          observer=bindOriginalJournal({owner,lease,journal});
          session={client,lease,owner,sdkEvents};
        }
      },
      dispatchReviewed:(...args)=>track(dispatch(...args)),
      async close() {
        closed=true;
        await Promise.allSettled([...senders.values()].map(s=>s.close()));
        while (jobs.size) await Promise.allSettled([...jobs]);
        for (const item of staged.values()) native.artifacts.release(item.artifact);
        staged.clear();handles.clear();
        await native.close();
      }
    });
  } catch(error) {await native.close();throw error;}
}
module.exports={openDispatchOnlyProducer};
