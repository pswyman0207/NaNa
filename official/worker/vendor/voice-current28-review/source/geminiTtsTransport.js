'use strict';
const https=require('node:https'),tls=require('node:tls');
const {URL:ENDPOINT}=require('../../gemini-tts-adapter-review/source/geminiTtsRequest');
// VOICE-WA-03 v7 nocap: response bound = base64 of the 512 s provider-max WAV + 1 MiB JSON envelope (was own 3 MiB ~ 30 s). See audioArtifact.js.
const {TTS_MAX_RESPONSE_BYTES}=require('../../gemini-tts-adapter-review/source/audioArtifact');
const real=new WeakSet(),fixtures=new WeakSet(),fail=code=>Object.assign(Error(code),{code});
function createGeminiTtsHttpsTransport(){
 const active=new Set();let closed=false;
 // VOICE-WA-03 t336u/PM: allow parallel up to Gemini Tier2 readback rpm (1000), not serial one-at-a-time.
 const MAX_IN_FLIGHT=1000;
 function request({url,body,apiKey,signal}){
  if(closed||url!==ENDPOINT||typeof body!=='string'||Buffer.byteLength(body)>20000000/*v6 nocap: Gemini 20 MB request*/||!require('./keyFormat').isCredentialText(apiKey)||!(signal instanceof AbortSignal)||signal.aborted||active.size>=MAX_IN_FLIGHT)throw fail('TTS_TRANSPORT_UNAVAILABLE');
  let resolveDrain;const drained=new Promise(r=>resolveDrain=r),record={drained,abort:null};active.add(record);
  return new Promise((resolve,reject)=>{
   let req,res,socket,agent,reqClosed=false,resClosed=true,socketClosed=true,ended=false,error=null,total=0;const chunks=[];
   const finish=()=>{if(!reqClosed||!resClosed||!socketClosed)return;active.delete(record);signal.removeEventListener('abort',abort);agent?.destroy();resolveDrain();if(error)reject(error);else if(ended)resolve({status:res.statusCode,body:Buffer.concat(chunks)});else reject(fail('TTS_TRANSPORT_FAILED'));};
   const abort=()=>stop(fail('TTS_TRANSPORT_ABORTED'));
   function stop(e){error??=e;req?.destroy();res?.destroy();socket?.destroy();agent?.destroy();if(!req)reqClosed=true;finish();}
   record.abort=abort;signal.addEventListener('abort',abort,{once:true});
   try{
    agent=new https.Agent({keepAlive:false,maxSockets:1,proxyEnv:{}});
    req=https.request(ENDPOINT,{method:'POST',agent,rejectUnauthorized:true,checkServerIdentity:(host,cert)=>tls.checkServerIdentity(host,cert),minVersion:'TLSv1.2',maxHeaderSize:16384,headers:{'Content-Type':'application/json','x-goog-api-key':apiKey,'Content-Length':Buffer.byteLength(body),'Accept-Encoding':'identity',Connection:'close'}},response=>{
     res=response;resClosed=false;res.on('error',()=>stop(fail('TTS_TRANSPORT_FAILED')));res.once('close',()=>{resClosed=true;if(!res.complete)error??=fail('TTS_TRANSPORT_FAILED');finish();});
     if(res.headers['content-encoding']!==undefined&&res.headers['content-encoding']!=='identity')return stop(fail('TTS_RESPONSE_INVALID'));
     if(Number(res.headers['content-length'])>TTS_MAX_RESPONSE_BYTES)return stop(fail('TTS_RESPONSE_LIMIT'));
     res.on('data',b=>{total+=b.length;if(total>TTS_MAX_RESPONSE_BYTES)return stop(fail('TTS_RESPONSE_LIMIT'));chunks.push(b);});res.once('end',()=>{ended=true;finish();});
    });
    req.on('error',()=>stop(fail('TTS_TRANSPORT_FAILED')));req.once('close',()=>{reqClosed=true;finish();});req.on('socket',s=>{socket=s;socketClosed=false;s.on('error',()=>{});s.once('close',()=>{socketClosed=true;finish();});if(signal.aborted||closed)abort();});req.once('upgrade',()=>stop(fail('TTS_HTTP_INVALID')));if(signal.aborted||closed)abort();else req.end(body);
   }catch{stop(fail('TTS_TRANSPORT_FAILED'));}
  });
 }
 const transport=Object.freeze({request,inspect:()=>({activeLocalRequests:active.size,closed,remoteQuiescenceVerified:false}),async close(){closed=true;for(const x of active)x.abort?.();await Promise.all([...active].map(x=>x.drained));}});real.add(transport);return transport;
}
function createIsolatedTtsTransport(handler){if(typeof handler!=='function')throw fail('TTS_FIXTURE_REQUIRED');const pending=new Set();let closed=false;const transport=Object.freeze({request(input){if(closed)throw fail('TTS_TRANSPORT_UNAVAILABLE');const task=Promise.resolve().then(()=>handler(input));pending.add(task);task.then(()=>pending.delete(task),()=>pending.delete(task));return task;},inspect:()=>({activeLocalRequests:pending.size,closed,synthetic:true}),async close(){closed=true;await Promise.allSettled([...pending]);}});fixtures.add(transport);return transport;}
module.exports={createGeminiTtsHttpsTransport,createIsolatedTtsTransport,isRealTtsTransport:x=>real.has(x),isFixtureTtsTransport:x=>fixtures.has(x),TTS_TRANSPORT_MAX_IN_FLIGHT:1000};
