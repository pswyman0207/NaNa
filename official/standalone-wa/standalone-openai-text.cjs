'use strict';
const {spawnSync} = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const route = require('./worker/media/r3/replyRoute.cjs');
const {openaiHttps} = require('./worker/media/r3/openaiReplyProxy.cjs');
const {createOpenAIUsage} = require('./worker/media/r3/openaiUsage.cjs');
const model = 'gpt-6.2-sol';
const schema = {type:'object',properties:{reply:{anyOf:[{type:'string'},{type:'array',items:{type:'string'}}]}},required:['reply'],additionalProperties:false};
function openTextRoute(query) {
  const reader = path.join(__dirname,'Read-StandaloneOpenAI.ps1');
  if (crypto.createHash('sha256').update(fs.readFileSync(reader)).digest('hex') !== '692eecef035199ea6f8836a318b530b78362e93a134facdae3f7138b5370a273') throw Error('OPENAI_READER_DRIFT');
  const exe = path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
  const proc = spawnSync(exe,['-NoLogo','-NoProfile','-NonInteractive','-File',reader],{
    cwd:__dirname,windowsHide:true,stdio:['pipe','pipe','ignore'],timeout:15000,maxBuffer:32768
  });
  let openai;
  try {
    if (proc.error || proc.status !== 0) throw Error('OPENAI_PROVIDER_UNAVAILABLE');
    const options = JSON.parse(proc.stdout.toString('utf8'));
    if (options.model !== model) throw Error('OPENAI_PROVIDER_MODEL_CHANGED');
    openai = route.validateOpenAIConfig(options);
  } finally { proc.stdout?.fill(0); }
  const usage = createOpenAIUsage({query});
  return {openai,usage,call:request=>callText(request,openai,usage),
    petChoice:(request,caps)=>callText(request,openai,usage,caps)};
}
async function callText({payload,scope},openai,usage,petCaps) {
  const account=scope?.accountId;
  if (!account || (!openai.allowAllAccounts && !openai.allowlistAccountHashes.includes(route.accountAllowHash(account)))) throw Error('OPENAI_TEXT_SCOPE_REQUIRED');
  const parts = value => {
    if (!Array.isArray(value) || !value.length || value.some(p=>typeof p?.text!=='string' || !p.text.trim() || Object.keys(p).length!==1)) throw Error('OPENAI_TEXT_INPUT_INVALID');
    return value.map(p=>p.text).join('\n');
  };
  const cfg=payload?.generationConfig;
  const petSchema=petCaps && require('./worker/media/photo/petPhotoPlan.cjs').petPhotoChoiceSchema(petCaps);
  if (!Array.isArray(payload?.contents) || !payload.contents.length || payload.contents.length>63 || cfg?.responseMimeType!=='application/json' ||
      !Number.isInteger(cfg.maxOutputTokens) || cfg.maxOutputTokens<1 || cfg.maxOutputTokens>4096 ||
      !require('node:util').isDeepStrictEqual(cfg.responseJsonSchema, petSchema ?? {type:'object',properties:{reply:{anyOf:[{type:'string',minLength:1},{type:'array',minItems:1,items:{type:'string',minLength:1}}]}},required:['reply'],additionalProperties:false})) throw Error('OPENAI_TEXT_INPUT_INVALID');
  const messages=[{role:'system',content:parts(payload.systemInstruction?.parts)}];
  for (const turn of payload.contents) {
    if(!['model','user'].includes(turn.role)) throw Error('OPENAI_TEXT_ROLE_INVALID');
    messages.push({role:turn.role==='model'?'assistant':'user',content:parts(turn.parts)});
  }
  const body={model,messages,store:false,reasoning_effort:openai.reasoningEffort,max_completion_tokens:Math.min(cfg.maxOutputTokens,openai.maxCompletionTokens),
    safety_identifier:route.safetyIdentifier(account),response_format:{type:'json_schema',json_schema:{name:petSchema?'wa_pet_photo_choice':'wa_text',strict:true,schema:petSchema??schema}}};
  if(Buffer.byteLength(JSON.stringify(body))>131072) throw Error('OPENAI_TEXT_INPUT_LIMIT');
  const hold=await usage.reserve({day:route.hktDay(),model,estimateMicros:route.estimateMicros(model),requestCap:openai.dailyRequestCap,usdMicrosCap:openai.dailyUsdMicrosCap});
  if (!hold.allowed) throw Error('OPENAI_DAILY_CAP_REACHED');
  const startedAt=new Date().toISOString();
  let decision='keep_estimate',tokens={};
  try {
    const r=await openaiHttps({apiKey:openai.apiKey,body,signal:AbortSignal.timeout(openai.attemptTimeoutMs)});
    if(r.submitted===false || (r.kind==='http' && [400,401,403,429].includes(r.status))) decision='reverse';
    if(r.kind!=='http'||r.status!==200)throw Error('OPENAI_TEXT_UNAVAILABLE');
    const u=r.json?.usage,cost=route.costMicros(model,u);
    if(cost!==null){decision='actual';tokens={inputTokens:u.prompt_tokens,cachedTokens:u.prompt_tokens_details?.cached_tokens||0,outputTokens:u.completion_tokens,actualMicros:cost};}
    const c=r.json?.choices?.[0];
    if(!(r.json?.model===model || r.json?.model?.startsWith(model+'-')) || r.json.choices?.length!==1 || c?.finish_reason!=='stop' || c.message?.role!=='assistant' ||
       c.message.refusal || c.message.tool_calls || typeof c.message.content!=='string')throw Error('OPENAI_TEXT_RESPONSE_INVALID');
    if(petSchema) return {content:c.message.content,evidence:{
      kind:'openai_completion_v1',name:r.json.model,completionSha256:crypto.createHash('sha256').update(c.message.content,'utf8').digest('hex'),
      startedAt,completedAt:new Date().toISOString()}};
    return c.message.content;
  } finally { await usage.settle(hold.reservationId,decision,tokens); }
}
module.exports={openTextRoute};
