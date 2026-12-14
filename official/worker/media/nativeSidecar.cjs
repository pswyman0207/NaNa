'use strict';
const {stageSemanticPhotoResult}=require('./r3/semanticPhotoResults.cjs');const {logCaught:__wLog}=require('../errorTaxonomy.cjs');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),https=require('node:https'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
const visionProtocol=require('../vendor/human-vision-current25-review/source/visionProtocol');
const {isNativeVisionAdmission,authorizeNativeVision}=require('./nativeVisionAdmission.cjs');
const humanReplyProtocol=require('./r3/humanReplyProtocol.cjs'),{isHumanReplyAdmission,authorizeHumanReply}=require('./r3/humanReplyAdmission.cjs');
const replyRoute=require('./r3/replyRoute.cjs'),{createOpenAIReplyProxy}=require('./r3/openaiReplyProxy.cjs');
const {startTurn}=require('./r3/replyCallRecord.cjs');
const {runQwenPhotoTurn}=require('./r3/qwenPhotoTurn.cjs');
const {modelFailureFor}=require('./r3/modelFailure.cjs');
const {preInferenceRejection}=require('./r3/ollamaRequestDisposition.cjs');
const replySchema={type:'object',properties:{reply:{anyOf:[{type:'string',minLength:1},{type:'array',minItems:1,items:{type:'string',minLength:1}}]}},required:['reply'],additionalProperties:false};
const failure=code=>Object.assign(Error(code),{code});
function chooseRunnerContext(running,model,digest){if(!running||!Array.isArray(running.models))throw failure('RUNNER_NOT_ALREADY_READY');if(running.models.length===0)return{context:32768,coldStart:true};const loaded=running.models.length===1?running.models.find(x=>x.name===model&&x.digest===digest):null;if(!loaded||!Number.isInteger(loaded.context_length)||loaded.context_length<32768)throw failure('RUNNER_NOT_ALREADY_READY');return{context:loaded.context_length,coldStart:false};}
function requestJson(route,{method='GET',body,timeout=10000,limit=1048576,strict=false,onHttpStatus}={}){return new Promise((resolve,reject)=>{const raw=body===undefined?null:Buffer.from(JSON.stringify(body)),req=http.request({hostname:'127.0.0.1',port:11434,path:route,method,agent:false,headers:raw?{'Content-Type':'application/json','Content-Length':raw.length}:{}},res=>{onHttpStatus?.(res.statusCode);const chunks=[];let size=0;res.on('data',b=>{size+=b.length;if(size>limit){req.destroy(failure('UPSTREAM_BODY_LIMIT'));return;}chunks.push(b);});res.on('end',()=>{try{if(res.statusCode!==200){let errorBody=null;try{errorBody=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch(__wErr){__wLog('media/nativeSidecar.cjs:12',__wErr);}throw Object.assign(failure('UPSTREAM_HTTP_FAILED'),{preInferenceRejection:preInferenceRejection({status:res.statusCode,request:body,response:errorBody})});}resolve(strict?visionProtocol.strictJson(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)),limit):JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch(e){const f=failure(e.code==='UPSTREAM_HTTP_FAILED'?'UPSTREAM_HTTP_FAILED':'UPSTREAM_RESPONSE_INVALID');f.httpStatus=res.statusCode;if(e.preInferenceRejection)f.preInferenceRejection=e.preInferenceRejection;reject(f);}});res.on('error',()=>reject(failure('UPSTREAM_TRANSPORT_FAILED')));});const timer=setTimeout(()=>req.destroy(failure('UPSTREAM_TIMEOUT')),timeout);req.on('error',e=>reject(failure(e.code==='UPSTREAM_TIMEOUT'?'UPSTREAM_TIMEOUT':'UPSTREAM_UNREACHABLE')));req.on('close',()=>clearTimeout(timer));req.end(raw);});}
function lease(config,digest){
 const child=spawn(config.python,['-I','-S','-B',path.resolve(__dirname,'../vendor/model-real-loop-review/lease-worker.py')],
   {windowsHide:true,stdio:['pipe','pipe','pipe']});
 const waiters=[],lines=[];
 let pending='',ended=false,bytes=0;
 const unavailable=()=>({state:'unavailable'});
 function finish(){
   if(ended)return;
   ended=true;
   for(const waiter of waiters.splice(0))waiter(unavailable());
 }
 // A failed spawn emits error and close, but need not emit exit.
 // Keep the one real child lifetime; a failed launch never grants a lease.
 const exit=new Promise(resolve=>child.once('close',()=>{finish();resolve();}));
 child.once('error',finish);
 child.stdout.on('error',finish);
 child.stderr.on('error',finish);
 child.stdin.on('error',finish);
 child.stdout.on('data',b=>{
   bytes+=b.length;if(bytes>8192){finish();return;}
   pending+=b;
   let i;
   while((i=pending.indexOf('\n'))>=0){
     const line=pending.slice(0,i);pending=pending.slice(i+1);
     try {
       const value=JSON.parse(line),waiter=waiters.shift();
       if(waiter)waiter(value);else lines.push(value);
     } catch(error){__wLog('media/nativeSidecar.cjs:lease',error);}
   }
 });
 child.stderr.resume();
 function next(){
   if(lines.length)return Promise.resolve(lines.shift());
   if(ended)return Promise.resolve(unavailable());
   return new Promise(resolve=>waiters.push(resolve));
 }
 child.stdin.write(JSON.stringify({model:config.model,digest})+'\n');
 return {next,exit,async send(command){
   if(ended||!child.stdin.writable)return unavailable();
   child.stdin.write(JSON.stringify(command)+'\n');
   return next();
 },close(){if(!child.stdin.destroyed)child.stdin.end();}};
}
async function createSidecar(config,{website,visionAdmission,humanReplyAdmission,route,standaloneRunner}={}){
 const nativeVision=isNativeVisionAdmission(visionAdmission),nativeReply=isHumanReplyAdmission(humanReplyAdmission);if(config.visionEnabled===true)throw failure('VISION_NATIVE_ADMISSION_REQUIRED');
 const tags=await requestJson('/api/tags'),model=tags.models?.find(m=>m.name===config.model);if(!model||typeof model.digest!=='string'||model.details?.quantization_level!=='Q4_K_M')throw failure('ACTUAL_MODEL_IDENTITY_UNAVAILABLE');
 let active=null,closing=false,quarantined=false,calls=0,visionCalls=0,lastFailure=null,lastExecution=null;const servers=[];
 // Shared lease + ComfyUI check + Ollama call. `res` is the HTTP response or the route's in-memory sink.
 function runModel(res,turn){
   return standaloneRunner ? standaloneRunner.runCompute(()=>performModel(res,turn)) : performModel(res,turn);
 }
 async function performModel(res,{isVision,isHumanReply,input,replyGrant,modelTimeout}){const recorder=isHumanReply?startTurn(replyGrant,input.model,()=>requestJson('/api/tags',{timeout:4000})):null;
    // Evidence belongs to this single admitted turn. It never controls dispatch.
    let lastChatStatus=null,lastModelStage=null,lastRefusal=null;
    const observeStage=stage=>{lastModelStage=stage;lastChatStatus=null;};
    const observeRefusal=refusal=>{lastRefusal=refusal;};
    const callsBefore=calls,owned=standaloneRunner ? null : lease(config,model.digest);
    let started=false,terminal=false,phase='runner_status',leaseState=owned?'unavailable':'standalone';
    try{
    if(owned){phase='lease_acquire';const leaseReply=await owned.next();leaseState=leaseReply.state;if(leaseState!=='acquired')throw failure(leaseReply.code||'GPU_BUSY');}
    phase='runner_status';const running=await requestJson('/api/ps'),{context,coldStart}=chooseRunnerContext(running,config.model,model.digest);
    // Existing context is preserved. Only an entirely empty runner may load the pinned model in the one real chat request; never evict another model.
    phase='comfy_queue';const q=await new Promise((resolve,reject)=>{const r=http.get('http://127.0.0.1:8188/queue',{agent:false},s=>{const b=[];let size=0;s.on('data',x=>{size+=x.length;if(size>65536){r.destroy();reject(failure('GPU_QUEUE_UNKNOWN'));return;}b.push(x);});s.on('end',()=>{try{resolve(JSON.parse(Buffer.concat(b)));}catch{reject(failure('GPU_QUEUE_UNKNOWN'));}});});r.on('error',()=>reject(failure('GPU_QUEUE_UNKNOWN')));r.setTimeout(5000,()=>r.destroy());});if(!Array.isArray(q.queue_running)||!Array.isArray(q.queue_pending)||q.queue_running.length||q.queue_pending.length)throw failure('GPU_BUSY');
    if(coldStart){const fresh=await requestJson('/api/ps');if(!Array.isArray(fresh.models)||fresh.models.length!==0)throw failure('RUNNER_NOT_ALREADY_READY');}
    if(owned){phase='lease_dispatch';if((await owned.send({action:'dispatch',id:crypto.randomUUID()})).state!=='started')throw failure('GPU_LEASE_UNAVAILABLE');}
    // A lease has already recorded dispatch. Standalone dispatch begins only at the Ollama request.
    started=Boolean(owned);leaseState=owned?'started':'standalone';phase='model_request';
    async function chat(options){
      if(standaloneRunner){started=true;leaseState='standalone_request';}
      const reply=await requestJson('/api/chat',{...options,onHttpStatus:status=>{lastChatStatus=status;}});
      if(standaloneRunner)standaloneRunner.verifyTerminal(reply,config.model);
      return reply;
    }
    let result,photoTurn=null;
    if(isHumanReply){photoTurn=await runQwenPhotoTurn({input,grant:replyGrant,context,recorder,timeoutMs:modelTimeout,onRefusal:observeRefusal,onRequest:stage=>{calls++;observeStage(stage);},request:options=>chat({method:'POST',limit:65536,strict:true,...options})});result=photoTurn.terminal;}
    else{calls++;if(isVision)visionCalls++;result=await chat({method:'POST',timeout:modelTimeout,...(isVision?{limit:65536,strict:true}:{}),body:isVision?visionProtocol.parseRequest(input,config.model,context).body:{model:config.model,messages:input.messages,stream:false,think:false,format:replySchema,options:{num_ctx:context,num_predict:input.max_tokens}}});}
    if(result.model!==config.model||result.done!==true||result.done_reason!=='stop'||typeof result.message?.content!=='string')throw failure('QWEN_COMPLETION_UNCERTAIN');
    if(owned){phase='lease_terminal';if((await owned.send({action:'terminal',result})).state!=='released_terminal')throw failure('GPU_RELEASE_UNCERTAIN');}
    terminal=true;leaseState=owned?'released_terminal':'standalone_completed';lastExecution={coldStart,requestedContext:context,terminalVerified:true,verifiedContext:null};if(coldStart||isVision){phase='runner_status';const after=await requestJson('/api/ps'),state=chooseRunnerContext(after,config.model,model.digest);if(state.coldStart||state.context<32768)throw failure('RUNNER_NOT_ALREADY_READY');lastExecution.verifiedContext=state.context;}else lastExecution.verifiedContext=context;phase='reply_schema';if(photoTurn?.error)throw photoTurn.error;
    const parsed=isVision?visionProtocol.readContent(result.message.content):isHumanReply?humanReplyProtocol.validateReply(photoTurn.reply,replyGrant.allowedKinds,{worldSnapshot:replyGrant.worldSnapshot}):JSON.parse(result.message.content);if(!isVision&&!isHumanReply&&(!parsed||Object.keys(parsed).join(',')!=='reply'||!(typeof parsed.reply==='string'&&parsed.reply.trim()||Array.isArray(parsed.reply)&&parsed.reply.length&&parsed.reply.every(t=>typeof t==='string'&&t.trim()))))throw failure('QWEN_RESPONSE_INVALID');
    if(!res.destroyed){if(isHumanReply)stageSemanticPhotoResult(replyGrant,{reply:parsed,semanticPhoto:photoTurn.semanticPhoto});res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({id:'website-real-'+crypto.randomUUID(),model:config.model,choices:[{index:0,message:{role:'assistant',content:(isVision||isHumanReply)?JSON.stringify(parsed):result.message.content},finish_reason:'stop'}],...(isVision?{x_vision:visionProtocol.proof(input,model.digest,'completed')}:isHumanReply?{x_human_reply:humanReplyProtocol.proof(input,model.digest,'completed')}:{}),usage:photoTurn?.usage||{prompt_tokens:result.prompt_eval_count,completion_tokens:result.eval_count},x_website:{realProvider:true,cloudFallback:false,modelDigest:model.digest,contextLength:context,contextPreserved:!coldStart,coldStart}}));}
   }catch(e){lastFailure={phase,code:["GPU_BUSY", "GPU_LEASE_UNAVAILABLE", "GPU_QUEUE_UNKNOWN", "GPU_RELEASE_UNCERTAIN", "QWEN_COMPLETION_UNCERTAIN", "QWEN_RESPONSE_INVALID", "QWEN_UNAVAILABLE", "RUNNER_NOT_ALREADY_READY", "SIDECAR_DISPOSITION_UNCERTAIN", "SIDECAR_HANDLE_CLOSE_UNCERTAIN", "SIDECAR_HOLD_INVALID", "SIDECAR_HOLD_IO_UNCERTAIN", "SIDECAR_MARKER_CHANGED", "SIDECAR_NATIVE_GUARD_REQUIRED", "SIDECAR_OWNER_CHANGED", "SIDECAR_PRODUCTION_AUTHORITY_MISSING", "SIDECAR_RELEASE_UNCERTAIN", "SIDECAR_RESOURCE_HELD", "SIDECAR_TERMINAL_REQUIRED", "UPSTREAM_BODY_LIMIT", "UPSTREAM_HTTP_FAILED", "UPSTREAM_RESPONSE_INVALID", "UPSTREAM_TIMEOUT", "UPSTREAM_TRANSPORT_FAILED", "UPSTREAM_UNREACHABLE"].includes(e.code)?e.code:'QWEN_UNAVAILABLE',httpStatus:Number.isInteger(e.httpStatus)?e.httpStatus:null,providerCalls:calls,dispatchStarted:started,terminalVerified:terminal,leaseState};if(started&&!terminal)quarantined=true;if(owned&&!terminal){const settled=await owned.send(started?{action:'unknown'}:{action:'not_started'}).catch(__wErr=>{__wLog('media/nativeSidecar.cjs:32',__wErr);return null;});if(settled&&['unknown_held','released_not_started','released_terminal','unavailable'].includes(settled.state))lastFailure.leaseState=settled.state;}if(!res.destroyed){res.writeHead(503,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{code:['GPU_BUSY','RUNNER_NOT_ALREADY_READY','GPU_QUEUE_UNKNOWN','UPSTREAM_UNREACHABLE','UPSTREAM_TIMEOUT','QWEN_RESPONSE_INVALID','VISION_RESPONSE_INVALID','VISION_SUBJECT_UNCLEAR','VISION_SUBJECT_INCOMPATIBLE'].includes(e.code)?e.code:'QWEN_UNAVAILABLE'},...(isVision?{x_vision:visionProtocol.proof(input,model.digest,terminal?'completed':started?'unknown':'not_started')}:isHumanReply?{x_human_reply:humanReplyProtocol.proof(input,model.digest,terminal?'completed':started?'unknown':'not_started'),x_photo_failure:replyGrant?.turnRoute==='new_photo'?{
        phase,lastModelStage,lastChatStatus,
        cause:typeof e.code==='string'&&/^(?:PHOTO|HUMAN_REPLY|WORLD|QWEN|UPSTREAM|VISION|GPU|RUNNER|SIDECAR)_[A-Z0-9_]{1,64}$/.test(e.code)?e.code:null,
        decisionReason:e.photoDecisionReason??null,
        lastRefusal:lastRefusal?{stage:lastRefusal.stage,code:lastRefusal.code}:null
      }:undefined,x_model_failure:modelFailureFor(e,{providerCalled:calls>callsBefore,execution:terminal?'completed':started?'unknown':'not_started'})}:{})}));}}
   finally{if(owned){owned.close();await owned.exit;}}}
 async function handler(req,res){const isHumanReply=req.headers['x-nana-purpose']==='human_reply_v1';let replyGrant=null;const url=new URL(req.url,'https://127.0.0.1'),remote=(req.socket.remoteAddress||'').replace(/^::ffff:/,'');if(!['127.0.0.1','0.0.0.0'].includes(remote)){res.writeHead(403);res.end();return;}
  if(url.pathname!=='/v1/chat/completions'&&url.pathname!=='/provider-health'){if(website&&await website(req,res,url))return;res.writeHead(404);res.end();return;}
  const supplied=req.headers.authorization||'',expected='Bearer '+config.apiKey;if(Buffer.byteLength(supplied)!==Buffer.byteLength(expected)||!crypto.timingSafeEqual(Buffer.from(supplied),Buffer.from(expected))){res.writeHead(401);res.end('{}');return;}
  if(url.pathname==='/provider-health'){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({model:config.model,modelDigest:model.digest,actualApiModelVerified:true,visionAvailable:nativeVision,humanReplyAvailable:nativeReply,visionPurpose:'human_appearance_v1',visionCalls,lastExecution,active:Boolean(active),realCalls:calls,ready:!closing&&!quarantined&&!active,lastFailure,quarantined}));return;}
  if((closing||quarantined||active)&&req.headers['x-nana-purpose']!=='human_appearance_v1'&&!isHumanReply){res.writeHead(503);res.end('{"error":{"code":"QWEN_BUSY"}}');return;}
  if(req.method!=='POST'||url.search){res.writeHead(400);res.end();return;}
  const isVision=req.headers['x-nana-purpose']==='human_appearance_v1';let input;try{if(req.headers['x-nana-purpose']!==undefined&&!isVision&&!isHumanReply||isVision&&!nativeVision||isHumanReply&&!nativeReply)throw failure('INVALID_VISION_REQUEST');const chunks=[];let size=0;for await(const b of req){size+=b.length;if(size>(isVision?7340032:131072))throw failure('CLIENT_BODY_LIMIT');chunks.push(b);}input=(isVision||isHumanReply)?visionProtocol.strictJson(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)),7340032):JSON.parse(Buffer.concat(chunks));if(isVision){visionProtocol.parseRequest(input,config.model);}else if(isHumanReply){humanReplyProtocol.parseRequest(input,config.model);}else if(input.model!==config.model||input.stream!==false||!Array.isArray(input.messages)||input.messages.length<1||input.messages.length>64||input.messages.some(m=>!m||Object.keys(m).sort().join(',')!=='content,role'||!['system','user','assistant'].includes(m.role)||typeof m.content!=='string')||JSON.stringify(input.response_format?.json_schema?.schema)!==JSON.stringify(replySchema)||input.response_format?.type!=='json_schema'||input.response_format?.json_schema?.strict!==true||!Number.isInteger(input.max_tokens)||input.max_tokens<1||input.max_tokens>4096||Object.keys(input).some(k=>!['model','messages','max_tokens','stream','response_format'].includes(k)))throw failure('INVALID_TEXT_REQUEST');}catch{res.writeHead(422);res.end(JSON.stringify({error:{code:isVision?'INVALID_VISION_REQUEST':isHumanReply?'INVALID_HUMAN_REPLY_REQUEST':'INVALID_TEXT_REQUEST'}}));return;}
  if(isVision){try{await authorizeNativeVision(visionAdmission,input.vision_dispatch);}catch{res.writeHead(403,{'Content-Type':'application/json'});res.end('{"error":{"code":"VISION_NATIVE_ADMISSION_REQUIRED"}}');return;}if(closing||quarantined||active){res.writeHead(503,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{code:'GPU_BUSY'},x_vision:visionProtocol.proof(input,model.digest,'not_started')}));return;}}
  if(isHumanReply){try{replyGrant=await authorizeHumanReply(humanReplyAdmission,input.human_reply_dispatch);}catch{res.writeHead(403,{'Content-Type':'application/json'});res.end('{"error":{"code":"HUMAN_REPLY_NATIVE_ADMISSION_REQUIRED"}}');return;}if(closing||quarantined||active){res.writeHead(503,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{code:'GPU_BUSY'},x_human_reply:humanReplyProtocol.proof(input,model.digest,'not_started'),...(replyGrant?.turnRoute==='new_photo'?{x_photo_failure:{phase:'sidecar_admission',cause:closing?'SIDECAR_CLOSING':quarantined?'SIDECAR_QUARANTINED':'SIDECAR_ACTIVE'}}:{})}));return;}}
  // Admission may await the database. Recheck the shared single slot before either modality owns it.
  if(closing||quarantined||active){res.writeHead(503,{'Content-Type':'application/json'});res.end('{"error":{"code":"QWEN_BUSY"}}');return;}
  active=runModel(res,{isVision,isHumanReply,input,replyGrant,modelTimeout:600000});try{await active;}finally{active=null;}
 }
 for(const host of ['127.0.0.1']){const server=https.createServer({cert:config.cert,key:config.key,minVersion:'TLSv1.2'},(q,s)=>handler(q,s).catch(()=>{if(!s.headersSent)s.writeHead(500);s.end();}));await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(11438,host,resolve);});servers.push(server);}
 // OpenAI-primary route (optional). Qwen fallback re-enters runModel in-process under the same dispatch.
 async function runQwenForRoute(qwenInput,grant){
  try{humanReplyProtocol.parseRequest(qwenInput,config.model);}catch{return{status:422,body:{error:{code:'INVALID_HUMAN_REPLY_REQUEST'},x_human_reply:humanReplyProtocol.proof(qwenInput,model.digest,'not_started')}};}
  if(closing||quarantined||active)return{status:503,body:{error:{code:'GPU_BUSY'},x_human_reply:humanReplyProtocol.proof(qwenInput,model.digest,'not_started')}};
  const sink={destroyed:false,status:null,body:null,writeHead(code){this.status=code;},end(b){this.body=b;}};
  active=runModel(sink,{isVision:false,isHumanReply:true,input:qwenInput,replyGrant:grant,modelTimeout:600000});try{await active;}finally{active=null;}
  let body=null;try{body=JSON.parse(sink.body);}catch(__wErr){__wLog('media/nativeSidecar.cjs:54',__wErr);}return{status:sink.status||500,body};
 }
 let proxy=null,routeDigest=null;
 if(route&&route.openai&&nativeReply){try{routeDigest=replyRoute.routeDigest({openaiModel:route.openai.model,qwenModel:config.model,ollamaDigest:model.digest});proxy=createOpenAIReplyProxy({openai:route.openai,routeDigest,routeModel:replyRoute.ROUTE_MODEL,qwenModel:config.model,ollamaDigest:model.digest,runQwen:runQwenForRoute,usage:route.usage,...(route.log?{log:route.log}:{}),...(route.openaiRequest?{openaiRequest:route.openaiRequest}:{})});}catch{proxy=null;routeDigest=null;}}
 async function routeHandler(req,res){const url=new URL(req.url,'https://127.0.0.1'),remote=(req.socket.remoteAddress||'').replace(/^::ffff:/,'');if(remote!=='127.0.0.1'){res.writeHead(403);res.end();return;}
  if(url.pathname!=='/v1/chat/completions'||req.method!=='POST'||url.search){res.writeHead(404);res.end();return;}
  const supplied=req.headers.authorization||'',expected='Bearer '+config.apiKey;if(Buffer.byteLength(supplied)!==Buffer.byteLength(expected)||!crypto.timingSafeEqual(Buffer.from(supplied),Buffer.from(expected))){res.writeHead(401);res.end('{}');return;}
  if(req.headers['x-nana-purpose']!=='human_reply_v1'){res.writeHead(400);res.end();return;}
  let input;try{const chunks=[];let size=0;for await(const b of req){size+=b.length;if(size>131072)throw failure('CLIENT_BODY_LIMIT');chunks.push(b);}input=visionProtocol.strictJson(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)),131072);humanReplyProtocol.parseRequest(input,replyRoute.ROUTE_MODEL);}catch{res.writeHead(422,{'Content-Type':'application/json'});res.end('{"error":{"code":"INVALID_HUMAN_REPLY_REQUEST"}}');return;}
  let grant;try{grant=await authorizeHumanReply(humanReplyAdmission,input.human_reply_dispatch);}catch{res.writeHead(403,{'Content-Type':'application/json'});res.end('{"error":{"code":"HUMAN_REPLY_NATIVE_ADMISSION_REQUIRED"}}');return;}
  const client=new AbortController();res.once('close',()=>{if(!res.writableFinished)client.abort();});
  const out=await proxy.handle(input,grant,client.signal);
  if(!res.destroyed){res.writeHead(out.status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(out.body));}
 }
 if(proxy){const server=https.createServer({cert:config.cert,key:config.key,minVersion:'TLSv1.2'},(q,s)=>routeHandler(q,s).catch(()=>{if(!s.headersSent)s.writeHead(500);s.end();}));try{await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(replyRoute.ROUTE_PORT,'127.0.0.1',resolve);});servers.push(server);}catch{proxy.close();proxy=null;routeDigest=null;}}
 return{endpoint:'https://127.0.0.1:11438/v1/chat/completions',routeEnabled:Boolean(proxy),routeEndpoint:proxy?replyRoute.ROUTE_ENDPOINT:null,routeModel:proxy?replyRoute.ROUTE_MODEL:null,routeDigest:proxy?routeDigest:null,visionPurpose:'human_appearance_v1',visionAvailable:nativeVision,model:config.model,modelDigest:model.digest,inspect:()=>({realCalls:calls,visionCalls,textCalls:calls-visionCalls,visionNativeAdmissionRequired:true,visionCapabilityVerified:false,active:Boolean(active),quarantined,lastFailure,lastExecution,route:proxy?proxy.inspect():null}),async close(){closing=true;proxy?.close();await Promise.all(servers.map(s=>new Promise(r=>s.close(r))));if(active)await active;}};
}
module.exports={createSidecar,requestJson};
