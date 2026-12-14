'use strict';
// Daily OpenAI cap, persisted in Postgres (survives worker restarts). Reserve before the call, settle after.
// query is run-worker's waQuery (set local role website_wa_transport; returns rows[0].state).
const fail=c=>Object.assign(Error(c),{code:c}),UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,DAY=/^\d{4}-\d{2}-\d{2}$/;
const nonneg=x=>Number.isSafeInteger(x)&&x>=0?x:0;
function createOpenAIUsage({query}={}){
 if(typeof query!=='function')throw fail('OPENAI_USAGE_REQUIRED');
 return Object.freeze({
  async reserve({day,model,estimateMicros,requestCap,usdMicrosCap}){
   if(!DAY.test(day)||typeof model!=='string'||!Number.isSafeInteger(estimateMicros)||estimateMicros<1)throw fail('OPENAI_USAGE_INPUT_INVALID');
   const v=await query('select local_sandbox.website_model_usage_reserve($1::date,$2,$3,$4::bigint,$5::integer,$6::bigint) state',[day,'openai',model,estimateMicros,requestCap,usdMicrosCap]);
   if(!v||typeof v.allowed!=='boolean'||v.allowed&&!UUID.test(v.reservationId))throw fail('OPENAI_USAGE_RESERVE_UNCERTAIN');
   return Object.freeze({allowed:v.allowed,reservationId:v.allowed?v.reservationId:null});
  },
  async settle(reservationId,outcome,{inputTokens=0,cachedTokens=0,outputTokens=0,actualMicros=null}={}){
   if(!UUID.test(reservationId)||!['reverse','keep_estimate','actual'].includes(outcome))throw fail('OPENAI_USAGE_INPUT_INVALID');
   const v=await query('select local_sandbox.website_model_usage_settle($1::uuid,$2,$3::integer,$4::integer,$5::integer,$6::bigint) state',[reservationId,outcome,nonneg(inputTokens),nonneg(cachedTokens),nonneg(outputTokens),Number.isSafeInteger(actualMicros)&&actualMicros>=0?actualMicros:null]);
   if(v?.settled!==true)throw fail('OPENAI_USAGE_SETTLE_UNCERTAIN');
   return v;
  }
 });
}
module.exports={createOpenAIUsage};
