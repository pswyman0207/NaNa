'use strict';
// VOICE-WA-03 (Wyman t331u): one decision before TTS starts.
// If voice cannot go out (sealed / not ready / peer says voiceUnavailable), prepare must open the TEXT path
// (audioConfigured=false). Never start voice then switch to text for the same sentence. Mid-generation
// failures (incl. 429) are log-only; the existing DB 60s cooldown stays; no retry, no text make-up.
function voiceCanStart({voiceRuntime,voicePeer}={}){
 if(!voiceRuntime||voiceRuntime.automaticProducerReady!==true)return{ok:false,reason:'voice_runtime_not_ready'};
 let inspect;try{inspect=typeof voicePeer?.inspect==='function'?voicePeer.inspect():null;}catch{return{ok:false,reason:'voice_peer_inspect_failed'};}
 if(inspect&&inspect.voiceAvailable===false)return{ok:false,reason:'voice_sealed_or_unavailable'};
 if(inspect&&inspect.ready===false)return{ok:false,reason:'voice_peer_not_ready'};
 return{ok:true,reason:null};
}
// ---------------------------------------------------------------------------------------------------------------
// VOICE-WA-03 V7.2 voice trigger (PM-approved; Wyman red line t445u: follow 私人NANA exactly).
// 私人NANA = whatsapp-ai/index.js (76, sha256 342fabb6…):
//   :751     let containsVoice = false;
//   :761-763 if (item.type === 'ptt' || item.type === 'audio') { containsVoice = true; }
//   :868     const voiceKeywords = /(錄音|聽你把聲|講段嘢|語音|唱首歌|語音講|發語音)/i;
//   :869     let isVoiceRequested = containsVoice || voiceKeywords.test(mergedUserText);
//   :872-878 group rule (only Wyman's explicit words in a group) -> NOT mirrored: the public line admits private chats
//            only (websitePhoneIngress canonicalPeer rejects @g.us), so it never applies here.
//   :1110 / :1191 a photo (imagePrompt) is sent before the voice branch; voice otherwise; else text.
// Old public rule (V7.1 and earlier): the model chose human_audio_v1 from context; a voice note was "only a signal".
// New rule: voice in -> voice out; text matching the same regex -> voice out; otherwise text (voice never chosen otherwise).
// "Voice in" is the real inbound signal: media/incoming/inboundVoice.cjs marks the WhatsApp eventRef of every ptt/audio
// note it is handed (before ASR), and 助手's ingress mints the private_text turn with that same eventRef. No string match
// on 【語音訊息】 is needed for this (the marker still contains 語音, so the keyword regex agrees anyway).
// Pre-generation checks stay: voiceCanStart (sealed / not ready) and the DB claim (quota, runtime, credential) decide
// audioConfigured/allowedKinds BEFORE generation; if voice cannot start, the reply is text from the start.
// Difference kept on purpose (Wyman t327u): 私人NANA index.js:1219-1222 falls back to TEXT when voice generation fails
// before sending; the public line does NOT (log only PUBLIC_HUMAN_AUDIO_FAILED, no retry, no text make-up).
const PRIVATE_NANA_VOICE_KEYWORDS=/(錄音|聽你把聲|講段嘢|語音|唱首歌|語音講|發語音)/i; // = 私人NANA index.js:868 (byte-identical)
const INBOUND_VOICE_TTL_MS=24*3600000,INBOUND_VOICE_MAX_REFS=4096,inboundVoiceRefs=new Map();
function markInboundVoice(eventRef,now=Date.now()){
 if(typeof eventRef!=='string'||!eventRef)return false;
 for(const[k,exp]of inboundVoiceRefs){if(exp<=now||inboundVoiceRefs.size>=INBOUND_VOICE_MAX_REFS)inboundVoiceRefs.delete(k);else break;}
 inboundVoiceRefs.delete(eventRef);inboundVoiceRefs.set(eventRef,now+INBOUND_VOICE_TTL_MS);return true;
}
function isInboundVoice(eventRef,now=Date.now()){const exp=typeof eventRef==='string'?inboundVoiceRefs.get(eventRef):undefined;return exp!==undefined&&exp>now;}
// Keyword test runs on what the member wrote. 助手's ingress fallback turns are '[系統提示：…]' (+ '\n會員附言：caption');
// only the member's caption part is tested there (私人NANA tests the member's text body, not system wording).
function memberTextForKeywords(text){
 if(typeof text!=='string')return '';
 if(text.startsWith('[系統提示：')){const i=text.indexOf('\n會員附言：');return i<0?'':text.slice(i+'\n會員附言：'.length);}
 return text;
}
function decideVoiceTrigger({eventRef,text}={}){
 if(isInboundVoice(eventRef))return Object.freeze({voiceRequested:true,reason:'inbound_voice'}); // = 私人 :761-763 containsVoice
 if(PRIVATE_NANA_VOICE_KEYWORDS.test(memberTextForKeywords(text)))return Object.freeze({voiceRequested:true,reason:'keyword'}); // = 私人 :868-869
 return Object.freeze({voiceRequested:false,reason:null});
}
// After the reply model answers: when voice was requested AND allowed (allowedKinds has human_audio_v1), a text_v1 answer
// is spoken (= 私人 :1191 branch speaks the same reply text). Photo kinds stay (= 私人 :1110 photo branch comes first).
function enforceVoiceTrigger(result,allowedKinds){
 if(result?.kind==='text_v1'&&Array.isArray(allowedKinds)&&allowedKinds.includes('human_audio_v1'))return Object.freeze({...result,kind:'human_audio_v1'});
 return result;
}
module.exports={voiceCanStart,decideVoiceTrigger,enforceVoiceTrigger,markInboundVoice,isInboundVoice,memberTextForKeywords,PRIVATE_NANA_VOICE_KEYWORDS};
