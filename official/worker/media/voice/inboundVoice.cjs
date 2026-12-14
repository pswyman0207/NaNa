'use strict';const {logCaught:__wLog}=require('../../errorTaxonomy.cjs');
// VOICE-WA-03 inbound ASR core. The production entry is media/incoming/inboundVoice.cjs (助手 contract).
// voice is frozen {serviceAccountRef,peerRef,eventRef,nativeType:'ptt'|'audio',caption,durationSeconds,download()}.
// Returns {action:'text',text} | {action:'fallback'} | {action:'ignore'}.
//  - text: transcript with 【語音訊息】 marker → ingress feeds private_text into the normal reply pipeline (NOT a direct reply).
//  - fallback: first failure this throttle window → ingress injects voice_unavailable system prompt.
//  - ignore: further failures in the throttle window → ingress does nothing.
// v6 nocap: ptt AND forwarded audio files are transcribed when the bytes are a Gemini-supported format; others → fallback.
// Audio stays in memory; zero-filled after ASR.
const {createHash}=require('node:crypto'),{createFailureReplyThrottle}=require('./failureReplyThrottle.cjs'),PL=require('./providerLimits.cjs');
const {MAX_INLINE_AUDIO_BYTES}=require('./voiceNoteAsr.cjs');
const VOICE_MARK='【語音訊息】',HOST_TRUNC_MARK='【語音轉寫太長，接收端每條訊息上限只收到呢度】';
// v6 nocap: maxBytes = largest audio that fits Gemini's 20 MB inline request (≈14.99 MB; WhatsApp itself allows 16 MB),
// maxSeconds = Gemini 9.5 h, minSeconds removed, own 30 s download ceiling removed (download+ASR share hookBudgetMs),
// hostTextMaxChars = 助手 ingress acceptance limit (8000) — only so a long transcript is not silently dropped there; null = none.
// KEPT: maxQueuePerPeer 100 (PM rule), dedupeTtlMs 24 h (dedupe).
const DEFAULT_LIMITS=Object.freeze({maxBytes:MAX_INLINE_AUDIO_BYTES,maxSeconds:PL.GEMINI_AUDIO_MAX_SECONDS,minSeconds:0,hookBudgetMs:PL.ASSISTANT_VOICE_HOOK_TIMEOUT_MS-PL.HOOK_MARGIN_MS,hostTextMaxChars:PL.ASSISTANT_TEXT_MAX_CHARS,dedupeTtlMs:24*3600000,maxQueuePerPeer:100}); // t341u: beta depth 100; keep ordered per-member queue
function withTimeout(p,ms,code){let t;return Promise.race([p,new Promise((_,rej)=>{t=setTimeout(()=>rej(Object.assign(Error(code),{code})),ms);t.unref?.();})]).finally(()=>clearTimeout(t));}
function inspectOggOpus(buf){
 if(!Buffer.isBuffer(buf)||buf.length<47||buf.toString('latin1',0,4)!=='OggS'||buf[4]!==0)return null;
 const segs=buf[26];if(buf.length<27+segs+19)return null;const head=27+segs;if(buf.toString('latin1',head,head+8)!=='OpusHead')return null;
 const preSkip=buf.readUInt16LE(head+10);let last=-1;
 for(let i=buf.length-27;i>=0;i--){if(buf[i]===0x4f&&buf[i+1]===0x67&&buf[i+2]===0x67&&buf[i+3]===0x53&&buf[i+4]===0){last=i;break;}}
 if(last<0)return null;const gp=buf.readBigInt64LE(last+6);if(gp<0n)return null;
 const seconds=Math.max(0,Number(gp)-preSkip)/48000;return Number.isFinite(seconds)?{seconds}:null;
}
// v6 nocap: no own ceiling; download may use whatever is left of the per-note budget.
function downloadTimeoutMs(deadline,nowMs){return Math.max(0,deadline-nowMs);}
// Gemini-supported audio containers sniffed from bytes (https://ai.google.dev/gemini-api/docs/audio). m4a/amr are not on the list.
function sniffAudio(buf){
 if(!Buffer.isBuffer(buf)||buf.length<12)return null;const a=buf.toString('latin1',0,4);
 if(a==='OggS'){const o=inspectOggOpus(buf);return{mimeType:'audio/ogg',seconds:o?o.seconds:null};}
 if(a==='RIFF'&&buf.toString('latin1',8,12)==='WAVE')return{mimeType:'audio/wav',seconds:null};
 if(a==='fLaC')return{mimeType:'audio/flac',seconds:null};
 if(a==='FORM'&&['AIFF','AIFC'].includes(buf.toString('latin1',8,12)))return{mimeType:'audio/aiff',seconds:null};
 if(buf.toString('latin1',0,3)==='ID3')return{mimeType:'audio/mp3',seconds:null};
 if(buf[0]===0xff&&(buf[1]&0xf6)===0xf0)return{mimeType:'audio/aac',seconds:null};
 if(buf[0]===0xff&&(buf[1]&0xe0)===0xe0&&(buf[1]&0x06)!==0)return{mimeType:'audio/mp3',seconds:null};
 return null;
}
function fitHostText(transcript,max){
 const full=VOICE_MARK+transcript;if(!Number.isSafeInteger(max)||max<=0||full.length<=max)return{text:full,truncated:false};
 const room=max-VOICE_MARK.length-HOST_TRUNC_MARK.length;let out='';for(const ch of transcript){if(out.length+ch.length>room)break;out+=ch;}
 return{text:VOICE_MARK+out+HOST_TRUNC_MARK,truncated:true};
}
function createInboundVoiceHandler({asr,throttle=createFailureReplyThrottle(),log=line=>process.stderr.write(line+'\n'),limits={},enabled=true,now=Date.now}={}){
 const L={...DEFAULT_LIMITS,...limits},seen=new Map(),chains=new Map(),counts={text:0,fallback:0,ignore:0};let closed=false,on=enabled&&!!asr;
 const ref=s=>createHash('sha256').update('voice-wa-03|'+String(s)).digest('hex').slice(0,16);
 function out(r,reason){counts[r.action]++;log(JSON.stringify({event:'PUBLIC_VOICE_NOTE',outcome:r.action,reason}));return Object.freeze(r);}
 function ignore(reason){return out({action:'ignore',reason},reason);}
 // Throttle owns fallback vs ignore for failure replies (ingress injects the system prompt on fallback).
 function failOut(member,reason){if(!throttle.allow(member))return ignore(reason+'_throttled');return out({action:'fallback',reason},reason);}
 function dedupe(eventRef){const t=now();for(const[k,v]of seen)if(v<=t)seen.delete(k);const k=ref(eventRef);if(seen.has(k))return true;seen.set(k,t+L.dedupeTtlMs);return false;}
 async function process1(voice,member,deadline){
  if(closed)return ignore('closed');
  if(now()>=deadline)return failOut(member,'hook_budget_exhausted');
  const declared=Number(voice.durationSeconds);if(Number.isFinite(declared)&&declared>L.maxSeconds)return failOut(member,'declared_too_long');
  const dlMs=downloadTimeoutMs(deadline,now());
  let audio;
  try{audio=await withTimeout(Promise.resolve().then(()=>voice.download()),dlMs,'VOICE_DOWNLOAD_TIMEOUT');}
  catch(e){return failOut(member,e?.code==='VOICE_DOWNLOAD_TIMEOUT'?'download_timeout':'download_failed');}
  if(!Buffer.isBuffer(audio)||audio.length===0)return failOut(member,'download_empty');
  try{
   if(audio.length>L.maxBytes)return failOut(member,'downloaded_too_large');
   const fmt=sniffAudio(audio);if(!fmt)return failOut(member,'format_not_supported_by_gemini');
   if(fmt.mimeType==='audio/ogg'&&fmt.seconds===null&&voice.nativeType==='ptt')return failOut(member,'not_ogg_opus');
   if(fmt.seconds!==null&&fmt.seconds>L.maxSeconds)return failOut(member,'content_too_long');
   if(fmt.seconds!==null&&fmt.seconds<L.minSeconds)return failOut(member,'too_short');
   if(!asr)return failOut(member,'disabled');
   let r;
   const left=deadline-now();if(left<=0)return failOut(member,'hook_budget_exhausted');
   try{r=await asr.transcribe({audio,mimeType:fmt.mimeType,durationSeconds:Number.isFinite(declared)&&declared>0?declared:fmt.seconds,timeoutMs:left});}
   catch(e){const c=e?.code;if(c==='ASR_AUTH_FAILED'||c==='ASR_AUTH_HELD'){on=false;return failOut(member,'asr_auth_held');}return failOut(member,c==='ASR_RATE_LIMITED'?'asr_rate_limited':c==='ASR_RESPONSE_INVALID'?'asr_response_invalid':'asr_unknown_no_retry');}
   if(r.status!=='ok')return failOut(member,'asr_'+r.status);
   const fit=fitHostText(r.transcript,L.hostTextMaxChars);
   return out({action:'text',text:fit.text},fit.truncated?'transcribed_host_limit':'transcribed');
  }finally{try{audio.fill(0);}catch(__wErr){__wLog('media/voice/inboundVoice.cjs:77',__wErr);}}
 }
 async function handleInboundVoice(voice){
  if(closed)return ignore('closed');
  if(!voice||typeof voice!=='object')return ignore('invalid_input');
  const {peerRef,eventRef,nativeType}=voice;
  if(typeof peerRef!=='string'||!peerRef||typeof eventRef!=='string'||!eventRef)return ignore('invalid_input');
  if(typeof voice.download!=='function')return failOut(ref(peerRef),'no_download');
  const member=ref(peerRef),deadline=now()+L.hookBudgetMs; // budget starts when 助手 starts its hook timer (includes queue wait)
  if(dedupe(eventRef))return ignore('duplicate');
  // v6 nocap: ptt and audio are both accepted; the downloaded bytes decide (Gemini-supported formats only).
  if(nativeType!=='ptt'&&nativeType!=='audio')return failOut(member,'not_voice');
  if(!on)return failOut(member,'disabled');
  let q=chains.get(member);if(!q){q={tail:Promise.resolve(),depth:0};chains.set(member,q);}
  if(q.depth>=L.maxQueuePerPeer)return failOut(member,'queue_full');
  q.depth++;
  const run=q.tail.then(()=>process1(voice,member,deadline));
  q.tail=run.then(()=>{},()=>{});
  try{return await run.catch(()=>failOut(member,'internal_error'));}
  finally{q.depth--;if(q.depth===0&&chains.get(member)===q)chains.delete(member);}
 }
 return Object.freeze({handleInboundVoice,inspect:()=>({enabled:on,closed,queuedPeers:chains.size,counts:{...counts},asr:asr?.inspect?.()??null}),async close(){closed=true;await Promise.allSettled([...chains.values()].map(c=>c.tail));await asr?.close?.();}});
}
module.exports={createInboundVoiceHandler,inspectOggOpus,sniffAudio,fitHostText,downloadTimeoutMs,VOICE_MARK,HOST_TRUNC_MARK,DEFAULT_LIMITS};
