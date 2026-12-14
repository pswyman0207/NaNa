'use strict';
// Website-saved location is the scene clock default (human instruction 2026-11-06).
// Never use the host timezone, conversation travel, device/IP location or another
// account. Geography aliases come from ICU/CLDR, not message keyword triggers.
const fail=code=>Object.assign(Error(code),{code}),owned=new WeakSet();
const scopeKeys=['accountId','characterId','epoch','configVersion','profileVersion'];
let regions;
function regionCode(name){
 if(typeof name!=='string'||!name.trim())return null;
 if(!regions){regions=new Map();const names=[];for(const locale of ['zh-Hant','zh-Hans','en','ja'])for(const style of ['short','long'])names.push(new Intl.DisplayNames([locale],{type:'region',style,fallback:'none'}));
  for(let a=65;a<=90;a++)for(let b=65;b<=90;b++){const code=String.fromCharCode(a,b),label=names[0].of(code);if(!label)continue;
   for(const alias of [code,...names.map(n=>n.of(code)).filter(Boolean)]){const key=alias.normalize('NFKC').toLocaleLowerCase('en');if(!regions.has(key))regions.set(key,code);else if(regions.get(key)!==code)regions.set(key,null);}
  }
 }
 return regions.get(name.trim().normalize('NFKC').toLocaleLowerCase('en'))||null;
}
function captureSceneClock({scope,memberProfile,now=Date.now()}={}){
 if(!scope||scopeKeys.some(k=>scope[k]===undefined)||memberProfile?.ownerAccountId!==scope.accountId||memberProfile.profileVersion!==scope.profileVersion)throw fail('SCENE_CLOCK_SCOPE_STALE');
 if(!Number.isSafeInteger(now)||!Number.isFinite(new Date(now).getTime()))throw fail('SCENE_CLOCK_INVALID');
 const code=regionCode(memberProfile.profile?.location?.region);let zones=[];
 if(code){const locale=new Intl.Locale('und-'+code);zones=typeof locale.getTimeZones==='function'?locale.getTimeZones():locale.timeZones||[];}
 // A country with several timezones is not enough to choose a city timezone.
 const timeZone=zones.length===1?zones[0]:null;let localDateTime=null,hour=null;
 if(timeZone){const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date(now)).map(p=>[p.type,p.value]));
  localDateTime=`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;hour=Number(parts.hour);
 }
 const clock=Object.freeze({version:1,authority:timeZone?'saved_website_location':'unknown',scope:Object.freeze(Object.fromEntries(scopeKeys.map(k=>[k,scope[k]]))),profileVersion:scope.profileVersion,capturedAt:new Date(now).toISOString(),timeZone,localDateTime,hour});owned.add(clock);return clock;
}
function compileSceneClock(clock,scope){
 if(clock==null)return 'Scene clock: unknown. Do not infer its timezone from the host, member travel, image reference or conversational guesses.';
 if(!owned.has(clock)||scopeKeys.some(k=>scope?.[k]!==clock.scope[k]))throw fail('SCENE_CLOCK_SCOPE_STALE');
 if(!clock.timeZone)return 'Scene clock: unknown (saved website region does not identify one timezone). Do not guess a city timezone, local time or daylight.';
 const period=clock.hour<5?'late night':clock.hour<8?'early morning':clock.hour<12?'morning':clock.hour<17?'afternoon':clock.hour<20?'evening':'night';
 return `Scene clock from this account's saved website location: ${clock.localDateTime}, IANA timezone ${clock.timeZone}; captured at ${clock.capturedAt}. Captured local period: ${period}. Compose the dialogue and current photograph at this exact saved local date, time and period. Use coherent lighting for this local period and saved region. Weather and actual real-world activity remain unverified. Use the captured clock rather than the reference image or conversation travel; they do not change the saved setting.`;
}
module.exports={captureSceneClock,compileSceneClock};
