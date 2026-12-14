'use strict';
const {createHash}=require('node:crypto');
const failure=code=>Object.assign(Error(code),{code});
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const scopeKeys=['accountId','characterId','epoch','configVersion','approvedMemoryVersion','profileVersion','memberPolicyVersion'];
const same=(a,b)=>a&&b&&scopeKeys.every(key=>a[key]===b[key]);
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(key=>Object.hasOwn(x,key));
const contexts=x=>Array.isArray(x)&&x.length>0&&x.every(t=>typeof t==='string'&&t.trim()===t&&t.length>0)&&new Set(x).size===x.length;
const contextKey=x=>JSON.stringify([...x].sort());
function freeze(value){if(value&&typeof value==='object'){for(const x of Object.values(value))freeze(x);Object.freeze(value);}return value;}

function createPetAudioTools({readManifest,readAsset,catalogHash,resolveSemanticIntent}={}){
 if([readManifest,readAsset,resolveSemanticIntent].some(x=>typeof x!=='function')||!/^[a-f0-9]{64}$/.test(catalogHash||''))throw failure('PET_AUDIO_COMPOSITION_REQUIRED');
 async function catalog(){let bytes;try{bytes=Buffer.from(await readManifest());}catch{throw failure('PET_AUDIO_CATALOG_UNAVAILABLE');}if(sha(bytes)!==catalogHash)throw failure('PET_AUDIO_CATALOG_CHANGED');let items;try{items=JSON.parse(bytes);}catch{throw failure('PET_AUDIO_CATALOG_INVALID');}if(!Array.isArray(items)||!items.length)throw failure('PET_AUDIO_CATALOG_INVALID');const assets=new Map();
  for(const item of items){const src=typeof item.src==='string'?item.src.replaceAll('\\','/'):'',parts=src.split('/'),filename=parts.at(-1),assetId=filename?.slice(0,-4);
   if(!src||src.startsWith('/')||src.includes(':')||parts.some(x=>!x||x==='.'||x==='..')||!/^[a-zA-Z0-9_-]+\.wav$/.test(filename||'')||assets.has(assetId)||!['cat','dog'].includes(item.species)||!contexts(item.context)||!/^[a-f0-9]{64}$/.test(item.sha256||'')||!Number.isSafeInteger(item.bytes)||item.bytes<44||['humanListeningVerified','productActivated','commercialLicenseVerified'].some(key=>typeof item[key]!=='boolean'))throw failure('PET_AUDIO_CATALOG_INVALID');
   assets.set(assetId,freeze({assetId,src,species:item.species,context:[...item.context].sort(),contentHash:item.sha256,bytes:item.bytes,humanListeningVerified:item.humanListeningVerified,productActivated:item.productActivated,commercialLicenseVerified:item.commercialLicenseVerified}));
  }return assets;
 }
 function parseSelection(value,assets){if(value===null||value===undefined)return null;
  if(!exact(value,['kind','catalogHash','assetId','contentHash','species','context'])||value.kind!=='predefined_pet_audio_v1'||value.catalogHash!==catalogHash||!contexts(value.context))throw failure('PET_AUDIO_SELECTION_INVALID');const asset=assets.get(value.assetId);
  if(!asset||asset.contentHash!==value.contentHash||asset.species!==value.species||contextKey(asset.context)!==contextKey(value.context))throw failure('PET_AUDIO_SELECTION_INVALID');return value;
 }
 async function file(asset){let bytes;try{bytes=Buffer.from(await readAsset(asset.src));}catch{throw failure('PET_AUDIO_ASSET_MISSING');}if(bytes.length!==asset.bytes||sha(bytes)!==asset.contentHash)throw failure('PET_AUDIO_ASSET_HASH_MISMATCH');if(bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE')throw failure('PET_AUDIO_ASSET_INVALID');return bytes;}

 async function generate({scope,character,memberProfile,characterMemory,history,message,generationToken,readState}){
  let assets=await catalog();const validate=async()=>{const s=await readState();if(!same(scope,s?.scope)||s.status!=='generating'||s.generationToken!==generationToken)throw failure('PET_AUDIO_OPERATION_STALE');return s;};
  const initial=await validate(),availableContexts=[...new Map([...assets.values()].filter(a=>a.species===character.roleType).map(a=>[contextKey(a.context),a.context])).values()].map(c=>[...c]);
  const intent=await resolveSemanticIntent(freeze({purpose:'predefined_pet_audio_intent_v1',scope:{...scope},character:{...character},memberProfile:JSON.parse(JSON.stringify(memberProfile)),characterMemory:JSON.parse(JSON.stringify(characterMemory)),history:JSON.parse(JSON.stringify(history)),previousMedia:JSON.parse(JSON.stringify(initial.previousSelections||[])),currentMessage:{...message},availableContexts}));
  if(!exact(intent,['kind','species','context'])||intent.kind!=='predefined_pet_audio'||!contexts(intent.context))throw failure('PET_AUDIO_INTENT_INVALID');if(intent.species!==character.roleType)throw failure('PET_AUDIO_SPECIES_MISMATCH');
  assets=await catalog();const state=await validate(),last=(state.previousSelections||[]).map(v=>parseSelection(v,assets)).find(Boolean),candidates=[...assets.values()].filter(a=>a.species===intent.species&&contextKey(a.context)===contextKey(intent.context)).sort((a,b)=>a.assetId.localeCompare(b.assetId));if(!candidates.length)throw failure('PET_AUDIO_CONTEXT_UNAVAILABLE');const selected=candidates.find(a=>a.assetId!==last?.assetId);if(!selected)throw failure('PET_AUDIO_NO_ALTERNATIVE');await file(selected);await validate();return{mediaPayload:{kind:'predefined_pet_audio_v1',catalogHash,assetId:selected.assetId,contentHash:selected.contentHash,species:selected.species,context:[...selected.context]}};
 }
 async function makeSendRequest(operation,attemptId,scope,operationId){let assets=await catalog();const selection=parseSelection(operation.mediaPayload,assets);if(!selection)throw failure('PET_AUDIO_SELECTION_INVALID');const bytes=await file(assets.get(selection.assetId));assets=await catalog();parseSelection(selection,assets);return{operationId,attemptId,scope,selection:freeze({...selection,context:[...selection.context]}),files:Object.freeze([Object.freeze({assetId:selection.assetId,mime:'audio/wav',sha256:selection.contentHash,bytes})])};}
 return Object.freeze({generate,makeSendRequest});
}
module.exports={createPetAudioTools};
