'use strict';
const {createHash}=require('node:crypto');
const URL='https://generativelanguage.googleapis.com/v1beta/interactions',MODEL='gemini-3.8-flash-tts';
const fail=code=>Object.assign(Error(code),{code}),sha=x=>createHash('sha256').update(x).digest('hex');
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const voices=new Set(['Zephyr','Kore','Leda','Aoede','Callirrhoe','Autonoe','Despina','Erinome','Puck','Charon','Fenrir','Orus','Enceladus','Iapetus','Umbriel','Algieba']);
const definitionKeys=['provider','apiVersion','apiMethod','model','voiceId','language','styleVersion','stylePrompt','stylePromptHash','fallback'];
function candidateFromSource(source){
 const d=source?.definition;if(!d||source.definitionHash!==sha(JSON.stringify(d))||d.provider!=='Google Gemini API'||d.model!==MODEL||!voices.has(d.voiceId)||d.fallback!=='forbidden')throw fail('TTS_PROFILE_INVALID');
 const definition={provider:d.provider,apiVersion:'v1beta',apiMethod:'interactions',model:MODEL,voiceId:d.voiceId,language:d.language,styleVersion:d.styleVersion,stylePrompt:d.stylePrompt,stylePromptHash:d.stylePromptHash,fallback:'forbidden'};
 return Object.freeze({voiceProfileId:source.voiceProfileId,profileVersion:source.profileVersion+1,definitionHash:sha(JSON.stringify(definition)),definition:Object.freeze(definition),verification:Object.freeze({transportParityVerified:false,stylePayloadVerified:false,runtimeDefinitionVerified:false}),sourceIdentity:Object.freeze({voiceProfileId:source.voiceProfileId,profileVersion:source.profileVersion,definitionHash:source.definitionHash})});
}
function buildGeminiTtsRequest(profile,text){
 const d=profile?.definition;if(!profile||typeof profile.voiceProfileId!=='string'||!/^[a-z0-9-]{1,100}$/.test(profile.voiceProfileId)||!Number.isSafeInteger(profile.profileVersion)||profile.profileVersion<3||profile.definitionHash!==sha(JSON.stringify(d))||!exact(d,definitionKeys)||d.provider!=='Google Gemini API'||d.apiVersion!=='v1beta'||d.apiMethod!=='interactions'||d.model!==MODEL||!voices.has(d.voiceId)||d.language!=='yue-HK'||d.fallback!=='forbidden'||typeof d.styleVersion!=='string'||!d.styleVersion||d.styleVersion.length>100||typeof d.stylePrompt!=='string'||!d.stylePrompt.trim()||!d.stylePrompt.isWellFormed()||d.stylePrompt.length>4000||d.stylePromptHash!==sha(d.stylePrompt))throw fail('TTS_PROFILE_INVALID');
 if(typeof text!=='string'||!text.trim()||!text.isWellFormed())throw fail('TTS_TRANSCRIPT_INVALID'); // v6 nocap: own 4000-char/16000-byte cap removed; provider input limit 8,192 tokens (ai.google.dev/gemini-api/docs/models/gemini-3.8-flash-tts) is enforced server-side
 const body={model:MODEL,input:[{type:'user_input',content:[{type:'text',text,annotations:[{type:'speech_metadata',style:d.stylePrompt}]}]}],response_format:{type:'audio',mime_type:'audio/wav',sample_rate:24000},generation_config:{speech_config:[{voice:d.voiceId}]},stream:false,store:false};
 const encoded=JSON.stringify(body);if(Buffer.byteLength(encoded)>20000000)throw fail('TTS_REQUEST_LIMIT'); /* v6 nocap: Gemini 20 MB request (ai.google.dev/gemini-api/docs/audio) */return Object.freeze({method:'POST',url:URL,body:encoded,profileIdentity:Object.freeze({voiceProfileId:profile.voiceProfileId,profileVersion:profile.profileVersion,definitionHash:profile.definitionHash})});
}
module.exports={candidateFromSource,buildGeminiTtsRequest,URL,MODEL};
