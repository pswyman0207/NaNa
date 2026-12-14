'use strict';
const {captureProfileContext}=require('../../member-profile-runtime-review/source/websiteMemberProfile'),{projectPublishedCharacter}=require('../../member-profile-runtime-review/source/websiteChat');
const fail=code=>Object.assign(Error(code),{code});
function captureVoiceSnapshot(raw,profiles){
 const value=captureProfileContext(raw.actor,raw.context),character=projectPublishedCharacter(value.scope,raw.published),v=raw.voice,s=v?.selection;
 if(!['male','female'].includes(character.roleType))throw fail('VOICE_HUMAN_REQUIRED');
 if(v?.characterId!==value.scope.characterId||!Number.isInteger(v.voiceVersion)||v.voiceVersion<1||!s)throw fail('VOICE_SELECTION_REQUIRED');
 const ep=raw.executionVoice;let selected=s,catalog=raw.voiceCatalog;if(ep!=null){if(ep.sourceIdentity?.voiceProfileId!==s.voiceProfileId||ep.sourceIdentity?.profileVersion!==s.profileVersion||ep.sourceIdentity?.definitionHash!==s.definitionHash||ep.profileVersion!==3)throw fail('VOICE_PROFILE_UNAVAILABLE');selected={voiceProfileId:ep.voiceProfileId,profileVersion:ep.profileVersion,definitionHash:ep.definitionHash,synthetic:false};catalog={profiles:[{...ep}]};}const p=profiles.find(p=>p.voiceProfileId===selected.voiceProfileId&&p.profileVersion===selected.profileVersion&&p.definitionHash===selected.definitionHash),matches=catalog?.profiles?.filter(p=>p.voiceProfileId===selected.voiceProfileId&&p.profileVersion===selected.profileVersion),d=matches?.[0];
 if(!p||matches.length!==1||!d.enabled||d.definitionHash!==p.definitionHash||d.synthetic!==p.synthetic||selected.synthetic!==p.synthetic||!p.enabled||!p.supportedRoleTypes.includes(character.roleType))throw fail('VOICE_PROFILE_UNAVAILABLE');
 const language=value.memberProfile.language;if(language.choice!=='yue_hant'||language.mappingVersion!=='member-language-map-v1'||language.speechLanguage!=='cantonese'||p.definition.language!=='yue-HK')throw fail('VOICE_LANGUAGE_UNAVAILABLE');
 return Object.freeze({scope:value.scope,profile:p,voice:Object.freeze({schemaVersion:1,voiceVersion:v.voiceVersion,voiceProfileId:p.voiceProfileId,definitionProfileVersion:p.profileVersion,definitionHash:p.definitionHash,languageChoice:language.choice,languageMappingVersion:language.mappingVersion})});
}
module.exports={captureVoiceSnapshot};
