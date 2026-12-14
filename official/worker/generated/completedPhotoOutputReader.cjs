"use strict";
// Read-only bytes recovery. This module never creates a send artifact or authority.
const {createHash}=require('node:crypto');
const fail=()=>Object.assign(Error('GENERATED_RECOVERED_OUTPUT_UNCONFIRMED'),{code:'GENERATED_RECOVERED_OUTPUT_UNCONFIRMED'});
const sha=x=>createHash('sha256').update(x).digest('hex');
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const canonical=x=>JSON.stringify(x&&typeof x==='object'?Array.isArray(x)?x.map(v=>JSON.parse(canonical(v))):Object.fromEntries(Object.keys(x).sort().map(k=>[k,JSON.parse(canonical(x[k]))])):x);
function createCompletedPhotoOutputReader({fetchFn=fetch}={}){
 if(typeof fetchFn!=='function')throw fail();
 return async function read({terminal,signal}={}){
  const t=structuredClone(terminal);
  if(t?.purpose!=='website_comfy_owned_terminal_v1'||t.completed!==true||t.status!=='success'||!uuid(t.generationId)||t.promptId!==t.generationId||!hex(t.workflowHash)||!hex(t.graphHash)||!hex(t.contentHash)||!Number.isSafeInteger(t.byteLength)||t.byteLength<1||t.byteLength>5242880||!['image/png','image/jpeg'].includes(t.mime))throw fail();
  const stop=new AbortController(),onAbort=()=>stop.abort();let image=null;
  signal?.addEventListener('abort',onAbort,{once:true});if(signal?.aborted)stop.abort();
  const timer=setTimeout(()=>stop.abort(),15000);
  async function get(route,cap){
   if(stop.signal.aborted)throw fail();
   const r=await fetchFn('http://127.0.0.1:8188'+route,{method:'GET',redirect:'error',signal:stop.signal});
   if(!r.ok||!r.body?.getReader)throw fail();
   const reader=r.body.getReader(),chunks=[];let size=0;
   try{for(;;){if(stop.signal.aborted)throw fail();const v=await reader.read();if(v.done)break;size+=v.value.byteLength;if(size>cap)throw fail();chunks.push(Buffer.from(v.value));}if(stop.signal.aborted)throw fail();return Buffer.concat(chunks);}
   finally{try{await reader.cancel();}catch{}reader.releaseLock();for(const b of chunks)b.fill(0);}
  }
  try{
   const raw=await get('/history/'+encodeURIComponent(t.promptId),1048576);let history;
   try{history=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}finally{raw.fill(0);}
   const job=history?.[t.promptId],prompt=job?.prompt;
   if(!plain(job)||job.status?.status_str!=='success'||job.status?.completed!==true||!Array.isArray(prompt)||prompt[1]!==t.promptId||!plain(prompt[2])||sha(Buffer.from(canonical(prompt[2])))!==t.graphHash||prompt[2]['8']?.class_type!=='SaveImage'||prompt[2]['8']?.inputs?.filename_prefix!=='NANA_WEBSITE_'+t.generationId)throw fail();
   const outputs=job.outputs?.['8']?.images;
   if(!Array.isArray(outputs)||outputs.length!==1||!plain(outputs[0]))throw fail();
   const out=outputs[0];
   if(out.type!=='output'||(out.subfolder??'')!==''||typeof out.filename!=='string'||out.filename.length>200||!new RegExp('^NANA_WEBSITE_'+t.generationId+'_[A-Za-z0-9_-]+\\.(png|jpg|jpeg)$').test(out.filename))throw fail();
   image=await get('/view?'+new URLSearchParams({filename:out.filename,subfolder:'',type:'output'}),5242880);
   const mime=image.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':image[0]===255&&image[1]===216&&image[2]===255?'image/jpeg':null;
   if(image.length!==t.byteLength||mime!==t.mime||sha(image)!==t.contentHash||stop.signal.aborted)throw fail();
   const result=image;image=null;return result;
  }catch{throw fail();}finally{image?.fill(0);clearTimeout(timer);signal?.removeEventListener('abort',onAbort);}
 };
}
module.exports={createCompletedPhotoOutputReader};
