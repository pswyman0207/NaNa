'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
const {PHYSICAL_ROOT,assertProductionRoot}=require('./physicalVoiceRoot');
const exe=path.resolve(__dirname,'../native/private-voice-io.exe'),fail=code=>Object.assign(Error(code),{code}),magic=Buffer.from('NANATT01'),trailer=Buffer.from('DONE0001');
// VOICE-WA-03 v7 nocap: frame bound derived from the provider TTS max (16,384 output tokens / 32 tok/s = 512 s WAV), same formula as privateVoiceNative.cs MaxFrame.
//   https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash-tts ; https://ai.google.dev/gemini-api/docs/tokens
const MAX_WAV=(16384/32)*48000+44,MAX_FRAME=4*Math.floor((MAX_WAV+2)/3)+4*Math.floor((16384+2)/3)+65536;
function createPrivateVoiceIo({timeoutMs=30000,mode='production'}={}){
 if(!['production','isolated_test'].includes(mode)||process.platform!=='win32'||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000)throw fail('TTS_PRIVATE_IO_UNSUPPORTED');
 const identity=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../NATIVE-HELPER-IDENTITY.json'),'utf8'));if(crypto.createHash('sha256').update(fs.readFileSync(exe)).digest('hex')!==identity.executable.sha256)throw fail('TTS_PRIVATE_NATIVE_CHANGED');const active=new Set();let closed=false;
 function run(request){
  if(closed||active.size||!request||!['root_metadata','root_prepare','physical_fixture_prepare','fixture_create','fixture_import','credential_read','artifact_put','artifact_read','parity_reserve','credential_prepare','credential_import_private','credential_ref_prepare','credential_ref_import_private','credential_ref_read','pool_catalog_put','pool_catalog_read'].includes(request.purpose)||(request.purpose.startsWith('fixture_')||request.purpose==='physical_fixture_prepare')&&mode!=='isolated_test')return Promise.reject(fail('TTS_PRIVATE_IO_UNAVAILABLE'));
  try{if(mode==='production')assertProductionRoot(request.root);else if(request.purpose==='root_metadata'||request.purpose==='root_prepare')assertProductionRoot(request.root);else if(typeof request.root!=='string'||path.resolve(request.root)!==request.root||!((path.dirname(request.root)==='C:/Users/USER-REDACTED'&&/^NanaWebsiteVoicePrivate-Probe-[a-f0-9-]{36}$/.test(path.basename(request.root)))||(path.dirname(request.root)===require('node:os').tmpdir()&&/^nana-voice-prod-[a-f0-9-]{36}$/.test(path.basename(request.root)))))throw fail('TTS_PHYSICAL_ROOT_REQUIRED');}catch{return Promise.reject(fail('TTS_PHYSICAL_ROOT_REQUIRED'));}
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
 return Object.freeze({run,assertRoot:root=>{if(mode==='production')return assertProductionRoot(root);if(typeof root!=='string'||path.resolve(root)!==root)throw fail('TTS_PHYSICAL_ROOT_REQUIRED');return root;},inspect:()=>({closed,activeHelpers:active.size,killUsed:false}),async close(){closed=true;await Promise.allSettled([...active].map(x=>x.settled));}});
}
module.exports={createPrivateVoiceIo,MAX_WAV,MAX_FRAME};
