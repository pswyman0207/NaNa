'use strict';const {logCaught:__wLog}=require('../errorTaxonomy.cjs');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFile}=require('node:child_process');
const {normalizeAudio,TTS_MAX_PCM_BYTES,TTS_MAX_WAV_BYTES,canonicalWave}=require('../vendor/gemini-tts-adapter-review/source/audioArtifact');
// VOICE-WA-03 v7 nocap: PCM bound = provider 512 s (audioArtifact.js); Ogg output bound = WhatsApp audio 16 MB
//   https://developers.facebook.com/docs/whatsapp/cloud-api/messages/audio-messages (was own 2 MiB / 4096 pages).
const WHATSAPP_AUDIO_MAX_BYTES=require('./voice/providerLimits.cjs').WHATSAPP_AUDIO_MAX_BYTES;
const fail=code=>Object.assign(Error(code),{code});
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x)&&x!=='00000000-0000-0000-0000-000000000000';

// Baseline generic pcmToWav mechanism from BASELINE-V43.1.0-PRE-LIFE-20261017T060924Z/source (ttsHelper.js)
// Hardened with strict 24kHz mono 16-bit canonical validation for website runtime.
// Zero global state, zero prototype modification.
function pcmToWav(pcmBuffer,sampleRate=24000,numChannels=1,bitsPerSample=16){
 if(!Buffer.isBuffer(pcmBuffer)||pcmBuffer.length===0)return Buffer.alloc(0);
 if(pcmBuffer.length>=4&&pcmBuffer.subarray(0,4).toString('ascii')==='RIFF'){
  return normalizeAudio({bytes:pcmBuffer,mimeType:'audio/wav'}).wav;
 }
 if(sampleRate===24000&&numChannels===1&&bitsPerSample===16){
  return canonicalWave(pcmBuffer);
 }
 if(!Number.isSafeInteger(sampleRate)||sampleRate<8000||sampleRate>96000||![1,2].includes(numChannels)||![8,16,24,32].includes(bitsPerSample)||pcmBuffer.length%(numChannels*(bitsPerSample/8))!==0||pcmBuffer.length>TTS_MAX_PCM_BYTES)throw fail('TTS_PCM_BOUND');
 const byteRate=sampleRate*numChannels*(bitsPerSample/8);
 const blockAlign=numChannels*(bitsPerSample/8);
 const dataSize=pcmBuffer.length;
 const header=Buffer.alloc(44);
 header.write('RIFF',0);
 header.writeUInt32LE(36+dataSize,4);
 header.write('WAVE',8);
 header.write('fmt ',12);
 header.writeUInt32LE(16,16);
 header.writeUInt16LE(1,20);
 header.writeUInt16LE(numChannels,22);
 header.writeUInt32LE(sampleRate,24);
 header.writeUInt32LE(byteRate,28);
 header.writeUInt16LE(blockAlign,32);
 header.writeUInt16LE(bitsPerSample,34);
 header.write('data',36);
 header.writeUInt32LE(dataSize,40);
 return Buffer.concat([header,pcmBuffer]);
}

// Strict Interactions API audio extraction (reuses baseline steps[].content[] structure without
// permissive recursive arbitrary base64 acceptance or cross-model fallback).
function extractInteractionsAudioBase64(data){
 if(!data||typeof data!=='object'||data.status!=='completed'||!Array.isArray(data.steps))return null;
 const matches=[];
 for(const step of data.steps){
  if(!step||step.type!=='model_output'||!Array.isArray(step.content))continue;
  for(const item of step.content){
   if(item&&item.type==='audio'&&item.uri===undefined&&typeof item.data==='string'&&item.data.length>0){
    const mime=item.mime_type||item.mimeType;
    if(typeof mime==='string'&&mime.toLowerCase()==='audio/wav'){
     matches.push(item.data);
    }
   }
  }
 }
 return matches.length===1?matches[0]:null;
}

// Strict RFC 3533 / RFC 7845 Ogg Opus container & OpusHead / OpusTags / bounded audio stream verifier.
// Rejects 4-byte 'OggS' stubs, non-Opus Ogg streams, wrong channel/sampleRate headers, and truncated/unbounded files.
function validateOggOpusAudio(bytes,{expectedChannels=1,expectedInputSampleRate=24000,maxBytes=WHATSAPP_AUDIO_MAX_BYTES,maxPages=Math.floor(maxBytes/28)}={}){ // a page is >=28 bytes, so pages are bounded by bytes only
 if(!Buffer.isBuffer(bytes)||bytes.length<64||bytes.length>maxBytes)throw fail('TTS_OGG_CONTAINER_INVALID');
 let offset=0,pageIndex=0,serialNumber=null,eosSeen=false,audioBytes=0,opusHeader=null;
 while(offset<bytes.length){
  if(eosSeen||pageIndex>=maxPages||offset+27>bytes.length)throw fail('TTS_OGG_CONTAINER_INVALID');
  if(bytes.subarray(offset,offset+4).toString('ascii')!=='OggS')throw fail('TTS_OGG_CONTAINER_INVALID');
  const version=bytes[offset+4];
  const headerType=bytes[offset+5];
  if(version!==0||(headerType&~0x07)!==0)throw fail('TTS_OGG_CONTAINER_INVALID');
  const granulePos=bytes.readBigUInt64LE(offset+6);
  const serial=bytes.readUInt32LE(offset+14);
  const seq=bytes.readUInt32LE(offset+18);
  const segCount=bytes[offset+26];
  if(seq!==pageIndex||offset+27+segCount>bytes.length)throw fail('TTS_OGG_CONTAINER_INVALID');
  let bodyLen=0;
  for(let i=0;i<segCount;i++)bodyLen+=bytes[offset+27+i];
  const bodyStart=offset+27+segCount;
  const bodyEnd=bodyStart+bodyLen;
  if(bodyEnd>bytes.length)throw fail('TTS_OGG_CONTAINER_INVALID');
  const payload=bytes.subarray(bodyStart,bodyEnd);
  if(pageIndex===0){
   if(headerType!==0x02||granulePos!==0n||segCount!==1||bodyLen!==19)throw fail('TTS_OPUS_HEADER_INVALID');
   if(payload.subarray(0,8).toString('ascii')!=='OpusHead')throw fail('TTS_OPUS_HEADER_INVALID');
   const opusVer=payload[8];
   const channels=payload[9];
   const preSkip=payload.readUInt16LE(10);
   const inputSampleRate=payload.readUInt32LE(12);
   const outputGain=payload.readInt16LE(16);
   const mappingFamily=payload[18];
   if(opusVer!==1||channels!==expectedChannels||preSkip<1||inputSampleRate!==expectedInputSampleRate||mappingFamily!==0){
    throw fail('TTS_OPUS_HEADER_INVALID');
   }
   serialNumber=serial;
   opusHeader=Object.freeze({
    opusVersion:opusVer,
    channels,
    preSkip,
    inputSampleRate,
    outputGain,
    mappingFamily
   });
  }else if(pageIndex===1){
   if(serial!==serialNumber||(headerType&0x02)!==0||(headerType&0x04)!==0||bodyLen<16)throw fail('TTS_OPUS_HEADER_INVALID');
   if(payload.subarray(0,8).toString('ascii')!=='OpusTags')throw fail('TTS_OPUS_HEADER_INVALID');
   const vendorLen=payload.readUInt32LE(8);
   if(12+vendorLen+4>bodyLen)throw fail('TTS_OPUS_HEADER_INVALID');
  }else{
   if(serial!==serialNumber||(headerType&0x02)!==0||bodyLen<1)throw fail('TTS_OGG_CONTAINER_INVALID');
   audioBytes+=bodyLen;
   if((headerType&0x04)!==0)eosSeen=true;
  }
  offset=bodyEnd;
  pageIndex++;
 }
 if(!opusHeader||pageIndex<3||!eosSeen||audioBytes<1)throw fail('TTS_OGG_CONTAINER_INVALID');
 return Object.freeze({
  valid:true,
  byteLength:bytes.length,
  pageCount:pageIndex,
  audioPayloadBytes:audioBytes,
  ...opusHeader
 });
}

function resolveFfmpegBin(explicitBin){
 if(typeof explicitBin==='string'&&explicitBin.trim().length>0)return explicitBin.trim();
 if(typeof process.env.NANA_FFMPEG_BIN==='string'&&process.env.NANA_FFMPEG_BIN.trim().length>0){
  const envBin=process.env.NANA_FFMPEG_BIN.trim();
  if(!path.isAbsolute(envBin))throw fail('TTS_CODEC_PATH_INVALID');
  return envBin;
 }
 try{
  const staticBin=require('ffmpeg-static');
  if(typeof staticBin==='string'&&staticBin.trim().length>0)return staticBin;
 }catch(__wErr){__wLog('media/voiceCodecAdapter.cjs:142',__wErr);}
 return 'ffmpeg';
}

// Baseline OGG Opus encoding mechanism from BASELINE-V43.1.0-PRE-LIFE-20261017T060924Z/source (ttsHelper.js)
// v7.1: ffmpeg timeout 600000 ms (10 min) > 512 s worst-case audio (provider limit: 16,384 output tokens / 32 tok/s,
// ai.google.dev/gemini-api/docs/models/gemini-3.8-flash-tts + ai.google.dev/gemini-api/docs/tokens). Safety mechanism only:
// 私人NANA has NO ffmpeg timeout (whatsapp-ai/ttsHelper.js:483-500, execFile without timeout). Kept here (not removed) because
// this runs inside the shared public media worker: a hung ffmpeg would otherwise hold the single peer voice slot forever.
// It never cuts valid audio short (encode of 512 s takes seconds), it only stops a stuck process.
const FFMPEG_SAFETY_TIMEOUT_MS=600000;
async function convertToOggOpus(inputPath,outputPath,{ffmpegBin,execFileImpl=execFile,timeoutMs=FFMPEG_SAFETY_TIMEOUT_MS}={}){
 if(typeof inputPath!=='string'||!path.isAbsolute(inputPath)||typeof outputPath!=='string'||!path.isAbsolute(outputPath)||inputPath===outputPath)throw fail('TTS_CODEC_PATH_INVALID');
 const bin=resolveFfmpegBin(ffmpegBin);
 return new Promise((resolve,reject)=>{
  execFileImpl(bin,[
   '-y',
   '-i',inputPath,
   '-c:a','libopus',
   '-b:a','32k',
   '-vbr','on',
   '-application','voip',
   outputPath
  ],{timeout:timeoutMs,windowsHide:true},(error)=>{
   if(error)return reject(Object.assign(Error('TTS_FFMPEG_ENCODE_FAILED'),{code:'TTS_FFMPEG_ENCODE_FAILED'}));
   try{
    if(!fs.existsSync(outputPath))return reject(Object.assign(Error('TTS_FFMPEG_OUTPUT_EMPTY'),{code:'TTS_FFMPEG_OUTPUT_EMPTY'}));
    const stat=fs.statSync(outputPath);
    if(!stat.isFile()||stat.size<64||stat.size>WHATSAPP_AUDIO_MAX_BYTES)return reject(Object.assign(Error('TTS_FFMPEG_OUTPUT_EMPTY'),{code:'TTS_FFMPEG_OUTPUT_EMPTY'}));
    return resolve(outputPath);
   }catch{
    return reject(Object.assign(Error('TTS_FFMPEG_OUTPUT_EMPTY'),{code:'TTS_FFMPEG_OUTPUT_EMPTY'}));
   }
  });
 });
}

async function transcodeWavBufferToOggOpus(wavBuffer,{tempRoot=os.tmpdir(),ffmpegBin,execFileImpl,timeoutMs=FFMPEG_SAFETY_TIMEOUT_MS,allowWavFallback=true,log=console}={}){
 const normalized=normalizeAudio({bytes:wavBuffer,mimeType:'audio/wav'});
 const canonicalWav=normalized.wav;
 const id=crypto.randomUUID();
 const workDir=fs.mkdtempSync(path.join(tempRoot,'nana-voice-opus-'));
 const inFile=path.join(workDir,id+'.wav');
 const outFile=path.join(workDir,id+'.ogg');
 try{
  fs.writeFileSync(inFile,canonicalWav,{mode:0o600,flag:'wx'});
  await convertToOggOpus(inFile,outFile,{ffmpegBin,execFileImpl,timeoutMs});
  const oggBytes=fs.readFileSync(outFile);
  const opusReceipt=validateOggOpusAudio(oggBytes,{expectedChannels:1,expectedInputSampleRate:24000});
  return Object.freeze({
   codec:'ogg_opus',
   fallbackUsed:false,
   mimeType:'audio/ogg; codecs=opus',
   filename:'nana-voice.ogg',
   sendAudioAsVoice:true,
   bytes:Buffer.from(oggBytes),
   opusReceipt,
   sourceWavSha256:normalized.receipt.canonicalWavSha256
  });
 }catch(error){
  if(!allowWavFallback)throw fail(error?.code||'TTS_FFMPEG_ENCODE_FAILED');
  // v7.1: WAV fallback kept because 私人NANA has one (whatsapp-ai/ttsHelper.js:518-521 returns the WAV with isOpus:false;
  // index.js:1199-1210 sends it). Extra rule: WhatsApp audio limit is 16,000,000 bytes
  // (developers.facebook.com/docs/whatsapp/cloud-api/messages/audio-messages). A WAV above it is NOT sent: log only, no send,
  // no resend, no text copy (the throw reaches PUBLIC_HUMAN_AUDIO_FAILED in concreteHumanReplyProducer = log only, no retry).
  const code=error?.code||'TTS_FFMPEG_ENCODE_FAILED';
  if(canonicalWav.length>WHATSAPP_AUDIO_MAX_BYTES){
   try{log?.warn?.('TTS_WAV_FALLBACK_OVER_WHATSAPP_LIMIT '+JSON.stringify({opusError:code,wavBytes:canonicalWav.length,limit:WHATSAPP_AUDIO_MAX_BYTES}));}catch(__wErr){__wLog('media/voiceCodecAdapter.cjs:209',__wErr);}
   throw fail('TTS_WAV_FALLBACK_OVER_WHATSAPP_LIMIT');
  }
  try{log?.warn?.('TTS_OPUS_FAILED_WAV_FALLBACK '+JSON.stringify({opusError:code,wavBytes:canonicalWav.length}));}catch(__wErr){__wLog('media/voiceCodecAdapter.cjs:212',__wErr);} // = 私人 ttsHelper.js:519 console.warn
  return Object.freeze({
   codec:'wav_fallback',
   fallbackUsed:true,
   mimeType:'audio/wav',
   filename:'nana-audio.wav',
   sendAudioAsVoice:false,
   bytes:Buffer.from(canonicalWav),
   opusReceipt:null,
   sourceWavSha256:normalized.receipt.canonicalWavSha256
  });
 }finally{
  for(const f of [inFile,outFile]){
   try{
    if(fs.existsSync(f)){
     const sz=fs.statSync(f).size;
     if(sz>0&&sz<=Math.max(TTS_MAX_WAV_BYTES,WHATSAPP_AUDIO_MAX_BYTES))fs.writeFileSync(f,Buffer.alloc(sz,0));
     fs.unlinkSync(f);
    }
   }catch(__wErr){__wLog('media/voiceCodecAdapter.cjs:231',__wErr);}
  }
  try{fs.rmdirSync(workDir);}catch(__wErr){__wLog('media/voiceCodecAdapter.cjs:233',__wErr);}
 }
}

// Peer-private codec adapter wired to the explicit prepareAudio(request, audio, ordinal) + beforePart(request, ordinal) seam.
// - Zero global maps, zero prototype hooks, zero cross-peer or cross-account caching.
// - Stage 1: prepareAudio(request, audio, ordinal) runs async ffmpeg pre-encoding into a single peer-private slot
//   bound to (operationId, attemptId, serviceAccountRef, peerRef, contentHash, voiceInputDigest).
// - Stage 2: authorizePreparedPart(request, ordinal, sideEffectGuard) runs the single native side-effectful guard ONCE
//   after ffmpeg has completed (if owner/epoch invalidated during ffmpeg, guard throws and the slot is zeroed/cleared).
// - Stage 3: sendMessage(peer, content, options) synchronously consumes and zeroes the authorized slot with ZERO await before client.sendMessage.
function createCodecAdaptedWaClient({
 client,
 MessageMedia,
 approvedPeer,
 serviceAccountRef,
 isClosed=()=>false,
 assertServiceCurrent,
 codecOptions={}
}={}){
 if(!client||typeof client.sendMessage!=='function'||typeof client.on!=='function'||typeof client.off!=='function'||typeof client.getContactLidAndPhone!=='function'||typeof MessageMedia!=='function')return client;
 if(typeof assertServiceCurrent!=='function')throw fail('VOICE_NATIVE_GUARD_REQUIRED');

 let currentSlot=null;
 let lastCodecOutcome=null;
 let closed=false;

 function clearSlot(){
  if(!currentSlot)return;
  try{currentSlot.transcoded?.bytes?.fill(0);}catch(__wErr){__wLog('media/voiceCodecAdapter.cjs:262',__wErr);}
  currentSlot=null;
 }

 function checkServiceCurrentSync(){
  if(closed||isClosed())return false;
  try{
   return assertServiceCurrent()===true;
  }catch{
   return false;
  }
 }

 function validateRequestBinding(request,ordinal){
  if(!checkServiceCurrentSync()||ordinal!==1||!request||!uuid(request.operationId)||!uuid(request.attemptId))throw fail('VOICE_NATIVE_GUARD_REQUIRED');
  if(request.route?.peerRef!==approvedPeer||(serviceAccountRef!==undefined&&request.route?.serviceAccountRef!==serviceAccountRef))throw fail('VOICE_NATIVE_GUARD_REQUIRED');
  const m=request.mediaPayload;
  if(!m||m.mime!=='audio/wav'||typeof m.contentHash!=='string'||!/^[a-f0-9]{64}$/.test(m.contentHash)||!Number.isSafeInteger(m.byteLength)||typeof m.voiceInputDigest!=='string'||!/^[a-f0-9]{64}$/.test(m.voiceInputDigest)){
   throw fail('VOICE_NATIVE_GUARD_REQUIRED');
  }
  return m;
 }

 async function prepareAudio(request,audioBytes,ordinal){
  clearSlot();
  const m=validateRequestBinding(request,ordinal);
  if(!Buffer.isBuffer(audioBytes)||audioBytes.length!==m.byteLength||sha(audioBytes)!==m.contentHash){
   throw fail('WA_AUDIO_ARTIFACT_INVALID');
  }
  const normalized=normalizeAudio({bytes:audioBytes,mimeType:'audio/wav'}).wav;
  if(!normalized.equals(audioBytes))throw fail('WA_AUDIO_ARTIFACT_INVALID');

  const transcoded=await transcodeWavBufferToOggOpus(normalized,codecOptions);
  if(!checkServiceCurrentSync()){
   try{transcoded.bytes?.fill(0);}catch(__wErr){__wLog('media/voiceCodecAdapter.cjs:296',__wErr);}
   throw fail('VOICE_NATIVE_GUARD_REQUIRED');
  }
  currentSlot={
   operationId:request.operationId,
   attemptId:request.attemptId,
   serviceAccountRef:request.route.serviceAccountRef,
   peerRef:request.route.peerRef,
   contentHash:m.contentHash,
   byteLength:m.byteLength,
   voiceInputDigest:m.voiceInputDigest,
   transcoded,
   authorized:false
  };
 }

 async function authorizePreparedPart(request,ordinal,sideEffectGuard){
  const slot=currentSlot;
  try{
   const m=validateRequestBinding(request,ordinal);
   if(typeof sideEffectGuard!=='function'||!currentSlot||currentSlot.authorized)throw fail('VOICE_NATIVE_GUARD_REQUIRED');
   if(currentSlot.operationId!==request.operationId||currentSlot.attemptId!==request.attemptId||currentSlot.serviceAccountRef!==request.route.serviceAccountRef||currentSlot.peerRef!==request.route.peerRef||currentSlot.contentHash!==m.contentHash||currentSlot.byteLength!==m.byteLength||currentSlot.voiceInputDigest!==m.voiceInputDigest){
    throw fail('VOICE_NATIVE_GUARD_REQUIRED');
   }
   await sideEffectGuard(request,ordinal);
   const after=validateRequestBinding(request,ordinal);
   if(!checkServiceCurrentSync()||!slot||currentSlot!==slot||slot.operationId!==request.operationId||slot.attemptId!==request.attemptId||slot.serviceAccountRef!==request.route.serviceAccountRef||slot.peerRef!==request.route.peerRef||slot.contentHash!==after.contentHash||slot.byteLength!==after.byteLength||slot.voiceInputDigest!==after.voiceInputDigest)throw fail('VOICE_NATIVE_GUARD_REQUIRED');
   slot.authorized=true;
  }catch(err){
   if(currentSlot===slot)clearSlot();
   throw err;
  }
 }

 // Synchronous sendMessage: zero await between native guard completion and raw client.sendMessage!
 function sendMessage(peer,content,options={}){
  const slot=currentSlot;
  currentSlot=null;
  const cleanup=()=>{try{slot?.transcoded?.bytes?.fill(0);}catch(__wErr){__wLog('media/voiceCodecAdapter.cjs:334',__wErr);}};
  if(closed||isClosed()||peer!==approvedPeer){
   cleanup();
   return Promise.reject(fail('WA_AUDIO_SUBMISSION_UNAVAILABLE'));
  }
  if(!checkServiceCurrentSync()||!slot||slot.authorized!==true||slot.peerRef!==peer){
   cleanup();
   return Promise.reject(fail('VOICE_NATIVE_GUARD_REQUIRED'));
  }
  if(!content||typeof content!=='object'||content.mimetype!=='audio/wav'||typeof content.data!=='string'){
   cleanup();
   return Promise.reject(fail('WA_AUDIO_SUBMISSION_UNAVAILABLE'));
  }
  let wavBytes;
  try{
   wavBytes=Buffer.from(content.data,'base64');
  }catch{
   cleanup();
   return Promise.reject(fail('WA_AUDIO_SUBMISSION_UNAVAILABLE'));
  }
  if(wavBytes.length!==slot.byteLength||sha(wavBytes)!==slot.contentHash){
   cleanup();
   return Promise.reject(fail('VOICE_NATIVE_GUARD_REQUIRED'));
  }
  const transcoded=slot.transcoded;
  const outBytes=Buffer.from(transcoded.bytes);
  cleanup();
  lastCodecOutcome=Object.freeze({
   codec:transcoded.codec,
   fallbackUsed:transcoded.fallbackUsed,
   mimeType:transcoded.mimeType,
   filename:transcoded.filename,
   sendAudioAsVoice:transcoded.sendAudioAsVoice,
   byteLength:outBytes.length,
   sourceWavSha256:transcoded.sourceWavSha256,
   opusReceipt:transcoded.opusReceipt
  });
  if(transcoded.codec==='ogg_opus'){
   const media=new MessageMedia(transcoded.mimeType,outBytes.toString('base64'),transcoded.filename);
   outBytes.fill(0);
   return client.sendMessage(peer,media,{...options,sendAudioAsVoice:true});
  }
  outBytes.fill(0);
  return client.sendMessage(peer,content,{...options,sendAudioAsVoice:false});
 }

 return Object.freeze({
  on:(...args)=>client.on(...args),
  off:(...args)=>client.off(...args),
  getContactLidAndPhone:(...args)=>client.getContactLidAndPhone(...args),
  prepareAudio,
  authorizePreparedPart,
  authorizeBeforePart:authorizePreparedPart,
  inspectCodec:()=>lastCodecOutcome,
  hasStagedSlot:()=>currentSlot!==null,
  close(){
   closed=true;
   clearSlot();
  },
  sendMessage
 });
}

module.exports={
 pcmToWav,
 extractInteractionsAudioBase64,
 validateOggOpusAudio,
 resolveFfmpegBin,
 convertToOggOpus,
 transcodeWavBufferToOggOpus,
 createCodecAdaptedWaClient
};
