'use strict';
const path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
const {execFile}=require('node:child_process');

const TTS_MODEL='gemini-3.8-flash-tts';
const {isCredentialText}=require('../vendor/voice-current28-review/source/keyFormat');
const reader=path.resolve(__dirname,'../../Read-StandaloneGeminiTts.ps1');
const readerSha='b315fd5b9ad80f427d75fae37e36e4b29d0518659f20f139c4172790890f1979';
async function resolveCredential(selection){
 if(selection?.credentialRef!=='website-gemini-primary-tier2-v1'||selection.projectNumber!=='82829645547'||selection.projectRef!=='gen-lang-client-0845711959'||selection.qualificationRef!=='website-tier2-original16-v1'||crypto.createHash('sha256').update(await fs.promises.readFile(reader)).digest('hex')!==readerSha)throw Error('TTS_READER_DRIFT');
 const exe=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
 return new Promise((resolve,reject)=>{
  const child=execFile(exe,['-NoLogo','-NoProfile','-NonInteractive','-File',reader],{cwd:path.dirname(reader),windowsHide:true,encoding:'buffer',timeout:15000,maxBuffer:16384},(error,out)=>{
   try{
    if(error)throw Error('TTS_PROVIDER_UNAVAILABLE');
    const opts=JSON.parse(out.toString('utf8'));
    if(opts.model!==TTS_MODEL||!isCredentialText(opts.apiKey))throw Error('TTS_PROVIDER_UNAVAILABLE');
    resolve({kind:'api_key',value:opts.apiKey});
   }catch{reject(Error('TTS_PROVIDER_UNAVAILABLE'))}finally{out?.fill(0)}
  });
  child.stdin.on('error',()=>{});child.stdin.end();
 });
}
module.exports={resolve:resolveCredential,close(){}};