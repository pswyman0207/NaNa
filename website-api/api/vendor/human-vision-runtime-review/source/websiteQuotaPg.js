'use strict';
const {randomUUID,createHash}=require('node:crypto'),failure=code=>Object.assign(Error(code),{code});
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x)&&x!=='00000000-0000-0000-0000-000000000000';
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y)),hash=x=>createHash('sha256').update(x).digest('hex');
function createWebsiteQuotaPg({pool,mode,instance=randomUUID()}={}){
 if(typeof pool?.connect!=='function'||!uuid(instance))throw failure('QUOTA_UNAVAILABLE');
 const enabled=mode==='isolated_test',caps=new WeakMap(),proofs=new WeakMap();
 async function query(actor,sql,args,readOnly){
  const accountId=actor?.accountId;if(!uuid(accountId)||actor.authOrigin!=='supabase_jwt')throw failure('PG_ACTOR_REQUIRED');const c=await pool.connect();let poison;
  try{
   if(readOnly){await c.query('begin');await c.query('set local role authenticated');await c.query("select set_config('request.jwt.claim.sub',$1,true)",[accountId]);await c.query("select local_sandbox.bind_actor_v6('supabase_jwt')");await c.query('commit');}
   await c.query(readOnly?'begin isolation level repeatable read read only':'begin isolation level read committed');await c.query('set local role authenticated');await c.query("select set_config('request.jwt.claim.sub',$1,true)",[accountId]);await c.query("select local_sandbox.assert_actor_origin_v6('supabase_jwt')");const result=await c.query(sql,args);await c.query('commit');return result.rows[0]?.state;
  }catch(e){try{await c.query('rollback');}catch{poison=failure('QUOTA_TRANSACTION_UNUSABLE');}throw e;}finally{c.release(poison);}
 }
 const receiptSql='select local_sandbox.website_settle_appearance_dispatch($1,$2,$3,$4,$5,$6,$7::jsonb) as state';
 async function receiptQuery(capture,outcome){
  const args=[capture.operationId,capture.kind,capture.start.quotaAttempt,capture.start.dispatchToken,instance,JSON.stringify(outcome),JSON.stringify(capture.start.operation.appearanceInput)];
  if(capture.channel==='website_wa')return capture.query(receiptSql,args);
  const c=await pool.connect();let poison;
  try{await c.query('begin isolation level read committed');await c.query('set local role website_chat_worker');await c.query("select set_config('request.jwt.claim.sub',$1,true)",[capture.actor.accountId]);
   // Original bookkeeping deliberately skips active actor provisioning.
   const result=await c.query(receiptSql,args);await c.query('commit');return result.rows[0]?.state;
  }catch(e){try{await c.query('rollback');}catch{poison=failure('QUOTA_TRANSACTION_UNUSABLE');}throw e;}finally{c.release(poison);}
 }
 function captureDispatch({actor,channel='website',query:transportQuery}={},start){
  if(!enabled||start?.action!=='dispatch'||![start.quotaAttempt,start.dispatchToken,start.sendToken].every(uuid)||!['text_v1','pet_audio_v1'].includes(start.operation?.operationKind)||!uuid(start.operation?.operationId)||!Array.isArray(start.manifest)||start.manifest.length<1||start.manifest.length>64||!['website','website_wa'].includes(channel)||channel==='website'&&(!uuid(actor?.accountId)||actor.authOrigin!=='supabase_jwt'||actor.accountId!==start.operation.scope?.accountId)||channel==='website_wa'&&typeof transportQuery!=='function')throw failure('QUOTA_DISPATCH_UNAVAILABLE');
  const cap=Object.freeze({});caps.set(cap,{actor:actor&&Object.freeze({...actor}),channel,query:transportQuery,operationId:start.operation.operationId,kind:start.operation.operationKind,start:structuredClone(start),unknownEventId:randomUUID(),normalized:new Map()});return cap;
 }
 function attestPartial(request,parts,eventId=randomUUID()){
  if(!enabled||!uuid(request?.operationId)||!uuid(request?.attemptId)||!uuid(eventId)||!Array.isArray(parts)||parts.length<1||parts.length>64||parts.some(p=>!exact(p,['ordinal','disposition','proofRef'])||!Number.isInteger(p.ordinal)||p.ordinal<1||p.ordinal>64||!['accepted','not_submitted','unknown'].includes(p.disposition)||!(p.disposition==='unknown'?p.proofRef===null:typeof p.proofRef==='string'&&/^[0-9a-f]{64}$/.test(p.proofRef))))throw failure('QUOTA_DISPATCH_UNAVAILABLE');
  const proof=Object.freeze({kind:'synthetic_quota_observation'});proofs.set(proof,{operationId:request.operationId,sendToken:request.attemptId,eventId,parts:structuredClone(parts)});return proof;
 }
 async function settle(cap,raw){
  const c=caps.get(cap);if(!enabled||!c)throw failure('QUOTA_DISPATCH_UNAVAILABLE');let eventId,parts;const partial=raw&&typeof raw==='object'?proofs.get(raw):undefined;
  if(partial&&partial.operationId===c.operationId&&partial.sendToken===c.start.sendToken){eventId=partial.eventId;parts=partial.parts;}
  else if(exact(raw,['kind','operationId','attemptId','receiptId'])&&raw.kind==='synthetic_test_receipt'&&raw.operationId===c.operationId&&raw.attemptId===c.start.sendToken&&typeof raw.receiptId==='string'&&raw.receiptId.trim()&&raw.receiptId.length<=200){
   const digest=hash(JSON.stringify(['synthetic_quota_legacy_receipt_v1',c.operationId,c.start.sendToken,raw.receiptId])),bytes=Buffer.from(digest.slice(0,32),'hex');bytes[6]=(bytes[6]&15)|128;bytes[8]=(bytes[8]&63)|128;const x=bytes.toString('hex');eventId=[x.slice(0,8),x.slice(8,12),x.slice(12,16),x.slice(16,20),x.slice(20)].join('-');parts=c.start.manifest.map(p=>({ordinal:p.ordinal,disposition:'accepted',proofRef:digest}));
  }else{eventId=c.unknownEventId;parts=c.start.manifest.map(p=>({ordinal:p.ordinal,disposition:'unknown',proofRef:null}));}
  const outcome={schemaVersion:1,purpose:'synthetic_quota_outcome_v1',eventId,parts},prior=c.normalized.get(eventId),encoded=JSON.stringify(outcome);if(prior&&prior!==encoded)throw failure('QUOTA_OUTCOME_CONFLICT');c.normalized.set(eventId,encoded);
  const state=await receiptQuery(c,outcome);if(state?.action!=='receipt_recorded'||state.receiptRecorded!==true||state.operationId!==c.operationId)throw failure('QUOTA_UNAVAILABLE');return Object.freeze(state);
 }
 return Object.freeze({kind:enabled?'isolated_runtime_quota_v1':'quota_read_only',instance,ready:enabled,captureDispatch,settle,attestPartial,
  async readOwn(actor){const state=await query(actor,'select local_sandbox.website_read_my_runtime_quota() as state',[],true);if(!state||!['active','no_entitlement','expired','revoked'].includes(state.state)||!state.buckets)throw failure('QUOTA_UNAVAILABLE');return Object.freeze({...state,contractVersion:1,accountingMode:'synthetic_test',enforcement:{ready:false,scope:'isolated_runtime_dispatch_test',realDeliveryVerified:false},canUse:false,unavailableReason:'DELIVERY_NOT_CONNECTED'});},
  publishPackage:(actor,p)=>query(actor,'select local_sandbox.website_admin_publish_quota_package($1,$2,$3::jsonb,$4,$5) as state',[p.packageKey,p.displayName,JSON.stringify(p.limits),p.expectedVersion,p.requestId],false),
  assignEntitlement:(actor,p)=>query(actor,'select local_sandbox.website_admin_assign_quota_entitlement($1,$2,$3,$4,$5,$6,$7,$8,$9) as state',[p.targetOwner,p.expectedVersion,p.policyId,p.action,p.effectiveAt,p.validUntil,p.sourceKind,p.sourceRef,p.requestId],false)
 });
}
module.exports={createWebsiteQuotaPg};
