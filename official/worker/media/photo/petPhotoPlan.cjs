'use strict';

const {strictJson}=require('../visionObservations.cjs');
const {capturePetPhotoReference}=require('./petPhotoReference.cjs');
const {compileGeneratedPhotoScene,compilePhotoPublicationContext}=require('../r3/photoScene.cjs');

const PET_MODE='pet_selected_reference_v1';
const OBJECT_MODE='object_without_reference_v1';
const KINDS=new Set(['text','pet','object']);
const fail=()=>Object.assign(Error('PET_PHOTO_PROPOSAL_INVALID'),{code:'PET_PHOTO_PROPOSAL_INVALID',execution:'not_started'});

function petPhotoChoiceSchema({allowPet=false,allowObject=false}={}){
 const choices=['text',...(allowPet?['pet']:[]),...(allowObject?['object']:[])];
 return {type:'object',properties:{media:{type:'string',enum:choices},reply:{type:'string'},photoShot:{type:['string','null']}},
  required:['media','reply','photoShot'],additionalProperties:false};
}

function parsePetPhotoChoice(raw,capabilities={}){
 const result=strictJson(raw,32768);
 const {media,reply,photoShot}=result||{};
 const photo=media==='pet'||media==='object';
 if(!result||Object.keys(result).sort().join(',')!=='media,photoShot,reply'||!KINDS.has(media)||
  typeof reply!=='string'||!reply.trim()||!reply.isWellFormed()||reply.length>8000||
  (media==='pet'&&capabilities.allowPet!==true)||(media==='object'&&capabilities.allowObject!==true)||
  (photo?typeof photoShot!=='string'||!photoShot.trim()||!photoShot.isWellFormed()||Buffer.byteLength(photoShot)>2048:photoShot!==null))throw fail();
 return Object.freeze({media,reply,photoShot});
}

function petPhotoChoiceInstruction(role,origin){
 if(!['cat','dog'].includes(role)||!['requested','proactive'].includes(origin))throw fail();
 return [
  '維持已發布嘅'+(role==='cat'?'貓':'狗')+'角色，沿用原本語言及關係。平時自然對話，偶爾可以只用叫聲、只用 🐾，或者兩者混合。',
  origin==='requested'?'只根據當前真人訊息嘅明確新相要求決定；引用只作當前要求所指嘅資料。問舊相、未要求新相或者語意唔清楚就選 text。':'按當前活動及原排程提供嘅情境判斷，有值得自然分享嘅畫面先選相；可以選 text。',
  '角色入鏡揀 pet，沿原寵物身份同自然動作。純物件／景物揀 object，角色完全不入鏡，保留用戶指明嘅主體。photoShot 用英文描述可見構圖，text 用 null。reply 唔好聲稱相已送達。'
 ].join('\n');
}

function compileAcceptedPetPhoto({scope,published,reference,choice,operationId,worldSnapshot,sceneClock,requestText}={}){
 if(choice?.media!=='pet'&&choice?.media!=='object')throw fail();
 const inFrame=choice.media==='pet';
 const inputMode=inFrame?PET_MODE:OBJECT_MODE;
 const petContext=inFrame?{published,reference:capturePetPhotoReference({scope,published,reference})}:null;
 const replyParts=[choice.reply];
 const generationPrompt=compileGeneratedPhotoScene({scope,worldSnapshot,sceneClock,requestText,replyParts,photoShot:choice.photoShot,inFrame,inputMode,petContext});
 const publicationExpectation=compilePhotoPublicationContext({scope,worldSnapshot,sceneClock,operationId,replyTurnRef:operationId,inFrame,inputMode,subject:choice.photoShot,petContext});
 return Object.freeze({inputMode,petContext,generationPrompt,publicationExpectation});
}

module.exports={petPhotoChoiceSchema,parsePetPhotoChoice,petPhotoChoiceInstruction,compileAcceptedPetPhoto};

