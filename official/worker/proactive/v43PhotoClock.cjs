'use strict';const {logCaught:__wLog}=require('../errorTaxonomy.cjs');
// pp-v1 20261110: persist lastPhotoSuccessAt / lastPhotoAttemptAt / lastPhotoReviewBlockAt
// in a local JSON file so no SQL / schema / .env / Render change is required.
// Shared by user-requested and proactive generated photos.
const fs=require('node:fs'),path=require('node:path');
const SUCCESS_MS=2*3600000,ATTEMPT_MS=3600000,REVIEW_BLOCK_MS=2*3600000;
const fail=c=>Object.assign(Error(c),{code:c});
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(x)&&x!=='00000000-0000-0000-0000-000000000000';
function defaultPath(){
 const root=typeof process.env.ProgramData==='string'&&process.env.ProgramData.trim()?process.env.ProgramData:'C:\\ProgramData';
 return path.join(root,'NANA','proactive','pp-v1-photo-clock.json');
}
function scopeKey(scope){
 if(!scope||!uuid(scope.accountId)||!uuid(scope.characterId)||typeof scope.epoch!=='string'||!/^[1-9][0-9]{0,18}$/.test(scope.epoch))throw fail('V43_PHOTO_CLOCK_SCOPE_REQUIRED');
 return scope.accountId+'|'+scope.characterId+'|'+scope.epoch;
}
function cleanMs(v){return Number.isSafeInteger(v)&&v>0?v:0;}
function loadFile(file){
 try{
  const raw=fs.readFileSync(file,'utf8');
  const v=JSON.parse(raw);
  if(!v||v.version!==1||typeof v.accounts!=='object'||Array.isArray(v.accounts))return {version:1,accounts:{}};
  return v;
 }catch(e){
  if(e&&e.code==='ENOENT')return {version:1,accounts:{}};
  return {version:1,accounts:{}};
 }
}
function saveFile(file,data){
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const tmp=file+'.'+process.pid+'.tmp';
 fs.writeFileSync(tmp,JSON.stringify(data),'utf8');
 fs.renameSync(tmp,file);
}
function createPhotoClock({file=defaultPath()}={}){
 function readEntry(scope){
  const key=scopeKey(scope),data=loadFile(file),row=data.accounts[key]||{};
  return Object.freeze({
   lastPhotoSuccessAt:cleanMs(row.lastPhotoSuccessAt),
   lastPhotoAttemptAt:cleanMs(row.lastPhotoAttemptAt),
   lastPhotoReviewBlockAt:cleanMs(row.lastPhotoReviewBlockAt)
  });
 }
 function write(scope,patch){
  const key=scopeKey(scope),data=loadFile(file),prev=data.accounts[key]||{};
  const next={
   lastPhotoSuccessAt:cleanMs(patch.lastPhotoSuccessAt!==undefined?patch.lastPhotoSuccessAt:prev.lastPhotoSuccessAt),
   lastPhotoAttemptAt:cleanMs(patch.lastPhotoAttemptAt!==undefined?patch.lastPhotoAttemptAt:prev.lastPhotoAttemptAt),
   lastPhotoReviewBlockAt:cleanMs(patch.lastPhotoReviewBlockAt!==undefined?patch.lastPhotoReviewBlockAt:prev.lastPhotoReviewBlockAt)
  };
  data.accounts[key]=next;
  try{saveFile(file,data);}catch(__wErr){__wLog('proactive/v43PhotoClock.cjs:52',__wErr);}
  return Object.freeze(next);
 }
 function intervalState(scope,now){
  if(!Number.isSafeInteger(now)||now<0)throw fail('V43_CLOCK_INVALID');
  const st=readEntry(scope);
  const successWait=st.lastPhotoSuccessAt?st.lastPhotoSuccessAt+SUCCESS_MS-now:0;
  const attemptWait=st.lastPhotoAttemptAt?st.lastPhotoAttemptAt+ATTEMPT_MS-now:0;
  const reviewWait=st.lastPhotoReviewBlockAt?st.lastPhotoReviewBlockAt+REVIEW_BLOCK_MS-now:0;
  const wait=Math.max(0,successWait,attemptWait,reviewWait);
  return Object.freeze({...st,elapsed:wait<=0,waitMs:wait,reason:wait<=0?'elapsed':(reviewWait>=wait&&reviewWait>0?'review_block':(successWait>=wait&&successWait>0?'success':'attempt'))});
 }
 function record(scope,kind,now){
  if(!Number.isSafeInteger(now)||now<0)throw fail('V43_CLOCK_INVALID');
  if(kind==='success')return write(scope,{lastPhotoSuccessAt:now,lastPhotoAttemptAt:now});
  if(kind==='review_block')return write(scope,{lastPhotoAttemptAt:now,lastPhotoReviewBlockAt:now});
  if(kind==='attempt')return write(scope,{lastPhotoAttemptAt:now});
  if(kind==='not_started')return readEntry(scope);
  throw fail('V43_PHOTO_CLOCK_EVENT_INVALID');
 }
 return Object.freeze({file,read:readEntry,intervalState,record,SUCCESS_MS,ATTEMPT_MS,REVIEW_BLOCK_MS});
}
module.exports={createPhotoClock,defaultPath,SUCCESS_MS,ATTEMPT_MS,REVIEW_BLOCK_MS};
