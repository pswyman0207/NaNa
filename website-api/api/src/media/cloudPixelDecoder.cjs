'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex'),failure=code=>Object.assign(Error(code),{code}),decoders=new WeakSet();
function createProductionPixelDecoder({identityPath='/app/decoder-identity.json'}={}){
 // identityPath is supplied only by the deployment composition, never an HTTP field.
 let configured=false,exe,helper,identity;const active=new Set();let closed=false;
 try{identity=JSON.parse(fs.readFileSync(identityPath,'utf8'));exe='/opt/nana-decoder/bin/python';helper=path.join(__dirname,'decode-private-upload.py');
  if(identity.pythonPath!==exe||identity.decoderVersion!=='Pillow-12.3.0'||identity.helperSha256!==hash(fs.readFileSync(helper)))throw Error();
  for(const p of [exe,helper,identityPath]){const st=fs.lstatSync(p);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw Error();}
  if(identity.pythonSha256!==hash(fs.readFileSync(exe)))throw Error();configured=true;
 }catch{}
 const decoder=Object.freeze({kind:'bounded_owned_pixel_decoder_v1',get configured(){return configured&&!closed;},async decode(bytes,signal){
  if(!configured||closed)throw failure('IMAGE_DECODER_UNAVAILABLE');if(!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>5242880||active.size)throw failure('IMAGE_DECODER_BUSY');if(signal?.aborted)throw failure('UPLOAD_CANCELLED');
  let resolveDrain;const drained=new Promise(r=>resolveDrain=r),record={drained,cancel:null};active.add(record);
  return new Promise((resolve,reject)=>{let child,parts=[],size=0,reason=null,timer;const cancel=code=>{reason??=failure(code);child?.stdin.destroy();if(child?.pid)child.kill('SIGTERM');};record.cancel=()=>cancel('UPLOAD_CANCELLED');
   const onAbort=()=>cancel('UPLOAD_CANCELLED');signal?.addEventListener('abort',onAbort,{once:true});
   try{child=spawn(exe,['-I','-B',helper],{windowsHide:true,env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8'},stdio:['pipe','pipe','ignore']});
    child.stdin.on('error',()=>{});child.on('error',()=>{reason??=failure('IMAGE_DECODER_UNAVAILABLE');});child.stdout.on('data',b=>{size+=b.length;if(size>2048)cancel('INVALID_IMAGE');else parts.push(b);});
    child.once('close',code=>{clearTimeout(timer);signal?.removeEventListener('abort',onAbort);active.delete(record);resolveDrain();if(reason){reject(reason);return;}if(code!==0||closed){reject(failure(closed?'UPLOAD_CANCELLED':'INVALID_IMAGE'));return;}
     try{const v=JSON.parse(Buffer.concat(parts).toString('utf8'));if(!v||Object.keys(v).sort().join(',')!=='contentHash,decoderVersion,height,mime,width'||v.decoderVersion!==identity.decoderVersion||!['image/png','image/jpeg','image/webp'].includes(v.mime)||![v.width,v.height].every(x=>Number.isInteger(x)&&x>=1&&x<=4096)||v.contentHash!==hash(bytes))throw Error();resolve(Object.freeze(v));}catch{reject(failure('INVALID_IMAGE'));}
    });timer=setTimeout(()=>cancel('IMAGE_DECODER_TIMEOUT'),10000);if(signal?.aborted||closed)cancel('UPLOAD_CANCELLED');else child.stdin.end(bytes);
   }catch{clearTimeout(timer);signal?.removeEventListener('abort',onAbort);active.delete(record);resolveDrain();reject(failure('IMAGE_DECODER_UNAVAILABLE'));}
  });
 },inspect:()=>({configured:configured&&!closed,activeDecoders:active.size,closed}),async close(){closed=true;for(const x of active)x.cancel?.();await Promise.allSettled([...active].map(x=>x.drained));}});decoders.add(decoder);return decoder;
}
function isPixelDecoder(value){return decoders.has(value);}
module.exports={createProductionPixelDecoder,isPixelDecoder};
