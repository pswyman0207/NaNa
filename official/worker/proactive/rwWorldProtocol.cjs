'use strict';
// more-human-20261209: world evidence must still appear in reply when proposing changes, but proactive prompts (all accounts) must not force diary-style activity narration to satisfy that.

// Pure contracts only. No database, network, transport, clock capture or scheduling.
const crypto=require('node:crypto');
const W=require('../world/worldProtocol.cjs');
const fields=['location','activity','outfit'],phases=['current','planned','completed'];
const fail=code=>Object.assign(Error(code),{code});
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
// Preserve sub-millisecond ordering of DB UTC evidence timestamps (not activity time).
const evidenceInstant=x=>{const ms=Date.parse(x);if(!Number.isFinite(ms))throw fail('WORLD_EVIDENCE_INVALID');const fraction=/\.(\d{1,9})Z$/.exec(x)?.[1]||'';return BigInt(ms)*1000000n+BigInt(fraction.padEnd(9,'0').slice(3,9));};
const canonical=x=>x===null||typeof x!=='object'?JSON.stringify(x):Array.isArray(x)?'['+x.map(canonical).join(',')+']':'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';
const exact=(x,ks)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===ks.length&&ks.every(k=>Object.hasOwn(x,k));
const sameScope=(a,b)=>['accountId','characterId','epoch','configVersion'].every(k=>a?.[k]===b?.[k]);
// Native generation context only. Never derive authority from model output or
// caller-supplied schema enums. World snapshot has four scope fields; the flat
// generation ref supplies account/character/epoch (not necessarily configVersion).
function captureGenerationAssociation(raw,scope,operationId,generationToken){
 const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(x)&&x!=='00000000-0000-0000-0000-000000000000';
 if(!raw||raw.origin!=='proactive_share_rw_v1'||raw.proactiveContextVersion!==2||!uuid(operationId)||!uuid(generationToken)||raw.shareId!==operationId||raw.operationId!==operationId||raw.generationToken!==generationToken||!scope||!raw.scope||Object.keys(scope).some(k=>raw.scope[k]!==scope[k])||Object.keys(raw.scope).some(k=>!Object.hasOwn(scope,k)||raw.scope[k]!==scope[k]))throw fail('PROACTIVE_RW_WORLD_BINDING_INVALID');
 const snapshot=W.captureSnapshot(raw.worldSnapshot,scope),ref=raw.generationWorldRef;
 if(!ref||typeof ref!=='object'||Array.isArray(ref)||snapshot.turnRef!==operationId||ref.turnRef!==operationId||ref.revision!==snapshot.revision||ref.stateDigest!==snapshot.stateDigest||['accountId','characterId','epoch'].some(k=>ref[k]!==snapshot.scope[k])||(Object.hasOwn(ref,'configVersion')&&ref.configVersion!==snapshot.scope.configVersion))throw fail('PROACTIVE_RW_WORLD_BINDING_INVALID');
 return Object.freeze({operationId,generationToken,scope:Object.freeze({...snapshot.scope}),turnRef:snapshot.turnRef,baseRevision:snapshot.revision,stateDigest:snapshot.stateDigest});
}
function boundReplySchema(association,options={}){
 if(!association||association.turnRef!==association.operationId||typeof association.turnRef!=='string'||typeof association.baseRevision!=='string'||!/^(0|[1-9][0-9]{0,18})$/.test(association.baseRevision)||typeof association.stateDigest!=='string'||!/^[a-f0-9]{64}$/.test(association.stateDigest))throw fail('PROACTIVE_RW_WORLD_BINDING_INVALID');
 // Each call owns a fresh tree, including fresh one-element enum arrays.
 const bound=structuredClone(replySchema);
 bound.properties.world.properties.turnRef={...bound.properties.world.properties.turnRef,enum:[association.turnRef]};
 bound.properties.world.properties.baseRevision={...bound.properties.world.properties.baseRevision,enum:[association.baseRevision]};
 // pp-v1: optional photo choice is only present when this consideration passed hard gates.
 if(options.sceneRecovery===true){
  bound.properties.media={type:'string',enum:['text','photo']};
  bound.properties.photoShot={type:['string','null']};
  bound.properties.inFrame={type:['boolean','null']};
  bound.required.push('media','photoShot','inFrame');
  return bound;
 }
 const media=Array.isArray(options.availableMedia)?options.availableMedia:['text'];
 if(media.includes('photo')){
  // 20261208 world-before-send (t2783u/t2784u): when activity cadence needs a refresh on a photo round,
  // model returns world+caption+shot so accept can write activity/outfit BEFORE photo send.
  if(options.worldOnPhoto===true){
   bound.properties.photoShot={type:'string'};
   bound.properties.inFrame={type:'boolean'};
   bound.required.push('photoShot','inFrame');
   return bound;
  }
  // Legacy photo-only schema when no activity refresh is due this round.
  // CHANGE-04 B11 20261111: photoShot English composition for the image prompt.
  /* NONSELFIE 20261112: inFrame = whether the character is in the photograph. */
  return {type:'object',properties:{reply:structuredClone(replySchema.properties.reply),photoShot:{type:'string'},inFrame:{type:'boolean'}},required:['reply','photoShot','inFrame'],additionalProperties:false};
 }
 return bound;
}
function strictJson(raw){
 if(typeof raw!=='string'||Buffer.byteLength(raw)>65536||!raw.isWellFormed())throw fail('TEXT_ENVELOPE_INVALID');
 let i=0;const ws=()=>{while(/[\t\n\r ]/.test(raw[i]||'!'))i++;};
 const str=()=>{const start=i++;while(i<raw.length){const ch=raw[i++];if(ch==='"')return JSON.parse(raw.slice(start,i));if(ch==='\\')i++;}throw fail('TEXT_ENVELOPE_INVALID');};
 function value(depth){if(depth>64)throw fail('TEXT_ENVELOPE_INVALID');ws();const ch=raw[i];if(ch==='"'){str();return;}if(ch==='{'||ch==='['){const object=ch==='{',end=object?'}':']',keys=new Set();i++;ws();if(raw[i]===end){i++;return;}for(;;){if(object){if(raw[i]!=='"')throw fail('TEXT_ENVELOPE_INVALID');const k=str();if(keys.has(k))throw fail('TEXT_ENVELOPE_INVALID');keys.add(k);ws();if(raw[i++]!==':')throw fail('TEXT_ENVELOPE_INVALID');}value(depth+1);ws();if(raw[i]===end){i++;return;}if(raw[i++]!==',')throw fail('TEXT_ENVELOPE_INVALID');ws();}}else{const m=/^(?:null|true|false|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(raw.slice(i));if(!m)throw fail('TEXT_ENVELOPE_INVALID');i+=m[0].length;}}
 try{value(0);ws();if(i!==raw.length)throw fail('TEXT_ENVELOPE_INVALID');return JSON.parse(raw);}catch{throw fail('TEXT_ENVELOPE_INVALID');}
}
function parseEnvelope(raw){
 const v=strictJson(raw);if(!v||typeof v!=='object'||Array.isArray(v)||!Object.hasOwn(v,'reply')||!(typeof v.reply==='string'||Array.isArray(v.reply)))throw fail('TEXT_ENVELOPE_INVALID');
 const parts=typeof v.reply==='string'?[v.reply]:v.reply;
 if(parts.length>64||parts.some(x=>typeof x!=='string'||!x.isWellFormed()||x.length>8000||/[\u0000]/u.test(x)))throw fail('TEXT_ENVELOPE_INVALID');
 return Object.freeze({replyParts:Object.freeze([...parts]),envelope:structuredClone(v)});
}
function classifyWorld(parsed,snapshot,parts){
 W.captureSnapshot(snapshot,snapshot.scope);
 if(!Array.isArray(parts)||parts.some(x=>typeof x!=='string'))throw fail('TEXT_ENVELOPE_INVALID');
 if(!parts.length||parts.every(x=>!x.trim()))return {decision:'empty',reason:'EMPTY_REPLY',proposal:null};
 const e=parsed.envelope,w=e.world;
 const association=(x)=>{if(!x||typeof x!=='object'||Array.isArray(x))return false;for(const key of ['accountId','characterId','epoch','configVersion','operationId','shareId','scope','owner'])if(Object.hasOwn(x,key)){
   if(key==='scope'&&sameScope(x.scope,snapshot.scope))continue;
   if(Object.hasOwn(snapshot.scope,key)&&x[key]===snapshot.scope[key])continue;
   if(['operationId','shareId'].includes(key)&&x[key]===snapshot.turnRef)continue;
   return true;
 }return false;};
 if(association(e)||association(w)||(w&&typeof w==='object'&&!Array.isArray(w)&&((typeof w.turnRef==='string'&&w.turnRef!==snapshot.turnRef)||(typeof w.baseRevision==='string'&&w.baseRevision!==snapshot.revision))))return {decision:'identity_rejected',reason:'WORLD_ASSOCIATION_MISMATCH',proposal:null};
 if(!Object.hasOwn(e,'world')||w===null)return {decision:'rejected',reason:'AUX_WORLD_MISSING',proposal:null};
 if(!exact(e,['reply','world']))return {decision:'rejected',reason:'AUX_WORLD_INVALID',proposal:null};
 let p;try{p=W.validateProposal(w,snapshot);}catch{return {decision:'rejected',reason:'AUX_WORLD_INVALID',proposal:null};}
 const reply=parts.join('\n');
 if(p.changes.some(c=>!reply.includes(c.evidence)||(c.phase!=='clear'&&!c.evidence.includes(c.value))))return {decision:'rejected',reason:'FINAL_EVIDENCE_INVALID',proposal:null};
 return {decision:'valid',reason:p.changes.length?'WORLD_ACCEPTED':'WORLD_NO_CHANGE',proposal:p};
}
function clockRoleContext(clock,scope){
 if(!clock||!sameScope(clock.scope,scope)||clock.scope.profileVersion!==scope.profileVersion||typeof clock.capturedAt!=='string'||!Number.isFinite(Date.parse(clock.capturedAt)))throw fail('SCENE_CLOCK_SCOPE_STALE');
 const base={authority:clock.authority,timeZone:clock.timeZone,capturedAt:clock.capturedAt,localDateTime:clock.localDateTime};
 if(!clock.timeZone)return Object.freeze({...base,timeZone:null,localDateTime:null,localDate:null,weekday:null,localTime:null,band:null,hint:'本帳號當地日期、星期、時鐘及時段未知；不可猜測或借用其他帳號／主機時區。'});
 const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:clock.timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date(clock.capturedAt)).map(p=>[p.type,p.value]));
 const localDate=`${parts.year}-${parts.month}-${parts.day}`,localTime=`${parts.hour}:${parts.minute}:${parts.second}`,hour=Number(parts.hour);
 // Derive weekday from the SAME capture/IANA zone. Never capture Date.now again.
 if(localDate+'T'+localTime!==clock.localDateTime||hour!==clock.hour)throw fail('SCENE_CLOCK_INVALID');
 const weekday=new Intl.DateTimeFormat('zh-Hant',{timeZone:clock.timeZone,weekday:'long'}).format(new Date(clock.capturedAt));
 const band=hour<6?'凌晨':hour<11?'早晨':hour<14?'中午':hour<18?'下午':'夜晚';
 return Object.freeze({...base,localDate,weekday,localTime,band,hint:`本帳號當地日期 ${localDate}（${weekday}），時鐘 ${localTime}，時段：${band}，IANA時區 ${clock.timeZone}。沿同一捕捉時鐘理解；舊世界只係上次已知。此為角色內部情境，不是要附在對外文字的資料。`});
}
function applyWorld(snapshot,proposal,oldEvidence,{operationId,at}={}){
 W.validateProposal(proposal,snapshot);if(typeof operationId!=='string'||!Number.isFinite(Date.parse(at)))throw fail('WORLD_EVIDENCE_INVALID');
 const state=structuredClone(snapshot.state),evidence=structuredClone(oldEvidence||{}),tombstones=[];
 for(const c of proposal.changes){
  const before=structuredClone(state.character[c.field]),slot=state.character[c.field];
  if(c.phase==='clear')for(const phase of phases)slot[phase]=null;
  else{slot[c.phase]=c.value;if(c.phase==='completed'&&slot.current===c.value)slot.current=null;if(c.phase==='completed'&&slot.planned===c.value)slot.planned=null;if(c.phase==='current'&&slot.planned===c.value)slot.planned=null;}
  evidence[c.field]??={};
  for(const phase of phases){if(slot[phase]===null){if(before[phase]!==null)tombstones.push({field:c.field,phase,prior:evidence[c.field][phase]||null,causeOperationId:operationId});delete evidence[c.field][phase];continue;}
   if(phase!==c.phase)continue;
   const ref={operationKind:'proactive_text_rw_v1',operationId,ordinal:proposal.changes.indexOf(c)+1,acceptedAt:at,source:'ROLE_FICTION',evidenceDigest:hash(c.evidence)};
   const prior=evidence[c.field][phase],same=before[phase]===slot[phase],trusted=same&&prior?.valueDigest===hash(slot[phase]);
   const first=same?(trusted?prior.firstEvidenceRef:null):ref;
   const latest=trusted&&prior?.latestEvidenceRef&&evidenceInstant(prior.lastEvidenceAt)>evidenceInstant(at)?prior.latestEvidenceRef:ref;
   evidence[c.field][phase]={valueDigest:hash(slot[phase]),firstEvidenceRef:first,latestEvidenceRef:latest,firstEstablishedAt:first?.acceptedAt||null,lastEvidenceAt:latest.acceptedAt,factTime:null,factTimeAuthority:'unknown'};
  }
 }
 return {state,evidence,tombstones,changed:canonical(state)!==canonical(snapshot.state)};
}
function summaryWithEvidence(snapshot,scope,sidecar,clock){
 const s=W.captureSnapshot(snapshot,scope);let metaStatus='META_OK',facts=null;
 if(!sidecar)metaStatus='META_MISSING';else if(sidecar.metaStatus==='META_READ_UNAVAILABLE')metaStatus='META_READ_UNAVAILABLE';else if(Buffer.byteLength(JSON.stringify(sidecar))>16384)metaStatus='META_OVERSIZED';else if(sidecar.version!==1||!sameScope(sidecar.scope,s.scope)||sidecar.worldRevision!==s.revision||sidecar.stateDigest!==s.stateDigest)metaStatus='META_MISMATCH';else facts=sidecar.facts?.character;
 const validRef=r=>r===null||(exact(r,['operationKind','operationId','ordinal','acceptedAt','source','evidenceDigest'])&&['proactive_text_rw_v1','human_reply_v1'].includes(r.operationKind)&&/^[a-f0-9-]{36}$/i.test(r.operationId)&&Number.isInteger(r.ordinal)&&r.ordinal>=1&&r.ordinal<=3&&r.source==='ROLE_FICTION'&&/^[a-f0-9]{64}$/.test(r.evidenceDigest)&&typeof r.acceptedAt==='string'&&Number.isFinite(Date.parse(r.acceptedAt)));
 if(metaStatus==='META_OK'){
  if(!facts||Object.keys(facts).some(k=>!fields.includes(k)))metaStatus='META_INVALID';
  else for(const field of fields)for(const phase of phases){const v=s.state.character[field][phase],m=facts[field]?.[phase];if(!m)continue;
   if(v===null||m.valueDigest!==hash(v)||!validRef(m.firstEvidenceRef)||!validRef(m.latestEvidenceRef)||m.firstEstablishedAt!==(m.firstEvidenceRef?.acceptedAt||null)||m.lastEvidenceAt!==(m.latestEvidenceRef?.acceptedAt||null)||m.factTime!==null||m.factTimeAuthority!=='unknown')metaStatus='META_INVALID';}
 }
 // Evidence age uses ONLY this account's already captured clock, never a fresh clock.
 const captured=clock&&sameScope(clock.scope,scope)&&scope.profileVersion!==undefined&&clock.scope.profileVersion===scope.profileVersion&&typeof clock.capturedAt==='string'?Date.parse(clock.capturedAt):NaN;
 const age=t=>{if(typeof t!=='string'||!Number.isFinite(captured))return '未知';const at=Date.parse(t);if(!Number.isFinite(at)||at>captured)return '未知';return String(Math.floor((captured-at)/60000))+'分鐘';};
 void age;
 // CHANGE-04 B5 20261111: the character reads only the short last-known state; evidence-time notes removed. metaStatus checks unchanged.
 return Object.freeze({text:W.compileLastKnownState(s,scope),metaStatus});
}
function outwardParts(stored){if(!Array.isArray(stored?.replyParts)||stored.replyParts.length>64||stored.replyParts.some(p=>typeof p!=='string'||!p.trim()||p.length>8000||!p.isWellFormed()))throw fail('NATIVE_OUTBOUND_PARTS_INVALID');return Object.freeze([...stored.replyParts]);}
const replySchema={type:'object',properties:{reply:{anyOf:[{type:'string',maxLength:8000},{type:'array',items:{type:'string',maxLength:8000},maxItems:64}]},world:structuredClone(W.proposalSchema)},required:['reply','world'],additionalProperties:false};
module.exports={replySchema,captureGenerationAssociation,boundReplySchema,strictJson,parseEnvelope,classifyWorld,clockRoleContext,applyWorld,summaryWithEvidence,outwardParts,canonical,hash};
