'use strict';const {logCaught:__wLog}=require('../../../errorTaxonomy.cjs');
const failure=code=>Object.assign(new Error(code),{code});
const {modelFailure,isModelFailure}=require('../../wa-routing-review/source/websiteModelDiagnostics');
const nonempty=value=>typeof value==='string'&&value.trim()&&value.isWellFormed();
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const replySchema={type:'object',properties:{reply:{anyOf:[{type:'string',minLength:1},{type:'array',minItems:1,items:{type:'string',minLength:1}}]}},required:['reply'],additionalProperties:false};
function createQwenTextAdapter({policy,auth}={},{transport}={}){
 const {isConnectionPolicy,isApprovedTransport}=require('../../node-https-transport-review/source/websiteQwenConnectionPolicy');
 if(!isConnectionPolicy(policy)||!isApprovedTransport(transport,policy)||!auth||auth.kind!=='bearer'||!nonempty(auth.token))throw failure('QWEN_CONFIG_REQUIRED');
 const {model,timeoutMs}=policy,url=policy.endpoint,fetchImpl=transport.fetch,boundModel=model,headers=Object.freeze({'Content-Type':'application/json',Authorization:'Bearer '+auth.token});
 const operations=new Set();let closed=false;
 async function waitForLocalQuiescence(){while(operations.size)await Promise.all([...operations].map(operation=>operation.settled));await transport.waitForLocalQuiescence?.();}
 function parts(value){if(!Array.isArray(value)||!value.length||value.some(part=>!part||Object.keys(part).length!==1||!Object.hasOwn(part,'text')||!nonempty(part.text)))throw failure('QWEN_INPUT_INVALID');return value.map(part=>part.text).join('\n');}
 function translate(payload){
  if(!exact(payload,['systemInstruction','contents','generationConfig'])||!exact(payload.systemInstruction,['parts'])||!Array.isArray(payload.contents)||!payload.contents.length||payload.contents.length+1>64||!exact(payload.generationConfig,['maxOutputTokens','responseMimeType','responseJsonSchema'])||payload.generationConfig.responseMimeType!=='application/json'||JSON.stringify(payload.generationConfig.responseJsonSchema)!==JSON.stringify(replySchema)||!Number.isSafeInteger(payload.generationConfig.maxOutputTokens)||payload.generationConfig.maxOutputTokens<1||payload.generationConfig.maxOutputTokens>4096)throw failure('QWEN_INPUT_INVALID');
  const messages=[{role:'system',content:parts(payload.systemInstruction.parts)},...payload.contents.map(turn=>{
   if(!exact(turn,['role','parts'])||!['user','model'].includes(turn.role))throw failure('QWEN_INPUT_INVALID');return{role:turn.role==='model'?'assistant':'user',content:parts(turn.parts)};
  })];
  return{model:boundModel,messages,max_tokens:payload.generationConfig.maxOutputTokens,stream:false,response_format:{type:'json_schema',json_schema:{name:'website_chat_reply_v1',strict:true,schema:replySchema}}};
 }
 async function callModel({payload}={}){
  if(closed)throw modelFailure('QWEN_CLOSED');
  const body=JSON.stringify(translate(payload));if(Buffer.byteLength(body)>131072)throw failure('QWEN_INPUT_INVALID');const controller=new AbortController();let timedOut=false,timer,phase='headers',httpStatus=null,timeoutFailure,closedFailure,rejectClosed;
  const cancellations=[];
  // Disposal is part of local resource lifetime even if caller outcome is already known.
  function dispose(action){let pending;try{pending=Promise.resolve(action());}catch(error){pending=Promise.reject(error);}cancellations.push(pending.catch(__wErr=>{__wLog('vendor/model-sidecar-review/source/websiteQwenAdapter.js:26',__wErr);}));}
  const started=performance.now(),safeFailure=code=>modelFailure(code,{phase,httpStatus,elapsedMs:Math.min(120000,Math.max(0,Math.round(performance.now()-started)))});
  const closedOutcome=new Promise((resolve,reject)=>{rejectClosed=reject;});
  const operation={abort(){closedFailure=safeFailure('QWEN_CLOSED');rejectClosed(closedFailure);controller.abort();},settled:null};
  operations.add(operation);
  const deadline=new Promise((resolve,reject)=>{timer=setTimeout(()=>{timedOut=true;timeoutFailure=safeFailure('QWEN_TIMEOUT');controller.abort();reject(timeoutFailure);},timeoutMs);});
  async function request(){
   const response=await fetchImpl(url,{method:'POST',headers,body,signal:controller.signal,redirect:'error'});
   httpStatus=response.status;
   if(controller.signal.aborted){if(response.body)dispose(()=>response.body.cancel());throw timeoutFailure||closedFailure||safeFailure('QWEN_CLOSED');}
   if(!response.ok){if(response.body)dispose(()=>response.body.cancel());throw safeFailure(response.status===429?'QWEN_RATE_LIMITED':[401,403].includes(response.status)?'QWEN_AUTH_FAILED':response.status>=500?'QWEN_UPSTREAM_UNAVAILABLE':'QWEN_HTTP_ERROR');}
   phase='body';const reader=response.body?.getReader();if(!reader)throw safeFailure('QWEN_RESPONSE_INVALID');
   const cancel=()=>{dispose(()=>reader.cancel());};controller.signal.addEventListener('abort',cancel,{once:true});
   const chunks=[];let size=0;try{for(;;){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>1048576){controller.abort();throw safeFailure('QWEN_RESPONSE_LIMIT');}chunks.push(value);}}finally{controller.signal.removeEventListener('abort',cancel);reader.releaseLock();}
   phase='content';
   const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
   let result;try{result=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{throw safeFailure('QWEN_RESPONSE_INVALID');}
   const choice=result?.choices?.[0],message=choice?.message;
   if(!Array.isArray(result?.choices)||result.choices.length!==1||choice.finish_reason!=='stop'||message?.role!=='assistant'||!nonempty(message.content)||message.tool_calls!=null||message.function_call!=null||(result.model!==undefined&&result.model!==boundModel))throw safeFailure('QWEN_RESPONSE_INVALID');
   return message.content;
  }
  const pump=request();
  operation.settled=(async()=>{try{await pump;}catch(__wErr){__wLog('vendor/model-sidecar-review/source/websiteQwenAdapter.js:48',__wErr);}finally{await Promise.all(cancellations);await transport.waitForLocalQuiescence?.();operations.delete(operation);}})();
  try{return await Promise.race([pump,deadline,closedOutcome]);}catch(error){if(timedOut)throw timeoutFailure;if(closedFailure)throw closedFailure;if(isModelFailure(error))throw error;throw safeFailure(closed?'QWEN_CLOSED':'QWEN_TRANSPORT_FAILED');}
  finally{clearTimeout(timer);}
 }
 callModel.waitForLocalQuiescence=waitForLocalQuiescence;
 callModel.hasPendingLocalWork=()=>operations.size!==0||Boolean(transport.hasPendingLocalWork?.());
 callModel.close=()=>{closed=true;for(const operation of operations)operation.abort();const closedTransport=transport.close?.();return Promise.all([waitForLocalQuiescence(),closedTransport]).then(()=>undefined);};
 return Object.freeze(callModel);
}
module.exports={createQwenTextAdapter};
