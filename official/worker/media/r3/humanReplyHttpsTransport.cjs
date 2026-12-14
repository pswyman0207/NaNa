'use strict';const {logCaught:__wLog}=require('../../errorTaxonomy.cjs');
const https=require('node:https'),tls=require('node:tls'),{isIP}=require('node:net'),{X509Certificate}=require('node:crypto');
const {modelFailure}=require('../../vendor/wa-routing-review/source/websiteModelDiagnostics');
const registry=new WeakMap(),exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const configError=()=>Object.assign(Error('LOCAL_QWEN_TRANSPORT_REQUIRED'),{code:'LOCAL_QWEN_TRANSPORT_REQUIRED'});
function createHumanReplyHttpsTransport({endpoint,timeoutMs,tls:trust={}}={}){
 let target;try{target=new URL(endpoint);}catch{throw configError();}
 const host=target.hostname.replace(/^\[|\]$/g,''),parts=host.split('.').map(Number),local=isIP(host)===6?host==='::1':isIP(host)===4&&(parts[0]===127||parts[0]===10||parts[0]===172&&parts[1]>=16&&parts[1]<=31||parts[0]===192&&parts[1]===168);
 if(!local||target.protocol!=='https:'||target.href!==endpoint||target.username||target.password||target.search||target.hash||target.pathname==='/'||/%|\\/.test(endpoint)||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>120000||!trust||typeof trust!=='object'||Array.isArray(trust)||Object.keys(trust).some(k=>k!=='caPem'))throw configError();
 let ca;if(trust.caPem!==undefined){ca=trust.caPem;if(typeof ca!=='string'||Buffer.byteLength(ca)>65536)throw configError();const certs=ca.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);if(!certs?.length||ca.replace(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g,'').trim())throw configError();try{for(const cert of certs)if(!new X509Certificate(cert).ca)throw configError();}catch{throw configError();}}
 const operations=new Set();let closing=false;
 async function waitForLocalQuiescence(){while(operations.size)await Promise.all([...operations].map(op=>op.settled));}
 function assertRequest(url,options){if(closing||!validRequest(url,options))throw modelFailure('QWEN_TRANSPORT_FAILED');}
 function validRequest(url,options){return !(
  url!==endpoint||!exact(options,['method','headers','body','signal','redirect'])||options.method!=='POST'||options.redirect!=='error'||!exact(options.headers,['Content-Type','Authorization','X-Nana-Purpose'])||options.headers['X-Nana-Purpose']!=='human_reply_v1'||options.headers['Content-Type']!=='application/json'||typeof options.headers.Authorization!=='string'||!/^Bearer [A-Za-z0-9._~+\/-]{8,8192}={0,2}$/.test(options.headers.Authorization)||typeof options.body!=='string'||Buffer.byteLength(options.body)>131072||!(options.signal instanceof AbortSignal)||operations.size);}
 function fetch(url,options){
  if(closing)return Promise.reject(modelFailure('QWEN_CLOSED'));
  if(!validRequest(url,options))return Promise.reject(modelFailure('QWEN_TRANSPORT_FAILED'));
  const {signal,body}=options;if(signal.aborted)return Promise.reject(modelFailure('QWEN_CLOSED'));
  return new Promise((resolve,reject)=>{
   let request,response,socket,agent,timer,controller,requestClosed=false,responseClosed=false,socketClosed=false,bodySettled=true,headersReturned=false,terminal=false,cleaned=false,bytes=0,phase='headers',httpStatus=null,resolveSettlement;
   const started=performance.now(),settled=new Promise(r=>resolveSettlement=r),safe=code=>modelFailure(code,{phase,httpStatus,elapsedMs:Math.min(120000,Math.max(0,Math.round(performance.now()-started)))});
   const op={settled,abort:()=>fail(safe('QWEN_CLOSED'))};operations.add(op);
   function finish(){if(cleaned||!requestClosed||response&&!responseClosed||socket&&!socketClosed||!bodySettled)return;cleaned=true;clearTimeout(timer);signal.removeEventListener('abort',onAbort);agent?.destroy();operations.delete(op);resolveSettlement();}
   function errorBody(error){if(bodySettled)return;bodySettled=true;try{controller?.error(error);}catch(__wErr){__wLog('media/r3/humanReplyHttpsTransport.cjs:25',__wErr);}finish();}
   function fail(error){if(!terminal){terminal=true;if(!headersReturned)reject(error);else errorBody(error);}request?.destroy();response?.destroy();socket?.destroy();agent?.destroy();if(!request)requestClosed=true;finish();}
   function onAbort(){fail(safe('QWEN_CLOSED'));}
   signal.addEventListener('abort',onAbort,{once:true});timer=setTimeout(()=>fail(safe('QWEN_TIMEOUT')),timeoutMs);
   try{
    agent=new https.Agent({keepAlive:false,maxSockets:1,maxFreeSockets:0,proxyEnv:{}});
    request=https.request(target,{method:'POST',agent,rejectUnauthorized:true,checkServerIdentity:(unused,cert)=>tls.checkServerIdentity(host,cert),servername:'',minVersion:'TLSv1.2',ALPNProtocols:['http/1.1'],...(ca===undefined?{}:{ca}),maxHeaderSize:16384,insecureHTTPParser:false,headers:{'Content-Type':'application/json',Authorization:options.headers.Authorization,'X-Nana-Purpose':'human_reply_v1','Content-Length':Buffer.byteLength(body),Connection:'close','Accept-Encoding':'identity'}});
    request.on('error',()=>fail(safe('QWEN_TRANSPORT_FAILED')));
    request.on('socket',s=>{socket=s;s.on('error',()=>{});s.once('close',()=>{socketClosed=true;finish();});if(terminal||closing||signal.aborted)s.destroy();});
    request.once('close',()=>{requestClosed=true;if(!response&&!terminal)fail(safe('QWEN_TRANSPORT_FAILED'));finish();});
    request.once('upgrade',()=>fail(safe('QWEN_HTTP_ERROR')));
    request.once('response',res=>{
     response=res;httpStatus=res.statusCode;res.pause();res.on('error',()=>fail(safe('QWEN_TRANSPORT_FAILED')));res.once('close',()=>{responseClosed=true;if(!res.complete&&!terminal)fail(safe('QWEN_TRANSPORT_FAILED'));finish();});
     if(terminal||closing||signal.aborted){res.destroy();return;}
     if(res.headers['content-encoding']!==undefined&&res.headers['content-encoding']!=='identity')return fail(safe('QWEN_RESPONSE_INVALID'));
     if(Number(res.headers['content-length'])>1048576){phase='body';return fail(safe('QWEN_RESPONSE_LIMIT'));}
     bodySettled=false;
     const stream=new ReadableStream({start(c){controller=c;res.on('data',chunk=>{res.pause();if(terminal)return;bytes+=chunk.byteLength;if(bytes>1048576){phase='body';return fail(safe('QWEN_RESPONSE_LIMIT'));}c.enqueue(new Uint8Array(chunk));});res.once('end',()=>{if(!res.complete)return fail(safe('QWEN_TRANSPORT_FAILED'));if(!terminal){bodySettled=true;try{c.close();}catch(__wErr){__wLog('media/r3/humanReplyHttpsTransport.cjs:42',__wErr);}finish();}});},pull(){if(!terminal)res.resume();},cancel(){bodySettled=true;terminal=true;request.destroy();res.destroy();socket?.destroy();agent.destroy();finish();return settled;}},{highWaterMark:1});
     phase='body';headersReturned=true;resolve(Object.freeze({status:httpStatus,ok:httpStatus>=200&&httpStatus<300,body:stream}));
    });
    if(closing||signal.aborted)onAbort();else request.end(body);
   }catch{fail(safe('QWEN_TRANSPORT_FAILED'));}
  });
 }
 const transport=Object.freeze({kind:'human_reply_https_transport',assertRequest,fetch,hasPendingLocalWork:()=>operations.size>0,waitForLocalQuiescence,close(){closing=true;for(const op of operations)op.abort();return waitForLocalQuiescence();},inspect:()=>Object.freeze({kind:'human_reply_https_transport',closing,activeLocalRequests:operations.size,remoteQuiescenceProven:false})});registry.set(transport,{endpoint,timeoutMs});return transport;
}
module.exports={createHumanReplyHttpsTransport,isHumanReplyHttpsTransport:x=>registry.has(x),matchesHumanReplyHttpsTarget:(x,endpoint,timeoutMs)=>registry.get(x)?.endpoint===endpoint&&registry.get(x)?.timeoutMs===timeoutMs};
