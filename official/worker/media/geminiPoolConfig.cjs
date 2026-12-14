'use strict';
const fail=()=>Object.assign(Error('TTS_POOL_CONFIG_INVALID'),{code:'TTS_POOL_CONFIG_INVALID'});
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
// VOICE-WA-03: paid Tier2 readback validity 30 days (was 1 hour); free tier unchanged (24 hours).
// t336u: paid maxInFlight must equal readback rpm (not a tighter hardcode); free stays 1.
const PAID_VALIDITY_MS=30*86400000,FREE_VALIDITY_MS=86400000;
const id=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(x),hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
function parseCredentialPool(value){
 if(!exact(value,['version','provider','model','entries'])||value.version!==1||value.provider!=='gemini'||value.model!=='gemini-3.8-flash-tts'||!Array.isArray(value.entries)||value.entries.length<1||value.entries.length>8)throw fail();
 const refs=new Set(),groups=new Map(),projectNumbers=new Map();
 const entries=value.entries.map(e=>{
  if(!exact(e,['credentialRef','projectRef','projectNumber','enabled','qualificationRef','profileDefinitionHashes','quota'])||!id(e.credentialRef)||refs.has(e.credentialRef)||!(typeof e.projectRef==='string'&&/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(e.projectRef))||!(typeof e.projectNumber==='string'&&/^[1-9][0-9]{0,19}$/.test(e.projectNumber))||typeof e.enabled!=='boolean'||!id(e.qualificationRef)||!Array.isArray(e.profileDefinitionHashes)||e.profileDefinitionHashes.length<1||e.profileDefinitionHashes.length>16||e.profileDefinitionHashes.some(x=>!hash(x))||new Set(e.profileDefinitionHashes).size!==e.profileDefinitionHashes.length)throw fail();
  const q=e.quota,paid=q?.billingMode==='paid_tier2';if(!(exact(q,['rpm','inputTpm','rpd','maxInFlight','freeTier','checkedAt','expiresAt','receiptSha256'])||paid&&exact(q,['rpm','inputTpm','rpd','maxInFlight','freeTier','billingMode','checkedAt','expiresAt','receiptSha256']))||![q.rpm,q.inputTpm,q.rpd].every(x=>Number.isSafeInteger(x)&&x>0)||!(Number.isSafeInteger(q.maxInFlight)&&q.maxInFlight>0)||(paid?q.maxInFlight!==q.rpm:q.maxInFlight!==1)||(paid?(q.freeTier!==false||value.entries.length!==1||e.projectRef!=='PROJECT-ID-REDACTED'||e.projectNumber!=='PROJECT-NUMBER-REDACTED'||e.credentialRef!=='website-gemini-primary-tier2-v1'):q.freeTier!==true)||!Number.isSafeInteger(q.checkedAt)||!Number.isSafeInteger(q.expiresAt)||q.expiresAt<=q.checkedAt||q.expiresAt-q.checkedAt>(paid?PAID_VALIDITY_MS:FREE_VALIDITY_MS)||!hash(q.receiptSha256))throw fail();
  const signature=JSON.stringify([q.rpm,q.inputTpm,q.rpd,q.maxInFlight,q.freeTier,q.checkedAt,q.expiresAt,q.receiptSha256]);
  if(projectNumbers.has(e.projectRef)&&projectNumbers.get(e.projectRef)!==e.projectNumber)throw fail();projectNumbers.set(e.projectRef,e.projectNumber);
  if(groups.has(e.projectNumber)&&(groups.get(e.projectNumber).signature!==signature||groups.get(e.projectNumber).projectRef!==e.projectRef))throw fail();
  if(!groups.has(e.projectNumber))groups.set(e.projectNumber,{projectRef:e.projectRef,projectNumber:e.projectNumber,quotaScope:'google-project:'+e.projectNumber,signature,quota:Object.freeze({...q})});
  refs.add(e.credentialRef);return Object.freeze({...e,profileDefinitionHashes:Object.freeze([...e.profileDefinitionHashes]),quotaScope:'google-project:'+e.projectNumber,quota:Object.freeze({...q})});
 });
 return Object.freeze({version:1,provider:'gemini',model:value.model,entries:Object.freeze(entries),projectScopes:Object.freeze([...groups.values()].map(({signature,...g})=>Object.freeze(g))),metadataValidatedOnly:true,productionReady:false});
}
module.exports={parseCredentialPool};
