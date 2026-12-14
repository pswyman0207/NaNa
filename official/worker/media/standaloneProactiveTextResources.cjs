'use strict';const {logCaught:__wLog}=require('../errorTaxonomy.cjs');
// reconnect 20261205: proactive generation adapted onto standalone openTextRoute
// (same credential/usage source as callTextModel via standalone-openai-text.cjs).
// WHY not callTextModel directly: live callText only accepts a simple {reply}
// JSON schema and maxOutputTokens<=4096; proactive v43 payloads use
// boundReplySchema + maxOutputTokens 8192. This module keeps the historical
// translate/parse path but does NOT install a second OpenAI reader or the old
// PublicWa resource tree — openai+usage are injected from openTextRoute.
const https=require('node:https'),crypto=require('node:crypto');
const route=require('./r3/replyRoute.cjs');
const {repairChatPayload}=require('../vendor/human-vision-runtime-review/source/websiteChat.js');
const failure=code=>Object.assign(Error(code),{code});
// promptfix 20261111: payload maxOutputTokens aligned to 8192; contents may be empty (F4 stage direction is system-side); F8 logs reasoning tokens on success.
const keys=['accountId','characterId','epoch','configVersion','approvedMemoryVersion','profileVersion','memberPolicyVersion'];
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(x)&&x!=='00000000-0000-0000-0000-000000000000';
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const P=require('../proactive/rwWorldProtocol.cjs');
const {withPhotoShotGuidance}=require('./r3/photoScene.cjs');
const schema=structuredClone(P.replySchema); // Generic export only; request schemas are generation-local.
// Only JSON/text failures authorize the existing single format repair.
const parseRwReply=P.parseEnvelope;

function identity(x){
 if(!x||x.origin!=='proactive_share_rw_v1'||x.shareId!==x.operationId||!['male','female','cat','dog'].includes(x.roleType)||!uuid(x.operationId)||!uuid(x.generationToken)||!x.scope||Object.keys(x.scope).sort().join(',')!==[...keys].sort().join(',')||!uuid(x.scope.accountId)||!uuid(x.scope.characterId)||!x.binding||!uuid(x.binding.bindingId)||x.binding.bindingVersion===null||x.binding.bindingVersion===undefined||typeof x.binding.serviceAccountRef!=='string'||!x.binding.serviceAccountRef||typeof x.binding.peerRef!=='string'||!x.binding.peerRef||x.appearanceInput?.schemaVersion!==1||(['cat','dog'].includes(x.roleType)?x.appearanceInput.mode!=='pet_not_applicable':!['human_none','human_image','human_image_unobserved'].includes(x.appearanceInput.mode)))throw failure('PROACTIVE_RW_TEXT_AUTHORITY_REQUIRED');
 const worldAssociation=P.captureGenerationAssociation(x,x.scope,x.operationId,x.generationToken);
 return JSON.parse(JSON.stringify({origin:x.origin,shareId:x.shareId,scope:x.scope,operationId:x.operationId,generationToken:x.generationToken,roleType:x.roleType,binding:x.binding,appearanceInput:x.appearanceInput,worldAssociation,sceneRecovery:x.sceneRecovery===true&&(['male','female'].includes(x.roleType)||(['cat','dog'].includes(x.roleType)&&x.petPhoto===true))}));
}
function translate(payload,config,account,worldAssociation,sceneRecovery){
 const textSchema=P.boundReplySchema(worldAssociation);
 const photoSchema=withPhotoShotGuidance(P.boundReplySchema(worldAssociation,{availableMedia:['text','photo']}));
 // 20261208 world-before-send: photo rounds that also refresh activity use reply+world+photoShot+inFrame.
 const photoWorldSchema=withPhotoShotGuidance(P.boundReplySchema(worldAssociation,{availableMedia:['text','photo'],worldOnPhoto:true}));
 const recoverySchema=sceneRecovery===true?withPhotoShotGuidance(P.boundReplySchema(worldAssociation,{sceneRecovery:true})):null;
 const requested=payload?.generationConfig?.responseJsonSchema;
 const boundSchema=recoverySchema&&same(requested,recoverySchema)?recoverySchema
  :same(requested,photoWorldSchema)?photoWorldSchema
  :same(requested,photoSchema)?photoSchema
  :textSchema;
 const parts=p=>{if(!Array.isArray(p)||!p.length||p.some(x=>!x||Object.keys(x).join(',')!=='text'||typeof x.text!=='string'||!x.text.trim()))throw failure('PROACTIVE_RW_TEXT_INPUT_INVALID');return p.map(x=>x.text).join('\n');};
 if(!payload||Object.keys(payload).sort().join(',')!=='contents,generationConfig,systemInstruction'||!payload.systemInstruction||Object.keys(payload.systemInstruction).join(',')!=='parts'||!Array.isArray(payload.contents)||payload.contents.length>63||!same(payload.generationConfig,{maxOutputTokens:8192,responseMimeType:'application/json',responseJsonSchema:boundSchema}))throw failure('PROACTIVE_RW_TEXT_INPUT_INVALID');
 const messages=[{role:'system',content:parts(payload.systemInstruction.parts)},...payload.contents.map(x=>{if(!x||Object.keys(x).sort().join(',')!=='parts,role'||!['user','model'].includes(x.role))throw failure('PROACTIVE_RW_TEXT_INPUT_INVALID');return{role:x.role==='model'?'assistant':'user',content:parts(x.parts)};})];
 const body={model:config.model,messages,stream:false,store:false,max_completion_tokens:8192,response_format:{type:'json_schema',json_schema:{name:'website_proactive_text_rw_v1',strict:true,schema:structuredClone(boundSchema)}},safety_identifier:route.safetyIdentifier(account)};
 if(config.reasoningEffort!==null)body.reasoning_effort=config.reasoningEffort;
 if(Buffer.byteLength(JSON.stringify(body))>131072)throw failure('PROACTIVE_RW_TEXT_INPUT_INVALID');return body;
}
// Conservative submission disposition; any possible body transmission is unknown,
// never a permission to retry. No arbitrary provider/error text is returned/logged.
function networkRequest({apiKey,body,signal}){return new Promise(resolve=>{
 let done=false,submitted=false,req;const raw=Buffer.from(JSON.stringify(body));
 const finish=v=>{if(!done){done=true;resolve(v);}};
 try{req=https.request({hostname:'api.openai.com',port:443,path:'/v1/chat/completions',method:'POST',agent:false,minVersion:'TLSv1.2',rejectUnauthorized:true,servername:'api.openai.com',signal,headers:{'Content-Type':'application/json',Authorization:'Bearer '+apiKey,'Content-Length':raw.length,'Accept-Encoding':'identity','User-Agent':'nana-proactive-text/43.1'}},res=>{
  submitted=true;if(res.statusCode>=300&&res.statusCode<400){res.destroy();finish({kind:'redirect',submitted:true});return;}
  let n=0;const chunks=[];res.on('data',b=>{n+=b.length;if(n>1048576){res.destroy();finish({kind:'too_large',submitted:true});}else chunks.push(b);});
  res.on('end',()=>{let json=null;try{json=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch(__wErr){__wLog('media/proactiveTextResourcesV43.cjs:40',__wErr);}finish({kind:'http',submitted:true,status:res.statusCode,json});});
  res.on('error',()=>finish({kind:signal.aborted?'aborted':'transport',submitted:true}));
 });req.on('finish',()=>{submitted=true;});req.on('error',()=>finish({kind:signal.aborted?'aborted':'transport',submitted:submitted||Boolean(req.socket?.bytesWritten)}));req.end(raw);
 }catch{finish({kind:'transport',submitted});}
});}
function createStandaloneProactiveTextResources({openai,usage,request=networkRequest,log=()=>{}}={}){
 let config=null;try{if(openai&&typeof usage?.reserve==='function'&&typeof usage?.settle==='function')config=route.validateOpenAIConfig(openai);}catch(__wErr){__wLog('media/proactiveTextResourcesV43.cjs:46',__wErr);}
 let closing=false;const active=new Set(),operations=new Set();
 const stats={generations:0,providerCalls:0,completed:0,repairs:0,unknown:0,refused:0,lastProviderModel:null};
 const emit=x=>{try{log({event:'STANDALONE_PROACTIVE_TEXT',...x});}catch(__wErr){__wLog('media/proactiveTextResourcesV43.cjs:49',__wErr);}};
 function counted(r){const u=r?.json?.usage;return u&&Number.isSafeInteger(u.prompt_tokens)&&u.prompt_tokens>=0&&Number.isSafeInteger(u.completion_tokens)&&u.completion_tokens>=0?{inputTokens:u.prompt_tokens,cachedTokens:Number.isSafeInteger(u.prompt_tokens_details?.cached_tokens)&&u.prompt_tokens_details.cached_tokens>=0?Math.min(u.prompt_tokens,u.prompt_tokens_details.cached_tokens):0,outputTokens:u.completion_tokens,actualMicros:route.costMicros(config.model,u)}:null;}
 async function runGeneration(verifyCurrent,work,beforeProviderSubmit){
  if(closing||!config)throw failure('PROACTIVE_RW_TEXT_UNAVAILABLE');if(typeof verifyCurrent!=='function'||typeof work!=='function'||typeof beforeProviderSubmit!=='function')throw failure('PROACTIVE_RW_TEXT_AUTHORITY_REQUIRED');
  const expected=identity(await verifyCurrent());if(closing||!config)throw failure('PROACTIVE_RW_TEXT_UNAVAILABLE');const op=expected.scope.accountId+':'+expected.operationId;
  if(operations.has(op))throw failure('PROACTIVE_RW_TEXT_GENERATION_BUSY');
  if(!config.allowAllAccounts&&!config.allowlistAccountHashes.includes(route.accountAllowHash(expected.scope.accountId)))throw failure('PROACTIVE_RW_TEXT_ACCOUNT_NOT_ALLOWED');
  operations.add(op);stats.generations++;let accepting=true,calls=0,pending=false,repair=null,failed=false;const controllers=new Set(),deadline=Date.now()+Math.min(config.openaiBudgetMs,120000);
  let release;const settled=new Promise(r=>release=r);const handle={settled,abort(){for(const c of controllers)c.abort();}};active.add(handle);
  const current=async()=>{if(closing||!accepting)throw failure('PROACTIVE_RW_TEXT_CONTEXT_STALE');const fresh=identity(await verifyCurrent());if(closing||!accepting||!same(fresh,expected))throw failure('PROACTIVE_RW_TEXT_CONTEXT_STALE');};
  async function callModel(req){
   if(!accepting||failed||pending||calls>=2)throw failure('PROACTIVE_RW_TEXT_CAPABILITY_CONSUMED');
   if(!req||!same(req.scope,expected.scope)||!same(req.appearanceInput,expected.appearanceInput))throw failure('PROACTIVE_RW_TEXT_SCOPE_MISMATCH');
   if(calls>0&&(!repair||!same(req.payload,repair)))throw failure('PROACTIVE_RW_TEXT_REPAIR_NOT_ALLOWED');
   const body=translate(req.payload,config,expected.scope.accountId,expected.worldAssociation,expected.sceneRecovery);pending=true;let reservation=null,submitted=false,terminal=false,timer;
   try{
    await current();if(deadline<=Date.now())throw failure('PROACTIVE_RW_TEXT_DEADLINE');
    const reserved=await usage.reserve({day:route.hktDay(),model:config.model,estimateMicros:route.estimateMicros(config.model),requestCap:config.dailyRequestCap,usdMicrosCap:config.dailyUsdMicrosCap});
    if(reserved?.allowed!==true||!uuid(reserved.reservationId)){stats.refused++;throw failure('PROACTIVE_RW_TEXT_USAGE_REFUSED');}reservation=reserved.reservationId;
    await current();const remaining=Math.min(config.attemptTimeoutMs,deadline-Date.now());if(remaining<=0)throw failure('PROACTIVE_RW_TEXT_DEADLINE');
    const controller=new AbortController();controllers.add(controller);timer=setTimeout(()=>controller.abort(),remaining);
    await beforeProviderSubmit(Object.freeze({reservationId:reservation,model:config.model,attempt:calls+1}));await current();
    calls++;stats.providerCalls++;if(calls===2)stats.repairs++;
    let response;
    try{response=await request({apiKey:config.apiKey,body,signal:controller.signal});}catch{response={kind:'transport',submitted:true};}
    finally{clearTimeout(timer);controllers.delete(controller);}
    submitted=response?.submitted!==false;
    const u=counted(response),knownRejected=response?.kind==='http'&&[400,401,403,404,422,429].includes(response.status);
    const outcome=u&&u.actualMicros!==null?'actual':(!submitted||knownRejected?'reverse':'keep_estimate');
    // Consume the reservation before awaiting settlement: uncertain settlement is
    // never followed by another settle/refund, repair or provider call.
    const id=reservation;reservation=null;await usage.settle(id,outcome,u||{});
    const b=response?.json,c=b?.choices?.[0],m=c?.message;
    stats.lastProviderModel=typeof b?.model==='string'&&/^[a-z0-9][a-z0-9._:-]{1,127}$/.test(b.model)?b.model:null;
    terminal=response?.kind==='http'&&response.status===200&&Array.isArray(b?.choices)&&b.choices.length===1&&c.finish_reason==='stop'&&m?.role==='assistant'&&typeof m.content==='string'&&m.tool_calls==null&&m.function_call==null&&!m.refusal&&(b.model===undefined||typeof b.model==='string');
    if(!terminal){if(submitted&&!knownRejected)stats.unknown++;else stats.refused++;emit({stage:submitted&&!knownRejected?'unusable_or_unknown':'refused',model:config.model,attempt:calls,httpStatus:Number.isInteger(response?.status)?response.status:null,finishReason:typeof c?.finish_reason==='string'&&/^[a-z_]{1,32}$/.test(c.finish_reason)?c.finish_reason:null,outputTokens:u?.outputTokens??null,reasoningTokens:Number.isSafeInteger(response?.json?.usage?.completion_tokens_details?.reasoning_tokens)?response.json.usage.completion_tokens_details.reasoning_tokens:null,maxCompletionTokens:body.max_completion_tokens});throw Object.assign(failure('PROACTIVE_RW_TEXT_PROVIDER_NOT_COMPLETED'),{providerDisposition:submitted&&!knownRejected?'unknown':knownRejected?'rejected':'not_submitted'});}
    // A completed HTTP call is paid even if the owner's context changed in flight.
    await current();let valid=true;try{parseRwReply(m.content);}catch{valid=false;}
    repair=calls===1&&!valid?repairChatPayload(req.payload,m.content):null;stats.completed++;
    emit({stage:'completed',model:config.model,attempt:calls,formatValid:valid,finishReason:c.finish_reason,inputTokens:u?.inputTokens??null,cachedTokens:u?.cachedTokens??null,outputTokens:u?.outputTokens??null,reasoningTokens:Number.isSafeInteger(b?.usage?.completion_tokens_details?.reasoning_tokens)?b.usage.completion_tokens_details.reasoning_tokens:null,maxCompletionTokens:body.max_completion_tokens,reasoningEffort:body.reasoning_effort??null});return m.content;
   }catch(e){failed=true;if(reservation!==null){const id=reservation;reservation=null;await usage.settle(id,submitted?'keep_estimate':'reverse',{});}throw e;}
   finally{clearTimeout(timer);pending=false;}
  }
  try{return await work(callModel);}finally{accepting=false;handle.abort();while(pending)await new Promise(r=>setTimeout(r,5));active.delete(handle);operations.delete(op);release();}
 }
 return Object.freeze({runGeneration,inspect:()=>Object.freeze({available:Boolean(config)&&!closing,model:config?.model??null,activeGenerations:active.size,...stats}),async close(){closing=true;for(const h of active)h.abort();await Promise.all([...active].map(h=>h.settled));config=null;}});
}
module.exports={createStandaloneProactiveTextResources,createRwTextResources:createStandaloneProactiveTextResources,parseRwReply,replySchema:structuredClone(schema)};
