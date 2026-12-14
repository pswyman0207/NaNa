'use strict';
const {nativeImageDispatch}=require('./mediaNativeStore.cjs');
const registry=new WeakMap(),fail=()=>Object.assign(Error('VISION_NATIVE_ADMISSION_REQUIRED'),{code:'VISION_NATIVE_ADMISSION_REQUIRED'});
function createNativeVisionAdmission({nativeStore}={}){
 if(typeof nativeStore?.assertDispatch!=='function')throw fail();
 const admitted=new Map();let closing=false;
 const a=Object.freeze({register(claim){if(closing)throw fail();const row=nativeImageDispatch(claim);if(admitted.has(row.dispatch_id))throw fail();const record={claim,row,used:false};admitted.set(row.dispatch_id,record);let retired=false;return()=>{if(!retired){retired=true;if(admitted.get(row.dispatch_id)===record)admitted.delete(row.dispatch_id);}};},close(){closing=true;},inspect(){return{registered:admitted.size,closing};}});
 registry.set(a,{async authorize(wire){if(closing||!wire||Object.keys(wire).sort().join(',')!=='id,normalizedHash')throw fail();const r=admitted.get(wire.id);if(!r||r.used||r.row.normalized_hash!==wire.normalizedHash)throw fail();r.used=true;const proof=await nativeStore.assertDispatch(r.claim);if(closing||proof?.authorized!==true||proof.normalizedHash!==wire.normalizedHash)throw fail();return true;}});return a;
}
module.exports={createNativeVisionAdmission,isNativeVisionAdmission:x=>registry.has(x),authorizeNativeVision:(a,wire)=>{const r=registry.get(a);if(!r)throw fail();return r.authorize(wire);}};
