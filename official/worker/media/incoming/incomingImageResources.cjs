'use strict';
const {createIncomingImageRuntime}=require('./incomingImageRuntime.cjs'),{createConversationImageDecoder}=require('./conversationImageDecoder.cjs');
function createIncomingImageResources({openai,usage,providerReady,pythonExecutable,pythonSha256,decoderVersion,decoderConcurrency=2}={}){
 const decoder=createConversationImageDecoder({pythonExecutable,pythonSha256,decoderVersion,maxConcurrent:decoderConcurrency}),peers=new Set();let closed=false;
 return Object.freeze({createPeer(input){if(closed)throw Object.assign(Error('WA_IMAGE_NOT_CONFIGURED'),{code:'WA_IMAGE_NOT_CONFIGURED'});const peer=createIncomingImageRuntime({...input,openai,usage,providerReady:()=>!closed&&providerReady()===true,decoder});peers.add(peer);return peer;},inspect:()=>({ready:!closed&&providerReady()===true,purpose:'wa_incoming_image_v1',closed}),async close(){closed=true;const done=await Promise.allSettled([...peers].map(p=>p.close()));await decoder.close();if(done.some(x=>x.status==='rejected'))throw Object.assign(Error('WA_IMAGE_CLEANUP_UNKNOWN'),{code:'WA_IMAGE_CLEANUP_UNKNOWN'});}});
}
module.exports={createIncomingImageResources};
