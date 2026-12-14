'use strict';const {logCaught:__wLog}=require('../../errorTaxonomy.cjs');
// VOICE-WA-03 production entry for 助手.
// run-worker: let inboundVoice=null; try{ inboundVoice=require('./media/incoming/inboundVoice.cjs').handleInboundVoice||null }catch(_){ inboundVoice=null }
// Missing/throwing module → inboundVoice=null → 助手 ingress uses its default fixed-text fallback; text replies stay up.
// This file must never throw at require-time. ASR is lazy-initialized on first call; init failure → {action:'fallback'}.
const {createInboundVoiceHandler,VOICE_MARK}=require('../voice/inboundVoice.cjs');
const {markInboundVoice}=require('../voice/voiceSendGate.cjs');

// v6 nocap: an init failure no longer disables voice receive until restart; the next voice note retries init (one at a time).
let handler=null,init=null,initFailures=0;
function log(line){try{process.stderr.write(line+'\n');}catch(__wErr){__wLog('media/incoming/inboundVoice.cjs:11',__wErr);}}
async function ensure(){
 if(handler)return handler;
 if(!init)init=(async()=>{
  try{
   const {openStandaloneVoiceAsr}=require('../standaloneVoiceAsr.cjs');
   const asr=openStandaloneVoiceAsr({log});
   handler=createInboundVoiceHandler({asr,log});
   return handler;
  }catch(e){initFailures++;log(JSON.stringify({event:'PUBLIC_VOICE_RECEIVE_UNAVAILABLE',reason:typeof e?.code==='string'?e.code:'asr_init'}));return null;}
  finally{init=null;}
 })();
 return init;
}
async function handleInboundVoice(voice){
 // Voice-in -> voice-out: mark the real inbound ptt/audio eventRef before ASR so decideVoiceTrigger can see it.
 // Do not use a keyword/phrase list. Marker strip below is unchanged (member speech only on the text route).
 if(voice&&(voice.nativeType==='ptt'||voice.nativeType==='audio')&&typeof voice.eventRef==='string'&&voice.eventRef){
  try{markInboundVoice(voice.eventRef);}catch(__wErr){__wLog('media/incoming/inboundVoice.cjs:markInboundVoice',__wErr);}
 }
 const h=await ensure();
 if(!h)return Object.freeze({action:'fallback',reason:'asr_unavailable'});
 const result=await h.handleInboundVoice(voice);
 // Only member speech should influence the ordinary reply route.
 return result.action==='text'?{action:'text',text:result.text.slice(VOICE_MARK.length)}:result;
}
module.exports={handleInboundVoice};