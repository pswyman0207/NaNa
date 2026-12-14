'use strict';const {logCaught:__wLog}=require('../../errorTaxonomy.cjs');
const {createHash}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');
// Image inject harness: fixed local media dir = <outputs>/nana-inject/media (worker/vendor/phone-binding-review -> 5 levels up = outputs).
const INJECT_MEDIA_ROOT=path.resolve(__dirname,'..','..','..','..','..','nana-inject','media');
// BEGIN VISION-WA-01 inbound type gate (table-driven). One row per SDK message type; anything absent stays type_rejected.
// text -> private_text; image -> private_image (JPEG/PNG/WebP only, downloaded later after the native claim);
// voice -> handleInboundVoice hook (owned by the voice work; default = in-character "can't listen yet" text, never ASR);
// unsupported -> in-character "couldn't read it" text. Never silent for these rows.
const MAX_QUOTED_TEXT_BYTES=2048;
const QUOTE_LOOKUP_TIMEOUT_MS=1250;
function validReplyQuote(q){
 return q&&typeof q==='object'&&!Array.isArray(q)&&Object.keys(q).sort().join(',')==='ref,speaker,text'&&
  typeof q.ref==='string'&&/^[a-f0-9]{64}$/.test(q.ref)&&['service','member'].includes(q.speaker)&&typeof q.text==='string'&&
  q.text.trim()&&q.text.isWellFormed()&&Buffer.byteLength(q.text)<=MAX_QUOTED_TEXT_BYTES;
}
const TYPE_ROUTES=Object.freeze({chat:'text',image:'image',ptt:'voice',audio:'voice',sticker:'image',video:'unsupported',document:'unsupported'});
const IMAGE_MIMES=Object.freeze(['image/jpeg','image/png','image/webp','image/gif']),MAX_IMAGE_BYTES=512*1024*1024,MAX_VOICE_BYTES=10485760;
// Fallback markers are member-turn text for the normal text reply path; the character answers in its own voice under every existing text guard.
const FALLBACK_TEXT=Object.freeze({
 unsupported:'[系統提示：會員傳來一個你暫時睇唔到嘅附件（例如貼圖、影片、動圖、文件、限時檢視或特殊格式相片）。請以角色身份簡短自然咁回應，講你睇唔到，可以請對方改傳普通相片或者用文字講。]',
 download_failed:'附件暫時下載唔到，我未能讀取內容。可以稍後再傳，或者先用文字講畀我知。',
 unreadable:'[系統提示：會員傳來一張相，但系統讀唔到呢張相（可能太大、格式唔支援或者傳送失敗）。請以角色身份簡短自然咁回應，講你睇唔到張相，可以請對方再傳一次或者用文字講。]',
 daily_cap:'[系統提示：今日睇相嘅額度用完，你暫時睇唔到呢張相。請以角色身份簡短自然咁回應，講今日暫時睇唔到相，可以用文字繼續傾。]',
 withheld:'[系統提示：會員傳來一張唔適合處理嘅相，你冇睇到相入面嘅內容。請以角色身份簡短得體咁回應，唔好描述、估或者評論相片內容，可以自然咁轉返其他話題。]',
 uncertain:'[系統提示：會員傳來一張相，但系統暫時確認唔到處理結果。請以角色身份簡短自然咁回應，講你暫時睇唔清楚呢張相，可以請對方再傳一次或者用文字講。唔好描述或猜測相片內容。]',
 voice_unavailable:'[系統提示：會員傳來一段語音，但你暫時未可以聽語音。請以角色身份簡短自然咁回應，講暫時聽唔到語音，請對方打字講。]'});
const IMAGE_FALLBACK_REASONS=Object.freeze(['download_failed','unreadable','daily_cap','withheld','uncertain']);
// Voice hook contract (module path for 前台: worker/media/incoming/inboundVoice.cjs; export name: handleInboundVoice):
//   async handleInboundVoice(voice) where voice = frozen {serviceAccountRef, peerRef, eventRef, nativeType:'ptt'|'audio', caption, durationSeconds:int|null, download():Promise<Buffer>}  (media-dl-fix: raw audio bytes; handler sniffs format from bytes)
//   Returns (one of):
//     {action:'text', text} — admit `text` (well-formed; no self-narrow 8000 cap) as THIS event's private_text MEMBER turn for the NORMAL text reply path
//       (onEvent → processInbound text flow). It is NOT sent as the character's reply; the character answers under existing text guards.
//       前台 may prepend tags like 【語音訊息】 inside `text`.
//     {action:'fallback'} — admit the fixed in-character voice_unavailable marker as private_text (same path).
//     {action:'ignore'} — admit nothing: no private_text, no fallback, no throw (for 前台 per-peer short-window throttle after first failure).
//   Null/undefined/non-function handleInboundVoice: coerced via `handleInboundVoice = handleInboundVoice ?? defaultInboundVoiceHook` (then typeof gate)
//     → fixed voice_unavailable fallback (NEVER ignore when no handler). Missing hook NEVER throws WA_REAL_INGRESS_REQUIRED.
//   Throw, invalid return, or hook hard-timeout (voiceHookTimeoutMs, default 720000) → voice_unavailable fallback (never silent).
//   download() is single-use, audio/* only, <=10 MiB; timeout = max(downloadTimeoutMs, (durationSeconds||0)*1000+5000)
//     (Plan C: removed min(30000) self-cap; longer voice clips get more time).
async function defaultInboundVoiceHook(){return Object.freeze({action:'fallback'});}
function fallbackText(reason,caption){const c=typeof caption==='string'&&caption.trim()&&caption.isWellFormed()?caption.trim():'';return FALLBACK_TEXT[reason]+(c?'\n會員附言：'+c:'');}
// END VISION-WA-01 inbound type gate
// BEGIN media-dl-fix-20261030-2330 safe download diagnostics: JSON lines {event:'PUBLIC_WA_MEDIA_DOWNLOAD'}. Never logs media bytes/base64,
// URLs, keys, file paths or digits; free text is cut to 120 chars. operationId = same derivation as websiteRealWaRouting.cjs operationIdFor.
function opIdFor(serviceAccountRef,peerRef,eventRef){try{const b=createHash('sha256').update(JSON.stringify(['website_wa_operation_v1',serviceAccountRef,peerRef,eventRef])).digest().subarray(0,16);b[6]=(b[6]&15)|128;b[8]=(b[8]&63)|128;const h=b.toString('hex');return[h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');}catch{return null;}}
function safeMsg(x){let v;try{v=String(x??'');}catch{return '';}return v.replace(/https?:\/\/\S+/gi,'[URL]').replace(/[A-Za-z]:\\[^\s'"]*/g,'[PATH]').replace(/(?:\/[^\s\/'"]+){2,}/g,'[PATH]').replace(/[A-Za-z0-9+\/_=-]{40,}/g,'[LONG]').replace(/[0-9]+/g,'#').slice(0,120);}
function safeErr(e){const o={errorName:null,errorCode:null,errorStatus:null,errorMessage:null,thrownType:e===null?'null':typeof e};try{if(e&&typeof e==='object'){o.errorName=typeof e.name==='string'?safeMsg(e.name).slice(0,40):null;o.errorCode=typeof e.code==='string'&&/^[A-Za-z0-9_.-]{1,64}$/.test(e.code)?e.code:typeof e.code==='number'?'numeric':null;o.errorStatus=Number.isInteger(e.status)?e.status:null;o.errorMessage=safeMsg(e.message);}else o.errorMessage=safeMsg(e);}catch(__wErr){__wLog('vendor/phone-binding-review/websitePhoneIngress.cjs:42',__wErr);}return o;}
function baseMime(x){return typeof x==='string'?safeMsg(x.split(';')[0].trim().toLowerCase()).slice(0,40):null;}
function describeMedia(r){if(r===null)return 'null';if(r===undefined)return 'undefined';if(typeof r!=='object')return 'non_object';if(typeof r.data!=='string'||!r.data)return 'no_data';if(typeof r.mimetype!=='string'||!r.mimetype.trim())return 'no_mime';return 'ok';}
function ingressTypeLog(o){try{process.stdout.write(JSON.stringify({event:'PUBLIC_WA_INGRESS_TYPE',...o})+'\n');}catch(__wErr){__wLog('vendor/phone-binding-review/websitePhoneIngress.cjs:45',__wErr);}}
function dlLog(o){try{process.stdout.write(JSON.stringify({event:'PUBLIC_WA_MEDIA_DOWNLOAD',...o})+'\n');}catch(__wErr){__wLog('vendor/phone-binding-review/websitePhoneIngress.cjs:46',__wErr);}}
// Wraps a download fn: logs what it returned (null/undefined/no_data/no_mime/ok) or what it threw (safe class); passes the SAME result/error through.
function instrumentDownload(dl,{kind,operationId,m,path:via}={}){let attempt=0;const ctx={via:via||null,hasMedia:m?.hasMedia===true,forwarded:m?.forwarded===true,forwardingScore:Number.isInteger(m?.forwardingScore)?m.forwardingScore:null,msgType:typeof m?.type==='string'&&/^[a-z_]{1,20}$/.test(m.type)?m.type:'other',ageSec:Number.isInteger(m?.timestamp)?Math.max(0,Math.floor(Date.now()/1000)-m.timestamp):null};
 return async()=>{attempt++;const t0=Date.now();try{const r=await dl();dlLog({kind,operationId,attempt,phase:'download_return',returned:describeMedia(r),mime:baseMime(r?.mimetype),...ctx,ms:Date.now()-t0});return r;}catch(e){dlLog({kind,operationId,attempt,phase:'download_throw',returned:'throw',...safeErr(e),...ctx,ms:Date.now()-t0});throw e;}};}
// Safe sink for the private port's log(label, detail) calls: keeps phase/ok/stage/type/mime/approxBytes and a safe error class; drops stack, URLs, keys.
function privateLog(kind,operationId){return(...a)=>{try{const o={label:safeMsg(a[0]).slice(0,60)};const d=a[1];if(typeof d==='string'){let j=null;try{j=JSON.parse(d);}catch(__wErr){__wLog('vendor/phone-binding-review/websitePhoneIngress.cjs:51',__wErr);}if(j&&typeof j==='object'){for(const k of ['phase','ok','type','hasMediaData','mediaStage','browser','idType','hasSerialized','hasLocalId','found','stage'])if(j[k]!==undefined&&j[k]!==null)o[k]=typeof j[k]==='string'?safeMsg(j[k]).slice(0,40):typeof j[k]==='boolean'?j[k]:null;if(typeof j.mimetype==='string')o.mime=baseMime(j.mimetype);if(Number.isFinite(j.approximateBytes))o.approxBytes=j.approximateBytes;const er=j.error&&typeof j.error==='object'?j.error:null;if(er){o.errorName=typeof er.name==='string'?safeMsg(er.name).slice(0,40):null;o.errorCode=typeof er.code==='string'?safeMsg(er.code).slice(0,40):null;o.errorStatus=er.status!=null?safeMsg(er.status).slice(0,12):er.statusCode!=null?safeMsg(er.statusCode).slice(0,12):null;o.errorMessage=safeMsg(er.message??er.value);}if(typeof j.diagnosticError==='string')o.errorMessage=safeMsg(j.diagnosticError);}else o.detail=safeMsg(d);}else if(d!==undefined)o.detail=safeMsg(d);dlLog({kind,operationId,phase:'private_step',...o});}catch(__wErr){__wLog('vendor/phone-binding-review/websitePhoneIngress.cjs:51',__wErr);}};}
// Outer guard around ONE private download call. Not a new narrowing: private browser path bounds itself at 55000 ms (mediaReceiver.js:20);
// 120000 = existing ceiling of downloadTimeoutMs (line 44). Private's no-browser path (3x SDK) has no outer bound at all.
const PRIVATE_DL_OUTER_MS=120000;
// Inject harness messages are not in the WA Web store; they keep using their local download (tagged here, never set for SDK messages).
const INJECTED_MSGS=new WeakSet();
// BEGIN private NaNa mediaReceiver.js port (VERBATIM L12-130 of live sha256 396CF5A6..., box copy /workspace/nana-pm-handoff/mediaReceiver/mediaReceiver.js relayed by PM 2026-10-30 23:36-23:40 HKT; decrypt tail cross-checked with /workspace/nana-private-ref/mediaReceiver-tail-L110-131.js). Do not edit: change only by re-porting.
const { inspect } = require('util');
async function downloadIncomingMedia(client, original, { pause = ms => new Promise(r => setTimeout(r, ms)), log = () => {} } = {}) {
  log('[附件診斷 D4] 開始，類型:', original.type);
  const page = client.pupPage || original.client?.pupPage;
  const rawId = original.id;
  const serialized = [rawId?._serialized, rawId?.$1, typeof rawId === 'string' ? rawId : null].find(v => typeof v === 'string' && /^(true|false)_.+@.+_.+/.test(v));
  log('[附件診斷 D4] 入口:', JSON.stringify({ browser: Boolean(page?.evaluate), idType: typeof rawId, idFields: rawId && typeof rawId === 'object' ? Object.keys(rawId) : [], hasSerialized: Boolean(serialized), hasLocalId: typeof rawId?.id === 'string' }));
  if (page?.evaluate) {
    try {
      const report = await bounded(page.evaluate(browserMediaDiagnostic, { serialized, localId: typeof rawId?.id === 'string' ? rawId.id : null, from: original.from, type: original.type }), 55000);
      for (const step of report.steps || []) log('[附件診斷 D4]', JSON.stringify(step));
      if (report.media?.data && report.media?.mimetype) {
        log('[附件診斷 D4] 成功，附件已交回正常處理流程');
        return report.media;
      }
      log('[附件診斷 D4] 本次未取得附件，請提供以上診斷行');
    } catch (e) { log('[附件診斷 D4] 瀏覽器通道失敗:', String(e.message || e)); }
    return null;
  }
  log('[附件診斷 D4] 缺少瀏覽器或完整訊息 ID，使用原下載流程');
  let msg = original;
  const id = original.id?._serialized;
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (attempt > 1) {
      await pause(attempt === 2 ? 1500 : 3500);
      try { if (id) msg = await client.getMessageById(id) || msg; }
      catch (e) { log('[附件重新讀取失敗]', String(e.message || e)); }
    }
    try {
      const media = await msg.downloadMedia();
      if (media?.data && media?.mimetype) return media;
      log(`[附件下載 ${attempt}/3] 無有效資料; type=${msg.type}, hasMedia=${msg.hasMedia}`);
    } catch (e) {
      log(`[附件下載 ${attempt}/3]`, inspect(e, { depth: 2, maxStringLength: 1500 }));
    }
  }
  // Read stage only; never expose encryption keys, download URLs or image bytes.
  if (id && client.pupPage?.evaluate) {
    try {
      const stage = await client.pupPage.evaluate(msgId => {
        try {
          const m = window.require('WAWebCollections').Msg.get(msgId);
          return { found: Boolean(m), type: m?.type, stage: m?.mediaData?.mediaStage };
        } catch (e) { return { diagnosticError: String(e.message || e) }; }
      }, id);
      log('[附件診斷]', JSON.stringify(stage));
    } catch (e) { log('[附件診斷失敗]', String(e.message || e)); }
  }
  return null;
}
function bounded(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('診斷逾時，已停止等待')), ms); })]).finally(() => clearTimeout(timer));
}

// Runs inside the WhatsApp browser. Catch here before Puppeteer loses error details.
async function browserMediaDiagnostic(identity) {
  const steps = [];
  let phase = '取得訊息';
  function safe(value) {
    try { return String(value).replace(/https?:\/\/\S+/g, '[URL]').replace(/[A-Za-z0-9+/_=-]{48,}/g, '[長資料已隱藏]').slice(0, 1800); }
    catch { return '[無法讀取]'; }
  }
  function failure(error) {
    const detail = {};
    for (const key of ['name', 'message', 'stack', 'code', 'status', 'statusCode', 'reason']) {
      try { if (error?.[key] != null) detail[key] = safe(error[key]); } catch (__wErr) { detail.unreadableFields = (detail.unreadableFields || 0) + 1; }
    }
    try { detail.propertyNames = Object.getOwnPropertyNames(error || {}).slice(0, 25); } catch (__wErr) { detail.unreadableFields = (detail.unreadableFields || 0) + 1; }
    if (!detail.message) detail.value = safe(error);
    return detail;
  }
  async function timed(task) {
    let timer;
    try { return await Promise.race([Promise.resolve().then(task), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('此階段等待超過 15 秒')), 15000); })]); }
    finally { clearTimeout(timer); }
  }
  try {
    const collection = window.require('WAWebCollections').Msg;
    const input = typeof identity === 'string' ? { serialized: identity } : identity;
    let msg = input.serialized ? collection.get(input.serialized) || (await timed(() => collection.getMessagesById([input.serialized])))?.messages?.[0] : null;
    if (!msg && input.localId) {
      const models = collection.getModelsArray ? collection.getModelsArray() : collection.models;
      const matches = (Array.isArray(models) ? models : []).filter(m => {
        const remote = m.id?.remote;
        const remoteText = typeof remote === 'string' ? remote : remote?._serialized || (remote?.user && remote?.server ? remote.user + '@' + remote.server : null);
        return m.id?.id === input.localId && remoteText === input.from && m.type === input.type && m.id?.fromMe === false;
      });
      if (matches.length === 1) msg = matches[0];
    }
    if (!msg) throw new Error('WhatsApp 訊息庫未找到此訊息');
    steps.push({ phase, ok: true, type: msg.type, hasMediaData: Boolean(msg.mediaData), mediaStage: msg.mediaData?.mediaStage });
    phase = '載入附件';
    if (!msg.mediaData) throw new Error('訊息沒有 mediaData');
    if (msg.mediaData.mediaStage === 'REUPLOADING') throw new Error('附件正在重新上傳 REUPLOADING');
    if (msg.mediaData.mediaStage !== 'RESOLVED') await timed(() => msg.downloadMedia({ downloadEvenIfExpensive: true, rmrReason: 1 }));
    steps.push({ phase, ok: true, mediaStage: msg.mediaData.mediaStage });
    if (/ERROR|FETCHING/.test(msg.mediaData.mediaStage || '')) throw new Error('附件尚未可讀取: ' + msg.mediaData.mediaStage);
    phase = '下載及解密';
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), 15000);
    let buffer;
    try {
      buffer = await timed(() => window.require('WAWebDownloadManager').downloadManager.downloadAndMaybeDecrypt({
        directPath: msg.directPath, encFilehash: msg.encFilehash, filehash: msg.filehash,
        mediaKey: msg.mediaKey, mediaKeyTimestamp: msg.mediaKeyTimestamp, type: msg.type, mimetype: msg.mimetype,
        signal: controller.signal, downloadQpl: { addAnnotations() { return this; }, addPoint() { return this; } }
      }));
    } finally { clearTimeout(abortTimer); }
    steps.push({ phase, ok: true });
    phase = '轉換附件資料';
    const data = await timed(() => window.WWebJS.arrayBufferToBase64Async(buffer));
    if (!data || !msg.mimetype) throw new Error('附件內容或 MIME 格式為空');
    steps.push({ phase, ok: true, mimetype: msg.mimetype, approximateBytes: Math.round(data.length * 0.75) });
    return { steps, media: { data, mimetype: msg.mimetype } };
  } catch (error) {
    steps.push({ phase, ok: false, error: failure(error) });
    return { steps, media: null };
  }
}
// END private NaNa mediaReceiver.js port
// END media-dl-fix-20261030-2330 safe download diagnostics
// Only messages arriving from this newly authenticated SDK client can receive an ingress proof.
function createRealWaIngress({client,serviceAccountRef,approvedPeer,approvePeer,onEvent,persistVerifiedText,onVerifiedPrivateArrival,onSafeError=()=>{},onSafeDecision=()=>{},handleInboundVoice,coalesceMs=4000,downloadTimeoutMs=5000,voiceHookTimeoutMs=720000}={}){
 if(!client||typeof client.on!=='function'||typeof onEvent!=='function'||typeof serviceAccountRef!=='string'||(typeof approvePeer!=='function'&&(typeof approvedPeer!=='string'||!approvedPeer.endsWith('@c.us'))))throw Error('WA_REAL_INGRESS_REQUIRED');
 // Null/undefined hook → default; never throw for a missing hook. Only coalesceMs / downloadTimeoutMs / voiceHookTimeoutMs are validated here.
 handleInboundVoice=handleInboundVoice??defaultInboundVoiceHook;
 if(typeof handleInboundVoice!=='function')handleInboundVoice=defaultInboundVoiceHook;
 if(!Number.isInteger(coalesceMs)||coalesceMs<0||coalesceMs>10000||!Number.isInteger(downloadTimeoutMs)||downloadTimeoutMs<1||downloadTimeoutMs>120000||!Number.isInteger(voiceHookTimeoutMs)||voiceHookTimeoutMs<5000||voiceHookTimeoutMs>720000)throw Error('WA_REAL_INGRESS_REQUIRED');
 const voiceHook=handleInboundVoice;
 const images=new WeakMap(),downloads=new Set(),fail=code=>Object.assign(Error(code),{code});
 const proofs=new WeakSet(),started=Math.floor(Date.now()/1000),active=new Set();let closed=false,listening=true,drained,drainPending=false,quoteLookup=null;const totals={message:0,messageCreate:0,ciphertext:0,group:0,approved:0,admitted:0,rejected:0},budgets={group:0,other:0,approved:0};const inc=k=>totals[k]=Math.min(2147483647,totals[k]+1);let lastStage='none';
 const gates=new Map(),held=new Map(),seen=new Set(),seenOrder=[],fallbacks=new WeakSet(),textAdmissions=new Map(),textAdmissionProofs=new WeakMap();
 function idShape(m){const x=m?.id,v=x?._serialized,remote=typeof x?.remote==='string'?x.remote:typeof x?.remote?._serialized==='string'?x.remote._serialized:null;return{idKind:x===null||x===undefined?'null':typeof x==='object'&&!Array.isArray(x)?'object':typeof x==='string'?'string':'other',serializedKind:typeof v==='string'?'string':v===undefined?'missing':'other',serializedLengthBand:typeof v!=='string'?'not_string':v.length===0?'empty':v.length<=200?'1_200':v.length<=255?'201_255':'over_255',nativeIdTokenValid:typeof x?.id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x.id),remoteKind:typeof remote!=='string'?'other':remote.endsWith('@c.us')?'c_us':remote.endsWith('@lid')?'lid':remote.endsWith('@g.us')?'group':'other',idFromMe:x?.fromMe===true?'true':x?.fromMe===false?'false':'unknown'};}
 function observe(stage,m){lastStage=stage;if(stage==='sdk_message')inc('message');if(stage==='sdk_message_create')inc('messageCreate');if(stage==='sdk_ciphertext')inc('ciphertext');const fromKind=typeof m?.from==='string'?(m.from.endsWith('@lid')?'lid':m.from.endsWith('@c.us')?'c_us':m.from.endsWith('@g.us')?'group':'other'):'other';if(stage==='sdk_message'&&fromKind==='group')inc('group');if(stage==='sdk_message'&&m?.from===approvedPeer)inc('approved');if(stage==='admitted')inc('admitted');if(!['sdk_message','received','sdk_message_create','sdk_ciphertext','admitted','coalesced','fallback_admitted','image_held'].includes(stage))inc('rejected');const bucket=stage==='admitted'||m?.from===approvedPeer?'approved':fromKind==='group'?'group':'other';if(budgets[bucket]>=64)return;budgets[bucket]++;try{onSafeDecision(Object.freeze({stage,fromKind,...idShape(m),fromMe:m?.fromMe===true?'true':m?.fromMe===false?'false':'unknown',messageType:m?.type==='chat'?'chat':Object.hasOwn(TYPE_ROUTES,m?.type??'')?m.type:'other',timestampKind:Number.isInteger(m?.timestamp)?'integer':'other',budgetClass:bucket,capReached:budgets[bucket]===64,counters:{...totals}}));}catch(__wErr){__wLog('vendor/phone-binding-review/websitePhoneIngress.cjs:192',__wErr);}}
 function nativeKey(m){const id=m?.id;if(!id||typeof id!=='object'||Array.isArray(id))return null;const structured='id' in id||'remote' in id||'fromMe' in id;if(structured){const remote=typeof id.remote==='string'?id.remote:typeof id.remote?._serialized==='string'?id.remote._serialized:null;if(id.fromMe!==false||typeof id.id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(id.id)||typeof remote!=='string'||!(/^[0-9]{8,15}@c\.us$/.test(remote)||/^[0-9]{1,32}@lid$/.test(remote)))return null;return{kind:'structured',nativeId:id.id,remote};}return typeof id._serialized==='string'&&/^[A-Za-z0-9_@.:-]{1,200}$/.test(id._serialized)?{kind:'legacy',serialized:id._serialized}:null;}
 async function canonicalPeer(from){let peer=null;if(typeof from==='string'&&/^[0-9]{8,15}@c\.us$/.test(from))peer=from;else if(typeof from==='string'&&/^[0-9]{1,32}@lid$/.test(from)&&typeof client.getContactLidAndPhone==='function'){const map=await client.getContactLidAndPhone([from]);if(Array.isArray(map)&&map.length===1&&map[0]?.lid===from&&typeof map[0].pn==='string'&&/^[0-9]{8,15}@c\.us$/.test(map[0].pn))peer=map[0].pn;}if(!peer)return null;return typeof approvePeer==='function'?(await approvePeer(peer)===true?peer:null):peer===approvedPeer?peer:null;}
 function remember(ref){if(seen.has(ref))return false;seen.add(ref);seenOrder.push(ref);if(seenOrder.length>4096){const evicted=seenOrder.shift();seen.delete(evicted);textAdmissions.delete(evicted);}return true;}
 function project(m){if(!m||typeof m!=='object'||!Object.hasOwn(TYPE_ROUTES,m.type??'')||m.type==='chat')return m;const id=m.id,remote=typeof id?.remote==='string'?id.remote:id?.remote?._serialized,d=m._data&&typeof m._data==='object'?m._data:{};
  return{type:m.type,from:m.from,fromMe:m.fromMe,isStatus:m.isStatus,timestamp:m.timestamp,body:typeof m.body==='string'?m.body:'',hasMedia:m.hasMedia,mimetype:typeof m.mimetype==='string'?m.mimetype:typeof d.mimetype==='string'?d.mimetype:null,viewOnce:m.isViewOnce===true||d.isViewOnce===true,gif:m.isGif===true||d.isGif===true,forwarded:m.isForwarded===true||d.isForwarded===true,forwardingScore:Number.isInteger(m.forwardingScore??d.forwardingScore)?(m.forwardingScore??d.forwardingScore):null,injected:INJECTED_MSGS.has(m),duration:Number.isInteger(Number(m.duration??d.duration))?Number(m.duration??d.duration):null,id:id&&{fromMe:id.fromMe,id:id.id,remote,_serialized:id._serialized},downloadMedia:typeof m.downloadMedia==='function'?m.downloadMedia.bind(m):null};}
 function routeOf(m){let r=TYPE_ROUTES[m.type];if(r==='image'&&(m.viewOnce||m.gif||m.mimetype!==null&&!IMAGE_MIMES.includes(String(m.mimetype).split(';')[0].trim().toLowerCase())||m.hasMedia!==true||typeof m.downloadMedia!=='function'))r='unsupported';return r;}
 function track(p){active.add(p);p.catch(e=>onSafeError(typeof e?.code==='string'&&/^[A-Z_]{1,80}$/.test(e.code)?e.code:'WA_EVENT_REJECTED',{errorClass:e instanceof TypeError?'type_error':e instanceof SyntaxError?'syntax_error':e instanceof RangeError?'range_error':'error',pgStage:typeof e?.stage==='string'&&/^(connect|begin|role|execute|commit|committed|release)$/.test(e.stage)?e.stage:null,sqlState:typeof e?.sqlState==='string'&&/^[0-9A-Z]{5}$/.test(e.sqlState)?e.sqlState:null,transactionOutcome:typeof e?.transactionOutcome==='string'&&/^(rolled_back|unknown)$/.test(e.transactionOutcome)?e.transactionOutcome:null})).finally(()=>active.delete(p));return p;}
 function mint(base,kind,text){const event=Object.freeze({serviceAccountRef,peerRef:base.peerRef,eventRef:base.eventRef,isPrivate:true,fromMe:false,verificationKind:'whatsapp_linked_device',inputSource:base.inputSource==='operator_test_v1'?'operator_test_v1':'sdk_received',kind,text,...(kind==='private_text'&&validReplyQuote(base.replyQuote)?{replyQuote:Object.freeze({...base.replyQuote})}:{}),...(kind==='private_image'?{nativeType:base.nativeType==='sticker'||base.nativeType==='sticker_unreadable'?base.nativeType:'image'}:{})});proofs.add(event);return event;}
 function release(peerRef){const h=held.get(peerRef);if(!h)return null;held.delete(peerRef);clearTimeout(h.timer);return h;}
 function dispatchImage(h,extraText){const text=extraText===undefined?h.caption:h.caption.trim()?h.caption+'\n'+extraText:extraText,event=mint(h,'private_image',text);images.set(event,{download:h.download,m:h.m,injected:h.injected===true,started:false});observe(extraText===undefined?'admitted':'coalesced',h.m);return onEvent(event);}
 // Synchronous enqueue: a held image is handed to onEvent before any later event from the same peer.
 function flush(peerRef){const h=release(peerRef);if(h&&!closed)track((async()=>dispatchImage(h))());}
 async function receive(m,prior,open){m=project(m);observe('received',m);if(closed){observe('closed',m);return;}if(m?.fromMe!==false){observe('self_or_unknown',m);return;}const route=Object.hasOwn(TYPE_ROUTES,m.type??'')?routeOf(m):null;if(!route){observe('type_rejected',m);return;}if(m.isStatus===true){observe('status_rejected',m);return;}if(!Number.isInteger(m.timestamp)){observe('timestamp_invalid',m);return;}if(m.timestamp<started){observe('timestamp_before_start',m);return;}if(typeof m.from!=='string'){observe('from_invalid',m);return;}const key=nativeKey(m);if(!key){observe('id_invalid',m);return;}await prior;const peerRef=await canonicalPeer(m.from);if(!peerRef){observe('peer_unapproved',m);return;}let eventRef;if(key.kind==='structured'){const remotePeer=key.remote===m.from?peerRef:await canonicalPeer(key.remote);if(remotePeer!==peerRef){observe('id_remote_unapproved',m);return;}eventRef='sdk-key-v1:'+createHash('sha256').update(JSON.stringify(['website_sdk_msgkey_v1',serviceAccountRef,peerRef,false,key.nativeId])).digest('hex');}else eventRef=key.serialized;if(typeof m.body!=='string'||(route==='text'&&!m.body.trim())||m.body.length>100000||!m.body.isWellFormed()){observe('body_invalid',m);return;}if(closed)return;
  const base={peerRef,eventRef};
  async function readReplyQuote(){
   if(route!=='text'||key.kind!=='structured'||INJECTED_MSGS.has(m)||m.injected===true||m.hasQuotedMsg!==true||typeof m.getQuotedMessage!=='function')return null;
   if(quoteLookup)return null;
   let timer;
   const lookup=Promise.resolve().then(()=>m.getQuotedMessage()).catch(()=>null);
   quoteLookup=lookup;
   lookup.then(()=>{if(quoteLookup===lookup)quoteLookup=null;});
   try{
    const quote=await Promise.race([
     lookup,
     new Promise(resolve=>{timer=setTimeout(()=>resolve(null),QUOTE_LOOKUP_TIMEOUT_MS);})
    ]);
    const id=quote?.id,remote=typeof id?.remote==='string'?id.remote:id?.remote?._serialized;
    if(closed||!id||quote.type!=='chat'||quote.isStatus===true||quote.broadcast===true||
       typeof id.fromMe!=='boolean'||id.fromMe!==quote.fromMe||typeof id.id!=='string'||
       !/^[A-Za-z0-9_-]{1,128}$/.test(id.id)||id.id===key.nativeId||
       (remote!==m.from&&remote!==key.remote)||(id.fromMe?quote.to:quote.from)!==remote)return null;
    const value={ref:createHash('sha256').update(JSON.stringify(['website_wa_reply_quote_v1',serviceAccountRef,peerRef,id.fromMe,id.id])).digest('hex'),
     speaker:id.fromMe?'service':'member',text:quote.body};
    return validReplyQuote(value)?value:null;
   }catch{return null;}finally{clearTimeout(timer);}
  }
  const standalone=route==='text'&&!INJECTED_MSGS.has(m)&&m.injected!==true;
   const heldImage=standalone?held.get(peerRef):null;
   const coalesces=heldImage&&Date.now()-heldImage.at<=coalesceMs&&(heldImage.caption.length+1+m.body.length)<=100000;
   let durableEvent,releaseDurableAdmission;
   try{
   if(standalone&&!coalesces&&typeof persistVerifiedText==='function'&&!seen.has(eventRef)){
    // Native identity and private peer were proved above. Handoff precedes process dedup.
     base.replyQuote=await readReplyQuote();
     if(closed)return;
    durableEvent=mint(base,'private_text',m.body);
    releaseDurableAdmission=await persistVerifiedText(durableEvent);
    if(closed)return;
   }
  // Idempotency: one admission per native message key in this process; the native operation key is the durable guard.
  if(!remember(eventRef)){observe('duplicate_rejected',m);return;}
  if(m.injected!==true&&typeof onVerifiedPrivateArrival==='function')try{await onVerifiedPrivateArrival(Object.freeze({serviceAccountRef,peerRef,eventRef}));}catch(__wErr){/* Optional proactive bookkeeping cannot break ordinary ingress. */__wLog('vendor/phone-binding-review/websitePhoneIngress.cjs:208',__wErr);}
  /* sticker-vision: ingress attachment-type trace (no ids, phone, content or bytes) */if(m.type!=='chat')ingressTypeLog({operationId:opIdFor(serviceAccountRef,peerRef,eventRef),messageType:typeof m.type==='string'&&/^[a-z_]{1,20}$/.test(m.type)?m.type:'other',route,mime:baseMime(m.mimetype),viewOnce:m.viewOnce===true,gif:m.gif===true,hasMedia:m.hasMedia===true,captionPresent:typeof m.body==='string'&&m.body.trim().length>0,injected:m.injected===true});
  if(route==='text'){const h=held.get(peerRef);if(!durableEvent&&h&&Date.now()-h.at<=coalesceMs&&(h.caption.length+1+m.body.length)<=100000){release(peerRef);const p=dispatchImage(h,m.body);open();await p;return;}flush(peerRef);const event=durableEvent||mint(base,'private_text',m.body);const admission={token:Symbol(),retained:false};textAdmissions.set(eventRef,admission.token);textAdmissionProofs.set(event,admission);observe('admitted',m);
   try{const p=onEvent(event);open();await p;}finally{if(!admission.retained&&textAdmissions.get(eventRef)===admission.token)textAdmissions.delete(eventRef);}return;}
   }finally{releaseDurableAdmission?.();}
  flush(peerRef);
  if(route==='image'){const h={peerRef,eventRef,nativeType:m.type==='sticker'?'sticker':'image',caption:m.body,download:m.downloadMedia,m,at:Date.now(),timer:null};if(coalesceMs===0){const p=dispatchImage(h);open();await p;return;}held.set(peerRef,h);h.timer=setTimeout(()=>flush(peerRef),coalesceMs);observe('image_held',m);return;}
  if(route==='voice'){let text=null,ignored=false;try{const once={used:false},dur=(Number.isInteger(m.duration)?m.duration:0)||0,voiceDlMs=Math.max(downloadTimeoutMs,dur*1000+5000);const voice=Object.freeze({serviceAccountRef,peerRef,eventRef,nativeType:m.type,caption:m.body,durationSeconds:m.duration,download:()=>{if(once.used||closed||typeof m.downloadMedia!=='function')return Promise.reject(fail('WA_VOICE_DOWNLOAD_REQUIRED'));once.used=true;const opId=opIdFor(serviceAccountRef,peerRef,eventRef),via=m.injected===true?'inject':(client?.pupPage?.evaluate?'browser':'sdk_no_page'),src=m.injected===true?m.downloadMedia:()=>downloadIncomingMedia(client,m,{log:privateLog('voice',opId)});/* media-dl-fix: private NaNa download; media/voice/inboundVoice.cjs:60-62 needs download() -> non-empty Buffer of raw audio bytes */return boundedDownload(instrumentDownload(src,{kind:'voice',operationId:opId,m,path:via}),x=>/^audio\/[a-z0-9.+-]{1,40}(?:;.*)?$/i.test(x),MAX_VOICE_BYTES,'WA_VOICE',Math.max(voiceDlMs,PRIVATE_DL_OUTER_MS)).then(r=>{const b=Buffer.isBuffer(r?.bytes)?r.bytes:Buffer.from(r?.bytes??[]);dlLog({kind:'voice',operationId:opId,phase:'result',code:'OK',via,mime:baseMime(r?.mime),byteLen:b.length});return b;},e=>{dlLog({kind:'voice',operationId:opId,phase:'result',code:typeof e?.code==='string'?e.code:'WA_VOICE_DOWNLOAD_UNKNOWN',via});throw e;});}});let hookTimer;const r=await Promise.race([Promise.resolve().then(()=>voiceHook(voice)),new Promise((_,rej)=>hookTimer=setTimeout(()=>rej(fail('WA_VOICE_HOOK_TIMEOUT')),voiceHookTimeoutMs))]).finally(()=>clearTimeout(hookTimer));if(r&&r.action==='ignore')ignored=true;else if(r&&r.action==='text'&&typeof r.text==='string'&&r.text.trim()&&r.text.isWellFormed())text=r.text;}catch{text=null;ignored=false;}if(closed)return;if(ignored){observe('voice_ignored',m);open();return;}const event=text===null?mint(base,'private_text',fallbackText('voice_unavailable',m.body)):mint(base,'private_text',text);observe(text===null?'fallback_admitted':'admitted',m);
   let releaseVoice;
   try{
    if(m.injected!==true&&typeof persistVerifiedText==='function')releaseVoice=await persistVerifiedText(event);
    if(closed)return;
    const pending=onEvent(event);open();await pending;
   }finally{releaseVoice?.();}
   return;}
  /* sticker-vision: a sticker that cannot be read as an image (e.g. Lottie) goes to the image path in no-pixel mode (instruction slot, no member-text marker). */if(m.type==='sticker'){const event=mint({...base,nativeType:'sticker_unreadable'},'private_image',m.body);observe('fallback_admitted',m);const p=onEvent(event);open();await p;return;}
  const event=mint(base,'private_text',fallbackText('unsupported',m.body));observe('fallback_admitted',m);const p=onEvent(event);open();await p;
 }
 async function boundedDownload(download,mimeOk,maxBytes,prefix,timeoutMs=downloadTimeoutMs){let timer,media;try{media=await Promise.race([Promise.resolve().then(()=>download()),new Promise((_,reject)=>timer=setTimeout(()=>reject(fail(prefix+'_DOWNLOAD_TIMEOUT')),timeoutMs))]);if(closed)throw fail(prefix+'_CLOSED');
   if(!media||typeof media.mimetype!=='string'||!mimeOk(media.mimetype)||typeof media.data!=='string'||media.data.length<4||media.data.length>Math.ceil(maxBytes/3)*4||media.data.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(media.data))throw fail(prefix+'_INVALID');
   const bytes=Buffer.from(media.data,'base64');if(bytes.length<1||bytes.length>maxBytes||bytes.toString('base64')!==media.data){bytes.fill(0);throw fail(prefix+'_INVALID');}
   return Object.freeze({mime:media.mimetype,bytes});
  }catch(e){throw fail([prefix+'_INVALID',prefix+'_CLOSED',prefix+'_DOWNLOAD_TIMEOUT'].includes(e?.code)?e.code:prefix+'_DOWNLOAD_UNKNOWN');}finally{clearTimeout(timer);media=null;}}
 /* Plan C: mirror private mediaReceiver WWebJS path — 3 attempts, pauses 1500/3500; success = non-empty bytes AND non-empty mime (never invent mime). */
 const IMAGE_DOWNLOAD_ATTEMPTS=3,IMAGE_DOWNLOAD_PAUSE_MS=Object.freeze([0,1500,3500]),IMAGE_DOWNLOAD_TIMEOUT_MS=12000,normImageMime=x=>{if(typeof x!=='string'||!x.trim())return '';const v=String(x).split(';')[0].trim().toLowerCase();return v==='image/jpg'?'image/jpeg':v;};
 async function downloadImage(event){
  if(closed||!proofs.has(event)||event.kind!=='private_image')throw fail('WA_EVENT_UNVERIFIED');
  const record=images.get(event);if(!record||record.started)throw fail('WA_IMAGE_ORIGINAL_DOWNLOAD_REQUIRED');record.started=true;
  /* BEGIN media-dl-fix: private NaNa download (VERBATIM mediaReceiver.downloadIncomingMedia above). ONE call: browser path = one page.evaluate bounded 55s,
   failure -> null -> existing download_failed fallback text (same text as private index.js:2032-2034). No WWebJS retry when a browser page exists.
   No browser page -> private's own 3x SDK downloadMedia (1.5s/3.5s pauses). Success gate unchanged: non-empty bytes AND non-empty image mime. */const work=(async()=>{const opId=opIdFor(event.serviceAccountRef,event.peerRef,event.eventRef),via=record.injected?'inject':(client?.pupPage?.evaluate?'browser':'sdk_no_page'),src=record.injected?record.download:()=>downloadIncomingMedia(client,record.m,{log:privateLog('image',opId)}),dl=instrumentDownload(src,{kind:'image',operationId:opId,m:record.m,path:via});let code='WA_IMAGE_DOWNLOAD_UNKNOWN',empty=false,nullMime=false,gate=false;try{const got=await boundedDownload(async()=>{const m=await dl();if(m===null||m===undefined)empty=true;else if(m&&typeof m.mimetype==='string'){const nm=normImageMime(m.mimetype);if(!nm)nullMime=true;else m.mimetype=nm;}else if(m){nullMime=true;}return m;},x=>{const nm=normImageMime(x);return !!nm&&IMAGE_MIMES.includes(nm);},MAX_IMAGE_BYTES,'WA_IMAGE',PRIVATE_DL_OUTER_MS);if(!got||!Buffer.isBuffer(got.bytes)||got.bytes.length<1||typeof got.mime!=='string'||!normImageMime(got.mime)){gate=true;throw fail('WA_IMAGE_DOWNLOAD_FAILED');}dlLog({kind:'image',operationId:opId,phase:'result',code:'OK',via,mime:baseMime(got.mime),byteLen:got.bytes.length});return got;}catch(e){code=gate?'WA_IMAGE_DOWNLOAD_FAILED':empty?'WA_IMAGE_DOWNLOAD_EMPTY':nullMime?'WA_IMAGE_DOWNLOAD_FAILED':(typeof e?.code==='string'?e.code:'WA_IMAGE_DOWNLOAD_UNKNOWN');if(code==='WA_IMAGE_INVALID')code='WA_IMAGE_DOWNLOAD_FAILED';try{onSafeError(code,{errorClass:'image_download_attempt_one'});}catch(__wErr){__wLog('vendor/phone-binding-review/websitePhoneIngress.cjs:230',__wErr);}dlLog({kind:'image',operationId:opId,phase:'result',code,via});throw fail(code);}finally{record.download=null;}})();/* END media-dl-fix private NaNa download */downloads.add(work);try{return await work;}finally{downloads.delete(work);}
 }
 // Image path could not produce a reply for a known reason: one in-character text turn under a derived, deterministic key (redelivery-safe).
 function fallbackFor(event,reason){if(closed||!proofs.has(event)||event.kind!=='private_image'||event.nativeType==='sticker_unreadable'||!IMAGE_FALLBACK_REASONS.includes(reason)||fallbacks.has(event))throw fail('WA_EVENT_UNVERIFIED');fallbacks.add(event);const fb={peerRef:event.peerRef,eventRef:'sdk-key-v1:'+createHash('sha256').update(JSON.stringify(['website_inbound_image_fallback_v1',serviceAccountRef,event.peerRef,event.eventRef])).digest('hex')};/* sticker-vision: unreadable sticker -> no-pixel image turn (instruction slot), never member text */if(event.nativeType==='sticker'&&['download_failed','unreadable','uncertain'].includes(reason))return mint({...fb,nativeType:'sticker_unreadable'},'private_image',event.text);return mint(fb,'private_text',fallbackText(reason,event.text));}
 // BEGIN temporary image inject harness (vision-wa-01; allowlist peer only; local JPEG/PNG under outputs/nana-inject/media only). Mirrors injectAdmittedText; mints private_image exactly like a real SDK image.
 async function injectAdmittedImage({peerRef,imagePath,caption,nativeId}={}){if(closed)throw Error('WA_INGRESS_CLOSED');if(typeof peerRef!=='string'||!/^[0-9]{8,15}@c\.us$/.test(peerRef))throw Error('WA_INJECT_PEER_FORBIDDEN');
  const cap=caption===undefined||caption===null?'':caption;if(typeof cap!=='string'||cap.length>100000||!cap.isWellFormed())throw Error('WA_INJECT_TEXT_INVALID');
  let nid=nativeId;if(nid===undefined||nid===null||nid==='')nid='inject'+Date.now().toString(16);if(typeof nid!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(nid))throw Error('WA_INJECT_NATIVE_ID_INVALID');
  if(typeof imagePath!=='string'||!imagePath||imagePath.length>1024||imagePath.includes('\0'))throw Error('WA_INJECT_IMAGE_PATH_INVALID');let root,real;try{root=fs.realpathSync(INJECT_MEDIA_ROOT);real=fs.realpathSync(path.resolve(root,imagePath));}catch{throw Error('WA_INJECT_IMAGE_PATH_INVALID');}const rel=path.relative(root,real);if(!rel||rel.startsWith('..')||path.isAbsolute(rel)||!/\.(jpe?g|png)$/i.test(real))throw Error('WA_INJECT_IMAGE_PATH_INVALID');
  const st=fs.statSync(real);if(!st.isFile()||st.size<8||st.size>MAX_IMAGE_BYTES)throw Error('WA_INJECT_IMAGE_INVALID');const bytes=fs.readFileSync(real);const mime=bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff?'image/jpeg':bytes.subarray(0,8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))?'image/png':null;if(!mime)throw Error('WA_INJECT_IMAGE_INVALID');
  if(typeof approvePeer==='function'){const ok=await approvePeer(peerRef);if(ok!==true)throw Error('WA_INJECT_PEER_UNAPPROVED');}else if(peerRef!==approvedPeer)throw Error('WA_INJECT_PEER_UNAPPROVED');if(closed)throw Error('WA_INGRESS_CLOSED');
  const eventRef='sdk-key-v1:'+createHash('sha256').update(JSON.stringify(['website_sdk_msgkey_v1',serviceAccountRef,peerRef,false,nid])).digest('hex');if(!remember(eventRef))throw Error('WA_INJECT_DUPLICATE');
  const data=bytes.toString('base64');const m={from:peerRef,fromMe:false,type:'image',body:cap,hasMedia:true,mimetype:mime,timestamp:Math.floor(Date.now()/1000),id:{fromMe:false,id:nid,remote:peerRef,_serialized:peerRef+'_false_'+nid}};
  const h={peerRef,eventRef,caption:cap,download:async()=>({mimetype:mime,data}),m,injected:true,at:Date.now(),timer:null};await dispatchImage(h);return{ok:true,eventRef,peerRef,kind:'private_image',mime,bytes:bytes.length};}
 // BEGIN temporary voice inject harness (planC-inject-repro; test tool only). Builds a WWebJS-shaped ptt/audio Message from a real
 // Ogg/Opus file under nana-inject/media and runs it through the SAME receive() path as a real SDK message (type gate -> voice gate ->
 // handleInboundVoice -> download()/boundedDownload audio/* <=10MiB). Product voice logic (inboundVoice.cjs) untouched.
 async function injectAdmittedVoice({peerRef,audioPath,nativeType,durationSeconds,caption,nativeId}={}){if(closed)throw Error('WA_INGRESS_CLOSED');if(typeof peerRef!=='string'||!/^[0-9]{8,15}@c\.us$/.test(peerRef))throw Error('WA_INJECT_PEER_FORBIDDEN');
  const type=nativeType===undefined||nativeType===null?'ptt':nativeType;if(type!=='ptt'&&type!=='audio')throw Error('WA_INJECT_KIND_INVALID');const cap=caption===undefined||caption===null?'':caption;if(typeof cap!=='string'||cap.length>100000||!cap.isWellFormed())throw Error('WA_INJECT_TEXT_INVALID');
  let nid=nativeId;if(nid===undefined||nid===null||nid==='')nid='injectvoice'+Date.now().toString(16);if(typeof nid!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(nid))throw Error('WA_INJECT_NATIVE_ID_INVALID');
  if(typeof audioPath!=='string'||!audioPath||audioPath.length>1024||audioPath.includes('\0'))throw Error('WA_INJECT_AUDIO_PATH_INVALID');let root,real;try{root=fs.realpathSync(INJECT_MEDIA_ROOT);real=fs.realpathSync(path.resolve(root,audioPath));}catch{throw Error('WA_INJECT_AUDIO_PATH_INVALID');}const rel=path.relative(root,real);if(!rel||rel.startsWith('..')||path.isAbsolute(rel)||!/\.(ogg|opus|oga)$/i.test(real))throw Error('WA_INJECT_AUDIO_PATH_INVALID');
  const st=fs.statSync(real);if(!st.isFile()||st.size<64||st.size>MAX_VOICE_BYTES)throw Error('WA_INJECT_AUDIO_INVALID');const bytes=fs.readFileSync(real);if(bytes.subarray(0,4).toString('latin1')!=='OggS'||bytes.indexOf(Buffer.from('OpusHead'))<0)throw Error('WA_INJECT_AUDIO_INVALID');
  const dur=Number.isInteger(durationSeconds)&&durationSeconds>=0&&durationSeconds<=3600?durationSeconds:null;const data=bytes.toString('base64'),mime='audio/ogg; codecs=opus';
  const m={type,from:peerRef,fromMe:false,isStatus:false,timestamp:Math.max(started,Math.floor(Date.now()/1000)),body:cap,hasMedia:true,mimetype:mime,duration:dur,id:{fromMe:false,id:nid,remote:peerRef,_serialized:'false_'+peerRef+'_'+nid},downloadMedia:async()=>({mimetype:mime,data,filename:null,filesize:bytes.length})};INJECTED_MSGS.add(m);
  await receive(m,Promise.resolve(),()=>{});return{ok:true,peerRef,kind:type,mime,bytes:bytes.length,stage:lastStage};}
 // END temporary voice inject harness
 // END temporary image inject harness
 const handler=m=>{if(!listening)return;observe('sdk_message',m);if(active.size>=100){observe('capacity_rejected',m);return;}const from=typeof m?.from==='string'?m.from:'',prior=gates.get(from)||Promise.resolve();let open;const gate=new Promise(r=>open=r);gates.set(from,gate);const work=track(receive(m,prior,()=>open()));work.finally(()=>{open();if(gates.get(from)===gate)gates.delete(from);}).catch(__wErr=>{__wLog('vendor/phone-binding-review/websitePhoneIngress.cjs:257',__wErr);});};client.on('message',handler);const onCreated=m=>observe('sdk_message_create',m),onCiphertext=m=>observe('sdk_ciphertext',m);client.on('message_create',onCreated);client.on('message_ciphertext',onCiphertext);
 // BEGIN media-dl-fix temporary REDOWNLOAD harness: re-download existing WA messages via downloadIncomingMedia and LOG ONLY.
 // No ASR / vision / reply / onEvent / DB. Client is wrapped: any send-type method throws WA_REDOWNLOAD_SEND_FORBIDDEN.
 async function redownloadOnce({targets}={}){if(closed)throw Error('WA_INGRESS_CLOSED');if(!Array.isArray(targets)||targets.length<1||targets.length>2)throw Error('WA_REDOWNLOAD_TARGETS_INVALID');
  const BLOCK=new Set(['sendMessage','sendSeen','reply','forward','react','sendStateTyping','sendStateRecording','sendPresenceAvailable','sendMediaMessage']);const blocked=k=>()=>{dlLog({kind:'redownload',phase:'send_blocked',method:k});throw Object.assign(Error('WA_REDOWNLOAD_SEND_FORBIDDEN'),{code:'WA_REDOWNLOAD_SEND_FORBIDDEN'});};
  const guard=new Proxy(client,{get(t,k,rcv){if(BLOCK.has(k))return blocked(String(k));return Reflect.get(t,k,rcv);}});const out=[];
  for(const tg of targets){const r={label:typeof tg?.label==='string'?safeMsg(tg.label).slice(0,40):null,type:typeof tg?.type==='string'?safeMsg(tg.type).slice(0,10):null};const t0=Date.now();
   try{if(!['ptt','audio','image'].includes(tg.type))throw Error('WA_REDOWNLOAD_TYPE_INVALID');if(!Number.isInteger(tg.fromTs)||!Number.isInteger(tg.toTs)||tg.toTs<tg.fromTs||tg.toTs-tg.fromTs>3600)throw Error('WA_REDOWNLOAD_WINDOW_INVALID');
    const chat=await guard.getChatById(tg.peer);const msgs=await chat.fetchMessages({limit:Number.isInteger(tg.limit)&&tg.limit>0&&tg.limit<=500?tg.limit:200});
    const hits=(Array.isArray(msgs)?msgs:[]).filter(x=>x&&x.fromMe===false&&x.type===tg.type&&Number.isInteger(x.timestamp)&&x.timestamp>=tg.fromTs&&x.timestamp<=tg.toTs);r.matches=hits.length;if(!hits.length)throw Error('WA_REDOWNLOAD_NOT_FOUND');
    const x=hits[hits.length-1];r.forwarded=x.isForwarded===true;r.ageSec=Math.max(0,Math.floor(Date.now()/1000)-x.timestamp);r.hasMedia=x.hasMedia===true;
    let media=await downloadIncomingMedia(guard,x,{log:privateLog('redownload',r.label)});const ok=!!(media&&typeof media.data==='string'&&media.data&&typeof media.mimetype==='string'&&media.mimetype);
    r.result=ok?'OK':'NULL';r.mime=ok?baseMime(media.mimetype):null;r.byteLen=ok?Buffer.byteLength(media.data,'base64'):0;media=null;}
   catch(e){r.result='ERROR';Object.assign(r,safeErr(e));}r.ms=Date.now()-t0;dlLog({kind:'redownload',phase:'result',...r});out.push(r);}
  return out;}
 // END media-dl-fix temporary REDOWNLOAD harness
 async function restoreDeferredText(record){
  const {peerRef,eventRef,text}=record||{};
  if(closed||record?.serviceAccountRef!==serviceAccountRef||
     typeof eventRef!=='string'||!/^[A-Za-z0-9_@.:-]{1,200}$/.test(eventRef)||
     typeof text!=='string'||!text.trim()||text.length>100000||!text.isWellFormed())throw fail('WA_DEFERRED_EVENT_INVALID');
  if(await canonicalPeer(peerRef)!==peerRef)return null;
  if(closed)throw fail('WA_INGRESS_CLOSED');
  remember(eventRef);
  return mint({peerRef,eventRef,replyQuote:record.replyQuote},'private_text',text);
 }
 function retainDeferredTextAdmission(event){
  const admission=textAdmissionProofs.get(event);
  if(!admission||textAdmissions.get(event.eventRef)!==admission.token)return null;
  admission.retained=true;
  return admission.token;
 }
 function finishDeferredTextAdmission(eventRef,token,release=false){
  if(typeof token!=='symbol'||textAdmissions.get(eventRef)!==token)return false;
  textAdmissions.delete(eventRef);
  if(!release)return false;
  const index=seenOrder.indexOf(eventRef);
  if(index<0)return false;
  seenOrder.splice(index,1);return seen.delete(eventRef);
 }
 function detachListeners(){
  if(!listening)return;
  listening=false;
  client.off('message',handler);
  client.off('message_create',onCreated);
  client.off('message_ciphertext',onCiphertext);
 }
 function stopListening(){
  detachListeners();
  if(drained)return drained;
  drainPending=true;drained=(async()=>{
   await Promise.allSettled([...active]);
   for(const peer of [...held.keys()])flush(peer);
   await Promise.allSettled([...active,...downloads]);
  })();
  void drained.then(()=>{drainPending=false;},()=>{drainPending=false;});return drained;
 }
 return Object.freeze({downloadImage,fallbackFor,redownloadOnce,restoreDeferredText,retainDeferredTextAdmission,finishDeferredTextAdmission,injectAdmittedImage,injectAdmittedVoice,inspect:()=>Object.freeze({counters:{...totals},caps:{group:budgets.group===64,other:budgets.other===64,approved:budgets.approved===64},lastStage,closed,heldImages:held.size,activeTasks:active.size,activeDownloads:downloads.size,drainPending}),verify:event=>{if(closed||!proofs.has(event))throw Error('WA_EVENT_UNVERIFIED');return event;},async injectAdmittedText({peerRef,text,nativeId}={}){if(closed)throw Error('WA_INGRESS_CLOSED');if(typeof peerRef!=='string'||!/^[0-9]{8,15}@c\.us$/.test(peerRef)||!peerRef.endsWith('@c.us'))throw Error('WA_INJECT_PEER_FORBIDDEN');if(typeof text!=='string'||!text.trim()||text.length>100000||!text.isWellFormed())throw Error('WA_INJECT_TEXT_INVALID');const nid=nativeId;if(typeof approvePeer==='function'){const ok=await approvePeer(peerRef);if(ok!==true)throw Error('WA_INJECT_PEER_UNAPPROVED');}const eventRef='operator-test-v1:'+createHash('sha256').update(JSON.stringify(['website_operator_test_v1',serviceAccountRef,peerRef,false,nid])).digest('hex');if(!remember(eventRef))throw Error('WA_INJECT_DUPLICATE');const event=mint({peerRef,eventRef,inputSource:'operator_test_v1'},'private_text',text);try{onSafeDecision({stage:'operator_test_admitted',inputSource:'operator_test_v1'});}catch(__wErr){__wLog('vendor/phone-binding-review/websitePhoneIngress.cjs:273',__wErr);}try{await onEvent(event);return{ok:true,eventRef,peerRef,inputSource:'operator_test_v1'};}catch(err){seen.delete(eventRef);const ix=seenOrder.lastIndexOf(eventRef);if(ix>=0)seenOrder.splice(ix,1);throw err;}},stopListening,async close(){closed=true;detachListeners();for(const p of [...held.keys()])release(p);await Promise.allSettled([...active,...downloads,...(drained?[drained]:[])]);}});
}
module.exports={createRealWaIngress,TYPE_ROUTES,FALLBACK_TEXT,defaultInboundVoiceHook};
