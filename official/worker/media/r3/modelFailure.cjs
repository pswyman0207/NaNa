'use strict';
// These observations describe the original provider call only. Dispatch proof,
// native admission, HTTP bridge status and GPU ownership are never model faults.
const kinds={HUMAN_REPLY_TIMEOUT:'timeout',HUMAN_REPLY_MODEL_ERROR:'error',HUMAN_REPLY_MODEL_FORMAT_INVALID:'format',PHOTO_REPLY_SEMANTIC_REJECTED:'semantic',PHOTO_BOUND_CONTENT_REQUIRED:'semantic'};
function readModelFailure(v,execution){
 if(!v||Object.keys(v).sort().join(',')!=='code,execution,kind,version'||v.version!==1||!Object.hasOwn(kinds,v.code)||kinds[v.code]!==v.kind||v.execution!==execution||!['not_started','unknown','completed'].includes(execution))return null;
 if(v.kind==='timeout'&&execution!=='unknown')return null;
 if(['format','semantic'].includes(v.kind)&&execution!=='completed')return null;
 return Object.freeze({...v});
}
function modelFailureFor(error,{providerCalled,execution}={}){
 if(providerCalled!==true||error?.suppressPhotoFallback===true)return null;let code=null;
 if(error?.code==='UPSTREAM_TIMEOUT'&&execution==='unknown')code='HUMAN_REPLY_TIMEOUT';
 if(error?.code==='UPSTREAM_HTTP_FAILED'&&error.httpStatus>=500)code='HUMAN_REPLY_MODEL_ERROR';
 if(execution==='completed'&&['PHOTO_REPLY_SEMANTIC_REJECTED','PHOTO_BOUND_CONTENT_REQUIRED'].includes(error?.code))code=error.code;
 if(execution==='completed'&&['HUMAN_REPLY_INVALID','QWEN_RESPONSE_INVALID','PHOTO_INTENT_INVALID','PHOTO_REVIEW_INVALID','VISION_RESPONSE_INVALID'].includes(error?.code))code='HUMAN_REPLY_MODEL_FORMAT_INVALID';
 return code?readModelFailure({version:1,kind:kinds[code],code,execution},execution):null;
}
module.exports={readModelFailure,modelFailureFor};
