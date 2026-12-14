'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const BIN=path.resolve(__dirname,'../../standalone-voice-ffmpeg.exe');
function fixedVoiceCodec(){const fail=()=>Object.assign(Error('VOICE_FFMPEG_IDENTITY_REQUIRED'),{code:'VOICE_FFMPEG_IDENTITY_REQUIRED'});for(let p=BIN;;p=path.dirname(p)){const s=fs.lstatSync(p);if(s.isSymbolicLink())throw fail();if(p===BIN&&(!s.isFile()||s.nlink!==1||s.size!==82797568))throw fail();if(path.dirname(p)===p)break;}if(createHash('sha256').update(fs.readFileSync(BIN)).digest('hex')!=='04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00')throw fail();return Object.freeze({ffmpegBin:BIN,allowWavFallback:false});}
module.exports={fixedVoiceCodec};
