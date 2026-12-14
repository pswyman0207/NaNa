'use strict';
const failure=code=>Object.assign(Error(code),{code});
function strictJson(text,max=16384){if(typeof text!=='string'||Buffer.byteLength(text)>max)throw failure('VISION_RESPONSE_INVALID');let p=0,nodes=0;const ws=()=>{while(/[\x20\x09\x0a\x0d]/.test(text[p]||'!'))p++;};function string(){const start=p++;while(p<text.length){const c=text[p++];if(c==='"'){const result=JSON.parse(text.slice(start,p));if(!result.isWellFormed())throw failure('VISION_RESPONSE_INVALID');return result;}if(c==='\\')p++;}throw failure('VISION_RESPONSE_INVALID');}function value(depth){if(depth>16||++nodes>2000)throw failure('VISION_RESPONSE_INVALID');ws();const c=text[p];if(c==='"')return string();if(c==='{'){p++;const out=Object.create(null),keys=new Set();ws();if(text[p]==='}'){p++;return out;}for(;;){ws();if(text[p]!=='"')throw failure('VISION_RESPONSE_INVALID');const key=string();if(keys.has(key))throw failure('VISION_RESPONSE_INVALID');keys.add(key);ws();if(text[p++]!==':')throw failure('VISION_RESPONSE_INVALID');out[key]=value(depth+1);ws();const t=text[p++];if(t==='}')return out;if(t!==',')throw failure('VISION_RESPONSE_INVALID');}}if(c==='['){p++;const out=[];ws();if(text[p]===']'){p++;return out;}for(;;){out.push(value(depth+1));ws();const t=text[p++];if(t===']')return out;if(t!==',')throw failure('VISION_RESPONSE_INVALID');}}const m=/^(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/.exec(text.slice(p));if(!m)throw failure('VISION_RESPONSE_INVALID');p+=m[0].length;const result=JSON.parse(m[0]);if(typeof result==='number'&&!Number.isFinite(result))throw failure('VISION_RESPONSE_INVALID');return result;}try{const result=value(0);ws();if(p!==text.length)throw failure('VISION_RESPONSE_INVALID');return result;}catch{throw failure('VISION_RESPONSE_INVALID');}}
const colors=['black','brown','blond','red','gray','white','beige','cream','blue','green','yellow','orange','pink','purple','silver','gold','other','unknown'];
function validateObservations(raw){const v=typeof raw==='string'?strictJson(raw):raw,need=b=>{if(!b)throw failure('VISION_RESPONSE_INVALID');},keys=(o,k)=>need(o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===k.length&&k.every(x=>Object.hasOwn(o,x))),one=(x,choices)=>need(typeof x==='string'&&choices.includes(x));function array(a,choices,max,min=0){need(Array.isArray(a)&&a.length>=min&&a.length<=max);a.forEach(x=>one(x,choices));need(new Set(a).size===a.length&&(!a.includes('unknown')||a.length===1));return[...a].sort();}
 keys(v,['schemaVersion','subject','face','hair','eyes','outfit','accessories','pose']);need(v.schemaVersion===1&&v.subject==='single_human');keys(v.face,['visibility','shape','expression','features']);keys(v.hair,['visibility','length','texture','colors']);keys(v.eyes,['visibility','colors']);keys(v.outfit,['visibility','items']);for(const k of ['face','hair','eyes','outfit'])one(v[k].visibility,['clear','partial','occluded','unknown']);one(v.face.shape,['oval','round','square','long','heart','unknown']);one(v.face.expression,['neutral','smiling','serious','unknown']);one(v.hair.length,['bald','short','medium','long','unknown']);one(v.hair.texture,['straight','wavy','curly','coily','unknown']);one(v.pose,['front','three_quarter','profile','back','unknown']);
 const out={schemaVersion:1,subject:'single_human',face:{...v.face,features:array(v.face.features,['beard','moustache','freckles','dimples','unknown'],4)},hair:{...v.hair,colors:array(v.hair.colors,colors,2,1)},eyes:{...v.eyes,colors:array(v.eyes.colors,['brown','black','blue','green','gray','hazel','other','unknown'],2,1)},outfit:{visibility:v.outfit.visibility,items:[]},accessories:array(v.accessories,['glasses','sunglasses','earrings','necklace','bracelet','watch','hat','hair_accessory','unknown'],5),pose:v.pose};
 need(Array.isArray(v.outfit.items)&&v.outfit.items.length<=6);for(const item of v.outfit.items){keys(item,['category','colors','pattern']);one(item.category,['top','outerwear','bottom','dress','one_piece','footwear','headwear','unknown']);one(item.pattern,['solid','striped','checked','floral','graphic','other','unknown']);const c=array(item.colors,colors,2,1);if(item.category==='unknown')need(c.join()==='unknown'&&item.pattern==='unknown');out.outfit.items.push({category:item.category,colors:c,pattern:item.pattern});}const itemKeys=out.outfit.items.map(x=>JSON.stringify(x));need(new Set(itemKeys).size===itemKeys.length);out.outfit.items.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b),'en'));
 if(['occluded','unknown'].includes(out.face.visibility))need(out.face.shape==='unknown'&&out.face.expression==='unknown'&&out.face.features.join()==='unknown');if(['occluded','unknown'].includes(out.hair.visibility))need(out.hair.length==='unknown'&&out.hair.texture==='unknown'&&out.hair.colors.join()==='unknown');if(out.hair.length==='bald')need(out.hair.texture==='unknown'&&out.hair.colors.join()==='unknown');if(['occluded','unknown'].includes(out.eyes.visibility))need(out.eyes.colors.join()==='unknown');if(['occluded','unknown'].includes(out.outfit.visibility))need(out.outfit.items.length===0);if(out.outfit.visibility==='clear')need(out.outfit.items.length>0);need(Buffer.byteLength(JSON.stringify(out))<=16384);return out;
}
// Preserve the closed v1 native contract without treating changeable reference styling as identity.
function identityOnly(value){
 const v=validateObservations(value);
 return {...v,face:{...v.face,expression:'unknown'},outfit:{visibility:'unknown',items:[]},accessories:[],pose:'unknown'};
}
function identityAttributes(value){
 const v=identityOnly(value);
 return {face:{visibility:v.face.visibility,shape:v.face.shape,features:v.face.features},hair:v.hair,eyes:v.eyes};
}
function summarize(value){
 const v=identityAttributes(value),parts=[];
 const color={black:'黑色',brown:'棕色',blond:'金色',red:'紅色',gray:'灰色',white:'白色',beige:'米色',cream:'奶油色',blue:'藍色',green:'綠色',yellow:'黃色',orange:'橙色',pink:'粉紅色',purple:'紫色',silver:'銀色',gold:'金色'};
 const shape={oval:'橢圓面形',round:'圓面形',square:'方形面形',long:'長面形',heart:'心形面形'};
 const length={bald:'無頭髮',short:'短髮',medium:'中長髮',long:'長髮'};
 const texture={straight:'直髮',wavy:'波浪髮',curly:'捲髮',coily:'緊密捲髮'};
 const feature={beard:'鬍鬚',moustache:'上唇鬍鬚',freckles:'雀斑',dimples:'酒窩'};
 const eyeColor={...color,hazel:'榛色'};
 const visible=x=>['clear','partial'].includes(x.visibility),qualify=(x,s)=>x.visibility==='partial'?'部分可見：'+s:s;
 if(visible(v.face)){
  const face=[];if(shape[v.face.shape])face.push(shape[v.face.shape]);
  for(const x of v.face.features)if(feature[x])face.push(feature[x]);
  if(face.length)parts.push(qualify(v.face,face.join('、')));
 }
 if(visible(v.hair)){
  const hair=[];if(length[v.hair.length])hair.push(length[v.hair.length]);
  if(texture[v.hair.texture])hair.push(texture[v.hair.texture]);
  const shades=v.hair.colors.map(x=>color[x]).filter(Boolean);if(shades.length)hair.push('髮色：'+shades.join('／'));
  if(hair.length)parts.push(qualify(v.hair,hair.join('、')));
 }
 if(visible(v.eyes)){
  const shades=v.eyes.colors.map(x=>eyeColor[x]).filter(Boolean);
  if(shades.length)parts.push(qualify(v.eyes,'眼睛顏色：'+shades.join('／')));
 }
 return parts.join('；').slice(0,1024)||'面部、頭髮及眼睛特徵未能清楚辨識';
}
module.exports={strictJson,validateObservations,identityOnly,identityAttributes,summarize};
