'use strict';
const {TextDecoder} = require('node:util');
const model = 'qwen3.8:27b-q4';
const origin = 'http://127.0.0.1:11434';

// WA-owned local Qwen requests and Comfy submissions share one process queue.
const turns = require('./worker/media/voice/preparedReply.cjs').createPeerTurnScheduler({maxQueued:100});
function runCompute(work) { return turns.run('standalone-wa-compute',work); }
function verifyTerminal(result,expected) {
  if(expected!==model || result?.model!==expected || result.done!==true || result.done_reason!=='stop' ||
     result.error || result.message?.role!=='assistant' || typeof result.message.content!=='string' ||
     !result.message.content.trim() || result.message.tool_calls?.length) throw Error('LOCAL_MODEL_RESPONSE_INVALID');
}
async function json(response) {
  if (!response.ok) {
    await response.body?.cancel();
    throw Error('LOCAL_MODEL_HTTP_'+response.status);
  }
  const chunks=[];
  let size=0;
  for await (const chunk of response.body) {
    size+=chunk.length;
    if(size>1048576) throw Error('LOCAL_MODEL_RESPONSE_LIMIT');
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
}
async function checkModel() {
  const response=await fetch(origin+'/api/tags',{redirect:'error',signal:AbortSignal.timeout(4000)});
  const data=await json(response);
  if (!Array.isArray(data.models)||!data.models.some(x=>x.name===model)) throw Error('LOCAL_MODEL_UNAVAILABLE');
}
function text(parts) {
  if (!Array.isArray(parts)||!parts.length||parts.some(p=>Object.keys(p).length!==1||typeof p.text!=='string'||!p.text.trim()||!p.text.isWellFormed())) throw Error('LOCAL_MODEL_INPUT_INVALID');
  return parts.map(p=>p.text).join('\n');
}
// One request under the original native generation callback. No fallback or HTTP retry.
async function callModel(request,trace) { return runCompute(()=>performModelCall(request,trace)); }
async function performModelCall({payload},trace) {
  const config=payload?.generationConfig;
  if (!Array.isArray(payload?.contents)||!payload.contents.length||payload.contents.length+1>64||
      config?.responseMimeType!=='application/json'||config.responseJsonSchema?.type!=='object'||
      !Number.isInteger(config.maxOutputTokens)||config.maxOutputTokens<1||config.maxOutputTokens>4096) throw Error('LOCAL_MODEL_INPUT_INVALID');
  const messages=[{role:'system',content:text(payload.systemInstruction.parts)}];
  for (const turn of payload.contents) {
    if (!['user','model'].includes(turn.role)) throw Error('LOCAL_MODEL_ROLE_INVALID');
    messages.push({role:turn.role==='user'?'user':'assistant',content:text(turn.parts)});
  }
  const body=JSON.stringify({model,messages,format:config.responseJsonSchema,stream:false,options:{num_predict:config.maxOutputTokens}});
  if (Buffer.byteLength(body)>131072) throw Error('LOCAL_MODEL_INPUT_LIMIT');
  const before=trace?await modelDigest():null;
  const startedAt=new Date().toISOString();
  const res=await fetch(origin+'/api/chat',{method:'POST',redirect:'error',signal:AbortSignal.timeout(120000),headers:{'content-type':'application/json'},body});
  const result=await json(res);
  verifyTerminal(result,model);
  if(trace){
    const completedAt=new Date().toISOString(), after=await modelDigest();
    if(before!==after)throw Error('MODEL_TAG_CHANGED_DURING_CALL');
    trace({name:result.model,digest:before,startedAt,completedAt,source:'chat_response_and_bracketing_tag_reads'});
  }
  return result.message.content;
}
async function modelDigest(){
  const data=await json(await fetch(origin+'/api/tags',{redirect:'error',signal:AbortSignal.timeout(4000)}));
  const rows=data.models.filter(x=>x.name===model);
  if(rows.length!==1 || !/^[0-9a-f]{64}$/.test(rows[0].digest))throw Error('MODEL_DIGEST_UNKNOWN');
  return rows[0].digest;
}
async function callModelRecorded(request,event){
  let record;
  const value=await callModel(request,meta=>{record={...meta,operationId:event.scope.operationId,account:event.account,inbound:event.id};});
  return {text:value,record};
}
module.exports={checkModel,callModel,callModelRecorded,runCompute,verifyTerminal};
