'use strict';

// Pet outgoing voice library: species is only 貓/狗 (roleType cat|dog).
// There is no breed distinction. petBreedId is never read or used.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const OFFICIAL_PET_SOUND_V1_ROOT = 'C:\\ProgramData\\NANA\\StandaloneWA\\pet-sound-v1';
const SPECIES = Object.freeze(['cat', 'dog']);
// Complete library is mixed WAV + MP3 (e.g. 40 WAV + 80 MP3 per species).
// Picker is uniform across both; ffmpeg transcodes either to 24 kHz mono Opus.
const CLIP_EXT = /\.(wav|mp3)$/i;
const fail = (code) => Object.assign(Error(code), {code});

function officialPetSoundRoot() {
  return OFFICIAL_PET_SOUND_V1_ROOT;
}

function speciesFromRoleType(roleType) {
  return SPECIES.includes(roleType) ? roleType : null;
}

// Admit a conversation-turn outgoing voice note. route is already decided by
// the existing photo fork (new_photo stays on the photo path; original_photo
// and photo_history stay on existing pet text). petBreedId is intentionally
// absent. inboundVoice must be exactly true, and must come from the existing
// media-type mark isInboundVoice(eventRef) in voiceSendGate.cjs (set by
// inboundVoice.cjs when nativeType is ptt or audio, before ASR). Ingress
// then mints a private_text event with that same eventRef, so the event.kind
// at bound-text is always private_text and nativeType is not on the event.
// Do not pass keyword/phrase/regex matches. Missing or non-true inboundVoice
// means text-in: do not send a pet voice note.
function decidePetVoiceAttempt({roleType, petReferenceSubject, route, inboundVoice} = {}) {
  if (route !== 'conversation') return Object.freeze({ok: false, reason: 'not_conversation'});
  if (inboundVoice !== true) return Object.freeze({ok: false, reason: 'not_inbound_voice'});
  const species = speciesFromRoleType(roleType);
  if (!species) return Object.freeze({ok: false, reason: 'role_not_cat_or_dog'});
  if (petReferenceSubject !== species) {
    return Object.freeze({ok: false, reason: 'subject_mismatch_or_missing'});
  }
  return Object.freeze({ok: true, species});
}

function assertNoSymlink(p) {
  const st = fs.lstatSync(p);
  if (st.isSymbolicLink()) throw fail('PET_SOUND_LIBRARY_INVALID');
  return st;
}

function resolveRoot(libraryRoot) {
  const root = typeof libraryRoot === 'string' && libraryRoot.trim() ? libraryRoot.trim() : OFFICIAL_PET_SOUND_V1_ROOT;
  if (!path.isAbsolute(root)) throw fail('PET_SOUND_LIBRARY_INVALID');
  if (!fs.existsSync(root)) throw fail('PET_SOUND_LIBRARY_MISSING');
  assertNoSymlink(root);
  const st = fs.statSync(root);
  if (!st.isDirectory()) throw fail('PET_SOUND_LIBRARY_INVALID');
  return path.resolve(root);
}

function speciesDir(root, species) {
  if (!SPECIES.includes(species)) throw fail('PET_SOUND_SPECIES_INVALID');
  const dir = path.resolve(root, species);
  const rel = path.relative(root, dir);
  if (rel !== species) throw fail('PET_SOUND_LIBRARY_INVALID');
  if (!fs.existsSync(dir)) throw fail('PET_SOUND_LIBRARY_MISSING');
  assertNoSymlink(dir);
  if (!fs.statSync(dir).isDirectory()) throw fail('PET_SOUND_LIBRARY_INVALID');
  return dir;
}

// Non-recursive: only *.wav and *.mp3 in the species folder itself.
// Breed subfolders and other files (csv, txt, etc.) are ignored on purpose.
function isPetClipName(name) {
  return typeof name === 'string' && CLIP_EXT.test(name);
}

function listSpeciesClips(dir) {
  const names = fs.readdirSync(dir, {withFileTypes: true});
  const files = [];
  for (const ent of names) {
    if (!ent.isFile()) continue;
    if (!isPetClipName(ent.name)) continue;
    const full = path.join(dir, ent.name);
    const st = fs.lstatSync(full);
    if (st.isSymbolicLink() || !st.isFile()) continue;
    files.push(full);
  }
  files.sort((a, b) => path.basename(a).localeCompare(path.basename(b)));
  return files;
}

function pickRandomClip(files, randomInt = crypto.randomInt) {
  if (!Array.isArray(files) || files.length < 1) throw fail('PET_SOUND_LIBRARY_EMPTY');
  const i = randomInt(files.length);
  if (!Number.isInteger(i) || i < 0 || i >= files.length) throw fail('PET_SOUND_PICK_INVALID');
  return files[i];
}

function clipFormat(fileName) {
  const ext = path.extname(fileName || '').toLowerCase();
  if (ext === '.wav') return 'wav';
  if (ext === '.mp3') return 'mp3';
  return null;
}

function pickSpeciesClip({species, libraryRoot, randomInt} = {}) {
  if (!SPECIES.includes(species)) throw fail('PET_SOUND_SPECIES_INVALID');
  const root = resolveRoot(libraryRoot);
  const dir = speciesDir(root, species);
  const files = listSpeciesClips(dir);
  if (files.length < 1) throw fail('PET_SOUND_LIBRARY_EMPTY');
  const chosen = pickRandomClip(files, randomInt);
  const fileName = path.basename(chosen);
  return Object.freeze({
    species,
    root,
    dir,
    filePath: chosen,
    fileName,
    format: clipFormat(fileName),
    available: files.length
  });
}

// Aliases kept so older call sites in this pack stay readable.
const listSpeciesWavs = listSpeciesClips;
const pickRandomWav = pickRandomClip;

module.exports = {
  OFFICIAL_PET_SOUND_V1_ROOT,
  SPECIES,
  officialPetSoundRoot,
  speciesFromRoleType,
  decidePetVoiceAttempt,
  CLIP_EXT,
  isPetClipName,
  listSpeciesClips,
  listSpeciesWavs,
  pickRandomClip,
  pickRandomWav,
  clipFormat,
  pickSpeciesClip
};
