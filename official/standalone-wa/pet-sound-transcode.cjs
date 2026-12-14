'use strict';

// Pet-only transcode helper. Invokes the pinned standalone-voice-ffmpeg.exe
// with -ar 24000 -ac 1 plus the same libopus flags as the human converter.
// Does not modify shared convertToOggOpus or validateOggOpusAudio.
// Input may be WAV or MP3. Output must be mono Opus @ 24000. allowWavFallback
// stays false: never send the source clip or a WAV attachment.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFile} = require('node:child_process');

const fail = (code) => Object.assign(Error(code), {code});

const LIBOPUS_FLAGS = Object.freeze(['-c:a', 'libopus', '-b:a', '32k', '-vbr', 'on', '-application', 'voip']);
const PET_RESAMPLE_FLAGS = Object.freeze(['-ar', '24000', '-ac', '1']);

function petVoiceFfmpegArgs(inputPath, outputPath) {
  if (typeof inputPath !== 'string' || !path.isAbsolute(inputPath) ||
      typeof outputPath !== 'string' || !path.isAbsolute(outputPath) || inputPath === outputPath) {
    throw fail('PET_VOICE_CODEC_PATH_INVALID');
  }
  return Object.freeze([
    '-y',
    '-i', inputPath,
    ...PET_RESAMPLE_FLAGS,
    ...LIBOPUS_FLAGS,
    outputPath
  ]);
}

function resolvePinnedCodec(overrides = {}) {
  if (overrides.ffmpegBin) {
    return Object.freeze({ffmpegBin: overrides.ffmpegBin, allowWavFallback: false});
  }
  const {fixedVoiceCodec} = require('./worker/media/fixedVoiceCodec.cjs');
  const codec = fixedVoiceCodec();
  return Object.freeze({ffmpegBin: codec.ffmpegBin, allowWavFallback: false});
}

function resolveValidator(overrides = {}) {
  if (typeof overrides.validateOggOpusAudio === 'function') return overrides.validateOggOpusAudio;
  return require('./worker/media/voiceCodecAdapter.cjs').validateOggOpusAudio;
}

async function transcodePetClipToOggOpus(inputPath, overrides = {}) {
  const {ffmpegBin, allowWavFallback} = resolvePinnedCodec(overrides);
  if (allowWavFallback !== false) throw fail('PET_VOICE_WAV_FALLBACK_FORBIDDEN');
  const validate = resolveValidator(overrides);
  const execFileImpl = overrides.execFileImpl || execFile;
  const timeoutMs = Number.isInteger(overrides.timeoutMs) ? overrides.timeoutMs : 600000;
  const tempRoot = overrides.tempRoot || os.tmpdir();
  if (typeof inputPath !== 'string' || !path.isAbsolute(inputPath)) throw fail('PET_VOICE_CODEC_PATH_INVALID');
  if (!fs.existsSync(inputPath) || !fs.statSync(inputPath).isFile()) throw fail('PET_VOICE_SOURCE_MISSING');

  const workDir = fs.mkdtempSync(path.join(tempRoot, 'nana-pet-voice-opus-'));
  const outFile = path.join(workDir, 'nana-pet-voice.ogg');
  const args = petVoiceFfmpegArgs(inputPath, outFile);
  try {
    await new Promise((resolve, reject) => {
      execFileImpl(ffmpegBin, args, {timeout: timeoutMs, windowsHide: true}, (error) => {
        if (error) return reject(Object.assign(Error('PET_VOICE_FFMPEG_ENCODE_FAILED'), {code: 'PET_VOICE_FFMPEG_ENCODE_FAILED'}));
        resolve();
      });
    });
    if (!fs.existsSync(outFile)) throw fail('PET_VOICE_FFMPEG_OUTPUT_EMPTY');
    const oggBytes = fs.readFileSync(outFile);
    const opusReceipt = validate(oggBytes, {expectedChannels: 1, expectedInputSampleRate: 24000});
    if (!opusReceipt || opusReceipt.channels !== 1 || opusReceipt.inputSampleRate !== 24000) {
      throw fail('TTS_OPUS_HEADER_INVALID');
    }
    return Object.freeze({
      codec: 'ogg_opus',
      fallbackUsed: false,
      mimeType: 'audio/ogg; codecs=opus',
      filename: 'nana-pet-voice.ogg',
      sendAudioAsVoice: true,
      bytes: Buffer.from(oggBytes),
      opusReceipt,
      ffmpegArgs: args
    });
  } catch (error) {
    const code = error?.code || 'PET_VOICE_FFMPEG_ENCODE_FAILED';
    throw fail(code);
  } finally {
    try {
      if (fs.existsSync(outFile)) fs.unlinkSync(outFile);
    } catch { /* ignore */ }
    try {
      fs.rmdirSync(workDir);
    } catch { /* ignore */ }
  }
}

module.exports = {
  LIBOPUS_FLAGS,
  PET_RESAMPLE_FLAGS,
  petVoiceFfmpegArgs,
  transcodePetClipToOggOpus
};
