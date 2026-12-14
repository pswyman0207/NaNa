'use strict';
// Step 4 (20261113): Saga Outbound Send — reserve → generate → send → complete / compensate.
// Photo text fallback only when the photo is PROVEN not sent (cancelled or execution not_started).
// unknown / MEDIA_TURN_TIMEOUT / any submitted-or-unknown part never falls back (Step 5 reconciler).
// Unique claim key fallback:v1:<operationId> prevents a double text send in this process;
// the same native operation id keeps DB begin/send idempotent across a restart.
const TAX=require('./errorTaxonomy.cjs');
const {logCaught:__wLog}=TAX;
const {randomUUID}=require('node:crypto');

const BUSY_RETRY_DELAYS_MS=Object.freeze([250,750,2000]);
const INBOUND_REQUEUE_DELAY_MS=5000;
const FALLBACK_CLAIM_PREFIX='fallback:v1:';

const fail=(code,extra={})=>Object.assign(Error(code),{code,...extra});
const str=v=>typeof v==='string'?v:null;
const SAFE_STATE=/^[A-Za-z0-9_]{1,40}$/;

function receiptMessageId(value){
 const walk=v=>{
  if(!v||typeof v!=='object')return null;
  if(typeof v.messageId==='string'&&v.messageId.trim()&&!v.messageId.startsWith('private-'))return v.messageId;
  if(typeof v.id==='string'&&typeof v.disposition==='string'&&v.id.trim()&&v.disposition!=='unknown'&&!v.id.startsWith('private-'))return v.id;
  if(Array.isArray(v.parts)){for(const p of v.parts){const f=walk(p);if(f)return f;}}
  for(const k of ['outcome','deliveryReceipt','real_transport_receipt','receipt','value']){if(v[k]){const f=walk(v[k]);if(f)return f;}}
  return null;
 };
 return walk(value);
}

function isNotSubmittedSendError(e){
 if(!e||typeof e!=='object')return false;
 if(e.submission==='not_submitted'||e.disposition==='not_submitted')return true;
 const c=str(e.code);
 return c==='WA_REAL_TRANSPORT_BUSY'||c==='WA_SERVICE_BUSY'||c==='WA_REAL_TRANSPORT_BUSY';
}

function isProvenNotSent(outcome){
 if(!outcome||typeof outcome!=='object')return false;
 if(outcome.sent===true||receiptMessageId(outcome))return false;
 if(outcome.status==='unknown'||outcome.execution==='unknown')return false;
 if(outcome.code==='MEDIA_TURN_TIMEOUT'||outcome.code==='WA_PG_OUTCOME_UNKNOWN')return false;
 const cls=TAX.classify(outcome.code?{code:outcome.code,execution:outcome.execution,transactionOutcome:outcome.transactionOutcome}:outcome);
 if(cls.kind==='unknown')return false;
 if(outcome.execution==='not_started')return true;
 if(outcome.status==='cancelled'||outcome.status==='rejected')return true;
 return false;
}

function canFallbackToText(outcome){return isProvenNotSent(outcome);}

const fallbackClaims=new Map();
function fallbackClaimKey(operationId){return FALLBACK_CLAIM_PREFIX+String(operationId||'');}
function claimTextFallback(operationId){
 const key=fallbackClaimKey(operationId);
 if(typeof operationId!=='string'||!operationId||fallbackClaims.has(key))return Object.freeze({granted:false,key,existing:fallbackClaims.get(key)||null});
 const rec={key,granted:true,messageId:null};
 fallbackClaims.set(key,rec);
 return {granted:true,key,complete(messageId){if(typeof messageId==='string'&&messageId)rec.messageId=messageId;return rec;},release(){if(!rec.messageId)fallbackClaims.delete(key);}};
}
function inspectFallbackClaims(){return fallbackClaims.size;}
function resetFallbackClaimsForTests(){fallbackClaims.clear();}

function notSubmittedOutcome(manifest,{eventId}={}){
 const parts=Array.isArray(manifest)?manifest.map((p,i)=>({ordinal:Number.isInteger(p?.ordinal)?p.ordinal:i+1,disposition:'not_submitted',messageId:null,ack:null})):[];
 return Object.freeze({kind:'quota_not_submitted_v1',schemaVersion:1,purpose:'whatsapp_linked_device_outcome_v1',eventId:eventId||randomUUID(),parts});
}

function sleep(ms,uncancellable){
 return new Promise(resolve=>{const t=setTimeout(resolve,ms);if(!uncancellable&&typeof t.unref==='function')t.unref();});
}

async function retryWhile(fn,{delays=BUSY_RETRY_DELAYS_MS,shouldRetry,site}={}){
 let last;
 for(let attempt=0;;attempt++){
  try{return await fn(attempt);}catch(e){
   last=e;if(site)__wLog(site,e,{attempt});
   if(typeof shouldRetry==='function'? !shouldRetry(e,attempt):TAX.classify(e).kind!=='busy')throw e;
   if(attempt>=delays.length)throw e;
   await sleep(delays[attempt]);
  }
 }
}
const retryBusy=(fn,opts={})=>retryWhile(fn,{...opts,shouldRetry:opts.shouldRetry||(e=>TAX.classify(e).kind==='busy'||isNotSubmittedSendError(e))});

function accountQueueKey({accountId,peerRef}={}){
 if(typeof accountId==='string'&&accountId)return 'acct:'+accountId;
 if(typeof peerRef==='string'&&peerRef)return 'peer:'+peerRef;
 return null;
}

// One scheduler for inbound + proactive. A job may be identified by accountId and/or peerRef;
// when both are known they share one tail so the same account never runs two turns at once.
// maxQueued stays 100 (WA queue cap).
function createAccountTurnScheduler({maxQueued=100}={}){
 const tails=new Map(),peerToAcct=new Map();
 let pending=0,closed=false;
 const failBusy=()=>fail('WA_SERVICE_BUSY');
 function remember(peerRef,accountId){
  if(typeof peerRef==='string'&&peerRef&&typeof accountId==='string'&&accountId)peerToAcct.set(peerRef,accountId);
 }
 function keysFor(ids){
  const accountId=typeof ids==='string'?null:ids?.accountId,peerRef=typeof ids==='string'?ids:ids?.peerRef;
  if(accountId)remember(peerRef,accountId);
  const mapped=typeof peerRef==='string'?peerToAcct.get(peerRef):null;
  const acc=accountId||mapped;
  const out=new Set();
  if(acc)out.add('acct:'+acc);
  if(typeof peerRef==='string'&&peerRef)out.add('peer:'+peerRef);
  if(!out.size&&typeof ids==='string')out.add(ids);
  return [...out];
 }
 function admit(ids,fn){
  if(closed||typeof fn!=='function')throw fail('WA_SERVICE_UNAVAILABLE');
  if(pending>=maxQueued)throw failBusy();
  const keys=keysFor(ids);if(!keys.length)throw fail('WA_SERVICE_UNAVAILABLE');
  pending++;
  const prior=Promise.all(keys.map(k=>tails.get(k)||Promise.resolve()));
  const work=prior.catch(__wErr=>{__wLog('outboundSendSaga.cjs:accountQueue:prior',__wErr);}).then(fn);
  let tail;tail=work.catch(__wErr=>{__wLog('outboundSendSaga.cjs:accountQueue:tail',__wErr);}).finally(()=>{pending--;for(const k of keys)if(tails.get(k)===tail)tails.delete(k);});
  for(const k of keys)tails.set(k,tail);
  return Object.freeze({admitted:true,completion:work,keys:Object.freeze(keys)});
 }
 function run(ids,fn){try{return admit(ids,fn).completion;}catch(e){return Promise.reject(e);}}
 return Object.freeze({run,admit,remember,keysFor,inspect:()=>({pending,peers:tails.size,closed,mappedPeers:peerToAcct.size,maxQueued}),async close(){closed=true;await Promise.allSettled([...tails.values()]);}});
}

module.exports={
 BUSY_RETRY_DELAYS_MS,INBOUND_REQUEUE_DELAY_MS,FALLBACK_CLAIM_PREFIX,
 receiptMessageId,isNotSubmittedSendError,isProvenNotSent,canFallbackToText,
 claimTextFallback,fallbackClaimKey,inspectFallbackClaims,resetFallbackClaimsForTests,
 notSubmittedOutcome,retryWhile,retryBusy,sleep,
 accountQueueKey,createAccountTurnScheduler
};
