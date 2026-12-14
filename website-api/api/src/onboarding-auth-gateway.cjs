'use strict';
const https=require('node:https');const {failure,uuid}=require('./onboarding-crypto.cjs');
const HOST='DB_HOST_REDACTED.example.invalid';
const ONBOARDING_REDIRECT='https://example.invalid/redacted';
function createAuthGateway({adminKey,publicKey}={}){
 function legacyKey(value,role){try{if(typeof value!=='string'||value.length>8192||!/^ey[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value))return false;const p=JSON.parse(Buffer.from(value.split('.')[1],'base64url').toString('utf8'));return p.role===role&&p.ref==='PROJECT-ID-REDACTED';}catch{return false;}}
 // Format/target admission only. This does not prove hosted admin privileges, hooks or mail delivery.
 const configured=legacyKey(adminKey,'service_role')&&legacyKey(publicKey,'anon');
 async function request(route,body,bearer=adminKey){if(!configured)throw failure('AUTH_ADMISSION_NOT_READY');if(!['/admin/generate_link','/recover','/otp','/verify','/user','/settings'].includes(route))throw failure('AUTH_ADMISSION_NOT_READY');const raw=body===undefined?null:Buffer.from(JSON.stringify(body));if(raw&&raw.length>16384)throw failure('INVALID_INPUT');return new Promise((resolve,reject)=>{const q=https.request({hostname:HOST,port:443,path:'/auth/v1'+route+(route==='/recover'?'?redirect_to='+encodeURIComponent(ONBOARDING_REDIRECT):''),method:body===undefined?'GET':route==='/user'?'PUT':'POST',rejectUnauthorized:true,servername:HOST,minVersion:'TLSv1.2',headers:{apikey:publicKey,Authorization:'Bearer '+bearer,...(raw?{'Content-Type':'application/json','Content-Length':raw.length}:{})}},r=>{let n=0,parts=[];r.on('data',b=>{n+=b.length;if(n>131072){q.destroy(failure('AUTH_RESULT_UNKNOWN'));return;}parts.push(b);});r.on('end',()=>{let value;try{value=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{reject(failure('AUTH_RESULT_UNKNOWN'));return;}resolve({status:r.statusCode,value});});r.on('error',()=>reject(failure('AUTH_RESULT_UNKNOWN')));});q.setTimeout(15000,()=>q.destroy(failure('AUTH_RESULT_UNKNOWN')));q.on('error',()=>reject(failure('AUTH_RESULT_UNKNOWN')));q.end(raw);});}
 return Object.freeze({configured,async publicSettings(){const r=await request('/settings');return r.status===200&&r.value.disable_signup===true&&r.value.mailer_autoconfirm===false;},async send(email,onType){
  // Generate the invited identity without sending mail, then send one verification
  // code. Verifying that code confirms the mailbox without creating an invite password.
  const provisioned=await request('/admin/generate_link',{type:'invite',email});
  let route, body;
  if(provisioned.status===422&&provisioned.value?.code==='email_exists'){
   route='/otp';body={email,create_user:false};
  }else{
   const user=provisioned.value;
   if(provisioned.status!==200||user?.verification_type!=='invite'||!uuid(user.id)||
      user.email!==email||typeof user.invited_at!=='string'||user.email_confirmed_at||user.confirmed_at){
    throw failure('EMAIL_RESULT_UNKNOWN');
   }
   route='/recover';body={email};
  }
  // Persist the accepted provider OTP type before dispatch, for both retries of
  // verification and the unchanged registration/admission transaction.
  await onType('email');
  const sent=await request(route,body,publicKey);
  if(sent.status<200||sent.status>=300)throw failure('EMAIL_RESULT_UNKNOWN');
  return{authType:'email',sendState:'accepted'};
 },async verify(email,token,type){if(!['invite','email'].includes(type))throw failure('REGISTRATION_STALE');const r=await request('/verify',{email,token,type},publicKey);if(r.status>=400&&r.status<500)throw failure(r.value?.code==='otp_expired'?'EMAIL_CODE_EXPIRED':'EMAIL_CODE_INVALID');if(r.status!==200||typeof r.value.access_token!=='string'||typeof r.value.refresh_token!=='string'||!uuid(r.value.user?.id))throw failure('EMAIL_VERIFY_RESULT_UNKNOWN');return{access_token:r.value.access_token,refresh_token:r.value.refresh_token,expires_at:r.value.expires_at,token_type:'bearer',userId:r.value.user.id};},async setPassword(token,password){const r=await request('/user',{password},token);if(r.status>=400&&r.status<500)throw failure('PASSWORD_POLICY_REJECTED');if(r.status!==200)throw failure('PASSWORD_RESULT_UNKNOWN');return true;}});
}
module.exports={createAuthGateway};
