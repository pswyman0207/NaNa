'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex'),failure=code=>Object.assign(Error(code),{code}),croppers=new WeakSet();
/**
 * Bounded YuNet head-crop helper for ALY-14. Candidate only — wire from privateImageApi after decode.
 * identityPath must pin python + helper + model hashes (extended decoder identity).
 */
function createProductionFaceCropper({identityPath='/app/face-crop-identity.json'}={}){
 let configured=false,exe,helper,model,identity;const active=new Set();let closed=false;
 try{
  identity=JSON.parse(fs.readFileSync(identityPath,'utf8'));
  exe='/opt/nana-decoder/bin/python';
  helper=path.join(__dirname,'crop_private_upload_face.py');
  model=path.join(__dirname,'face_detection_yunet_2023mar.onnx');
  if(identity.pythonPath!==exe||identity.helperSha256!==hash(fs.readFileSync(helper))||identity.modelSha256!==hash(fs.readFileSync(model))||identity.method!=='yunet_head_rect_v1')throw Error();
  for(const p of [exe,helper,model,identityPath]){const st=fs.lstatSync(p);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw Error();}
  if(identity.pythonSha256!==hash(fs.readFileSync(exe)))throw Error();
  configured=true;
 }catch{}
 const cropper=Object.freeze({kind:'bounded_yunet_head_crop_v1',get configured(){return configured&&!closed;},async crop(bytes,signal){
  if(!configured||closed)throw failure('FACE_CROP_UNAVAILABLE');
  if(!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>5242880||active.size)throw failure('FACE_CROP_BUSY');
  if(signal?.aborted)throw failure('UPLOAD_CANCELLED');
  let resolveDrain;const drained=new Promise(r=>resolveDrain=r),record={drained,cancel:null};active.add(record);
  return new Promise((resolve,reject)=>{let child,out=[],err=[],outSize=0,errSize=0,reason=null,timer;
   const cancel=code=>{reason??=failure(code);child?.stdin.destroy();if(child?.pid)child.kill('SIGTERM');};
   record.cancel=()=>cancel('UPLOAD_CANCELLED');
   const onAbort=()=>cancel('UPLOAD_CANCELLED');signal?.addEventListener('abort',onAbort,{once:true});
   try{
    child=spawn(exe,['-I','-B',helper,'--model',model],{windowsHide:true,env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8'},stdio:['pipe','pipe','pipe']});
    child.stdin.on('error',()=>{});
    child.on('error',()=>{reason??=failure('FACE_CROP_UNAVAILABLE');});
    child.stdout.on('data',b=>{outSize+=b.length;if(outSize>5242880)cancel('INVALID_IMAGE');else out.push(b);});
    child.stderr.on('data',b=>{errSize+=b.length;if(errSize>8192)cancel('INVALID_IMAGE');else err.push(b);});
    child.once('close',code=>{
     clearTimeout(timer);signal?.removeEventListener('abort',onAbort);active.delete(record);resolveDrain();
     if(reason){reject(reason);return;}
     let meta=null;try{meta=JSON.parse(Buffer.concat(err).toString('utf8').trim().split(/\n/).filter(Boolean).pop());}catch{}
     if(code!==0||closed){
      const errCode=typeof meta?.error==='string'?meta.error:'FACE_NOT_DETECTED';
      reject(failure(errCode==='FACE_NOT_DETECTED'||errCode==='EMPTY_CROP'||errCode==='CROP_TOO_LARGE'?errCode:'FACE_NOT_DETECTED'));
      return;
     }
     const png=Buffer.concat(out);
     try{
      if(!meta||meta.ok!==true||meta.mime!=='image/png'||meta.contentHash!==hash(png)||meta.byteSize!==png.length||![meta.width,meta.height].every(x=>Number.isInteger(x)&&x>=1&&x<=4096))throw Error();
      resolve(Object.freeze({bytes:png,mime:'image/png',width:meta.width,height:meta.height,contentHash:meta.contentHash,meta}));
     }catch{reject(failure('FACE_CROP_INVALID'));}
    });
    timer=setTimeout(()=>cancel('FACE_CROP_TIMEOUT'),15000);
    if(signal?.aborted||closed)cancel('UPLOAD_CANCELLED');else child.stdin.end(bytes);
   }catch{clearTimeout(timer);signal?.removeEventListener('abort',onAbort);active.delete(record);resolveDrain();reject(failure('FACE_CROP_UNAVAILABLE'));}
  });
 },inspect:()=>({configured:configured&&!closed,activeCroppers:active.size,closed}),async close(){closed=true;for(const x of active)x.cancel?.();await Promise.allSettled([...active].map(x=>x.drained));}});
 croppers.add(cropper);return cropper;
}
function isFaceCropper(value){return croppers.has(value);}
module.exports={createProductionFaceCropper,isFaceCropper};
