'use strict';
// more-human-20261209: proactive short-chat style is global in rwTextPayload (all bound human accounts); this module stays topic/context only.

// Generic source behavior only: geminiHelper.js1034-1077. No private prompt,
// file names for user state, personal names, recipient fallback or original entrypoint.
const fail=c=>Object.assign(Error(c),{code:c});
function scopeOf(scope){if(!scope||['accountId','characterId','epoch'].some(k=>typeof scope[k]!=='string'||!scope[k]))throw fail('RW_CONTEXT_SCOPE_REQUIRED');return{accountId:scope.accountId,characterId:scope.characterId,epoch:scope.epoch};}
const sameScope=(a,b)=>['accountId','characterId','epoch'].every(k=>a?.[k]===b?.[k]);
function captureRecentTopics(value,scope){scopeOf(scope);if(!value||!sameScope(value.scope,scope)||!Array.isArray(value.topics)||value.topics.length>30||value.topics.some(t=>typeof t!=='string'||t.length>30))throw fail('RW_TOPICS_SCOPE_REQUIRED');return{scope:scopeOf(scope),topics:[...value.topics]};}
function recentTopicsForPrompt(value,scope){return captureRecentTopics(value,scope).topics.slice(0,10);}
function recordGeneratedTopic(value,scope,cleanReply){const state=captureRecentTopics(value,scope);if(typeof cleanReply!=='string'||!cleanReply.isWellFormed())throw fail('RW_REPLY_TEXT_INVALID');if(cleanReply){let head=cleanReply.slice(0,30);if(!head.isWellFormed())head=head.slice(0,-1);state.topics=[head,...state.topics].slice(0,30);}return state;}
function recentClosedPlanContext({scope:owner,futurePlans=[],planHistory=[]},scope,{now,localDate}={}){
 scopeOf(scope);if(!sameScope(owner,scope)||!Number.isSafeInteger(now)||typeof localDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(localDate)||!Array.isArray(futurePlans)||!Array.isArray(planHistory))throw fail('RW_CLOSED_CONTEXT_REQUIRED');
 // The caller supplies an authenticated account-local calendar date. No fixed
 // private UTC+8, source actor names, or another member's plan can leak here.
 return [...futurePlans,...planHistory].filter(p=>p&&['completed','cancelled'].includes(p.status)&&p.date===localDate&&!p.deliveryKind&&Number.isFinite(p.closedAt)&&p.closedAt<=now&&now-p.closedAt<=6*3600000)
  .sort((a,b)=>b.closedAt-a.closedAt).filter((p,i,all)=>all.findIndex(x=>x.id===p.id)===i).slice(0,3)
  .map(p=>{if(typeof p.actor!=='string'||typeof p.title!=='string'||!p.title.isWellFormed())throw fail('RW_CLOSED_CONTEXT_INVALID');return{actor:p.actor,title:p.title,status:p.status,closedAt:new Date(p.closedAt).toISOString()};});
}
function taskData({scope,published,world,clock,topics,closedPlans,history}={}){
 scopeOf(scope);if(!published||!['male','female','cat','dog'].includes(published.roleType)||!world||!clock||!sameScope(world.scope,scope)||!sameScope(clock.scope,scope)||!sameScope(history?.scope,scope)||!Array.isArray(history.turns)||!Array.isArray(closedPlans))throw fail('RW_TEXT_CONTEXT_REQUIRED');
 return Object.freeze({origin:'proactive_share_rw_v1',scope:scopeOf(scope),roleType:published.roleType,character:structuredClone(published),world:structuredClone(world),clock:structuredClone(clock),recentTopics:recentTopicsForPrompt(topics,scope),recentlyClosed:structuredClone(closedPlans),history:structuredClone(history.turns),availableMedia:['text']});
}
module.exports={captureRecentTopics,recentTopicsForPrompt,recordGeneratedTopic,recentClosedPlanContext,taskData};
