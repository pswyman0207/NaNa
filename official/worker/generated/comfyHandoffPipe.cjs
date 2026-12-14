"use strict";
// Candidate only: correlated private IPC; a timeout requests cancellation, never proves no effect.
const {performance}=require('node:perf_hooks');
const fail=code=>Object.assign(Error(code),{code,execution:'unknown'});
function createHandoffPipe(child){
 let sequence=0,buffer=Buffer.alloc(0),bytes=0,ended=false,invalid=false,protocolFailed=false,deadline=null,timer=null,cancelPromise=null,setupStarted=null,deadlineConfirmed=false,closing=false,cancelRequested=false;
 const pending=new Map();
 function refuse(code){if(code!=='COMFY_HANDOFF_HELPER_EXITED')protocolFailed=true;invalid=true;for(const {reject,timer} of pending.values()){clearTimeout(timer);reject(fail(code));}pending.clear();}
 child.stdin.on('error',()=>refuse('COMFY_HANDOFF_PIPE_UNKNOWN'));
 child.stdout.on('data',chunk=>{
  bytes+=chunk.length;if(bytes>65536)return refuse('COMFY_HANDOFF_PIPE_LIMIT');
  buffer=Buffer.concat([buffer,chunk]);if(buffer.length>8192&&!buffer.includes(10))return refuse('COMFY_HANDOFF_PIPE_LIMIT');
  while(buffer.includes(10)){
   const i=buffer.indexOf(10),line=buffer.subarray(0,i);buffer=buffer.subarray(i+1);
   try{if(line.length>8192)throw Error();const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(line));if(!value||Array.isArray(value)||!Number.isSafeInteger(value.requestId))throw Error();
    const waiter=pending.get(value.requestId);if(!waiter)throw Error();pending.delete(value.requestId);clearTimeout(waiter.timer);waiter.resolve(value);
   }catch{refuse('COMFY_HANDOFF_PIPE_PROTOCOL_UNKNOWN');}
  }
 });
 const exit=new Promise(resolve=>{
  child.once('error',()=>refuse('COMFY_HANDOFF_HELPER_UNKNOWN'));
  child.once('close',code=>{if(pending.size>0||buffer.length>0)protocolFailed=true;ended=true;if(timer)clearTimeout(timer);refuse('COMFY_HANDOFF_HELPER_EXITED');resolve(code);});
 });
 function request(action,fields={}){
  if(action==='cancel'&&cancelPromise)return cancelPromise;
  if(ended||invalid||closing)return Promise.reject(fail('COMFY_HANDOFF_PIPE_UNAVAILABLE'));
  if(!['setup','publish_database_prepared','dispatch_publish','dispatch_continue','cancel','terminal','unknown','not_started'].includes(action)||!fields||Array.isArray(fields)||Object.hasOwn(fields,'action')||Object.hasOwn(fields,'requestId'))return Promise.reject(fail('COMFY_HANDOFF_PIPE_REQUEST_INVALID'));
  if(action==='setup'){if(setupStarted!==null||!Number.isSafeInteger(fields.budgetMs)||fields.budgetMs<1||fields.budgetMs>90000)return Promise.reject(fail('COMFY_HANDOFF_SETUP_INVALID'));setupStarted=performance.now();deadline=setupStarted+fields.budgetMs;timer=setTimeout(()=>{cancel().catch(()=>{});},fields.budgetMs);}
  if(action==='cancel')cancelRequested=true;
  if(['publish_database_prepared','dispatch_publish','dispatch_continue'].includes(action)&&(cancelRequested||!deadlineConfirmed||deadline===null||performance.now()>=deadline))return Promise.reject(fail('COMFY_HANDOFF_CANCEL_PENDING'));
  const requestId=++sequence;
  const promise=new Promise((resolve,reject)=>{const remaining=['cancel','terminal','unknown','not_started'].includes(action)?30000:Math.max(1,(deadline??performance.now())-performance.now());const timer=setTimeout(()=>{protocolFailed=true;reject(fail('COMFY_HANDOFF_REPLY_TIMEOUT_UNKNOWN'));},remaining);pending.set(requestId,{resolve,reject,timer});});
  try{const wire=JSON.stringify({...fields,action,requestId});if(Buffer.byteLength(wire+'\n')>(action==='publish_database_prepared'?65536:8192))throw Error();child.stdin.write(wire+'\n');}
  catch{refuse('COMFY_HANDOFF_PIPE_WRITE_UNKNOWN');}
  if(action==='cancel'){cancelPromise=promise;promise.catch(()=>{});}
  return promise;
 }
 function cancel(){return request('cancel');}
 function setDeadline(reply){
  if(deadlineConfirmed||setupStarted===null||typeof reply.deadlineTickMs!=='string'||!/^\d{1,20}$/.test(reply.deadlineTickMs)||!Number.isSafeInteger(reply.remainingMs)||reply.remainingMs<1||reply.remainingMs>90000)throw fail('COMFY_HANDOFF_DEADLINE_INVALID');
  deadlineConfirmed=true;deadline=Math.min(deadline,setupStarted+reply.remainingMs);
  if(timer)clearTimeout(timer);timer=setTimeout(()=>{cancel().catch(()=>{});},Math.max(1,deadline-performance.now()));
 }

 return Object.freeze({request,cancel,setDeadline,remainingMs:()=>deadline===null?0:Math.max(0,Math.floor(deadline-performance.now())),
  inspect:()=>({ended,invalid,protocolFailed,pending:pending.size,cancelRequested,closing}),
  bindCancellation(signal){if(!signal)return()=>{};if(typeof signal.addEventListener!=='function')throw fail('COMFY_HANDOFF_SIGNAL_INVALID');const abort=()=>{cancel().catch(()=>{});};signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();return()=>signal.removeEventListener('abort',abort);},
  end(){closing=true;if(timer)clearTimeout(timer);child.stdin.end();return new Promise((resolve,reject)=>{const t=setTimeout(()=>{protocolFailed=true;reject(fail('COMFY_HANDOFF_EXIT_TIMEOUT_UNKNOWN'));},30000);exit.then(code=>{clearTimeout(t);resolve(code);});});},exit});
}
module.exports={createHandoffPipe};
