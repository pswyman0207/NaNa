'use strict';
const path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
const {execFile}=require('node:child_process');
const {createVoiceNoteAsr,TIER2_SELECTION}=require('./voice/voiceNoteAsr.cjs');
const {createGeminiAsrHttpsTransport,ASR_MODEL}=require('./voice/geminiAsrTransport.cjs');
const {isCredentialText}=require('../vendor/voice-current28-review/source/keyFormat');
const reader=path.resolve(__dirname,'../../Read-StandaloneGeminiAsr.ps1');
const readerSha='50d6c043b7875a303fea3d89fb290063e4e6d77cf3c98999cd2a7d35068c8bc3';
async function resolveCredential(selection){
 if(selection!==TIER2_SELECTION||crypto.createHash('sha256').update(await fs.promises.readFile(reader)).digest('hex')!==readerSha)throw Error('ASR_READER_DRIFT');
 const exe=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
 return new Promise((resolve,reject)=>{
  const child=execFile(exe,['-NoLogo','-NoProfile','-NonInteractive','-File',reader],{cwd:path.dirname(reader),windowsHide:true,encoding:'buffer',timeout:15000,maxBuffer:16384},(error,out)=>{
   try{
    if(error)throw Error('ASR_PROVIDER_UNAVAILABLE');
    const opts=JSON.parse(out.toString('utf8'));
    if(opts.model!==ASR_MODEL||!isCredentialText(opts.apiKey))throw Error('ASR_PROVIDER_UNAVAILABLE');
    resolve({kind:'api_key',value:opts.apiKey});
   }catch{reject(Error('ASR_PROVIDER_UNAVAILABLE'))}finally{out?.fill(0)}
  });
  child.stdin.on('error',()=>{});child.stdin.end();
 });
}
function openStandaloneVoiceAsr({log}={}){
 return createVoiceNoteAsr({resolveCredential,transport:createGeminiAsrHttpsTransport(),log});
}
module.exports={openStandaloneVoiceAsr};