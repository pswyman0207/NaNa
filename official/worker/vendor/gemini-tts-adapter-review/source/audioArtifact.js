'use strict';
const {createHash}=require('node:crypto'),sha=b=>createHash('sha256').update(b).digest('hex'),fail=code=>Object.assign(Error(code),{code});
// VOICE-WA-03 v7 nocap: own 30 s cap (1,440,000 PCM / 2 MiB wire) removed. Bound = provider max output:
//   gemini-3.8-flash-tts "Output token limit 16,384" https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash-tts
//   audio "32 tokens per second" https://ai.google.dev/gemini-api/docs/tokens  -> 16384/32 = 512 s; 24 kHz mono s16le = 48,000 B/s.
//   Wire WAV may carry extra RIFF chunks, so the wire bound allows 64 KiB of chunk overhead over the canonical WAV.
const TTS_MAX_OUTPUT_TOKENS=16384,AUDIO_TOKENS_PER_SECOND=32,TTS_MAX_SECONDS=TTS_MAX_OUTPUT_TOKENS/AUDIO_TOKENS_PER_SECOND,TTS_MAX_PCM_BYTES=TTS_MAX_SECONDS*48000,TTS_MAX_WAV_BYTES=TTS_MAX_PCM_BYTES+44,TTS_MAX_WIRE_AUDIO_BYTES=TTS_MAX_WAV_BYTES+65536,TTS_MAX_WIRE_BASE64_CHARS=4*Math.ceil(TTS_MAX_WIRE_AUDIO_BYTES/3),TTS_MAX_RESPONSE_BYTES=TTS_MAX_WIRE_BASE64_CHARS+1048576;
function canonicalWave(pcm){
 if(!Buffer.isBuffer(pcm)||!pcm.length||pcm.length%2||pcm.length>TTS_MAX_PCM_BYTES||Math.round(pcm.length/48)<1)throw fail('TTS_PCM_BOUND');
 const out=Buffer.alloc(44+pcm.length);out.write('RIFF');out.writeUInt32LE(out.length-8,4);out.write('WAVE',8);out.write('fmt ',12);out.writeUInt32LE(16,16);out.writeUInt16LE(1,20);out.writeUInt16LE(1,22);out.writeUInt32LE(24000,24);out.writeUInt32LE(48000,28);out.writeUInt16LE(2,32);out.writeUInt16LE(16,34);out.write('data',36);out.writeUInt32LE(pcm.length,40);pcm.copy(out,44);return out;
}
function normalizeAudio({bytes,mimeType,rawPcmContract=null}={}){
 if(!Buffer.isBuffer(bytes)||bytes.length<2||bytes.length>TTS_MAX_WIRE_AUDIO_BYTES||typeof mimeType!=='string'||mimeType.length>160)throw fail('TTS_AUDIO_INVALID');
 let pcm,classification,byteRateCorrected=false,blockAlignCorrected=false,chunks=0;
 if(mimeType.toLowerCase()==='audio/wav'){
  if(bytes.length<12||bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE'||bytes.readUInt32LE(4)!==bytes.length-8)throw fail('TTS_WAV_CONTAINER_INVALID');
  let offset=12,format=null,data=null;
  while(offset<bytes.length){if(++chunks>64||offset+8>bytes.length)throw fail('TTS_WAV_CONTAINER_INVALID');const id=bytes.toString('ascii',offset,offset+4),size=bytes.readUInt32LE(offset+4),start=offset+8,end=start+size,next=end+(size%2);if(size===0xffffffff||end>bytes.length||next>bytes.length)throw fail('TTS_WAV_CONTAINER_INVALID');
   if(id==='fmt '){if(format||![16,18].includes(size)||size===18&&bytes.readUInt16LE(start+16)!==0)throw fail('TTS_WAV_FORMAT_INVALID');format={tag:bytes.readUInt16LE(start),channels:bytes.readUInt16LE(start+2),rate:bytes.readUInt32LE(start+4),byteRate:bytes.readUInt32LE(start+8),align:bytes.readUInt16LE(start+12),bits:bytes.readUInt16LE(start+14)};}
   if(id==='data'){if(data)throw fail('TTS_WAV_CONTAINER_INVALID');data=bytes.subarray(start,end);}
   offset=next;
  }
  if(!format||!data||format.tag!==1||format.channels!==1||format.rate!==24000||format.bits!==16)throw fail('TTS_WAV_FORMAT_INVALID');
  pcm=Buffer.from(data);byteRateCorrected=format.byteRate!==48000;blockAlignCorrected=format.align!==2;classification='riff_pcm_normalized';
 }else{
  // Generic RFC L16 is not an implicit little-endian contract. The actual client requests WAV only.
  if(rawPcmContract!=='explicit_s16le_24000_mono'||mimeType.toLowerCase()!=='audio/pcm;rate=24000;channels=1;endianness=little')throw fail('TTS_RAW_FORMAT_UNPROVEN');
  pcm=Buffer.from(bytes);classification='raw_pcm_explicit_le';
 }
 const wav=canonicalWave(pcm),receipt=Object.freeze({wireMimeType:mimeType,wireClassification:classification,wireSha256:sha(bytes),wireByteLength:bytes.length,pcmSha256:sha(pcm),pcmByteLength:pcm.length,canonicalWavSha256:sha(wav),canonicalByteLength:wav.length,sampleRate:24000,channels:1,encoding:'pcm_s16le',durationMs:Math.round(pcm.length/48),byteRateCorrected,blockAlignCorrected,chunks});return Object.freeze({wav,receipt});
}
module.exports={normalizeAudio,canonicalWave,TTS_MAX_OUTPUT_TOKENS,AUDIO_TOKENS_PER_SECOND,TTS_MAX_SECONDS,TTS_MAX_PCM_BYTES,TTS_MAX_WAV_BYTES,TTS_MAX_WIRE_AUDIO_BYTES,TTS_MAX_WIRE_BASE64_CHARS,TTS_MAX_RESPONSE_BYTES};
