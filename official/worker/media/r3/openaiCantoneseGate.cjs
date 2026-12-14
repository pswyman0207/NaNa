'use strict';
// Deterministic Cantonese gate for OpenAI output only (Qwen output is accepted as today).
// Heuristic, not OpenCC: a curated table of high-frequency Simplified-only forms plus marker counts.
// Characters that are also valid Traditional forms (e.g. 后 里 只 干 台 几 面) are deliberately excluded.
const SIMPLIFIED_ONLY='这们说没时会来对吗还发过让认识现见觉实学问头东车电话语门间题体爱写买卖长乐开关应该样经钱别边给饭节记讲谢请读欢难动场处带国图个为与从优伤习书产亲乡兴决净况试谁课进远运选错钟页顺须预领风飞馆马鱼鸟点号尽岁气';
const SIMPLIFIED_SET=new Set([...SIMPLIFIED_ONLY]);
const MANDARIN=['什麼','沒有','他們','的','了','是','在','嗎'];
const CANTONESE=['係','嘅','咗','唔','佢','冇','喺','啲','嚟','咩','啦','喎','囉','噉','㗎','嘢','哋','咁'];
// The Cantonese writing rule the worker prompt carries for traditional_colloquial_cantonese members.
const CANTONESE_RULE_MARKER='香港日常短訊的自然粵語';
function count(text,markers){let n=0,rest=text;for(const m of markers){const parts=rest.split(m);n+=parts.length-1;rest=parts.join('\u0000');}return n;}
function checkCantonese(replyParts){
 const text=(Array.isArray(replyParts)?replyParts:[replyParts]).join('\n');
 const simplified=[...text].filter(c=>SIMPLIFIED_SET.has(c));
 if(simplified.length)return Object.freeze({pass:false,reason:'simplified_chars',simplified:simplified.length,mandarin:0,cantonese:0});
 const mandarin=count(text,MANDARIN),cantonese=count(text,CANTONESE);
 if(mandarin>=3&&cantonese===0)return Object.freeze({pass:false,reason:'mandarin_no_cantonese',simplified:0,mandarin,cantonese});
 if(mandarin>=5&&mandarin>2*cantonese)return Object.freeze({pass:false,reason:'mandarin_dominant',simplified:0,mandarin,cantonese});
 return Object.freeze({pass:true,reason:null,simplified:0,mandarin,cantonese});
}
const promptWantsCantonese=messages=>Array.isArray(messages)&&messages.some(m=>m&&m.role==='system'&&typeof m.content==='string'&&m.content.includes(CANTONESE_RULE_MARKER));
module.exports={checkCantonese,promptWantsCantonese,SIMPLIFIED_ONLY,MANDARIN,CANTONESE,CANTONESE_RULE_MARKER};
