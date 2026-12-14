'use strict';const {logCaught:__wLog}=require('../../errorTaxonomy.cjs');
// OpenAI-primary human-reply route, co-hosted in the sidecar (worker process) on https://127.0.0.1:11439.
// One authorized dispatch in -> exactly one response out. OpenAI is called directly over HTTPS; it never
// uses another provider for a reply. The route digest remains compatible with the installed worker.
const https=require('node:https'),crypto=require('node:crypto');
const humanReplyProtocol=require('./humanReplyProtocol.cjs');
const route=require('./replyRoute.cjs');
const gate=require('./openaiCantoneseGate.cjs');
const {executePhotoReplyTurn}=require('./photoTurnWorkflow.cjs');
const {stageSemanticPhotoResult}=require('./semanticPhotoResults.cjs');
const HEX64=/^[a-f0-9]{64}$/;
// Closed diagnostic values: never copy arbitrary exception/provider text.
const FIRST_REFUSAL_CODES=new Set(["HUMAN_REPLY_INVALID","HUMAN_REPLY_PROVIDER_GRANT_REQUIRED","WORLD_PROPOSAL_INVALID","WORLD_PROPOSAL_STALE","WORLD_CHARACTER_REPLY_EVIDENCE_REQUIRED","VISION_RESPONSE_INVALID","PHOTO_FACTS_INVALID","PHOTO_FACTS_SCOPE_STALE","PHOTO_TURN_REQUIRED","PHOTO_TURN_CALL_BOUND","PHOTO_TURN_NO_REPLY_CAPABILITY","PHOTO_INTENT_INVALID","PHOTO_REVIEW_INVALID","PHOTO_ACTION_CHECK_INVALID","PHOTO_REPLY_ACTION_NOT_AUTHORIZED","PHOTO_REPLY_UNSUPPORTED_CLAIM","PHOTO_REPLY_INTERNAL_FRAMING","PHOTO_REPLY_SEMANTIC_REJECTED","ambiguous_no_new_work","follow_existing_photo","photo_not_authorized","not_allowlisted","client_aborted","openai_budget","usage_reserve_failed","daily_cap","openai_call_bound","openai_timeout","openai_transport","openai_unreachable","openai_redirect","openai_too_large","openai_http_401","openai_http_403","openai_http_429","openai_http_5xx","openai_http_4xx","openai_http_other","openai_invalid","openai_refusal","openai_finish_length","openai_finish_content_filter","openai_finish_tool_calls","openai_finish_function_call","openai_finish_null","cantonese_gate_simplified_chars","cantonese_gate_mandarin_no_cantonese","cantonese_gate_mandarin_dominant","photo_workflow_rejected"]);
const FIRST_REFUSAL_STAGES=new Set(['admission','reply','reply_world','review','decision','action_check','claims','cantonese','workflow']);
const INTENT_CHECKS=new Set(["keys","action","certainty","evidence_ref","evidence_required","native_binding"]);
// Shape markers (websiteChat.js L64 persona block; visualIntent object = character appearance text present).
const PERSONA_MARKER='對話身份與資料：',APPEARANCE_MARKER='"visualIntent":{"authority":';
// Retain the public base-schema export; actual provider requests narrow it to
// the already-admitted native grant below.
function openaiSchema(){const s=structuredClone(humanReplyProtocol.schema);delete s.properties.replyParts.items.minLength;return s;}
const OPENAI_SCHEMA=Object.freeze(openaiSchema());
const agent=new https.Agent({keepAlive:true,maxFreeSockets:2,timeout:60000});
// Real transport. Resolves (never rejects) with {kind,submitted,status?,json?}.
function openaiHttps({apiKey,body,signal,connectTimeoutMs=5000}){
 return new Promise(resolve=>{
  let submitted=false,done=false;const raw=Buffer.from(JSON.stringify(body));
  const finish=v=>{if(!done){done=true;clearTimeout(ct);resolve(v);}};
  let req;
  try{req=https.request({hostname:'api.openai.com',port:443,path:'/v1/chat/completions',method:'POST',agent,minVersion:'TLSv1.2',rejectUnauthorized:true,servername:'api.openai.com',signal,headers:{'Content-Type':'application/json',Authorization:'Bearer '+apiKey,'Content-Length':raw.length,'Accept-Encoding':'identity','User-Agent':'nana-reply-route/1'}},res=>{
   if(res.statusCode>=300&&res.statusCode<400){res.destroy();return finish({kind:'redirect',submitted:true,status:res.statusCode});}
   const chunks=[];let size=0;
   res.on('data',b=>{size+=b.length;chunks.push(b);});
   res.on('end',()=>{let json=null;try{json=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch(__wErr){__wLog('media/r3/openaiReplyProxy.cjs:34',__wErr);}finish({kind:'http',submitted:true,status:res.statusCode,json});});
   res.on('error',()=>finish({kind:signal.aborted?'aborted':'transport',submitted:true}));
  });}catch{return resolve({kind:'transport',submitted:false});}
  const ct=setTimeout(()=>{if(!submitted)req.destroy(Object.assign(Error('OPENAI_CONNECT_TIMEOUT'),{code:'OPENAI_CONNECT_TIMEOUT'}));},connectTimeoutMs);
  req.on('finish',()=>{submitted=true;clearTimeout(ct);});
  req.on('error',()=>finish({kind:signal.aborted?'aborted':'transport',submitted}));
  req.end(raw);
 });
}
const defaultLog=line=>process.stderr.write(JSON.stringify(line)+'\n');
function createOpenAIReplyProxy({openai,routeDigest,routeModel=route.ROUTE_MODEL,qwenModel,ollamaDigest,usage,log=defaultLog,openaiRequest=openaiHttps,now=()=>Date.now(),retryFastMs=10000,connectTimeoutMs=5000}={}){
 if(!openai||typeof openai.apiKey!=='string'||!HEX64.test(routeDigest||'')||!HEX64.test(ollamaDigest||'')||typeof usage?.reserve!=='function'||typeof usage?.settle!=='function'||typeof qwenModel!=='string')throw Object.assign(Error('OPENAI_ROUTE_REQUIRED'),{code:'OPENAI_ROUTE_REQUIRED'});
 const expectedDigest=route.routeDigest({openaiModel:openai.model,qwenModel,ollamaDigest});
 if(expectedDigest!==routeDigest)throw Object.assign(Error('OPENAI_ROUTE_DIGEST_MISMATCH'),{code:'OPENAI_ROUTE_DIGEST_MISMATCH'});
 const apiKey=openai.apiKey,allowAll=openai.allowAllAccounts===true,allow=new Set(Array.isArray(openai.allowlistAccountHashes)?openai.allowlistAccountHashes:[]),estimate=route.estimateMicros(openai.model);
 const stats={requests:0,openaiAttempts:0,openaiAccepted:0,qwenUsed:0,notStarted:0,fallbacks:{},capReachedDay:null,keyRejected:false,forbidden:false};
 const inflight=new Set();let closed=false,capLoggedDay=null;
 const emit=(event,extra={})=>{try{log({event,...extra});}catch(__wErr){__wLog('media/r3/openaiReplyProxy.cjs:51',__wErr);}};
 // Prompt shape for HUMAN_REPLY_ROUTE: counts and booleans only, never content.
 const promptShape=input=>{try{const sys=input.messages.filter(m=>m.role==='system').map(m=>m.content).join('\n');return{systemChars:sys.length,messageCount:input.messages.length,personaPresent:sys.includes(PERSONA_MARKER),appearancePresent:sys.includes(APPEARANCE_MARKER)};}catch{return{systemChars:null,messageCount:null,personaPresent:null,appearancePresent:null};}};
 const notStarted=(input,code)=>({status:503,body:{error:{code},x_human_reply:humanReplyProtocol.proof(input,routeDigest,'not_started')}});
 function classify(r,grant){
  if(r.kind==='timeout')return{ok:false,reason:'openai_timeout',retryable:false,settle:'keep_estimate'};
  if(r.kind==='aborted')return{ok:false,reason:'client_aborted',retryable:false,settle:r.submitted?'keep_estimate':'reverse'};
  if(r.kind==='transport')return r.submitted?{ok:false,reason:'openai_transport',retryable:false,settle:'keep_estimate'}:{ok:false,reason:'openai_unreachable',retryable:true,settle:'reverse'};
  if(r.kind==='redirect'||r.kind==='too_large')return{ok:false,reason:'openai_'+r.kind,retryable:false,settle:'keep_estimate'};
  if(r.kind!=='http')return{ok:false,reason:'openai_transport',retryable:false,settle:'keep_estimate'};
  if(r.status===401)return{ok:false,reason:'openai_http_401',retryable:false,settle:'reverse',critical:true};
  // r2: 403 (project/model/region permission) is its own code, not an invalid key.
  if(r.status===403)return{ok:false,reason:'openai_http_403',retryable:false,settle:'reverse',forbidden:true};
  if(r.status===429)return{ok:false,reason:'openai_http_429',retryable:true,settle:'reverse'};
  if([500,502,503,504].includes(r.status))return{ok:false,reason:'openai_http_5xx',retryable:true,settle:'keep_estimate'};
  if(r.status!==200)return{ok:false,reason:'openai_http_'+(r.status>=400&&r.status<500?'4xx':'other'),retryable:false,settle:'reverse'};
  const j=r.json,u=j?.usage,tokens={inputTokens:u?.prompt_tokens,cachedTokens:u?.prompt_tokens_details?.cached_tokens,outputTokens:u?.completion_tokens,actualMicros:route.costMicros(openai.model,u)};
  const base={settle:tokens.actualMicros===null?'keep_estimate':'actual',tokens};
  const c=j&&Array.isArray(j.choices)&&j.choices.length===1?j.choices[0]:null,m=c?.message;
  if(!c||typeof j.model!=='string'||!(j.model===openai.model||j.model.startsWith(openai.model+'-')))return{ok:false,reason:'openai_invalid',retryable:false,...base};
  if(m?.refusal!=null)return{ok:false,reason:'openai_refusal',retryable:false,...base};
  if(c.finish_reason!=='stop')return{ok:false,reason:'openai_finish_'+String(c.finish_reason).replace(/[^a-z_]/g,'').slice(0,24),retryable:false,...base};
  if(m?.role!=='assistant'||m.tool_calls!=null||m.function_call!=null||typeof m.content!=='string')return{ok:false,reason:'openai_invalid',retryable:false,...base};
  return{ok:true,content:m.content,usage:u,...base};
 }
 async function attempt(body,timeoutMs,clientSignal){
  const controller=new AbortController(),onClient=()=>controller.abort();clientSignal?.addEventListener('abort',onClient,{once:true});const op={controller};inflight.add(op);let timer;
  try{
   // Winner rule: whichever settles first wins; on timeout the request is aborted and any late body is ignored.
   return await Promise.race([openaiRequest({apiKey,body,signal:controller.signal,connectTimeoutMs}).then(v=>v||{kind:'transport',submitted:true},()=>({kind:controller.signal.aborted?'aborted':'transport',submitted:true})),new Promise(r=>{timer=setTimeout(()=>{controller.abort();r({kind:'timeout',submitted:true});},timeoutMs);})]);
  }finally{clearTimeout(timer);clientSignal?.removeEventListener('abort',onClient);inflight.delete(op);controller.abort();}
 }
 async function tryOpenAI(input,grant,clientSignal,t0){
  const budgetEnd=t0+openai.openaiBudgetMs;let attempts=0,retries=0;
  let firstRefusalRecorded=false,currentStage='admission',currentCallOrdinal=null;
  const firstRefusal=(code,stage,callOrdinal=currentCallOrdinal,intentCheck)=>{
   if(firstRefusalRecorded)return;firstRefusalRecorded=true;
   try{emit('HUMAN_REPLY_FIRST_REFUSAL',{operationPrefix:typeof grant.operationId==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(grant.operationId)?grant.operationId.slice(0,8):null,code:FIRST_REFUSAL_CODES.has(code)?code:'photo_workflow_rejected',stage:FIRST_REFUSAL_STAGES.has(stage)?stage:'workflow',callOrdinal,...(code==='PHOTO_INTENT_INVALID'&&INTENT_CHECKS.has(intentCheck)?{intentCheck}:{})});}catch(__wErr){__wLog('media/r3/openaiReplyProxy.cjs:88',__wErr);}
  };
  if(!allowAll&&!allow.has(route.accountAllowHash(grant.account))){firstRefusal('not_allowlisted','admission');return{reason:'not_allowlisted',attempts};}
  const sums={inputTokens:0,cachedTokens:0,outputTokens:0,actualMicros:0};
  const known={inputTokens:true,cachedTokens:true,outputTokens:true,actualMicros:true};
  const stop=reason=>{firstRefusal(reason,currentStage);return Object.assign(Error('OPENAI_WORKFLOW_STOPPED'),{code:'OPENAI_WORKFLOW_STOPPED',routeReason:reason,execution:'completed'});};
  const call=async spec=>{
   currentStage=spec.stage;currentCallOrdinal=null;
   const schema=structuredClone(spec.schema);if(spec.stage==='reply')delete schema.properties.replyParts.items.minLength;
   const body={model:openai.model,messages:spec.messages,max_completion_tokens:spec.stage==='reply'?openai.maxCompletionTokens:Math.min(openai.maxCompletionTokens,2048),response_format:{type:'json_schema',json_schema:{name:spec.stage==='reply'?'native_human_reply_caption_source_v1':'native_photo_'+spec.stage+'_v2',strict:true,schema}},store:false,safety_identifier:route.safetyIdentifier(grant.account),...(openai.reasoningEffort?{reasoning_effort:openai.reasoningEffort}:{})};
   while(attempts<6){
    currentCallOrdinal=null;
    if(closed||clientSignal?.aborted)throw stop('client_aborted');
    const left=budgetEnd-now();if(left<3000)throw stop('openai_budget');
    const day=route.hktDay(new Date(now()));let reservation;
    try{reservation=await usage.reserve({day,model:openai.model,estimateMicros:estimate,requestCap:openai.dailyRequestCap,usdMicrosCap:openai.dailyUsdMicrosCap});}catch{emit('USAGE_RESERVE_FAILED',{provider:'openai'});throw stop('usage_reserve_failed');}
    if(!reservation.allowed){stats.capReachedDay=day;if(capLoggedDay!==day){capLoggedDay=day;emit('OPENAI_DAILY_CAP_REACHED',{day,requestCap:openai.dailyRequestCap,usdMicrosCap:openai.dailyUsdMicrosCap});}throw stop('daily_cap');}
    attempts++;stats.openaiAttempts++;currentCallOrdinal=attempts;
    const r=await attempt(body,Math.min(openai.attemptTimeoutMs,Math.max(1,budgetEnd-now())),clientSignal),out=classify(r,grant);
    if(!out.ok)firstRefusal(out.reason,spec.stage);
    if(r.kind==='http'&&Number.isInteger(r.status)&&r.status>=400&&r.status<=599){
     // Fixed values/counts only. Never copy raw provider fields or request content.
     const e=r.json?.error,codes=new Set(['invalid_json_schema','invalid_request_error','unsupported_parameter','unsupported_value','context_length_exceeded','model_not_found','rate_limit_exceeded','insufficient_quota','string_above_max_length']),params=new Set(['model','messages','max_completion_tokens','response_format','response_format.json_schema','response_format.json_schema.schema','reasoning_effort']);
     const message=typeof e?.message==='string'?e.message:'';
     const categories={schema:/schema|response_format/i,enum:/enum/i,size:/too (?:large|long)|maximum|exceed/i,tokens:/token/i,role:/role|messages|assistant/i,content:/content/i,parameter:/parameter|unsupported/i,safety:/safety|policy/i};
     emit('OPENAI_REQUEST_REJECTED',{httpStatus:r.status,stage:['reply','review','action_check','intent'].includes(spec.stage)?spec.stage:'other',errorCode:codes.has(e?.code)?e.code:'unknown',param:params.has(e?.param)?e.param:'other',messageCategories:Object.keys(categories).filter(k=>categories[k].test(message)),messageCount:spec.messages.length,messageChars:spec.messages.reduce((n,m)=>n+(typeof m.content==='string'?m.content.length:0),0)});
    }
    try{await usage.settle(reservation.reservationId,out.settle,out.tokens||{});}catch{emit('USAGE_SETTLE_FAILED',{outcome:out.settle});}
    for(const key of Object.keys(sums)){const v=out.tokens?.[key];if(Number.isSafeInteger(v)&&v>=0)sums[key]+=v;else known[key]=false;}
    if(out.critical){stats.keyRejected=true;emit('OPENAI_KEY_REJECTED',{critical:true,httpStatus:401});}
    if(out.forbidden){stats.forbidden=true;emit('OPENAI_FORBIDDEN',{httpStatus:403});}
    if(out.ok)return out.content;
    // Keep the prior fast transport retry policy, with one retry for the whole
    // admitted turn. Semantic drafts use their own explicit bounded workflow.
    if(!out.retryable||retries>=1||now()-t0>=retryFastMs)throw stop(out.reason);
    retries++;
   }
   throw stop('openai_call_bound');
  };
  try{
   const outcome=grant.conversationOnly ? await require('./qwenPhotoTurn.cjs').composeConversation(input,grant,call) : await executePhotoReplyTurn({input,grant,call,onRefusal:({code,stage,intentCheck})=>firstRefusal(code,stage,currentCallOrdinal,intentCheck)});
   if(gate.promptWantsCantonese(input.messages)){const g=gate.checkCantonese(outcome.reply.replyParts);if(!g.pass){firstRefusal('cantonese_gate_'+g.reason,'cantonese');return{reason:'cantonese_gate_'+g.reason,attempts,openaiMs:now()-t0,suppressPhotoFallback:outcome.semanticPhoto?.photoRequest===null};}}
   if(!grant.conversationOnly)stageSemanticPhotoResult(grant,outcome);
   const tokens=Object.fromEntries(Object.keys(sums).map(k=>[k,known[k]?sums[k]:null]));
   return{accepted:{reply:outcome.reply,tokens,usage:{prompt_tokens:tokens.inputTokens,completion_tokens:tokens.outputTokens}},attempts,openaiMs:now()-t0};
  }catch(e){firstRefusal(e.routeReason||e.code||'photo_workflow_rejected',currentStage,['PHOTO_TURN_CALL_BOUND','PHOTO_TURN_NO_REPLY_CAPABILITY'].includes(e.code)?null:currentCallOrdinal);return{reason:e.routeReason||'photo_workflow_rejected',attempts,openaiMs:now()-t0,suppressPhotoFallback:e.suppressPhotoFallback===true||String(e.code||'').startsWith('SEMANTIC_MODEL_')};}
 }

 async function handle(input,grant,clientSignal){
  const t0=now();stats.requests++;
  // Never echo the worker's digest blindly: the claimed (DB) digest must equal this process's own route digest.
  if(grant?.modelDigest!==routeDigest){stats.notStarted++;emit('HUMAN_REPLY_ROUTE',{...promptShape(input),providerUsed:null,fallbackReason:'route_digest_mismatch'});return{status:409,body:{error:{code:'HUMAN_REPLY_ROUTE_DIGEST_MISMATCH'},x_human_reply:humanReplyProtocol.proof(input,routeDigest,'not_started')}};}
  if(closed){stats.notStarted++;return notStarted(input,'HUMAN_REPLY_ROUTE_CLOSED');}
  const o=await tryOpenAI(input,grant,clientSignal,t0);
  if(o.accepted){
   const a=o.accepted;stats.openaiAccepted++;
   emit('HUMAN_REPLY_ROUTE',{...promptShape(input),providerUsed:'openai',fallbackReason:null,attempts:o.attempts,openaiMs:o.openaiMs,inputTokens:a.tokens.inputTokens??null,outputTokens:a.tokens.outputTokens??null,usdMicros:a.tokens.actualMicros});
   return{status:200,body:{id:'website-openai-'+crypto.randomUUID(),model:routeModel,choices:[{index:0,message:{role:'assistant',content:JSON.stringify(a.reply)},finish_reason:'stop'}],x_human_reply:humanReplyProtocol.proof(input,routeDigest,'completed'),usage:{prompt_tokens:a.usage?.prompt_tokens??null,completion_tokens:a.usage?.completion_tokens??null},x_website:{realProvider:true,provider_used:'openai',route:routeModel,openaiModel:openai.model,cloudFallback:false}}};
  }
  // A provider refusal or completed but unusable photo decision cannot be
  // retried through another model, including when no semantic DTO was formed.
  const deniedByProvider=grant.semanticPhotoMode==='bound_reference_v1'&&
   (o.reason==='openai_refusal'||o.reason==='openai_finish_content_filter'||o.reason==='openai_http_4xx'||
    o.reason==='openai_invalid'||o.reason==='photo_workflow_rejected');
  if(deniedByProvider||o.suppressPhotoFallback===true)return{status:503,body:{error:{code:'HUMAN_REPLY_VALID_NONPHOTO_HELD'},x_human_reply:humanReplyProtocol.proof(input,routeDigest,'unknown')}};
  const disposition=o.attempts===0?'not_started':'unknown';
  if(disposition==='not_started')stats.notStarted++;
  emit('HUMAN_REPLY_ROUTE',{...promptShape(input),providerUsed:null,providerAttempted:o.attempts?'openai':null,reason:o.reason,attempts:o.attempts,disposition});
  return {status:503,body:{error:{code:'OPENAI_REPLY_UNAVAILABLE'},x_human_reply:humanReplyProtocol.proof(input,routeDigest,disposition)}};
 }
 return Object.freeze({handle,routeDigest,inspect:()=>structuredClone(stats),close(){closed=true;for(const op of inflight)op.controller.abort();}});
}
module.exports={createOpenAIReplyProxy,openaiHttps,OPENAI_SCHEMA};
