'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {PHOTO_KIND,matchesPetPhotoReference}=require('./petPhotoReference.cjs');
const sources=new WeakSet(),artifacts=new WeakMap(),sha=b=>crypto.createHash('sha256').update(b).digest('hex'),fail=c=>Object.assign(Error(c),{code:c});
function mimeOf(bytes){if(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return'image/png';if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return'image/jpeg';if(bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP')return'image/webp';throw fail('PHOTO_SOURCE_INVALID');}
function regularChain(file){for(let p=path.resolve(file);;){const s=fs.lstatSync(p);if(s.isSymbolicLink()||p!==file&&!s.isDirectory())throw fail('PHOTO_PATH_REFUSED');const next=path.dirname(p);if(next===p)return;p=next;}}
function createReferencePhotoSource({query,instance,catalog,galleryRoot}={}){
 if(typeof query!=='function'||typeof instance!=='string'||!path.isAbsolute(galleryRoot||''))throw fail('PHOTO_SOURCE_REQUIRED');const root=path.resolve(galleryRoot),allEntries=catalog?.gallery?.assets||[],entries=new Map(allEntries.filter(x=>['male','female'].includes(x.roleType)&&x.petBreedId===null).map(x=>[x.galleryAssetId,Object.freeze({...x})])),petEntries=new Map(allEntries.filter(x=>['cat','dog'].includes(x.roleType)&&typeof x.petBreedId==='string').map(x=>[x.galleryAssetId,Object.freeze({...x})]));let closed=false;const owned=new Set();
 function readGallery(s,pet=false){regularChain(root);const a=(pet?petEntries:entries).get(s.galleryAssetId);if(closed||!a||a.contentHash!==s.contentHash||(pet&&(a.roleType!==s.roleType||a.petBreedId!==s.petBreedId)))throw fail('PHOTO_GALLERY_SCOPE_REQUIRED');const file=path.resolve(root,a.publicSrc);if(!file.startsWith(root+path.sep))throw fail('PHOTO_PATH_REFUSED');regularChain(file);const fd=fs.openSync(file,'r');try{const before=fs.fstatSync(fd);if(!before.isFile()||before.nlink!==1||before.size<1||before.size>5242880)throw fail('PHOTO_SOURCE_INVALID');const bytes=fs.readFileSync(fd),after=fs.fstatSync(fd);if(before.dev!==after.dev||before.ino!==after.ino||before.size!==after.size||before.mtimeMs!==after.mtimeMs||bytes.length!==before.size||sha(bytes)!==a.contentHash){bytes.fill(0);throw fail('PHOTO_SOURCE_HASH_CHANGED');}return bytes;}finally{fs.closeSync(fd);}}
 const source=Object.freeze({
 seedPet(reference){if(reference?.kind!==PHOTO_KIND)throw fail('PHOTO_REFERENCE_REQUIRED');const bytes=readGallery(reference,true);try{return{mime:mimeOf(bytes),byteLength:bytes.length};}finally{bytes.fill(0);}},
 capturePet({scope,operationId,payload,reference}){
  const {mime,byteLength,...bound}=payload||{};
  if(!reference||reference.kind!==PHOTO_KIND||!['accountId','characterId','epoch','configVersion'].every(k=>scope?.[k]===reference[k])||
   typeof operationId!=='string'||!matchesPetPhotoReference(reference,bound))throw fail('PHOTO_REFERENCE_REQUIRED');
  let bytes=readGallery(reference,true);
  try{
   if(bytes.length!==byteLength||mimeOf(bytes)!==mime)throw fail('PHOTO_SOURCE_HASH_CHANGED');
   const ref=Object.freeze({});
   artifacts.set(ref,{source,scope:structuredClone(scope),operationId,payload:structuredClone(payload),bytes});
   owned.add(ref);bytes=null;
   return ref;
  }finally{bytes?.fill(0);}
 },
 seed(selection){if(closed||!selection||!['gallery','upload'].includes(selection.kind))throw fail('PHOTO_SELECTION_REQUIRED');if(selection.kind==='gallery'){const b=readGallery(selection);try{return{mime:mimeOf(b),byteLength:b.length};}finally{b.fill(0);}}if(!['image/png','image/jpeg','image/webp'].includes(selection.mime)||!Number.isInteger(selection.byteSize)||selection.byteSize<1||selection.byteSize>5242880)throw fail('PHOTO_SELECTION_REQUIRED');return{mime:selection.mime,byteLength:selection.byteSize};},async capture({scope,operationId,payload}){let bytes;if(closed||payload?.kind!=='selected_human_reference_photo_v1'||payload.referenceOnly!==true)throw fail('PHOTO_REFERENCE_REQUIRED');try{if(payload.sourceKind==='gallery')bytes=readGallery({galleryAssetId:payload.galleryAssetId,contentHash:payload.contentHash});else{const r=await query('select local_sandbox.website_read_human_photo_private($1,$2,$3) state',[scope.accountId,operationId,instance]);if(r?.contentHash!==payload.contentHash||r.byteLength!==payload.byteLength||typeof r.base64!=='string'||r.base64.length>7100000)throw fail('PHOTO_PRIVATE_BYTES_STALE');bytes=Buffer.from(r.base64,'base64');}
 if(closed||bytes.length!==payload.byteLength||sha(bytes)!==payload.contentHash||mimeOf(bytes)!==payload.mime)throw fail('PHOTO_SOURCE_HASH_CHANGED');const ref=Object.freeze({});artifacts.set(ref,{source,scope:structuredClone(scope),operationId,payload:structuredClone(payload),bytes});owned.add(ref);bytes=null;return ref;}finally{bytes?.fill(0);}},release(ref){const a=artifacts.get(ref);if(a?.source===source){a.bytes.fill(0);artifacts.delete(ref);owned.delete(ref);}},async close(){closed=true;for(const ref of owned){artifacts.get(ref)?.bytes.fill(0);artifacts.delete(ref);}owned.clear();}});sources.add(source);return source;
}
function readPhotoArtifact(source,ref,request){const a=artifacts.get(ref);if(!sources.has(source)||a?.source!==source||a.operationId!==request.operationId||JSON.stringify(a.scope)!==JSON.stringify(request.scope)||JSON.stringify(a.payload)!==JSON.stringify(request.mediaPayload))throw fail('PHOTO_NATIVE_ARTIFACT_REQUIRED');return Buffer.from(a.bytes);}
module.exports={createReferencePhotoSource,readPhotoArtifact,isReferencePhotoSource:s=>sources.has(s)};
