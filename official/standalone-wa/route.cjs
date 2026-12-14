'use strict';
const {createHash} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const sha = b => createHash('sha256').update(b).digest('hex');

function comfyClient(fetchImpl) {
  const url='http://127.0.0.1:8188';
  async function request(path, options={}) {
    const res=await fetchImpl(url+path,{...options,redirect:'error',signal:AbortSignal.timeout(30000)});
    if (!res.ok) throw Error('Comfy response unavailable');
    return res;
  }
  return {
    async available(){const q=await (await request('/queue')).json(); return Array.isArray(q.queue_running) && Array.isArray(q.queue_pending) && !q.queue_running.length && !q.queue_pending.length;},
    async submit(r){const res=await request('/prompt',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({prompt:r.workflow,extra_data:{nana_operation:r.op}})});
      const {prompt_id:id}=await res.json(); if(typeof id!=='string'||!id) throw Error('Missing prompt ID'); return id;},
    async history(r,id){
      const all=await (await request(id?'/history/'+encodeURIComponent(id):'/history')).json();
      const hits=Object.entries(all).filter(([key,h])=>(!id||key===id) && h.prompt?.[1]===key &&
        h.prompt?.[3]?.nana_operation===r.op && isDeepStrictEqual(h.prompt?.[2],r.workflow));
      if(hits.length!==1) return null;
      const [key,h]=hits[0];
      if(h.status?.completed!==true || h.status?.status_str!=='success') return null;
      const imgs=h.outputs?.[r.outputNode]?.images;
      if(!Array.isArray(imgs)||imgs.length!==1||imgs[0].type!=='output') return null;
      const {filename,subfolder='',type}=imgs[0];
      if(typeof filename!=='string'||!filename||/[\\/]/.test(filename)||typeof subfolder!=='string'||subfolder.split(/[\\/]/).includes('..')) return null;
      const image=await request('/view?'+new URLSearchParams({filename,subfolder,type}));
      return {prompt:key,bytes:Buffer.from(await image.arrayBuffer())};
    }
  };
}

// The supervisor supplies the existing exclusively owned session capability. No SDK constructor,
// credential access, second client or old launcher exists in this entry.
function entry({session,queue,decide,ordinary,comfy,review,current,deliveryEvidence,settle,afterSettled,submitFresh,readFreshOutput}) {
  const owns=()=>session.assertSoleOwner();
  async function enqueueCompleted(event,fence){
    await owns();
    const decision=await decide(event);
    const recipe=queue.freshSdkOnly?decision?.recipe:decision; // trusted native photo decision and quota/binding contract
    if(!recipe) return queue.freshSdkOnly?null:ordinary(event);
    if(recipe.account!==event.account || recipe.inbound!==event.id || (queue.freshSdkOnly&&(recipe.op!==event.scope.operationId ||
      recipe.recipient!==event.scope.peer || recipe.character!==event.scope.scope.characterId ||
      recipe.epoch!==event.scope.scope.epoch))) throw Error('Inbound association mismatch');
    fence?.assertCurrent();
    return queue.enqueue(recipe,queue.freshSdkOnly?decision.initialRecord:null);
  }
  async function inbound(event){
    if(!queue.freshSdkOnly) return enqueueCompleted(event);
    await owns();
    return require('./completed-photo-turn.cjs').runInbound(event,ordinary,enqueueCompleted);
  }
  let dispatching=false;
  async function dispatchOne(){
    await owns();
    if(!await comfy.available()) return;
    const job=queue.claim(); if(!job) return;
    const r=JSON.parse(job.recipe);
    if(!await current(r)){queue.move(r.op,'submit_intent','stale');return;}
    await owns();
    // In a crash or ambiguous POST response the durable intent remains. No retry path issues another POST.
    const prompt=queue.freshSdkOnly ? await submitFresh(r) : await comfy.submit(r);
    queue.move(r.op,'submit_intent','submitted',{prompt});
  }
  async function dispatch(){
    if(dispatching) return;
    dispatching=true;
    try{return await dispatchOne();}finally{dispatching=false;}
  }
  async function reconcile(op){
    await owns();
    const job=queue.read(op); if(!job) return;
    if(queue.freshSdkOnly && !job.record_v2)return;
    const r=JSON.parse(job.recipe);
    if(queue.freshSdkOnly && job.phase==='submit_intent'){
      const saved=JSON.parse(job.record_v2);
      // Crash between DB note receipt and queue phase update. Read the same saved receipt only.
      if(saved.phase==='noted' && saved.prompt===saved.generationId && saved.prompt)
        queue.move(op,'submit_intent','submitted',{prompt:saved.prompt});
      return;
    }
    if(['submit_intent','submitted'].includes(job.phase)){
      // A lost submission remains unknown. History alone cannot authorize review.
      if(queue.freshSdkOnly && (job.phase !== 'submitted' || !job.prompt)) return;
      const result=queue.freshSdkOnly ? await readFreshOutput(r,job.prompt) : await comfy.history(r,job.prompt);
      if(!result || (queue.freshSdkOnly && result.prompt !== job.prompt)) return;
      const digest=sha(result.bytes);
      if(!queue.move(op,job.phase,'reviewing',{prompt:result.prompt,digest}))return;
      if(!await current(r)){queue.move(op,'reviewing','stale');return;}
      if(await review(r,result.bytes,digest,result.prompt)!==true){queue.move(op,'reviewing','withheld');return;}
      if(!await current(r)){queue.move(op,'reviewing','stale');return;}
      await owns();
      if(!queue.move(op,'reviewing','send_intent',{prompt:result.prompt,digest})) return;
      // Transport must atomically recheck current recipient/session at its send boundary.
      const key=await session.sendIfCurrent(r,result.bytes,digest);
      if(typeof key!=='string'||!key) throw Error('Delivery outcome unknown');
      queue.move(op,'send_intent','sdk_accepted',{message:key});
      return;
    }
    if(!['send_intent','sdk_accepted','device_accepted'].includes(job.phase)) return;
    const proof=await deliveryEvidence(r,job);
    if(!proof || proof.account!==r.account || proof.op!==op || proof.recipient!==r.recipient ||
      proof.digest!==job.digest || typeof proof.key!=='string'|| !proof.key ||
      (job.message && proof.key!==job.message) || proof.deviceAccepted!==true) return;
    if(job.phase!=='device_accepted' && !queue.move(op,job.phase,'device_accepted',{message:proof.key})) return;
    await settle(r,proof); // existing quota settlement must be idempotent for op and key
    if(queue.move(op,'device_accepted','settled'))afterSettled?.(r,proof);
  }
  return {inbound,dispatch,reconcile};
}
// The caller supplies a capability from the existing session owner; no independent client can be started here.
async function attach({acquireExistingSession,...deps}){
  const session=await acquireExistingSession();
  if(!session) throw Error('Existing WA session unavailable');
  try {
    const route=entry({...deps,session,ordinary:deps.ordinary??session.ordinary});
    const detach=await session.subscribeFresh(route.inbound);
    await session.assertSoleOwner();
    return {...route,async close(){await detach(); await session.release();}};
  } catch(error){await session.release(); throw error;}
}
module.exports={entry,comfyClient,attach};
