'use strict';
// VOICE-WA-03: throttle for fixed voice-failure replies only (MUSE item 4): at most N per member per rolling hour.
// In memory, salted member refs, no phone/text. Not a quota: no daily caps, no 429 hold (scope cut 2026-10-30 19:00 HKT).
const crypto=require('node:crypto');
function createFailureReplyThrottle({perMemberPerHour=3,now=Date.now}={}){
 const salt=crypto.randomBytes(16),seen=new Map();
 const ref=m=>crypto.createHash('sha256').update(salt).update(String(m)).digest('hex').slice(0,24);
 function allow(member){const t=now(),k=ref(member),list=(seen.get(k)||[]).filter(x=>t-x<3600000);if(list.length>=perMemberPerHour){seen.set(k,list);return false;}list.push(t);seen.set(k,list);if(seen.size>10000)for(const [kk,v] of seen)if(!v.some(x=>t-x<3600000))seen.delete(kk);return true;}
 return Object.freeze({allow,inspect:()=>({members:seen.size,perMemberPerHour})});
}
module.exports={createFailureReplyThrottle};
