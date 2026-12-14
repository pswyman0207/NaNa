'use strict';

// Orchestrates a bound pet conversation voice note: admit only when the
// inbound turn is a WhatsApp voice note (inboundVoice === true from
// isInboundVoice(eventRef)), roleType is 貓/狗, then pick one random clip
// from that species folder (WAV or MP3), transcode with the pet-only helper,
// and build a WhatsApp voice-note payload. Text-in does not enter this path.
// petBreedId is ignored entirely. Never uses Gemini TTS. On any prepare
// failure this returns null so the caller can fall back to existing pet text.

const {decidePetVoiceAttempt, pickSpeciesClip} = require('./pet-sound-library.cjs');
const {transcodePetClipToOggOpus} = require('./pet-sound-transcode.cjs');

async function tryPreparePetConversationVoice({
  roleType,
  petReferenceSubject,
  route = 'conversation',
  inboundVoice,
  libraryRoot,
  randomInt,
  MessageMedia,
  transcode = transcodePetClipToOggOpus,
  ffmpegBin,
  execFileImpl,
  validateOggOpusAudio,
  tempRoot
} = {}) {
  const decision = decidePetVoiceAttempt({roleType, petReferenceSubject, route, inboundVoice});
  if (!decision.ok) return null;
  try {
    const picked = pickSpeciesClip({species: decision.species, libraryRoot, randomInt});
    const encoded = await transcode(picked.filePath, {ffmpegBin, execFileImpl, validateOggOpusAudio, tempRoot});
    if (!encoded || encoded.sendAudioAsVoice !== true || encoded.fallbackUsed !== false ||
        encoded.mimeType !== 'audio/ogg; codecs=opus' || !Buffer.isBuffer(encoded.bytes) || encoded.bytes.length < 64) {
      return null;
    }
    if (typeof MessageMedia !== 'function') return null;
    const media = new MessageMedia(encoded.mimeType, encoded.bytes.toString('base64'), encoded.filename);
    return Object.freeze({
      species: picked.species,
      sourceName: picked.fileName,
      sourceFormat: picked.format,
      mimeType: encoded.mimeType,
      filename: encoded.filename,
      sendAudioAsVoice: true,
      media,
      opusReceipt: encoded.opusReceipt
    });
  } catch {
    return null;
  }
}

module.exports = {tryPreparePetConversationVoice, decidePetVoiceAttempt: require('./pet-sound-library.cjs').decidePetVoiceAttempt};
