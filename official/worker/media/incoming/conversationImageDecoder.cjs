'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process'),{createHash}=require('node:crypto');
const sha=b=>createHash('sha256').update(b).digest('hex'),fail=code=>Object.assign(Error(code),{code});
// VISION-WA-01: bounded concurrency (semaphore, default 1, max 2), bounded wait queue, explicit hard subprocess timeout.
function createConversationImageDecoder({pythonExecutable,pythonSha256,decoderVersion,maxConcurrent=2,timeoutMs=60000,maxWaiting=16,waitTimeoutMs=120000}={}){
 if(!Number.isInteger(maxConcurrent)||maxConcurrent<1||maxConcurrent>8||!Number.isInteger(timeoutMs)||timeoutMs<1000||timeoutMs>300000||!Number.isInteger(maxWaiting)||maxWaiting<0||maxWaiting>64||!Number.isInteger(waitTimeoutMs)||waitTimeoutMs<1||waitTimeoutMs>600000)throw fail('WA_IMAGE_DECODER_UNAVAILABLE');
 const helper=path.resolve(__dirname,'../../vendor/human-vision-caller-review/source/normalize-human-image.py');
 /* sticker-vision: first-frame helper for WhatsApp stickers only; missing/invalid -> sticker decode fails alone, photos unaffected. */const stickerHelper=path.resolve(__dirname,'../../vendor/human-vision-caller-review/source/normalize-sticker-image.py');
 if(!path.isAbsolute(pythonExecutable||'')||!/^[a-f0-9]{64}$/.test(pythonSha256||'')||decoderVersion!=='Pillow-12.3.0')throw fail('WA_IMAGE_DECODER_UNAVAILABLE');
 for(const f of [pythonExecutable,helper]){let p=f;for(;;){const s=fs.lstatSync(p);if(s.isSymbolicLink()||p!==f&&!s.isDirectory())throw fail('WA_IMAGE_DECODER_UNAVAILABLE');const up=path.dirname(p);if(up===p)break;p=up;}const s=fs.lstatSync(f);if(!s.isFile()||s.nlink!==1)throw fail('WA_IMAGE_DECODER_UNAVAILABLE');}
 if(sha(fs.readFileSync(pythonExecutable))!==pythonSha256)throw fail('WA_IMAGE_DECODER_UNAVAILABLE');
 const helperHash=sha(fs.readFileSync(helper)),active=new Set(),waiting=[];let closed=false,running=0;
 let stickerHash=null;try{let p=stickerHelper;for(;;){const s=fs.lstatSync(p);if(s.isSymbolicLink()||p!==stickerHelper&&!s.isDirectory())throw fail('STICKER_HELPER');const up=path.dirname(p);if(up===p)break;p=up;}const s=fs.lstatSync(stickerHelper);if(!s.isFile()||s.nlink!==1)throw fail('STICKER_HELPER');stickerHash=sha(fs.readFileSync(stickerHelper));}catch{stickerHash=null;}
 function acquire(){if(closed)return Promise.reject(fail('WA_IMAGE_DECODER_CLOSED'));if(running<maxConcurrent){running++;return Promise.resolve();}if(waiting.length>=maxWaiting)return Promise.reject(fail('WA_IMAGE_DECODER_BUSY'));
  return new Promise((resolve,reject)=>{const w={resolve,reject,timer:null};w.timer=setTimeout(()=>{const i=waiting.indexOf(w);if(i>=0)waiting.splice(i,1);reject(fail('WA_IMAGE_DECODER_BUSY'));},waitTimeoutMs);waiting.push(w);});}
 function releaseSlot(){const w=waiting.shift();if(w){clearTimeout(w.timer);w.resolve();}else running--;}
 async function decode(original,options){const firstFrame=options?.firstFrame===true;if(firstFrame&&!stickerHash)throw fail('WA_IMAGE_DECODER_UNAVAILABLE');
  if(closed||!Buffer.isBuffer(original)||original.length<1||original.length>512*1024*1024)throw fail('WA_IMAGE_DECODER_UNAVAILABLE');
  await acquire();try{return await decodeOne(original,firstFrame);}finally{releaseSlot();}
 }
 async function decodeOne(original,firstFrame=false){const h=firstFrame?stickerHelper:helper,hh=firstFrame?stickerHash:helperHash;
  if(closed)throw fail('WA_IMAGE_DECODER_CLOSED');
  const owned=Buffer.from(original),originalHash=sha(owned);let child,output=Buffer.alloc(0),timer,failed=false;
  const work=new Promise((resolve,reject)=>{
   const bad=()=>{failed=true;if(child?.exitCode===null&&child?.signalCode===null)child.kill();};
   try{if(sha(fs.readFileSync(h))!==hh)throw fail('WA_IMAGE_DECODER_UNAVAILABLE');child=spawn(pythonExecutable,['-I','-B',h],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{SystemRoot:'C:\\Windows'}});
    child.on('error',bad);child.stdin.on('error',bad);child.stderr.on('data',bad);child.stdout.on('data',b=>{if(output.length+b.length>512*1024*1024+65536){bad();return;}const old=output;output=Buffer.concat([old,b]);old.fill(0);});
    child.once('close',code=>{clearTimeout(timer);let bytes;try{if(code!==0||failed||closed||output.length<5)throw fail('WA_IMAGE_INVALID');const n=output.readUInt32LE(0);if(n<1||n>8192||output.length<=4+n)throw fail('WA_IMAGE_INVALID');const v=JSON.parse(output.subarray(4,4+n).toString('utf8'));bytes=Buffer.from(output.subarray(4+n));if(v.decoderVersion!==decoderVersion||v.originalHash!==originalHash||v.normalizedHash!==sha(bytes)||bytes.length>512*1024*1024||!bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))||![v.width,v.height].every(x=>Number.isInteger(x)&&x>=1&&x<=65535))throw fail('WA_IMAGE_INVALID');resolve(Object.freeze({...v,bytes}));bytes=null;}catch{bytes?.fill(0);reject(fail('WA_IMAGE_INVALID'));}finally{owned.fill(0);output.fill(0);}});
    timer=setTimeout(()=>{bad();setTimeout(()=>reject(fail('WA_IMAGE_INVALID')),2000).unref();},timeoutMs);child.stdin.end(owned);
   }catch{owned.fill(0);output.fill(0);reject(fail('WA_IMAGE_DECODER_UNAVAILABLE'));}
  });active.add(work);try{return await work;}finally{active.delete(work);}
 }
 return Object.freeze({decode,inspect:()=>({closed,active:active.size,waiting:waiting.length,maxConcurrent,decoderVersion,stickerHelperReady:!!stickerHash}),async close(){closed=true;for(const w of waiting.splice(0)){clearTimeout(w.timer);w.reject(fail('WA_IMAGE_DECODER_CLOSED'));}await Promise.allSettled([...active]);}});
}
module.exports={createConversationImageDecoder};
