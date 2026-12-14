'use strict';
const configKeys = ['roleType','userDisplayName','characterName','personality','speakingStyle','relationship','background','appearanceDescription'];
const sectionKeys = ['personality','work','interests','habits','interaction','quirks'];
const humanTitles = ['性格與說話','工作與學業','興趣與喜好','生活習慣','相處方式','小特色'];
const petTitles = ['品種與氣質','日常活動','喜愛事物','生活習慣','相處方式','小特色'];
const traits = ['溫柔','體貼','幽默','安靜','主動','慢熱','好奇','沉穩','撒嬌','獨立','忠誠','活潑'];
const tones = { male: ['自然口語，像朋友傳訊息','輕聲細語，句子較短','活潑多話，喜歡接話'], female: ['自然口語，像朋友傳訊息','輕聲細語，句子較短','活潑多話，喜歡接話'], cat: ['俏皮喵語，搭配簡短文字','安靜陪伴，偶爾撒嬌','活潑好奇，喜歡接話'], dog: ['熱情汪語，搭配簡短文字','溫柔陪伴，句子簡短','活潑好奇，喜歡接話'] };
const humanRelations = ['陪伴的朋友','戀人','自訂（在背景故事裡說明）'];
const petRelations = ['陪伴的毛孩','家中的夥伴','自訂（在背景故事裡說明）'];
class HttpError extends Error { constructor(status, code) { super(code); this.status = status; this.code = code; } }
const invalid = () => { throw new HttpError(422, 'INVALID_INPUT'); };
function exactKeys(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length || keys.some(k => !Object.hasOwn(value,k))) invalid();
}
function string(value, maximum) {
  if (typeof value !== 'string' || !value.isWellFormed() || value.length > maximum) invalid();
}
function version(value, minimum = 0) { if (!Number.isInteger(value) || value < minimum || value > 2147483647) invalid(); }
function validateSnapshot(config, doc, apiVersion=1,strictProductLimits=false) {
  if(strictProductLimits){
    if(typeof config?.background==='string'&&config.background.length>1000)throw new HttpError(422,'BACKGROUND_LIMIT_EXCEEDED');
    if(Array.isArray(config?.personality)&&config.personality.length>3)throw new HttpError(422,'PERSONALITY_LIMIT_EXCEEDED');
  }
  if(apiVersion===2) {
    exactKeys(config,[...configKeys,'characterAge','petBreedId']);
    const {characterAge,petBreedId,...baseConfig}=config;
    const human=['male','female'].includes(config.roleType);
    if(characterAge!==null && (!Number.isInteger(characterAge) || characterAge<(strictProductLimits?15:1) || characterAge>(strictProductLimits?40:120))) throw new HttpError(422,'INVALID_CHARACTER_AGE');
    if(!human && characterAge!==null) throw new HttpError(422,'INVALID_CHARACTER_AGE');
    if(petBreedId!==null && (typeof petBreedId!=='string' || petBreedId.length>100 || !petBreedId)) throw new HttpError(422,'INVALID_PET_BREED');
    if(human && petBreedId!==null) throw new HttpError(422,'INVALID_PET_BREED');
    validateSnapshot(baseConfig,doc,1);return;
  }
  exactKeys(config, configKeys);
  if (!Object.hasOwn(tones,config.roleType)) invalid();
  for (const key of configKeys.filter(k => k !== 'personality')) string(config[key], key === 'background' ? 1000 : key === 'appearanceDescription' ? 2000 : key.endsWith('Name') ? 20 : 100);
  for (const key of ['userDisplayName','characterName']) if (config[key] !== config[key].trim() || /[\x00-\x1f\x7f]/.test(config[key])) invalid();
  if (!Array.isArray(config.personality) || config.personality.length > 3 || new Set(config.personality).size !== config.personality.length || config.personality.some(t => !traits.includes(t))) invalid();
  if (!tones[config.roleType].includes(config.speakingStyle) || !( ['cat','dog'].includes(config.roleType) ? petRelations : humanRelations ).includes(config.relationship)) invalid();
  exactKeys(doc,['formatVersion','compilerVersion','mode','type','parts','custom']);
  if (doc.formatVersion !== 1 || doc.compilerVersion !== 1 || !['legacy_passthrough','structured_v1'].includes(doc.mode) || doc.type !== config.roleType || !Array.isArray(doc.parts) || doc.parts.length !== 6) invalid();
  if (doc.custom !== null) string(doc.custom,4000);
  const paragraphs = [];
  const titles = ['cat','dog'].includes(doc.type) ? petTitles : humanTitles;
  doc.parts.forEach((part,index) => {
    exactKeys(part,['key','text','locked']); string(part.text,4000);
    if (part.key !== sectionKeys[index] || typeof part.locked !== 'boolean') invalid();
    if (doc.mode === 'legacy_passthrough' && (part.text !== '' || !part.locked)) invalid();
    if (part.text !== '') {
      const prefix = index === 0 ? `性格${config.personality.length ? `以${config.personality.join('、')}為主。` : '暫時留白。'}說話方式為「${config.speakingStyle}」，關係設定為「${config.relationship}」。` : '';
      paragraphs.push(`【${titles[index]}】\n${prefix}${part.text}`);
    }
  });
  if (doc.custom !== null && doc.custom !== '') paragraphs.push(`【自訂背景】\n${doc.custom}`);
  if (doc.mode === 'legacy_passthrough' && typeof doc.custom !== 'string') invalid();
  const composed = doc.mode === 'legacy_passthrough' ? doc.custom : paragraphs.length ? paragraphs.join('\n\n') : doc.custom ?? '';
  if (composed.length > 4000) invalid();
  if (composed !== config.background) throw new HttpError(422,'BACKGROUND_COMPOSITION_MISMATCH');
  if (Buffer.byteLength(JSON.stringify(doc)) > 32768) invalid();
}
module.exports={HttpError,invalid,exactKeys,version,validateSnapshot};
