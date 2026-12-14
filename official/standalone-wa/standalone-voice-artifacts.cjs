'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
const ARTIFACT_ROOT="C:\\ProgramData\\NANA\\StandaloneWA\\voice-artifacts-v1",exe=path.resolve(__dirname,'StandaloneVoiceArtifact.exe');
const fail=code=>Object.assign(Error(code),{code}),magic=Buffer.from('NANATT01'),trailer=Buffer.from('DONE0001');
const MAX_WAV=(16384/32)*48000+44,MAX_FRAME=4*Math.floor((MAX_WAV+2)/3)+4*Math.floor((16384+2)/3)+65536;
function createArtifactIo(){
 if(crypto.createHash('sha256').update(fs.readFileSync(exe)).digest('hex')!=='f6b221ce010f5660edb331ba38504ecba80dd90d2db992a5f358c67e64934f81')throw fail('TTS_PRIVATE_NATIVE_CHANGED');
 const active=new Set(), timeoutMs=30000;let closed=false;
 function run(request){
  if(closed||!request||request.root!==ARTIFACT_ROOT||!['artifact_put','artifact_read'].includes(request.purpose))return Promise.reject(fail('TTS_ARTIFACT_REQUIRED'));
  const body=Buffer.from(JSON.stringify(request));if(body.length>MAX_FRAME)return Promise.reject(fail('TTS_PRIVATE_IO_BOUND'));
  const nonce=crypto.randomBytes(32),length=Buffer.alloc(4);length.writeUInt32LE(body.length);const record={settled:null};active.add(record);
  let rejectCaller,timer;const caller=new Promise((resolve,reject)=>{rejectCaller=reject;const child=spawn(exe,[],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',PATH:'C:\\Windows\\System32'}});let size=0,stderr=0,overflow=false,ioError=false;const chunks=[];
   record.settled=new Promise(done=>{child.stdout.on('data',b=>{size+=b.length;if(size<=MAX_FRAME+52)chunks.push(b);else overflow=true;});child.stderr.on('data',b=>{stderr+=b.length;if(stderr>4096)overflow=true;});child.stdin.on('error',()=>{ioError=true;});child.once('error',()=>{ioError=true;});child.once('close',code=>{active.delete(record);clearTimeout(timer);try{const packet=Buffer.concat(chunks);if(code!==0||overflow||ioError||packet.length<52||!packet.subarray(0,8).equals(magic)||packet.readUInt32LE(8)>MAX_FRAME||packet.length!==52+packet.readUInt32LE(8)||!crypto.timingSafeEqual(packet.subarray(12,44),nonce)||!packet.subarray(-8).equals(trailer))throw fail('TTS_PRIVATE_IO_FAILED');resolve(Buffer.from(packet.subarray(44,-8)));}catch{reject(fail('TTS_PRIVATE_IO_FAILED'));}finally{body.fill(0);nonce.fill(0);for(const b of chunks)b.fill(0);done();}});});
   child.stdin.end(Buffer.concat([nonce,length,body]));
  });
  timer=setTimeout(()=>rejectCaller(fail('TTS_PRIVATE_IO_TIMEOUT')),timeoutMs);
  // Deadline returns a failure but never kills/detaches an unknown helper or permits a second concurrent operation.
  return caller;
 }
 return Object.freeze({run,async close(){closed=true;await Promise.allSettled([...active].map(x=>x.settled));}});
}
module.exports={ARTIFACT_ROOT,createArtifactIo};
