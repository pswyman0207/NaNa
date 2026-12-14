'use strict';const {logCaught:__wLog}=require('../../errorTaxonomy.cjs');
const nativePhases=Object.freeze({website_wa_settle_human_audio_dispatch:'settle_audio',website_verify_human_reply_result:'verify_result',website_read_human_audio_receipt:'read_receipt',website_wa_read_human_voice_context:'voice_context',website_wa_begin_human_audio_operation:'begin_audio',website_wa_read_human_audio_operation:'read_audio',website_wa_store_human_audio_generation:'store_generation',website_wa_begin_human_audio_dispatch:'begin_dispatch',website_wa_cancel_human_audio_operation:'cancel_audio',website_wa_assert_human_audio_send:'send_guard'});
const constants=new Set(['APPEARANCE_INPUT_INVALID','WA_REAL_RECEIPT_INVALID','QUOTA_OUTCOME_INVALID','NANA_WA_SEND_RESULT_NOT_OK','VOICE_INPUT_INVALID','VOICE_TRANSCRIPT_INVALID','VOICE_MEDIA_INVALID','QUOTA_STORED_EVIDENCE_INVALID','APPEARANCE_STORED_EVIDENCE_INVALID','TTS_POOL_INPUT_INVALID','TTS_POOL_RESULT_INVALID','VOICE_CONTEXT_STALE','APPEARANCE_CONTEXT_STALE','VOICE_AUTHORITY_REQUIRED','VOICE_WA_ROUTE_REQUIRED','VOICE_INTENT_CONFLICT','VOICE_WA_LINEAGE_CONFLICT','QUOTA_AUTHORITY_REQUIRED','HUMAN_REPLY_ORIGINAL_RESULT_REQUIRED','HUMAN_REPLY_CONTEXT_STALE','ledger_media_invalid','ledger_reply_invalid','profile_operation_invalid','profile_operation_stale','ledger_claim_stale']);
function put(e,key,value){try{if(e&&typeof e==='object')Object.defineProperty(e,key,{value:Object.freeze(value),configurable:true,enumerable:false});}catch(__wErr){__wLog('media/voice/safeAudioDiagnostic.cjs:4',__wErr);}return e;}
function tagNative(e,name){if(!Object.hasOwn(nativePhases,name))return e;return put(e,'voiceSafeNative',{nativeFunction:name,phase:nativePhases[name]});}
function tagGenerate(e){return put(e,'voiceSafeStage','generate');}

function safeSdkClassification(e){
 const names=new Set(['Error','TypeError','ReferenceError','RangeError','SyntaxError','TimeoutError','ProtocolError']);
 const message=typeof e?.message==='string'?e.message.slice(0,8192):'';
 let sdkMessageCategory='unclassified';
 if(/(?:cannot set property ['"]?id['"]?.*(?:getter|read.?only)|cannot assign to read only property ['"]id['"])/i.test(message))sdkMessageCategory='message_id_readonly';
 else if(/memoiz/i.test(message)&&/\bid\b/i.test(message))sdkMessageCategory='message_id_memoization';
 else if(/(?:cannot read properties of (?:undefined|null).*reading ['"]id['"])/i.test(message))sdkMessageCategory='message_id_missing';
 else if(/(?:media upload|upload media|upload failed)/i.test(message))sdkMessageCategory='media_upload';
 else if(/(?:evaluation failed|execution context was destroyed|target closed)/i.test(message))sdkMessageCategory='browser_evaluation';
 const sdkFrames=[];const stack=typeof e?.stack==='string'?e.stack.slice(0,16384):'';
 for(const line of stack.split('\n').slice(1,25)){
  const m=line.match(/(?:[\\/])(?:Injected[\\/])?(Utils\.js|Client\.js|Message\.js):(\d{1,7}):(\d{1,7})\)?\s*$/);
  if(m&&sdkFrames.length<4)sdkFrames.push({file:m[1],line:Number(m[2]),column:Number(m[3])});
 }
 return{errorName:names.has(e?.name)?e.name:'unknown',sdkMessageCategory,sdkFrames};
}

function safeAudioError(e){const n=e?.voiceSafeNative,code=typeof e?.code==='string'&&/^[A-Z0-9_]{1,80}$/.test(e.code)?e.code:'VOICE_FAILED';const out={code,phase:n&&Object.hasOwn(nativePhases,n.nativeFunction)?nativePhases[n.nativeFunction]:e?.voiceSafeStage==='generate'?'generate':null,nativeFunction:n&&Object.hasOwn(nativePhases,n.nativeFunction)?n.nativeFunction:null,sqlState:/^[0-9A-Z]{5}$/.test(code)?code:null,constantMessage:constants.has(e?.message)?e.message:null};if(code==='VOICE_FAILED')Object.assign(out,safeSdkClassification(e));if(e?.voiceOriginalFailure){const o=e.voiceOriginalFailure;out.originalFailure={code:typeof o.code==='string'&&/^[A-Z0-9_]{1,80}$/.test(o.code)?o.code:'VOICE_FAILED',phase:o.phase==='generate'?'generate':Object.hasOwn(nativePhases,o.nativeFunction)?nativePhases[o.nativeFunction]:null,nativeFunction:Object.hasOwn(nativePhases,o.nativeFunction)?o.nativeFunction:null,sqlState:typeof o.sqlState==='string'&&/^[0-9A-Z]{5}$/.test(o.sqlState)?o.sqlState:null,constantMessage:constants.has(o.constantMessage)?o.constantMessage:null};}return out;}
function preserveCompensationFailure(original,compensation){const summary=safeAudioError(original);if(!summary.phase)summary.phase='generate';return put(compensation,'voiceOriginalFailure',summary);}
module.exports={tagNative,tagGenerate,safeAudioError,preserveCompensationFailure};
