'use strict';
// Exact generic transport cleanup from pinned43.1 geminiHelper.js121-163
// and index.js529-533. Removes metadata only; no photo generation or wording repair.
function stripInternalPhotoReceipt(raw) {
  if (!raw) return '';
  // This is an internal delivery receipt previously appended by index.js.
  // It is transport metadata, not Nana's dialogue, and must never reach WhatsApp or Gemini history.
  return String(raw)
    .replace(/(?:\r?\n)?[ \t]*[（(]\s*📷\s*已送出(?:生活相|自拍照|相片)\s*[:：][\s\S]*$/giu, '')
    .trim();
}

function filterRawOutput(raw) {
  if (!raw) return '';
  // Remove transport metadata only. Do not rewrite vocabulary, facts or normal parentheses.
  return stripInternalPhotoReceipt(splitPhotoProtocol(raw).text)
    .replace(/<thought\b[^>]*>[\s\S]*?<\/thought>/gi, '')
    .replace(/^\[(群友|最愛的男友|朋友)[^\]]*\]:?\s*/gi, '')
    .replace(/\[(?:NEW_MEMO|RESOLVE_MEMO|OUTFIT):[^\]]*\]/gi, '')
    .replace(/\[GROUP_CONTEXT_REQUEST\]/gi, '')
    .trim();
}

// Photo transport is extracted before dialogue is cleaned; nested POV brackets stay in the prompt.
function splitPhotoProtocol(raw) {
  let text=String(raw || ''), prompt=null;
  const tag=/\[(?:IMAGE_REQUEST|PHOTO_REQUEST|IMAGE|PHOTO|PROMPT)\s*:/i;
  let match;
  while((match=tag.exec(text))) {
    let depth=1,end=match.index+match[0].length;
    for(;end<text.length;end++) {
      if(text[end]==='[')depth++;
      else if(text[end]===']' && --depth===0)break;
    }
    const value=text.slice(match.index+match[0].length,end).trim();
    if(!prompt && value)prompt=value;
    text=text.slice(0,match.index)+text.slice(end<text.length?end+1:end);
  }
  // Compatibility for a standalone POV instruction, as seen in the reported screenshot.
  const pov=/(?:^|\n)[ \t]*\[POV\]\s*([\s\S]*)$/i.exec(text);
  if(pov) {
    if(!prompt && pov[1].trim())prompt='[POV] '+pov[1].trim();
    text=text.slice(0,pov.index);
  }
  return {text:text.trim(),prompt};
}
function cleanBubble(text) {
  return filterRawOutput(text).replace(/\[REACTION:[\s\S]*?(\]|$)/gi,'').replace(/\[OUTFIT:[\s\S]*?(\]|$)/gi,'')
    .replace(/(?:^|\n)\s*\[?(?:IMAGE_REQUEST|PHOTO_REQUEST|IMAGE|PHOTO|PROMPT)[\s\S]*/gi,'')
    .replace(/\n\s*(?:A\s+(?:photorealistic|candid|first-person|smartphone|vertical|horizontal|full-body|high-angle|low-angle|medium|close-up)|Photo\s+of|Shot\s+on)[\s\S]*/gi,'').trim();
}

function cleanRwReplyParts(parts){
 if(!Array.isArray(parts)||parts.some(x=>typeof x!=='string'||!x.isWellFormed()))throw Object.assign(Error('RW_REPLY_PARTS_REQUIRED'),{code:'RW_REPLY_PARTS_REQUIRED'});
 return Object.freeze(parts.map(cleanBubble).filter(Boolean));
}
module.exports={cleanRwReplyParts};
