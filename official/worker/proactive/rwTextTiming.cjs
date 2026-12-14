'use strict';
// Ported generic timing only.
// reconnect 20261205: idle 75–120 min (was 50–100). Authority: pinned43.1 index.js322-323,
// 1264-1307,1600-1610,1675-1679,1847-1849,1887-1897,2024-2033.
// No SDK, timer, filesystem, private state, config, recipients or provider.
const CHECK_EVERY_MS=60000,MIN_PERSISTED_IDLE_MS=75*60000,MIN_IDLE_MS=75*60000,MAX_IDLE_MS=120*60000,OUTBOUND_GAP_MS=5*60000;
const fail=c=>Object.assign(Error(c),{code:c});
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x)&&x!=='00000000-0000-0000-0000-000000000000';
const validTime=x=>Number.isSafeInteger(x)&&x>=0;
function captureScope(scope){if(!scope||!uuid(scope.accountId)||!uuid(scope.characterId)||typeof scope.epoch!=='string'||!/^[1-9][0-9]{0,18}$/.test(scope.epoch))throw fail('RW_TIMING_SCOPE_REQUIRED');return{accountId:scope.accountId,characterId:scope.characterId,epoch:scope.epoch};}
function randomDelay(min,max,random=Math.random){const r=random();if(!Number.isSafeInteger(min)||!Number.isSafeInteger(max)||min>max||typeof r!=='number'||!Number.isFinite(r)||r<0||r>=1)throw fail('RW_RANDOM_INVALID');return Math.floor(r*(max-min+1))+min;}
function captureTiming(value,scope){
 const own=captureScope(scope);if(!value||Object.keys(own).some(k=>value.scope?.[k]!==own[k])||!validTime(value.lastPrivateChatTime)||!Number.isSafeInteger(value.nextPrivateProactiveIntervalMs)||value.nextPrivateProactiveIntervalMs<MIN_PERSISTED_IDLE_MS||value.nextPrivateProactiveIntervalMs>MAX_IDLE_MS||value.nextPrivateProactiveAt!==value.lastPrivateChatTime+value.nextPrivateProactiveIntervalMs||!validTime(value.lastPrivateOutboundAt)||!Number.isSafeInteger(value.privateProactiveCountToday)||value.privateProactiveCountToday<0||typeof value.lastProactiveDate!=='string')throw fail('RW_TIMING_STATE_INVALID');
 return structuredClone(value);
}
function initializeTiming(saved,scope,now,random=Math.random){
 if(!validTime(now))throw fail('RW_CLOCK_INVALID');const own=captureScope(scope);
 if(saved!==null&&saved!==undefined&&Object.keys(own).some(k=>saved.scope?.[k]!==own[k]))throw fail('RW_TIMING_SCOPE_STALE');
 //43.1 restores the chosen interval. Reinitialization is not a new random draw.
 const interval=Number.isSafeInteger(saved?.nextPrivateProactiveIntervalMs)&&saved.nextPrivateProactiveIntervalMs>=MIN_PERSISTED_IDLE_MS&&saved.nextPrivateProactiveIntervalMs<=MAX_IDLE_MS?saved.nextPrivateProactiveIntervalMs:randomDelay(MIN_IDLE_MS,MAX_IDLE_MS,random);
 const last=saved?.lastPrivateChatTime||saved?.lastUserMessageTime||now;
 if(!validTime(last))throw fail('RW_TIMING_STATE_INVALID');
 return captureTiming({scope:own,lastPrivateChatTime:last,nextPrivateProactiveIntervalMs:interval,nextPrivateProactiveAt:last+interval,lastPrivateOutboundAt:saved?.lastPrivateOutboundAt||0,privateProactiveCountToday:saved?.privateProactiveCountToday||0,lastProactiveDate:saved?.lastProactiveDate||'',lastPrivateProactiveSentAt:saved?.lastPrivateProactiveSentAt||0,lastPrivateProactiveFailedAt:saved?.lastPrivateProactiveFailedAt||0},own);
}
function privateWindow(calendar){
 if(!calendar||!Number.isInteger(calendar.hours)||calendar.hours<0||calendar.hours>23||!Number.isInteger(calendar.minutes)||calendar.minutes<0||calendar.minutes>59||typeof calendar.isOffDay!=='boolean')throw fail('RW_ACCOUNT_CALENDAR_REQUIRED');
 const {hours,minutes,isOffDay}=calendar;
 // Exact code, not an assumed overnight window based on yesterday's holiday.
 return isOffDay?hours>=10||hours===0&&minutes<=30:hours>=9;
}
function ordinaryTextDue(value,scope,{now,calendar,proximity=null}={}){
 const state=captureTiming(value,scope);if(!validTime(now))throw fail('RW_CLOCK_INVALID');
 if(['TOGETHER_HOME','TOGETHER_OUTSIDE','WITH_BOYFRIEND_WAITING'].includes(proximity))return Object.freeze({due:false,reason:'established_co_presence'});
 if(!privateWindow(calendar))return Object.freeze({due:false,reason:'outside_contact_window'});
 if(now-state.lastPrivateChatTime<state.nextPrivateProactiveIntervalMs)return Object.freeze({due:false,reason:'idle_interval_not_reached'});
 if(now-state.lastPrivateOutboundAt<OUTBOUND_GAP_MS)return Object.freeze({due:false,reason:'existing_outbound_gap'});
 return Object.freeze({due:true,reason:'ordinary_idle'});
}
function timingTransition(value,scope,{event,now,cycleDate,random=Math.random}={}){
 const state=captureTiming(value,scope);if(!validTime(now)||!['inbound','empty_reply','sent','failed','unknown'].includes(event))throw fail('RW_TIMING_EVENT_INVALID');
 // Unknown is official accounting uncertainty. It never becomes a retry of the
 // old share; its timing projection follows43.1 catch without lowering the ledger.
 state.lastPrivateChatTime=now;
 if(event==='empty_reply'||event==='sent')state.nextPrivateProactiveIntervalMs=randomDelay(MIN_IDLE_MS,MAX_IDLE_MS,random);
 if(event==='sent'){if(state.privateProactiveCountToday===Number.MAX_SAFE_INTEGER)throw fail('RW_COUNTER_OVERFLOW');state.privateProactiveCountToday++;}
 if(cycleDate!==undefined){if(typeof cycleDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(cycleDate))throw fail('RW_CYCLE_DATE_INVALID');state.lastProactiveDate=cycleDate;}
 state.nextPrivateProactiveAt=state.lastPrivateChatTime+state.nextPrivateProactiveIntervalMs;
 return captureTiming(state,scope);
}
function rollCycle(value,scope,cycleDate){const state=captureTiming(value,scope);if(typeof cycleDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(cycleDate))throw fail('RW_CYCLE_DATE_INVALID');if(state.lastProactiveDate!==cycleDate){state.lastProactiveDate=cycleDate;state.privateProactiveCountToday=0;}return state;}
module.exports={CHECK_EVERY_MS,MIN_IDLE_MS,MAX_IDLE_MS,OUTBOUND_GAP_MS,randomDelay,captureTiming,initializeTiming,privateWindow,ordinaryTextDue,timingTransition,rollCycle};
