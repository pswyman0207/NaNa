'use strict';
const {rwDurableLog,startStage,startExit}=require('./worker/proactive/rwDurableLog.cjs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {createBoundText}=require('./bound-text.cjs');
const sdkRoot=path.join(__dirname,'node_modules','whatsapp-web.js');
const profile='C:/Users/USER-REDACTED';
const {createRealWaIngress}=require('./worker/vendor/phone-binding-review/websitePhoneIngress.cjs');

// One SDK instance and its existing Chrome profile. The native lease is authoritative;
// the caller must use the existing transport-role pool. Never log QR/session content.
async function acquireExistingSession(native) {
  for(const method of ['preflight','acquire','assertCurrent','release',
    'sendPhotoIfCurrent','onDisconnect','markIngressReady']) {
    if(typeof native?.[method]!=='function')throw Error('Missing native WA dependency: '+method);
  }
  const inbox=native.inbox;
  if(['retainInbound','beginInbound','finishInbound'].some(k=>typeof inbox?.[k]!=='function'))throw Error('FRESH_DURABLE_INBOX_REQUIRED');
  await native.preflight();
  if(native.signal?.aborted)throw Error('STANDALONE_STOP_REQUESTED');
  if(require(path.join(sdkRoot,'package.json')).version!=='1.34.7')throw Error('WA SDK version mismatch');
  const {Client,LocalAuth}=require(sdkRoot);
  class WebsiteClient extends Client {async initWebVersionCache(){}}
  const client=new WebsiteClient({authStrategy:new LocalAuth({clientId:'nana-website-new-service-r3',dataPath:profile}),
    puppeteer:{headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',pipe:true},
    webVersionCache:{type:'none'},takeoverOnConflict:false,bypassCSP:false,qrMaxRetries:1,authTimeoutMs:120000});
  let broadcast=null,closed=false,ingress,owner,ref,startupTimer,settled=false,text,stopTextAcks,proactive=null;
  // One owner for the original SDK promises belonging to this acquired client.
  const generatedSends=new Set();
  function onGeneratedSdkPromise(promise) {
    generatedSends.add(promise);
    promise.then(()=>generatedSends.delete(promise),()=>generatedSends.delete(promise));
  }
  function onSafeState(state) {
    const {phase,kind,status,code,sent}=state;
    console.log(JSON.stringify({event:'STANDALONE_MEDIA_STATE',phase,kind,status,code,sent}));
  }
  function onSdkHung() {
    if(closed)return;
    console.error(JSON.stringify({event:'PHOTO_SDK_CALL_HUNG',pending:generatedSends.size,deliveryProven:false}));
    lost();
  }
  const sdkEvents={onGeneratedSdkPromise,onSdkHung};
  let startupReject;
  const ready=new Promise((resolve,reject)=>{
    startupReject=reject;
    client.once('ready',()=>{if(closed)return;resolve();});
    startupTimer=setTimeout(()=>reject(Error('WA SDK readiness timeout')),125000);
  });
  function lost(stageReason){
    closed=true;ingress?.stopListening();
    try{startExit(String(stageReason||'WA_LOST'),{stage:'wa-session-lost',pid:process.pid});}catch{}
    if(!settled)startupReject(Error(stageReason));
    else Promise.resolve().then(()=>native.onDisconnect(owner)).catch(()=>{});
  }
  client.once('auth_failure',()=>lost('SDK_AUTH_FAILED'));client.once('disconnected',()=>lost('SDK_DISCONNECTED'));client.once('qr',()=>lost('SDK_LINK_REQUIRED'));
  const stopOpening=()=>startupReject(Error('STANDALONE_STOP_REQUESTED'));
  native.signal?.addEventListener('abort',stopOpening,{once:true});
  try{startStage('wa-session-initialize',{pid:process.pid});}catch{}
  const initializing=Promise.resolve().then(()=>client.initialize());
  initializing.catch(error=>{
    const denied = ['EACCES','EPERM'].includes(error?.code) && typeof error.path === 'string' && (path.resolve(error.path) === path.resolve(profile) || path.resolve(error.path).startsWith(path.resolve(profile)+path.sep));
    const reason = denied ? 'SDK_PROFILE_ACCESS' : /Failed to launch the browser process/i.test(error?.message || '') ? 'SDK_CHROME_LAUNCH' : 'SDK_INIT_FAILED';
    try{startExit(reason,{stage:'wa-session-initialize',pid:process.pid,code:error?.code||null});}catch{}
    startupReject(Error(reason));
  });
  async function assertSoleOwner(){
    if(!owner||closed||!(await native.assertCurrent(owner,ref)))throw Error('WA session ownership unavailable');
  }
  async function release(){
    closed=true;ingress?.stopListening();
    try{if(ingress)await ingress.close();}finally{
      try{await stopTextAcks?.();await text?.close();}finally{
        try{await broadcast?.close?.();}catch{}
        try{await proactive?.close?.();}finally{
          try{await client.destroy();}finally{if(owner)await native.release(owner,ref);}
        }
      }
    }
  }
  try{
    await ready;
    try{startStage('wa-session-ready',{pid:process.pid});}catch{}
    const id=client.info?.wid?._serialized;
    if(closed||typeof id!=='string'||!id)throw Error('WA service identity missing');
    ref='wwebjs:'+createHash('sha256').update(id).digest('hex');
    owner=await native.acquire(ref,client.info.wid);
    text=createBoundText({client,owner,ref,selfPeer:id,onSafeState,inbox,downloadImage:e=>ingress.downloadImage(e),fallbackFor:(e,reason)=>ingress.fallbackFor(e,reason),
      verify:event=>ingress.verify(event),isCurrent:()=>!closed && native.assertCurrent(owner,ref)===true,store:native.store,openHumanResources:native.openHumanResources});
    // rewrite 20261205: hang proactive on standalone after createBoundText (see standaloneProactiveHost.cjs).
    try{
      proactive=await require('./standaloneProactiveHost.cjs').startStandaloneProactive({
        client,owner,serviceAccountRef:ref,
        isCurrent:()=>!closed && native.assertCurrent(owner,ref)===true,
        store:native.store,openHumanResources:native.openHumanResources,onSafeState,
        humanReplyOptions:native.humanReplyOptions||null,signal:native.signal
      });
    }catch(error){
      const code=typeof error?.code==='string'?error.code:typeof error?.message==='string'?error.message:'PROACTIVE_START_FAILED';
      console.error(JSON.stringify({event:'STANDALONE_PROACTIVE_START_SEALED',code}));
      try{rwDurableLog('session_proactive_start_sealed',{code});}catch{}
      proactive=null;
    }
    // broadcast 20261206: hang stop-announce / ops broadcast host after createBoundText (see standaloneBroadcastHost.cjs).
    try{
      broadcast=await require('./standaloneBroadcastHost.cjs').startStandaloneBroadcast({
        client,owner,serviceAccountRef:ref,
        isCurrent:()=>!closed && native.assertCurrent(owner,ref)===true,
        store:native.store,onSafeState,signal:native.signal
      });
    }catch(error){
      console.error(JSON.stringify({event:'STANDALONE_BROADCAST_START_SEALED',code:typeof error?.code==='string'?error.code:typeof error?.message==='string'?error.message:'BROADCAST_START_FAILED'}));
      broadcast=null;
    }
    stopTextAcks=require('./text-device-ack.cjs').observeTextDeviceAcks({
      client,instance:owner.instance,service:ref,isCurrent:()=>!closed&&native.assertCurrent(owner,ref)===true,
      query:native.store.authority.query,report:code=>onSafeState({phase:'text_device_ack',code})
    });
    native.bindAcquiredSession?.(owner,assertSoleOwner);
    settled=true;
    return {assertSoleOwner,release,ordinary:event=>text.ordinary(event),
      async subscribeFresh(onInbound){
        if(closed||!owner||ingress)throw Error('WA ingress unavailable');
        const admitted=new WeakMap();
        ingress=createRealWaIngress({client,serviceAccountRef:ref,
          handleInboundVoice:require('./worker/media/incoming/inboundVoice.cjs').handleInboundVoice,
          approvePeer:peer=>text.approvedPeer(peer),onVerifiedPrivateArrival:meta=>{
            text.noteArrival(meta);
            const rt=proactive?.runtime;
            if(rt&&typeof rt.noteArrival==='function'){
              Promise.resolve(rt.noteArrival({serviceAccountRef:ref,peerRef:meta?.peerRef,eventRef:meta?.eventRef})).catch(()=>{});
            }
          },
          persistVerifiedText:async event=>{
            const scope=await text.bind(event);
            if(!scope.existing&&inbox.retainInbound(event,scope)){
              native.capturePhotoArrival?.(event);
              admitted.set(event,scope);
            }
          },
          onEvent:async event=>{
            await assertSoleOwner();
            const verified=ingress.verify(event);
            let saved=admitted.get(verified);
            if(verified.kind==='private_image'){
              const incoming=await text.bind(verified);
              if(incoming.existing||!inbox.retainInbound(verified,incoming))return;
              saved=incoming;
            }
            if(!saved && verified.inputSource==='operator_test_v1' && verified.kind==='private_text'){
              const incoming=await text.bind(verified);
              if(incoming.existing||!inbox.retainInbound(verified,incoming))return;
              saved=incoming;
            }
            if(!saved)return;
            admitted.delete(verified);
            const scope=await text.bind(verified);
            if(scope.existing||scope.operationId!==saved.operationId||
              !require('node:util').isDeepStrictEqual(scope,saved))throw Error('WA_ADMISSION_CHANGED');
            if(!inbox.beginInbound(scope.operationId))return;
            let phase='unconfirmed',stage='route';
            let handoffCode=null;
            const markStage=(value,code)=>{
              stage=value;
              handoffCode=value==='photo_handoff' && typeof code==='string' &&
                /^[A-Z0-9][A-Z0-9_]{1,70}$/.test(code) ? code : null;
            };
            try{
              const result=await onInbound({id:verified.eventRef,account:scope.account,verified,scope,markStage});
              const parent=scope.operationId;
              const matches=result?.operationId===parent || (result?.outputKind==='text' && result.operationId===require('./worker/media/voice/preparedReply.cjs').textChildOperationId(parent));
              if(matches&&result.sent===true&&result.deliveryReceipt?.platformAccepted===true)phase='delivered';
              else if(result?.op===scope.operationId&&result.inbound===verified.eventRef&&result.phase==='queued')phase='queued';
              if(phase==='unconfirmed')inbox.recordFailure(scope.operationId,stage,handoffCode??'NO_CONFIRMED_RESULT');
              return result;
            }catch(error){
              const code=error?.code??error?.message;
              const safe=typeof code==='string' && /^(?:[0-9A-Z]{5}|(?:OPENAI|WA|HUMAN|PHOTO|GENERATED|APPEARANCE|QWEN|LOCAL_QWEN)_[A-Z0-9_]{1,66})$/.test(code);
              inbox.recordFailure(scope.operationId,stage,safe?code:'UNCLASSIFIED_ERROR',error?.photoFailure);
              throw error;
            }finally{if(phase!=='queued')inbox.finishInbound(scope.operationId,phase);}
          }});
        await native.markIngressReady(owner,ref);
        ;(function startOperatorTestOnce(){
          const fs=require('node:fs');
          const path=require('node:path');
          const {DatabaseSync}=require('node:sqlite');
          const markerDir=path.join(process.env.ProgramData||'C:\\ProgramData','NANA','StandaloneWA','agent-once');
          const marker=path.join(markerDir,'inject-operator-2601-r8.json');
          const done=path.join(markerDir,'inject-operator-2601-r8.done.json');
          const TEST_ID='7ea6b900-64d9-4005-8507-6d2a92218ac3';
          const TEST_TEXT='請以我目前已選定嘅成年角色原圖作參考，新生成一張該角色在公園散步、穿日常便服嘅照片。請發新生成圖片，唔係重發原圖。';
          const peerRef='@c.us';
          const startedAt=Date.now();
          let tries=0;
          const again=(ms)=>{ if(!closed && Date.now()-startedAt<1800000) setTimeout(()=>{tick().catch(()=>{});}, ms||2500); };
          const tick=async()=>{
            if(closed||!ingress)return;
            if(fs.existsSync(done))return;
            if(!fs.existsSync(marker)){ again(1000); return; }
            tries++;
            try{
              try{
                const dbPath=path.join(process.env.ProgramData||'C:\\ProgramData','NANA','StandaloneWA','fresh-wa-queue.sqlite');
                const d=new DatabaseSync(dbPath);
                d.exec('BEGIN IMMEDIATE');
                try{
                  const stuck=d.prepare("select operation from fresh_wa_inbox where account like 'a46f5275%' and phase='received'").all();
                  for(const row of stuck){
                    d.prepare("update fresh_wa_inbox set phase='unconfirmed' where operation=? and phase='received'").run(row.operation);
                  }
                  d.exec('COMMIT');
                }catch(e){try{d.exec('ROLLBACK');}catch{} throw e;}
              }catch(e){ console.log(JSON.stringify({event:'STANDALONE_OPERATOR_TEST_CLEAR',ok:false,code:String(e&&e.message||e)})); }
              const r=await ingress.injectAdmittedText({peerRef,text:TEST_TEXT,nativeId:TEST_ID});
              try{if(!fs.existsSync(markerDir))fs.mkdirSync(markerDir,{recursive:true});}catch{}
              fs.writeFileSync(done,JSON.stringify({at:new Date().toISOString(),ok:r?.ok===true,eventRefPresent:typeof r?.eventRef==='string',tries,testId:TEST_ID},null,2));
              try{fs.unlinkSync(marker);}catch{}
              console.log(JSON.stringify({event:'STANDALONE_OPERATOR_TEST',ok:r?.ok===true,tries}));
            }catch(e){
              const code=typeof e?.message==='string'?e.message:String(e);
              const sqlState=typeof e?.sqlState==='string'?e.sqlState:(typeof e?.code==='string'?e.code:null);
              console.log(JSON.stringify({event:'STANDALONE_OPERATOR_TEST_RETRY',tries,code,sqlState,pgMessage:typeof e?.pgMessage==='string'?e.pgMessage.slice(0,160):null,queryOperation:e?.queryOperation||null}));
              const retryable=/UNAVAILABLE|INGRESS_CLOSED|not ready|WA_PG_STATEMENT_ROLLED_BACK|WA_PG_OUTCOME_UNKNOWN|WA_INJECT_DUPLICATE/i.test(code);
              if(tries<30 && retryable){ again(tries<6?4000:2500); return; }
              try{if(!fs.existsSync(markerDir))fs.mkdirSync(markerDir,{recursive:true});}catch{}
              fs.writeFileSync(done,JSON.stringify({at:new Date().toISOString(),ok:false,code,sqlState,tries,pgMessage:typeof e?.pgMessage==='string'?e.pgMessage.slice(0,200):null,queryOperation:e?.queryOperation||null},null,2));
              try{fs.unlinkSync(marker);}catch{}
              console.log(JSON.stringify({event:'STANDALONE_OPERATOR_TEST',ok:false,code,sqlState,tries}));
            }
          };
          setTimeout(()=>{tick().catch(()=>{});},10000);
        })();
        return async()=>{ingress.stopListening();await ingress.close();ingress=null;};
      },
      async sendIfCurrent(recipe,bytes,digest){
        await assertSoleOwner();
        return native.sendPhotoIfCurrent({client,owner,serviceRef:ref,recipe,bytes,digest,sdkEvents});
      }};
  }catch(error){await release();throw error;}finally{
    native.signal?.removeEventListener('abort',stopOpening);
    clearTimeout(startupTimer);
  }
}
module.exports={acquireExistingSession};
