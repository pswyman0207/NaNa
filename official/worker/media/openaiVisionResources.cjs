'use strict';const {logCaught:__wLog}=require('../errorTaxonomy.cjs');
const https=require('node:https');
const {createOpenAIVisionAdapter,MODEL,MODEL_DIGEST,isProviderAuthorizationFailure}=require('./openaiVisionAdapter.cjs');
const resources=new WeakSet(),fail=c=>Object.assign(Error(c),{code:c});
function modelAccess(apiKey){return new Promise(resolve=>{let finished=false;const done=v=>{if(!finished){finished=true;clearTimeout(timer);resolve(v);}};let timer,req;
 try{req=https.request({hostname:'api.openai.com',servername:'api.openai.com',port:443,path:'/v1/models/'+MODEL,method:'GET',agent:false,rejectUnauthorized:true,minVersion:'TLSv1.2',headers:{Authorization:'Bearer '+apiKey,'Accept-Encoding':'identity'}},res=>{const chunks=[];let size=0;res.on('data',b=>{size+=b.length;if(size>32768){res.destroy();done(false);return;}chunks.push(b);});res.on('end',()=>{let value;try{value=JSON.parse(Buffer.concat(chunks));}catch(__wErr){__wLog('media/openaiVisionResources.cjs:6',__wErr);}done(res.statusCode===200&&value?.id===MODEL&&value?.object==='model');});res.on('error',()=>done(false));});}catch{done(false);return;}
 timer=setTimeout(()=>{req.destroy();done(false);},10000);req.on('error',()=>done(false));req.end();
});}
function createOpenAIVisionResources({openai,usage,checkModelAccess=modelAccess}={}){
 if(typeof openai?.apiKey!=='string'||typeof usage?.reserve!=='function'||typeof usage?.settle!=='function')throw fail('VISION_NOT_CONFIGURED');
 const credential=Object.freeze({...openai,allowlistAccountHashes:Object.freeze([...(openai.allowlistAccountHashes||[])])});
 let closed=false,accessVerified=false,initializing=null;const adapters=new Set();
 const resource=Object.freeze({model:MODEL,modelDigest:MODEL_DIGEST,
  async initialize(){if(closed)return false;if(!initializing)initializing=(async()=>{const anyOwner=credential.allowAllAccounts===true||credential.allowlistAccountHashes.length>0;if(!anyOwner)return false;accessVerified=await checkModelAccess(credential.apiKey)===true;return accessVerified;})();return initializing;},
  createAdapter({authority,claim}){if(closed||!accessVerified)throw fail('VISION_NOT_CONFIGURED');const raw=createOpenAIVisionAdapter({authority,claim,openai:credential,usage,timeoutMs:Math.min(120000,Math.max(5000,credential.attemptTimeoutMs||30000))});const adapter=input=>raw(input).catch(e=>{if(isProviderAuthorizationFailure(e))accessVerified=false;throw e;});adapter.close=async()=>{try{await raw.close();}finally{adapters.delete(adapter);}};adapter.waitForLocalQuiescence=raw.waitForLocalQuiescence;adapter.hasPendingLocalWork=raw.hasPendingLocalWork;Object.freeze(adapter);adapters.add(adapter);return adapter;},
  inspect:()=>({configured:true,provider:'openai',model:MODEL,accessVerified,ready:!closed&&accessVerified,closed,modelIdentityKind:'api_model_specification',realVisionOutcomeVerified:false}),
  async close(){closed=true;const done=await Promise.allSettled([...adapters].map(a=>a.close()));if(done.some(x=>x.status==='rejected'))throw fail('VISION_TRANSPORT_FAILED');}
 });resources.add(resource);return resource;
}
module.exports={createOpenAIVisionResources,isOpenAIVisionResources:x=>resources.has(x)};
