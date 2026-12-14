'use strict';
const {isDeepStrictEqual:same}=require('node:util');
function recordComfy(fetchImpl=fetch){
  async function request(path,opts={}){
    const res=await fetchImpl('http://127.0.0.1:8188'+path,{...opts,redirect:'error',signal:AbortSignal.timeout(30000)});
    if(!res.ok)throw Error('COMFY_RESPONSE_UNCONFIRMED');
    return res;
  }
  // Submit POSTs the filled graph stored on the record at the prepared stage, not the plan template.
  async function submit(r,id,graph,reference,referenceMime){
    if(!graph || typeof graph!=='object')throw Error('ORIGINAL_FILLED_GRAPH_REQUIRED');
    if(reference){
      const extension=referenceMime==='image/png'?'.png':referenceMime==='image/jpeg'?'.jpg':'.webp';
      const uploadName='nana-website-'+id+extension;
      const form=new FormData();
      form.append('image',new Blob([reference],{type:referenceMime}),uploadName);
      form.append('overwrite','false');
      const upload=await (await request('/upload/image',{method:'POST',body:form})).json();
      if(!upload || Array.isArray(upload) || upload.name!==uploadName || upload.type!=='input' ||
        (upload.subfolder??'')!=='' || (graph['10'] && graph['10'].inputs.image!==uploadName))
        throw Error('GENERATED_REFERENCE_UPLOAD_INVALID');
    }
    const response=await request('/prompt',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({prompt:graph,prompt_id:id,extra_data:{nana_operation:r.op,nana_generation:id}})});
    return (await response.json()).prompt_id;
  }
  async function history(r,id,graph){
    if(!id)return null;
    if(!graph || typeof graph!=='object')throw Error('ORIGINAL_FILLED_GRAPH_REQUIRED');
    const all=await (await request('/history/'+encodeURIComponent(id))).json();
    const h=all[id], meta=h?.prompt?.[3];
    if(!h)return null;
    if(h.prompt?.[1]!==id || meta?.nana_operation!==r.op || meta?.nana_generation!==id ||
       !same(h.prompt[2],graph))throw Error('ORIGINAL_HISTORY_MISMATCH');
    if(h.status?.completed!==true || h.status.status_str!=='success')return null;
    const images=h.outputs?.[r.outputNode]?.images;
    if(images?.length!==1 || images[0].type!=='output')return null;
    const {filename,subfolder='',type}=images[0];
    if(typeof filename!=='string'||!filename||/[\\/:]/.test(filename)||filename==='..'||typeof subfolder!=='string'||
      /[:\\]/.test(subfolder)||subfolder.startsWith('/')||subfolder.split('/').includes('..'))throw Error('ORIGINAL_DESCRIPTOR_INVALID');
    const res=await request('/view?'+new URLSearchParams({filename,subfolder,type}));
    const ev=h.status.messages?.find(x=>x[0]==='execution_success' && x[1]?.prompt_id===id);
    const ms=ev?.[1]?.timestamp;
    return {prompt:id,bytes:Buffer.from(await res.arrayBuffer()),output:{node:r.outputNode,filename,subfolder,type},
      completedAt:Number.isSafeInteger(ms)&&ms>0&&ms<=8640000000000000?new Date(ms).toISOString():null};
  }
  return {submit,history};
}
module.exports={recordComfy};
