'use strict';
// The bound DB world clock owns the sleep flag and all activity timing.
// No language classification, activity choice, or prompt generation here.
const crypto=require('node:crypto');
const isoMs=s=>typeof s==='string'?Date.parse(s):NaN;
function activityRefreshPlan({worldActivityClock,clock,roleType}={}){
 if(roleType==='cat'||roleType==='dog')return Object.freeze({needed:false,reason:'pet'});
 const sleeping=worldActivityClock?.isSleep;
 if(typeof sleeping!=='boolean')return Object.freeze({needed:false,reason:'clock_unknown'});
 const now=isoMs(clock?.capturedAt),end=isoMs(worldActivityClock.endsAt);
 if(sleeping)return Object.freeze({needed:false,reason:'sleeping'});
 if(!Number.isFinite(now)||!Number.isFinite(end))return Object.freeze({needed:false,reason:'clock_unknown'});
 const due=now>=end;
 return Object.freeze({needed:due,reason:due?'cadence_elapsed':'fresh'});
}
function activityNotifyRoll({scope,plan,clock,probability=0.20}={}){
 if(!plan?.needed)return Object.freeze({notify:false,reason:'no_refresh',roll:null,probability});
 if(!scope?.accountId||!Number.isFinite(isoMs(clock?.capturedAt)))return Object.freeze({notify:false,reason:'no_scope_or_clock',roll:null,probability});
 const date=new Intl.DateTimeFormat('en-CA',{timeZone:clock.timeZone||'Asia/Macau',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(clock.capturedAt));
 const seed=[scope.accountId,scope.characterId,scope.epoch,date,'activity-notify'].join('|');
 const roll=(parseInt(crypto.createHash('sha256').update(seed).digest('hex').slice(0,8),16)%10000)/10000;
 const notify=roll<probability;
 return Object.freeze({notify,reason:notify?'notify':'silent_ok',roll,probability});
}
module.exports={activityRefreshPlan,activityNotifyRoll};
