'use strict';
const {executePhotoReplyTurn}=require('./photoTurnWorkflow.cjs');
const protocol=require('./humanReplyProtocol.cjs');

async function composeConversation(input,grant,call) {
 const allowed=grant.allowedKinds.filter(kind=>kind==='text_v1'||kind==='human_audio_v1');
 if(!allowed.length)
   throw Error('HUMAN_REPLY_CONVERSATION_KIND_REQUIRED');
 const messages=structuredClone(input.messages);
 const system=messages.find(message=>message.role==='system');
 if(!system)throw Error('HUMAN_REPLY_SYSTEM_REQUIRED');
 system.content+='\nRespond naturally to the current conversation. This turn sends text or audio. When earlier photo delivery matters, follow the recorded status of that turn. A platform-accepted photo was sent with its caption. An emoji in a text-only turn is not evidence of a photo send. Do not infer delivery, non-delivery, reading, or visual details from a caption or from missing evidence.';
 const quote=grant.replyQuote;
 if(quote?.text && ['member','service'].includes(quote.speaker)) {
   const current=messages.findLastIndex(message=>message.role==='user');
   if(current>=0)messages.splice(current,0,{role:'user',content:'Earlier quotation (context only): '+JSON.stringify({speaker:quote.speaker,text:quote.text})});
 }
 const value=await call({stage:'reply',messages,schema:protocol.providerSchema({...grant,allowedKinds:allowed})});
 const reply=protocol.validateReply(value,allowed,{worldSnapshot:grant.worldSnapshot});
 const spoken=reply.replyParts.join('\n');
 if(reply.world.changes.some(change=>!spoken.includes(change.evidence)||
     (change.phase!=='clear'&&!change.evidence.includes(change.value))))
   throw Error('WORLD_CHARACTER_REPLY_EVIDENCE_REQUIRED');
 return {reply};
}
// Runs inside the sidecar's single existing owned GPU lease. A completed but
// rejected draft is not publishable; its real terminal can still release that
// lease. An uncertain request must propagate instead, including auxiliary calls.
async function runQwenPhotoTurn({input,grant,context,timeoutMs,request,recorder,onRefusal,onRequest=()=>{},now=()=>Date.now()}={}){
 const deadline=now()+timeoutMs;let terminal=null,prompt=0,completion=0,promptKnown=true,completionKnown=true;
 const call=async spec=>{
  if(spec.stage==='reply' && grant.turnRoute==='new_photo'){
   await recorder?.waitBeforeReply?.(deadline-now());
  }
  const left=deadline-now();if(left<=0)throw Object.assign(Error('PHOTO_TURN_DEADLINE'),{code:'PHOTO_TURN_DEADLINE',execution:terminal?'completed':'not_started'});
  const body={model:input.model,messages:spec.messages,stream:false,think:false,format:spec.schema,options:{num_ctx:context,num_predict:spec.stage==='reply'?4096:2048}};
  if(spec.stage!=='reply')recorder?.prime();
  const finishReply=spec.stage==='reply'?recorder?.startReply():null;
  onRequest(spec.stage);let result;
  try{result=await request({body,timeout:left});if(result?.model!==input.model||result.done!==true||result.done_reason!=='stop'||typeof result.message?.content!=='string')throw Object.assign(Error('QWEN_COMPLETION_UNCERTAIN'),{code:'QWEN_COMPLETION_UNCERTAIN'});}
  catch(e){e.execution=e.preInferenceRejection==='OLLAMA_NONINITIAL_SYSTEM_MESSAGE'?'not_started':'unknown';throw e;}
  finishReply?.();
  terminal=result;
  if(Number.isSafeInteger(result.prompt_eval_count)&&result.prompt_eval_count>=0)prompt+=result.prompt_eval_count;else promptKnown=false;
  if(Number.isSafeInteger(result.eval_count)&&result.eval_count>=0)completion+=result.eval_count;else completionKnown=false;
  return result.message.content;
 };
 let reply=null,error=null,semanticPhoto;
 try{const outcome=grant.conversationOnly===true ? await composeConversation(input,grant,call) : await executePhotoReplyTurn({input,grant,call,onRefusal});reply=outcome.reply;semanticPhoto=outcome.semanticPhoto;
 if(reply?.kind==='generated_human_photo_v1'||reply?.kind==='generated_object_photo_v1')recorder?.accepted();}
 catch(e){if(e.execution==='unknown'||!terminal)throw e;error=e;}
 return{reply,error,terminal,semanticPhoto,usage:{prompt_tokens:promptKnown?prompt:null,completion_tokens:completionKnown?completion:null}};
}
module.exports={runQwenPhotoTurn,composeConversation};
