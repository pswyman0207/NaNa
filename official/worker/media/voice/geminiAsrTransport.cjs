'use strict';
// VOICE-WA-03: HTTPS transport pinned to one Gemini generateContent endpoint for voice-note transcription.
// Mirrors the TTS transport: no proxy env, TLS >= 1.2, identity encoding, bounded request/response, abort on deadline.
// The API key is only ever placed in the x-goog-api-key header; it is never logged or returned.
const https=require('node:https'),tls=require('node:tls');
const ASR_MODEL='gemini-3.8-flash',ASR_ENDPOINT='https://generativelanguage.googleapis.com/v1beta/models/'+ASR_MODEL+':generateContent';
// v6 nocap: request bound = Gemini official 20 MB total request (providerLimits); response byte cap removed (no official number;
// the response is already bounded by the model's 65,536 output-token limit).
const {GEMINI_REQUEST_MAX_BYTES}=require('./providerLimits.cjs');
const fail=c=>Object.assign(Error(c),{code:c}),MAX_BODY=GEMINI_REQUEST_MAX_BYTES;
function createGeminiAsrHttpsTransport(){
 const active=new Set();let closed=false;
 function request({url,body,apiKey,signal}){
  if(closed||url!==ASR_ENDPOINT||typeof body!=='string'||Buffer.byteLength(body)>MAX_BODY||!require('../../vendor/voice-current28-review/source/keyFormat').isCredentialText(apiKey)||!(signal instanceof AbortSignal)||signal.aborted)return Promise.reject(fail('ASR_TRANSPORT_UNAVAILABLE'));
  let resolveDrain;const drained=new Promise(r=>resolveDrain=r),record={drained,abort:null};active.add(record);
  return new Promise((resolve,reject)=>{
   let req,res,socket,agent,reqClosed=false,resClosed=true,socketClosed=true,ended=false,error=null,total=0,sent=false;const chunks=[];
   const finish=()=>{if(!reqClosed||!resClosed||!socketClosed)return;active.delete(record);signal.removeEventListener('abort',abort);agent?.destroy();resolveDrain();if(error){error.requestSent=sent;reject(error);}else if(ended)resolve({status:res.statusCode,body:Buffer.concat(chunks)});else reject(Object.assign(fail('ASR_TRANSPORT_FAILED'),{requestSent:sent}));};
   const abort=()=>stop(fail('ASR_TIMEOUT'));
   function stop(e){error??=e;req?.destroy();res?.destroy();socket?.destroy();agent?.destroy();if(!req)reqClosed=true;finish();}
   record.abort=abort;signal.addEventListener('abort',abort,{once:true});
   try{
    agent=new https.Agent({keepAlive:false,maxSockets:1,proxyEnv:{}});
    req=https.request(ASR_ENDPOINT,{method:'POST',agent,rejectUnauthorized:true,checkServerIdentity:(host,cert)=>tls.checkServerIdentity(host,cert),minVersion:'TLSv1.2',maxHeaderSize:16384,headers:{'Content-Type':'application/json','x-goog-api-key':apiKey,'Content-Length':Buffer.byteLength(body),'Accept-Encoding':'identity',Connection:'close'}},response=>{
     res=response;resClosed=false;res.on('error',()=>stop(fail('ASR_TRANSPORT_FAILED')));res.once('close',()=>{resClosed=true;if(!res.complete)error??=fail('ASR_TRANSPORT_FAILED');finish();});
     if(res.headers['content-encoding']!==undefined&&res.headers['content-encoding']!=='identity')return stop(fail('ASR_RESPONSE_INVALID'));
     res.on('data',b=>{total+=b.length;chunks.push(b);});res.once('end',()=>{ended=true;finish();});
    });
    req.on('error',()=>stop(fail('ASR_TRANSPORT_FAILED')));req.once('close',()=>{reqClosed=true;finish();});req.on('socket',s=>{socket=s;socketClosed=false;s.on('error',()=>{});s.once('close',()=>{socketClosed=true;finish();});if(signal.aborted||closed)abort();});req.once('upgrade',()=>stop(fail('ASR_HTTP_INVALID')));
    if(signal.aborted||closed)abort();else{sent=true;req.end(body);}
   }catch{stop(fail('ASR_TRANSPORT_FAILED'));}
  });
 }
 return Object.freeze({request,inspect:()=>({activeLocalRequests:active.size,closed}),async close(){closed=true;for(const x of active)x.abort?.();await Promise.all([...active].map(x=>x.drained));}});
}
module.exports={createGeminiAsrHttpsTransport,ASR_MODEL,ASR_ENDPOINT,MAX_BODY};
