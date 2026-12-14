'use strict';
// pp-v1 20261110: hard gates for this consideration only. No scorer.
const {privateWindow}=require('./rwTextTiming.cjs');
const fail=c=>Object.assign(Error(c),{code:c});
function photoWindow(calendar){
 if(!privateWindow(calendar))return false;
 // Wall-clock 23:00-07:00: no proactive photo, even if activity has not yet become sleep.
 if(!Number.isInteger(calendar.hours)||calendar.hours>=23||calendar.hours<7)return false;
 return true;
}
function currentScene(worldSnapshot,{requiresOutfit=true,worldActivityClock}={}){
 const ch=worldSnapshot?.state?.character;
 if(!ch)return {complete:false,sleep:worldActivityClock?.isSleep??null,location:null,activity:null,outfit:null};
 const location=ch.location?.current||null,activity=ch.activity?.current||null,outfit=ch.outfit?.current||null;
 return {complete:Boolean(location&&activity&&(!requiresOutfit||outfit)),sleep:worldActivityClock?.isSleep??null,location,activity,outfit};
}
function evaluatePhotoGates({now,calendar,worldSnapshot,worldActivityClock,interval,inFlight,inboundChanged,serviceReady,bindingReady,generatedReady,unprocessedInbound,petPhotoEligible=false}={}){
 if(!Number.isSafeInteger(now)||now<0)throw fail('RW_CLOCK_INVALID');
 const reasons=[];
 if(!photoWindow(calendar))reasons.push('outside_photo_window');
 const scene=currentScene(worldSnapshot,{requiresOutfit:petPhotoEligible!==true,worldActivityClock});
 if(scene.sleep===true)reasons.push('sleeping');
 if(!scene.complete)reasons.push('scene_incomplete');
 if(interval&&interval.elapsed===false)reasons.push('photo_interval');
 if(inFlight===true)reasons.push('in_flight');
 if(inboundChanged===true||unprocessedInbound===true)reasons.push('inbound');
 if(serviceReady!==true)reasons.push('service');
 if(bindingReady!==true)reasons.push('binding');
 if(generatedReady!==true)reasons.push('generated_runtime');
 return Object.freeze({ok:reasons.length===0,reasons:Object.freeze(reasons),scene,window:photoWindow(calendar)});
}
module.exports={photoWindow,currentScene,evaluatePhotoGates};
