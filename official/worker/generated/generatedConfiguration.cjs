'use strict';
// This file contains no credential reader. The optional file is a nonsecret,
// operator-selected source contract; absence seals generation, not text/vision.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {canonical}=require('./ownedComfyPhotoClient.cjs');
const fail=()=>Object.assign(Error('GENERATED_CONFIGURATION_REQUIRED'),{code:'GENERATED_CONFIGURATION_REQUIRED'});
function readGeneratedConfiguration(){
 const file=path.join(__dirname,'APPROVED-GENERATED-CONFIG.json');if(!fs.existsSync(file))return null;
 const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>131072)throw fail();
 let v;try{v=JSON.parse(fs.readFileSync(file,'utf8'));}catch{throw fail();}
 if(v.kind!=='website_owned_generated_configuration_v1'||v.provider!=='existing_local_comfy'||v.endpoint!=='http://127.0.0.1:8188'||v.sharedResourceRoot!=='C:/Users/USER-REDACTED'||!path.isAbsolute(v.pythonExecutable||'')||!/^[a-f0-9]{64}$/.test(v.pythonSha256||'')||!v.workflow||createHash('sha256').update(canonical(v.workflow)).digest('hex')!==v.workflowHash)throw fail();
 return Object.freeze({pythonExecutable:v.pythonExecutable,pythonSha256:v.pythonSha256,workflow:structuredClone(v.workflow),workflowHash:v.workflowHash});
}
module.exports={readGeneratedConfiguration};
