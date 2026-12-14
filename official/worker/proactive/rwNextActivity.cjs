'use strict';
// Background life step: when the clock says the current activity time is up,
// ask the large model to write the next activity and location from the
// published character background. This does not send WhatsApp and does not
// use an account allowlist.
const {openaiHttps}=require('../media/r3/openaiReplyProxy.cjs');
const route=require('../media/r3/replyRoute.cjs');

const schema={
  type:'object',
  properties:{activity:{type:'string'},location:{type:'string'},durationMinutes:{type:['integer','null']},outfit:{type:['string','null']}},
  required:['activity','location','durationMinutes','outfit'],
  additionalProperties:false
};

function log(row){
  try{
    require('fs').appendFileSync(
      require('path').join(process.env.PROGRAMDATA||'C:/ProgramData','NANA','StandaloneWA','next-activity-model.log'),
      JSON.stringify({at:new Date().toISOString(),...row})+'\n'
    );
  }catch{}
}

async function askModel(row,openai,usage){
  const model=openai.model||'gpt-6.2-sol';
  const background=Array.isArray(row.background)?row.background:[];
  const data={
    localTime:row.localTime||null,
    currentActivity:row.activity||null,
    currentLocation:row.location||null,
    currentOutfit:row.outfit||null,
    previousOutfit:row.previousOutfit||null,
    wakingUp:row.wakingUp===true,
    roleType:row.roleType||null,
    previousActivity:row.previousActivity||null,
    background
  };
  const body={
    model,
    store:false,
    reasoning_effort:openai.reasoningEffort,
    max_completion_tokens:Math.min(500, openai.maxCompletionTokens||500),
    messages:[
      {role:'system',content:'根據已發布角色背景、而家活動、位置同時間，決定下一個普通活動、地點同合理預計持續時間。返回 JSON：activity、location、durationMinutes。durationMinutes 用 30 至 180 之間嘅整數分鐘；無法合理判斷就用 null。睡眠由系統時鐘處理，唔喺呢度安排。地點冇變可以留空。真人角色喺 wakingUp=true（呢段睡眠剛結束）嘅第一個活動，或者由 currentLocation 喺出面轉為真係返到自己屋企，今次就換衫。outfit 填一套適合當時情境嘅具體衣著（最多120字），睇返 currentOutfit 同 previousOutfit，款式、顏色或配搭要有實際分別，唔好只改寫同一套衫嘅叫法。返屋企途中未到、原本喺屋企轉房、或者提起之前瞓醒，都唔當成新一次換衫。其餘活動按需要換，沿用就回 null。唔好為換衫而改動行程或外貌。寵物照原本活動，唔套用真人換衫習慣。'},
      {role:'user',content:JSON.stringify(data)}
    ],
    response_format:{type:'json_schema',json_schema:{name:'next_activity',strict:true,schema}}
  };
  if(row.accountId && typeof route.safetyIdentifier==='function'){
    try{ body.safety_identifier=route.safetyIdentifier(row.accountId); }catch{}
  }
  let hold=null;
  if(usage&&typeof usage.reserve==='function'){
    hold=await usage.reserve({day:route.hktDay(),model,estimateMicros:route.estimateMicros(model),requestCap:openai.dailyRequestCap,usdMicrosCap:openai.dailyUsdMicrosCap});
    if(!hold.allowed){ log({stage:'reserve_denied'}); return null; }
  }
  let decision='keep_estimate', tokens={};
  try{
    const r=await openaiHttps({apiKey:openai.apiKey,body,signal:AbortSignal.timeout(openai.attemptTimeoutMs||60000)});
    if(r.submitted===false || (r.kind==='http' && [400,401,403,429].includes(r.status))) decision='reverse';
    if(r.kind!=='http'||r.status!==200){ log({stage:'provider_unavailable',status:r.status||null,kind:r.kind||null}); return null; }
    const u=r.json?.usage;
    const cost=route.costMicros(model,u);
    if(cost!==null){ decision='actual'; tokens={inputTokens:u.prompt_tokens,cachedTokens:u.prompt_tokens_details?.cached_tokens||0,outputTokens:u.completion_tokens,actualMicros:cost}; }
    const c=r.json?.choices?.[0];
    if(typeof c?.message?.content!=='string'){ log({stage:'empty_content'}); return null; }
    let parsed;
    try{ parsed=JSON.parse(c.message.content); }catch{ log({stage:'json_parse'}); return null; }
    const activity=typeof parsed.activity==='string'?parsed.activity.trim():'';
    const location=typeof parsed.location==='string'?parsed.location.trim():'';
    if(!activity){ log({stage:'no_activity'}); return null; }
    const minutes=parsed.durationMinutes;
    const durationMinutes=Number.isInteger(minutes)&&minutes>=30&&minutes<=180?minutes:null;
    const outfit=typeof parsed.outfit==='string'&&parsed.outfit.trim()?parsed.outfit.trim():null;
    return {activity,location,durationMinutes,outfit};
  } finally {
    if(hold&&usage&&typeof usage.settle==='function') await usage.settle(hold.reservationId,decision,tokens);
  }
}

async function writeDueNextActivities({invoke,serviceAccountRef,openai,usage}={}){
  if(typeof invoke!=='function'||typeof serviceAccountRef!=='string') return {due:0,saved:0,reason:'NO_STORE'};
  if(!openai||typeof openai.apiKey!=='string'||!openai.apiKey){ log({stage:'no_model_client'}); return {due:0,saved:0,reason:'NO_MODEL'}; }
  const listed=await invoke('website_world_due_next_activity_v2',[serviceAccountRef]);
  const rows=Array.isArray(listed?.due)?listed.due:[];
  let saved=0;
  for(const row of rows){
    if(!row||typeof row.accountId!=='string'||row.isSleep===true) continue;
    let written=null;
    try{ written=await askModel(row,openai,usage); }
    catch(e){ log({stage:'model_error',code:String(e&&e.code||e&&e.message||e)}); continue; }
    if(!written) continue;
    try{
      const committed=await invoke('website_world_commit_next_activity_v3',[
        serviceAccountRef,row.accountId,row.characterId,String(row.epoch),written.activity,written.location,written.durationMinutes,row.worldRevision??null,written.outfit
      ]);
      if(committed?.saved===true) saved++;
      else log({stage:'commit_rejected',reason:committed&&committed.reason||null});
    }catch(e){ log({stage:'commit_error',code:String(e&&e.code||e&&e.message||e)}); }
  }
  log({stage:'tick',due:rows.length,saved});
  return {due:rows.length,saved};
}

module.exports={writeDueNextActivities};
