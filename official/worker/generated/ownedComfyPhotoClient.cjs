'use strict';
// Derived from pinned private NaNa comfyImageProvider.js. No private prompts,
// workflow file reads, environment defaults, journal, fallback or second submit.
const {createHash}=require('node:crypto');
const fail=(code,execution)=>Object.assign(Error(code),{code,execution});
const hash=b=>createHash('sha256').update(b).digest('hex');
const token=x=>typeof x==='string'&&/^[a-f0-9-]{36}$/.test(x);
const plain=x=>x&&typeof x==='object'&&!Array.isArray(x);
const canonical=x=>JSON.stringify(x&&typeof x==='object'?Array.isArray(x)?x.map(v=>JSON.parse(canonical(v))):Object.fromEntries(Object.keys(x).sort().map(k=>[k,JSON.parse(canonical(x[k]))])):x);
function createOwnedComfyPhotoClient({workflow,workflowHash,fetchFn=fetch,timeoutMs=90000,pollMs=250,clock=Date.now,pause=ms=>new Promise(r=>setTimeout(r,ms))}={}){
 let template;try{template=plain(workflow)?JSON.parse(canonical(workflow)):null;}catch{throw fail('GENERATED_WORKFLOW_REQUIRED','not_started');}
 if(!template||hash(Buffer.from(canonical(template)))!==workflowHash||template['4']?.class_type!=='TextEncodeQwenImage21'||template['6']?.class_type!=='KSampler'||template['8']?.class_type!=='SaveImage'||template['10']?.class_type!=='LoadImage'||typeof fetchFn!=='function'||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>600000||!Number.isInteger(pollMs)||pollMs<1)throw fail('GENERATED_WORKFLOW_REQUIRED','not_started');
 // Existing local Comfy protocol, confined to the same-machine internal listener.
 // No endpoint/provider/key supplied by a member or returned by an upstream body.
 const base='http://127.0.0.1:8188';let closed=false,active=null,activeCancellation=null;
 async function run({dispatchId,prompt,negativePrompt,referenceBytes,referenceHash,referenceMime,seed,authority,signal,wireReference=true,inputMode='selected_reference'}){
  const ownedReference=Buffer.isBuffer(referenceBytes)?Buffer.from(referenceBytes):null;
  const referenceFree=inputMode==='object_without_reference_v1';
  const validInput=referenceFree
   ?wireReference===false&&referenceBytes===null&&referenceHash===null&&referenceMime===null
   :inputMode==='selected_reference'&&ownedReference&&ownedReference.length>0&&ownedReference.length<=5242880&&hash(ownedReference)===referenceHash&&['image/png','image/jpeg','image/webp'].includes(referenceMime);
  if(closed||active||!token(dispatchId)||typeof prompt!=='string'||!prompt.trim()||prompt.length>8000||!prompt.isWellFormed()||!validInput||!Number.isSafeInteger(seed)||seed<0||!authority||['beforeSubmit','submitted','terminal','unknown','notStarted','remainingMs','cancel'].some(k=>typeof authority[k]!=='function')){ownedReference?.fill(0);throw fail('GENERATED_OWNED_DISPATCH_REQUIRED','not_started');}
  let admitted=false,submitting=false,nativeAdmissionStarted=false,terminal=false,promptId=null,graphHash=null;const started=clock();
  const stop=new AbortController();let cancellationRequested=false;
  const cancelNative=()=>{if(cancellationRequested)return;cancellationRequested=true;stop.abort();Promise.resolve().then(()=>authority.cancel()).catch(()=>{});};
  const onAbort=()=>cancelNative();signal?.addEventListener('abort',onAbort,{once:true});if(signal?.aborted)cancelNative();activeCancellation=cancelNative;
  const remaining=()=>{const native=authority.remainingMs();return Number.isSafeInteger(native)&&native>=0?Math.min(timeoutMs-(clock()-started),native):0;};
  const check=()=>{if(closed||stop.signal.aborted||remaining()<=0){cancelNative();throw fail('GENERATED_DEADLINE',submitting?'unknown':'not_started');}};
  async function request(route,options={},binary=false){
   check();const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),Math.max(1,remaining()));
   const abort=()=>controller.abort();stop.signal.addEventListener('abort',abort,{once:true});if(stop.signal.aborted)abort();
   try{
    const response=await fetchFn(base+route,{...options,signal:controller.signal,redirect:'error'});
    const cap=binary?5242880:262144;let bytes;
    if(response.body?.getReader){const reader=response.body.getReader(),chunks=[];let size=0;try{for(;;){const v=await reader.read();if(v.done)break;size+=v.value.byteLength;if(size>cap){await reader.cancel();throw fail('GENERATED_BODY_LIMIT',submitting?'unknown':'not_started');}chunks.push(Buffer.from(v.value));}bytes=Buffer.concat(chunks);}finally{reader.releaseLock();}}
    else{bytes=Buffer.from(await response.arrayBuffer());if(bytes.length>cap)throw fail('GENERATED_BODY_LIMIT',submitting?'unknown':'not_started');}
    if(!response.ok)throw fail('GENERATED_UPSTREAM_HTTP',submitting?'unknown':'not_started');
    if(binary)return bytes;
    try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{throw fail('GENERATED_RESPONSE_INVALID',submitting?'unknown':'not_started');}
   }catch(e){if(e?.code?.startsWith('GENERATED_'))throw e;throw fail('GENERATED_TRANSPORT_UNCONFIRMED',submitting?'unknown':'not_started');}
   finally{clearTimeout(timer);stop.signal.removeEventListener('abort',abort);}
  }
  try{
   // The caller must own the shared resource before this method. This callback
   // rechecks native owner/C/D/I/hash and durable dispatch immediately before I/O.
   await authority.beforeSubmit({stage:referenceFree?'reference_free_prepare':'reference_upload',dispatchId,workflowHash,referenceHash,graphHash:null,...(referenceFree?{inputMode}:{})});admitted=true;
   if(closed)throw fail('GENERATED_CLOSED','not_started');
   const queue=await request('/queue');
   if(!Array.isArray(queue.queue_running)||!Array.isArray(queue.queue_pending)||queue.queue_running.length||queue.queue_pending.length)throw fail('GENERATED_RESOURCE_BUSY','not_started');
   let upload=null;
   if(!referenceFree){
    const extension=referenceMime==='image/png'?'.png':referenceMime==='image/jpeg'?'.jpg':'.webp';
    const uploadName='nana-website-'+dispatchId+extension,form=new FormData();
    form.append('image',new Blob([ownedReference],{type:referenceMime}),uploadName);form.append('overwrite','false');
    upload=await request('/upload/image',{method:'POST',body:form});
    if(!plain(upload)||upload.name!==uploadName||upload.type!=='input'||(upload.subfolder??'')!=='')throw fail('GENERATED_REFERENCE_UPLOAD_INVALID','not_started');
   }
   const body=structuredClone(template);body['4'].inputs.prompt=prompt;body['6'].inputs.seed=seed;
    /* C1b 20261110: negative_prompt is already a workflow field (was sent empty in 19:05/19:07). Fill only a bounded string; leave empty for non-home scenes. Does not change workflowHash. */
    if(typeof negativePrompt==='string'&&negativePrompt.trim()&&negativePrompt.length<=2000&&negativePrompt.isWellFormed())body['4'].inputs.negative_prompt=negativePrompt;
   body['8'].inputs.filename_prefix='NANA_WEBSITE_'+dispatchId;
   if(upload)body['10'].inputs.image=upload.name;
   /* NONSELFIE 20261112: a not-in-frame photo keeps the uploaded reference for binding/review but does not wire it into the draw node (43.1 comfyImageProvider.js:9). */
   if(wireReference===false){delete body['4'].inputs['images.image_1'];delete body['10'];}
   const graph=canonical(body);graphHash=hash(Buffer.from(graph));
   const admission=await authority.beforeSubmit({stage:'generation_submit',dispatchId,workflowHash,referenceHash,graphHash,...(referenceFree?{inputMode}:{})});
   nativeAdmissionStarted=true;check();const handoff=admission?.binding,comfyIdentity=admission?.comfyIdentity;
   if(!plain(comfyIdentity)||!Number.isSafeInteger(comfyIdentity.pid)||comfyIdentity.pid<=0||typeof comfyIdentity.creation!=='string'||!/^[1-9][0-9]{1,20}$/.test(comfyIdentity.creation))throw fail('GENERATED_HANDOFF_PEER_REQUIRED','unknown');
   if(!plain(handoff)||handoff.version!==1||!token(handoff.handoffId)||!/^[a-f0-9]{64}$/.test(handoff.ticketHash)||!Number.isSafeInteger(handoff.sequence)||handoff.sequence<2)throw fail('GENERATED_HANDOFF_BINDING_REQUIRED','unknown');
   // From here even an HTTP rejection/timeout is conservatively unknown. Never
   // infer no submission from losing the prompt_id response.
   submitting=true;
   const submitted=await request('/__nana_gpu_handoff/prompt',{method:'POST',headers:{'Content-Type':'application/json'},body:canonical({prompt:JSON.parse(graph),client_id:dispatchId,prompt_id:dispatchId,nanaHandoff:handoff})});
   if(!plain(submitted)||submitted.prompt_id!==dispatchId||submitted.error||!plain(submitted.nanaHandoff)||submitted.nanaHandoff.version!==1||submitted.nanaHandoff.pid!==comfyIdentity.pid||submitted.nanaHandoff.creation!==comfyIdentity.creation||submitted.nanaHandoff.state!=='effect_pending'||submitted.nanaHandoff.cancelled!==false||submitted.nanaHandoff.purpose!=='nana_gpu_handoff_ack_v1'||submitted.nanaHandoff.component!=='comfy'||submitted.nanaHandoff.handoffId!==handoff.handoffId||submitted.nanaHandoff.ticketHash!==handoff.ticketHash||submitted.nanaHandoff.sequence!==handoff.sequence||submitted.nanaHandoff.sideEffectStarted!==true)throw fail('GENERATED_SUBMISSION_UNKNOWN','unknown');
   promptId=submitted.prompt_id;await authority.submitted({dispatchId,promptId,workflowHash,graphHash});
   for(;;){
    const history=await request('/history/'+encodeURIComponent(promptId)),job=history?.[promptId];
    if(job){
     if(!plain(job.status)||job.status.status_str!=='success'||job.status.completed!==true){
      if(job.status?.status_str==='error'||job.status?.completed===true)throw fail('GENERATED_JOB_UNCONFIRMED','unknown');
     }else{
      const list=job.outputs?.['8']?.images;
      if(!Array.isArray(list)||list.length!==1||!plain(list[0])||list[0].type!=='output'||typeof list[0].filename!=='string'||!new RegExp('^NANA_WEBSITE_'+dispatchId+'_[A-Za-z0-9_-]+\\.(png|jpg|jpeg)$').test(list[0].filename)||list[0].filename.length>200||(list[0].subfolder??'')!=='')throw fail('GENERATED_OUTPUT_INVALID','unknown');
      const image=list[0],query=new URLSearchParams({filename:image.filename,subfolder:'',type:'output'}),bytes=await request('/view?'+query,{},true);
      const mime=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':bytes[0]===255&&bytes[1]===216&&bytes[2]===255?'image/jpeg':null;
      if(!mime)throw fail('GENERATED_OUTPUT_INVALID','unknown');
      const contentHash=hash(bytes);
      await authority.terminal({dispatchId,promptId,workflowHash,graphHash,referenceHash,contentHash,mime,byteLength:bytes.length,status:'success',completed:true,...(referenceFree?{inputMode}:{})});terminal=true;
      return Object.freeze({kind:'generated_human_photo_v1',dispatchId,promptId,workflowHash,graphHash,referenceHash,contentHash,mime,bytes,...(referenceFree?{inputMode}:{})});
     }
    }
    check();await pause(pollMs);
   }
  }catch(e){
   // Unknown is retained by the native caller/lease, including callback failures.
   // No interrupt, free, unload, delete, alternate provider or second /prompt.
   if(!admitted)throw e?.code?.startsWith('GENERATED_')?e:fail('GENERATED_ADMISSION_REFUSED','not_started');
   if((submitting||nativeAdmissionStarted||e?.execution==='unknown')&&!terminal){try{await authority.unknown({dispatchId,promptId,workflowHash,graphHash});}catch{throw fail('GENERATED_BOOKKEEPING_UNKNOWN','unknown');}}
   else if(!submitting){try{await authority.notStarted({dispatchId,workflowHash});}catch{throw fail('GENERATED_BOOKKEEPING_UNKNOWN','unknown');}}
   if(nativeAdmissionStarted&&!terminal)throw fail(e?.code?.startsWith('GENERATED_')?e.code:'GENERATED_BOOKKEEPING_UNKNOWN','unknown');
   throw e?.code?.startsWith('GENERATED_')?e:fail('GENERATED_BOOKKEEPING_UNKNOWN',submitting?'unknown':'not_started');
  }finally{signal?.removeEventListener('abort',onAbort);if(activeCancellation===cancelNative)activeCancellation=null;ownedReference?.fill(0);}
 }
 return Object.freeze({generate(input){if(closed||active)throw fail('GENERATED_BUSY','not_started');const p=run(input);active=p;p.then(()=>{if(active===p)active=null;},()=>{if(active===p)active=null;});return p;},inspect:()=>({closed,active:Boolean(active),provider:'existing_local_comfy',configured:true,ready:false}),async close(){closed=true;activeCancellation?.();if(active)await Promise.allSettled([active]);}});
}
module.exports={createOwnedComfyPhotoClient,canonical};
