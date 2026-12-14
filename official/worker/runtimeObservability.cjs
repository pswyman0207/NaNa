'use strict';
// Read-only, best-effort diagnostics. No authority, retry or readiness decisions.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const digest=value=>createHash('sha256').update(value).digest('hex');
const {projectPhotoLifecycle,safeUuidRef:ref}=require('./photoLifecycleEvents.cjs');
let identity=null,lastVoice=null,bucketStart=0,bucketCount=0;
function write(value){try{process.stdout.write(JSON.stringify(value)+'\n');return true;}catch{return false;}}
function releaseId(){return identity?.releaseId??null;}
function readBounded(file,limit,onRead=()=>{}){
 if(!fs.statSync(file).isFile())throw Error('SOURCE_NOT_REGULAR');
 const fd=fs.openSync(file,'r');
 try{
  const stat=fs.fstatSync(fd);if(!stat.isFile()||!Number.isSafeInteger(stat.size)||stat.size<0||stat.size>limit)throw Error('SOURCE_LIMIT');
  // One extra byte detects growth without ever reading an unbounded file.
  const bytes=Buffer.alloc(stat.size+1);let used=0;
  while(used<bytes.length){const n=fs.readSync(fd,bytes,used,bytes.length-used,null);if(n===0)break;used+=n;onRead(n);}
  if(used!==stat.size)throw Error('SOURCE_CHANGED');
  return bytes.subarray(0,used);
 }finally{fs.closeSync(fd);}
}
function insideRoot(root,file){const relative=path.relative(root,file);return relative!==''&&!relative.startsWith('..')&&!path.isAbsolute(relative);}
function initializeWorkerIdentity(root,instance){
 if(identity)return identity;
 try{
  const realRoot=fs.realpathSync(root),manifestPath=fs.realpathSync(path.join(realRoot,'SOURCE-MANIFEST.json'));
  if(!insideRoot(realRoot,manifestPath))throw Error('MANIFEST_OUTSIDE_ROOT');
  const raw=readBounded(manifestPath,1024*1024);
  const manifest=JSON.parse(raw.toString('utf8'));
  if(!Array.isArray(manifest.files)||manifest.files.length>1024)throw Error('MANIFEST_INVALID');
  const rows=[],seen=new Set();let invalid=0,missing=0,mismatched=0,totalBytes=0;
  for(const entry of manifest.files){
   const name=entry?.path;
   if(typeof name!=='string'||name.length>240||!/^worker\/[A-Za-z0-9_./-]+\.(?:cjs|js)$/.test(name)||
      name.split('/').some(x=>!x||x==='.'||x==='..'||['node_modules','backups','credentials'].includes(x))||
      typeof entry.sha256!=='string'||!/^([a-f0-9]{64})$/i.test(entry.sha256)||seen.has(name)){invalid++;continue;}
   seen.add(name);
   try{
    const file=fs.realpathSync(path.join(realRoot,name.slice(7)));
    if(!insideRoot(realRoot,file))throw Error('SOURCE_OUTSIDE_ROOT');
    const bytes=readBounded(file,Math.min(2*1024*1024,32*1024*1024-totalBytes),n=>{totalBytes+=n;});
    const hash=digest(bytes);
    if(hash!==entry.sha256.toLowerCase())mismatched++;
    rows.push([name,hash]);
   }catch{missing++;rows.push([name,'unavailable']);}
  }
  rows.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
  const sourceDigest=digest(JSON.stringify(rows)),manifestDigest=digest(raw);
  identity=Object.freeze({component:'wa_worker',releaseId:digest(sourceDigest+manifestDigest).slice(0,24),
   sourceDigest,manifestDigest,basis:'startup_disk_snapshot',coverage:'manifest_worker_js_files',
   loadedCodeAttested:false,sourceCount:rows.length,invalidEntries:invalid,unavailableFiles:missing,mismatchedFiles:mismatched,
   processId:process.pid,instance:ref(instance),observedAt:new Date().toISOString()});
 }catch{
  identity=Object.freeze({component:'wa_worker',releaseId:null,basis:'startup_identity_unavailable',loadedCodeAttested:false,
   processId:process.pid,instance:ref(instance),observedAt:new Date().toISOString()});
 }
 write({event:'PUBLIC_WORKER_RELEASE_IDENTITY',...identity});return identity;
}
function photoLifecycle(input={}){
 try{
  const now=Date.now(),event=projectPhotoLifecycle(input,releaseId(),now);
  if(!event)return false;
  if(now-bucketStart>=60000){bucketStart=now;bucketCount=0;}
  if(++bucketCount>300){if(bucketCount===301)write({event:'PUBLIC_PHOTO_LIFECYCLE_SUPPRESSED',releaseId:releaseId(),windowMs:60000});return false;}
  return write(event);
 }catch{return false;}
}
const VOICE_STATES=new Set(['starting','ready','sealed','unavailable']);
const VOICE_REASONS=new Set(['metadata_expired','metadata_invalid_or_expired','metadata_read_failed_keeping_last_known','metadata_read_failed','rebuild_failed_keeping_last_known','build_failed']);
const count=value=>Number.isSafeInteger(value)&&value>=0&&value<=2147483647?value:null;
function reportVoiceState(resources,enabled){
 try{
  const raw=resources&&typeof resources.inspect==='function'?resources.inspect():null;
  const expiry=typeof raw?.expiresAt==='string'?Date.parse(raw.expiresAt):NaN;
  const metadataCurrent=Number.isFinite(expiry)?expiry>Date.now():null;
  const state=VOICE_STATES.has(raw?.state)?raw.state:raw?'static_resources':'unavailable';
  const configured=raw?.configured===true,active=typeof raw?.active==='boolean'?raw.active:count(raw?.active)!==null?raw.active>0:null,quarantined=typeof raw?.quarantined==='boolean'?raw.quarantined:null;
  const eligibility=!enabled?'disabled':!configured||state==='sealed'||state==='unavailable'?'unavailable':
   metadataCurrent===false?'metadata_expired':quarantined===true?'quarantined':active===true?'busy':
   metadataCurrent===true?'metadata_current_not_provider_verified':'metadata_unverified';
  const safe={enabled:enabled===true,configured,state,reason:VOICE_REASONS.has(raw?.reason)?raw.reason:null,
   eligibility,generation:count(raw?.generation),expiresAt:Number.isFinite(expiry)?new Date(expiry).toISOString():null,
   metadataCurrent,active,quarantined,profileCount:count(raw?.profileCount),googleCalls:count(raw?.googleCalls),
   providerReadinessVerified:false,handsetPlaybackVerified:false};
  const signature=JSON.stringify(safe);if(signature===lastVoice)return;lastVoice=signature;
  write({event:'PUBLIC_WORKER_TTS_DIAGNOSTICS',releaseId:releaseId(),...safe,atUtc:new Date().toISOString()});
 }catch{
  if(lastVoice!=='inspect_unavailable'){lastVoice='inspect_unavailable';write({event:'PUBLIC_WORKER_TTS_DIAGNOSTICS',releaseId:releaseId(),eligibility:'inspect_unavailable',providerReadinessVerified:false});}
 }
}
module.exports={initializeWorkerIdentity,releaseId,photoLifecycle,reportVoiceState};