'use strict';
// This is a narrowly identified native template rejection, not a general rule
// that HTTP 500 means no execution. Never inspect user text for this purpose.
function preInferenceRejection({status,request,response}={}){
 if(status!==500||!Array.isArray(request?.messages)||!request.messages.some((m,i)=>i>0&&m?.role==='system')||typeof response?.error!=='string')return null;
 if(!/template/i.test(response.error)||!/(?:system message|system role).*(?:first|beginning)/i.test(response.error))return null;
 return'OLLAMA_NONINITIAL_SYSTEM_MESSAGE';
}
module.exports={preInferenceRejection};
