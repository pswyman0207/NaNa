'use strict';
// OpenAI-primary reply route: config validation, frozen route digest, producer route selection.
// No secret is logged or returned by anything in this file.
const {createHash}=require('node:crypto');
const ROUTE_MODEL='nana-reply-route-v1';
const ROUTE_PORT=11439;
const ROUTE_ENDPOINT='https://127.0.0.1:'+ROUTE_PORT+'/v1/chat/completions';
const DEFAULT_OPENAI_MODEL='gpt-6.1-terra';
// USD per 1M tokens == micro-USD per token. Source: official OpenAI pricing page, read 2026-10-29.
const PRICING=Object.freeze({
 'gpt-6.1-terra':Object.freeze({input:1,cachedInput:0.05,output:5,estimateMicros:7500,reasoningEffort:'none'}),
 'gpt-6-luna':Object.freeze({input:0.10,cachedInput:0.01,output:0.50,estimateMicros:750,reasoningEffort:null}),
 // CHANGE-04 B3 20261111: lowest effort gpt-6.1-sol accepts is 'low' (none/minimal unsupported: https://developers.openai.com/api/docs/models/gpt-6.1-sol). Shared default for normal reply, proactive and pet text.
 'gpt-6.2-sol':Object.freeze({input:2,cachedInput:0.1,output:10,estimateMicros:15000,reasoningEffort:'low'}),
 'gpt-6.1-sol':Object.freeze({input:2,cachedInput:0.1,output:10,estimateMicros:15000,reasoningEffort:'low'})
});
const UNKNOWN_ESTIMATE_MICROS=7500;
const EFFORTS=['none','minimal','low','medium','high','xhigh','max'];
const fail=c=>Object.assign(Error(c),{code:c});
const sha=s=>createHash('sha256').update(s).digest('hex');
const KEY_RE=/^sk-[A-Za-z0-9_\-]{20,}$/;
const MODEL_RE=/^[a-z0-9][a-z0-9.\-]{1,63}$/;
const HEX64=/^[a-f0-9]{64}$/;
const ALLOWED_KEYS=['apiKey','model','reasoningEffort','dailyRequestCap','dailyUsdMicrosCap','allowlistAccountHashes','allowAllAccounts','openaiBudgetMs','attemptTimeoutMs','maxCompletionTokens'];
// Returns a frozen, validated copy, or throws OPENAI_CONFIG_INVALID (caller then runs Qwen-only).
function validateOpenAIConfig(o){
 if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).some(k=>!ALLOWED_KEYS.includes(k)))throw fail('OPENAI_CONFIG_INVALID');
 if(typeof o.apiKey!=='string'||!KEY_RE.test(o.apiKey))throw fail('OPENAI_CONFIG_INVALID');
 const model=o.model===undefined||o.model===null||o.model===''?DEFAULT_OPENAI_MODEL:o.model;
 if(typeof model!=='string'||!MODEL_RE.test(model))throw fail('OPENAI_CONFIG_INVALID');
 const known=PRICING[model];
 let reasoningEffort=o.reasoningEffort===undefined?(known?known.reasoningEffort:null):o.reasoningEffort;
 if(reasoningEffort!==null&&!EFFORTS.includes(reasoningEffort))throw fail('OPENAI_CONFIG_INVALID');
 const int=(v,d,min,max)=>{const x=v===undefined||v===null?d:v;if(!Number.isSafeInteger(x)||x<min||x>max)throw fail('OPENAI_CONFIG_INVALID');return x;};
 const dailyRequestCap=int(o.dailyRequestCap,100000,1,100000); // VOICE-WA-03 beta: was 400
 // Wyman t422s1531 (2026-10-30 ~22:xx HKT): remove daily US$500 spend self-cap. Key kept for usage.reserve() API; default = MAX_SAFE_INTEGER micros = no practical self-cap. dailyRequestCap 100000 unchanged this round.
 // planC-inject-repro 2026-10-30 23:xx HKT: DB local_sandbox.website_model_usage_reserve raises 22023 MODEL_USAGE_INPUT_INVALID when p_usd_cap>1000000000,
 // so MAX_SAFE_INTEGER made EVERY OpenAI reserve throw (image: silent failed; text: USAGE_RESERVE_FAILED -> Qwen-only). Default/upper = DB bound (US$1000/day).
 const dailyUsdMicrosCap=int(o.dailyUsdMicrosCap,1000000000,1,1000000000);
 // PM-approved + Wyman: was 30000/25000 (max 60000); OpenAI Node client default 10 min — https://github.com/openai/openai-node#timeouts
 const openaiBudgetMs=int(o.openaiBudgetMs,600000,5000,600000);
 const attemptTimeoutMs=int(o.attemptTimeoutMs,600000,3000,openaiBudgetMs);
 // Wyman t422s1531: remove default 600; default = gpt-6.1-terra official max output (助手 already raised upper 4096→128000)
 // Doc: https://platform.openai.com/docs/models/gpt-6.1-terra 「128,000 max output tokens」(助手 staged URL; matches B7 upper bound)
 const maxCompletionTokens=int(o.maxCompletionTokens,128000,64,128000);
 // r2 fail-closed: no list / empty list -> OpenAI for NO account. Opening to everyone needs the separate explicit allowAllAccounts===true.
 let allow=Object.freeze([]);
 if(o.allowlistAccountHashes!==undefined&&o.allowlistAccountHashes!==null){if(!Array.isArray(o.allowlistAccountHashes)||o.allowlistAccountHashes.some(h=>typeof h!=='string'||!HEX64.test(h)))throw fail('OPENAI_CONFIG_INVALID');allow=Object.freeze([...new Set(o.allowlistAccountHashes)]);}
 if(o.allowAllAccounts!==undefined&&o.allowAllAccounts!==null&&typeof o.allowAllAccounts!=='boolean')throw fail('OPENAI_CONFIG_INVALID');
 const allowAllAccounts=o.allowAllAccounts===true;
 return Object.freeze({apiKey:o.apiKey,model,reasoningEffort,dailyRequestCap,dailyUsdMicrosCap,openaiBudgetMs,attemptTimeoutMs,maxCompletionTokens,allowlistAccountHashes:allow,allowAllAccounts});
}
// JSON array: no separator ambiguity. Any change of OpenAI model, Qwen name or Ollama digest changes it.
function routeDigest({openaiModel,qwenModel,ollamaDigest}){
 if(typeof openaiModel!=='string'||!MODEL_RE.test(openaiModel)||typeof qwenModel!=='string'||!qwenModel||typeof ollamaDigest!=='string'||!HEX64.test(ollamaDigest))throw fail('ROUTE_DIGEST_INPUT_INVALID');
 return sha(JSON.stringify([ROUTE_MODEL,openaiModel,qwenModel,ollamaDigest]));
}
// Stage-1 allowlist and the OpenAI safety_identifier are both derived from the account UUID; the raw id never leaves the box.
const accountAllowHash=account=>sha('nana-openai-allow-v1:'+String(account));
const safetyIdentifier=account=>sha('nana-openai-safety-id-v1:'+String(account)).slice(0,32);
// Producer: routed only when the sidecar actually started the route listener. Otherwise byte-for-byte today's values.
function selectReplyRoute(sidecar,provider){
 if(sidecar&&sidecar.routeEnabled===true){if(sidecar.routeEndpoint!==ROUTE_ENDPOINT||sidecar.routeModel!==ROUTE_MODEL||typeof sidecar.routeDigest!=='string'||!HEX64.test(sidecar.routeDigest))throw fail('HUMAN_REPLY_ROUTE_INVALID');return Object.freeze({routed:true,endpoint:sidecar.routeEndpoint,apiModelId:sidecar.routeModel,modelDigest:sidecar.routeDigest});}
 return Object.freeze({routed:false,endpoint:sidecar.endpoint,apiModelId:provider.model,modelDigest:sidecar.modelDigest});
}
// HKT calendar day for the daily cap, computed in Node (never the DB server date).
function hktDay(now=new Date()){const p=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Hong_Kong',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);if(!/^\d{4}-\d{2}-\d{2}$/.test(p))throw fail('HKT_DAY_UNAVAILABLE');return p;}
function costMicros(model,usage){const p=PRICING[model];if(!p||!usage)return null;const inTok=Number.isSafeInteger(usage.prompt_tokens)?usage.prompt_tokens:null,outTok=Number.isSafeInteger(usage.completion_tokens)?usage.completion_tokens:null;if(inTok===null||outTok===null)return null;const cached=Math.min(inTok,Number.isSafeInteger(usage.prompt_tokens_details?.cached_tokens)?usage.prompt_tokens_details.cached_tokens:0);return Math.ceil((inTok-cached)*p.input+cached*p.cachedInput+outTok*p.output);}
const estimateMicros=model=>PRICING[model]?.estimateMicros??UNKNOWN_ESTIMATE_MICROS;
// Shape-only description for the startup log line (no hashes, no key).
const allowlistMode=c=>c.allowAllAccounts?'all':(c.allowlistAccountHashes.length?'list':'none');
module.exports={allowlistMode,ROUTE_MODEL,ROUTE_PORT,ROUTE_ENDPOINT,DEFAULT_OPENAI_MODEL,PRICING,validateOpenAIConfig,routeDigest,accountAllowHash,safetyIdentifier,selectReplyRoute,hktDay,costMicros,estimateMicros};
