'use strict';
const {randomUUID}=require('node:crypto');
const {createOnboardingCrypto,createInviteDigest,normalizeEmail,uuid,sha,failure}=require('./onboarding-crypto.cjs');
const {createOnboardingStore}=require('./onboarding-store.cjs');
const {createAuthGateway}=require('./onboarding-auth-gateway.cjs');
const paths=new Map([
 ['/api/v2/onboarding/invite/check','POST'],['/api/v2/onboarding/email/send','POST'],['/api/v2/onboarding/email/verify','POST'],
 ['/api/v2/onboarding/registration/status','POST'],['/api/v2/onboarding/status','GET'],['/api/v2/account/password-status','GET'],['/api/v2/onboarding/password','POST']
]);
const codes=new Map(Object.entries({INVITE_INVALID:403,INVITE_REQUIRED:403,INVITE_REVOKED:403,INVITE_EXPIRED:410,INVITE_FULL:409,REQUEST_ID_REUSED:409,ONBOARDING_RATE_LIMITED:429,REGISTRATION_EMAIL_LOCKED:409,REGISTRATION_INVALID:403,REGISTRATION_EXPIRED:410,REGISTRATION_STALE:409,EMAIL_CODE_INVALID:422,EMAIL_CODE_EXPIRED:410,EMAIL_INVALID:422,INVALID_INPUT:422,AUTH_REQUIRED:401,PASSWORD_TOO_SHORT:422,PASSWORD_CONFIRMATION_MISMATCH:422,PASSWORD_ALREADY_SET:409,PASSWORD_POLICY_REJECTED:422,EXISTING_ENTITLEMENT_REQUIRES_ADMISSION:409,ACCOUNT_UNAVAILABLE:403,AUTH_ADMISSION_NOT_READY:503,ONBOARDING_UNAVAILABLE:503,ONBOARDING_CUSTODY_UNAVAILABLE:503,PASSWORD_STATUS_UNAVAILABLE:503,PASSWORD_RESULT_UNKNOWN:503,EMAIL_RESULT_UNKNOWN:503,EMAIL_VERIFY_RESULT_UNKNOWN:503}));
async function body(req){if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))throw failure('INVALID_INPUT');const parts=[];let size=0;for await(const b of req){size+=b.length;if(size>8192)throw failure('INVALID_INPUT');parts.push(b);}try{const v=JSON.parse(Buffer.concat(parts).toString('utf8'));if(!v||typeof v!=='object'||Array.isArray(v))throw Error();return v;}catch{throw failure('INVALID_INPUT');}}
function exact(v,keys){if(Object.keys(v).length!==keys.length||keys.some(k=>!Object.hasOwn(v,k)))throw failure('INVALID_INPUT');}
function requireUUID(x){if(!uuid(x))throw failure('INVALID_INPUT');return x.toLowerCase();}
function write(res,status,value){res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Pragma':'no-cache'});res.end(JSON.stringify(value));}
// Read-only, same-user DB reads: these never touch the Supabase admin key, the onboarding custody key or mail,
// so they must not sit behind ready(). Origin + user JWT (verifier/JWKS) + DB-side self_identity still apply.
const adminFreePaths=new Set(['/api/v2/onboarding/status','/api/v2/account/password-status']);
const actorPaths=new Set([...adminFreePaths,'/api/v2/onboarding/password']);
function createOnboarding({pool,config,verifier,authGateway}={}){
 const query=createOnboardingStore(pool);let crypto=null,inviteDigest=null;
 try{crypto=createOnboardingCrypto(config.onboarding?.key);inviteDigest=createInviteDigest(config.onboarding?.shortInviteHashes,crypto);}catch{}
 const auth=authGateway||createAuthGateway(config.onboarding||{});
 const ready=()=>{if(!crypto||!auth.configured)throw failure('AUTH_ADMISSION_NOT_READY');};
 const status=actor=>query('website_read_onboarding_status',[],actor);
 function capability(v){const id=requireUUID(v.registrationId);return{id,th:crypto.tokenHash(v.registrationToken)};}
 async function send(v){exact(v,['registrationId','registrationToken','email','requestId']);const {id,th}=capability(v),rid=requireUUID(v.requestId),email=normalizeEmail(v.email),emailHash=sha(email);
  const prepared=await query('website_prepare_onboarding_work',[id,th,rid,'send',crypto.digest('send',[id,email]),emailHash,crypto.seal('email',id,email),crypto.keyId]);
  if(prepared.replayed){if(prepared.state==='completed')return prepared.result;if(prepared.state==='refused')throw failure(prepared.result?.errorCode||'EMAIL_RESULT_UNKNOWN');throw failure('EMAIL_RESULT_UNKNOWN');}
  let result,dispatchStarted=false;try{if(!await auth.publicSettings())throw failure('AUTH_ADMISSION_NOT_READY');dispatchStarted=true;const sent=await auth.send(email,type=>query('website_record_onboarding_auth_type',[id,th,rid,type]));const observed=await query('website_read_onboarding_email_state',[id,th]);const r=await query('onboarding_registration',[id,th]);result={contractVersion:1,registrationId:id,emailStatus:'awaiting_verification',sendState:observed.sendState,resendAvailableAt:new Date(Date.now()+60000).toISOString(),expiresAt:r.expiresAt,nextStep:'email',authType:sent.authType};
   await query('website_finish_onboarding_work',[id,th,rid,'completed',result,null]);
  }catch(e){const known=!dispatchStarted;await query('website_finish_onboarding_work',[id,th,rid,known?'refused':'unknown',{errorCode:known?'AUTH_ADMISSION_NOT_READY':'EMAIL_RESULT_UNKNOWN'},null]).catch(()=>{});throw failure(known?'AUTH_ADMISSION_NOT_READY':'EMAIL_RESULT_UNKNOWN');}
  return result;
 }
 async function verify(v){exact(v,['registrationId','registrationToken','emailCode','requestId']);const {id,th}=capability(v),rid=requireUUID(v.requestId);if(typeof v.emailCode!=='string'||!/^\d{6,10}$/.test(v.emailCode.trim()))throw failure('EMAIL_CODE_INVALID');const code=v.emailCode.trim();
  let work=await query('website_prepare_onboarding_work',[id,th,rid,'verify',crypto.digest('verify',[id,code]),null,null,crypto.keyId]);
  if(work.state==='refused')throw failure(work.result?.errorCode||'EMAIL_CODE_INVALID');
  if(work.state==='unknown'&&!work.private_cipher)throw failure('EMAIL_VERIFY_RESULT_UNKNOWN');
  if(work.replayed&&!work.private_cipher)throw failure('EMAIL_VERIFY_RESULT_UNKNOWN');
  let session;
  if(work.private_cipher)session=crypto.open('session',[id,rid],work.private_cipher);
  else{
   try{const r=await query('onboarding_registration',[id,th]);const email=crypto.open('email',id,r.emailCipher);const type=await query('website_onboarding_email_type',[id,th]);if(!['invite','email'].includes(type?.authType))throw failure('REGISTRATION_STALE');
    session=await auth.verify(email,code,type.authType);
    // Store the bounded provider response as private custody, not as admission. JWT and native same-user truth are still mandatory below.
    const cipher=crypto.seal('session',[id,rid],session);await query('website_custody_onboarding_verify',[id,th,rid,cipher]);
   }catch(e){const known=['EMAIL_CODE_INVALID','EMAIL_CODE_EXPIRED','REGISTRATION_STALE'].includes(e.code);await query('website_finish_onboarding_work',[id,th,rid,known?'refused':'unknown',{errorCode:known?e.code:'EMAIL_VERIFY_RESULT_UNKNOWN'},null]).catch(()=>{});throw failure(known?e.code:'EMAIL_VERIFY_RESULT_UNKNOWN');}
  }
  let actor;try{actor=verifier.verifyToken(session.access_token);if(actor.accountId!==session.userId)throw failure('EMAIL_VERIFY_RESULT_UNKNOWN');if(Number.isSafeInteger(actor.exp))session.expires_at=actor.exp;if(!Number.isSafeInteger(session.expires_at))throw failure('EMAIL_VERIFY_RESULT_UNKNOWN');}catch{await query('website_finish_onboarding_work',[id,th,rid,'unknown',{errorCode:'EMAIL_VERIFY_RESULT_UNKNOWN'},null]).catch(()=>{});throw failure('EMAIL_VERIFY_RESULT_UNKNOWN');}
  try{await query('website_complete_onboarding_verify',[id,th,rid],actor);}catch(e){const code=codes.has(e.code)?e.code:codes.has(e.message)?e.message:null;if(['INVITE_FULL','INVITE_REVOKED','REGISTRATION_EXPIRED','REGISTRATION_STALE','EXISTING_ENTITLEMENT_REQUIRES_ADMISSION','ACCOUNT_UNAVAILABLE'].includes(code))await query('website_finish_onboarding_work',[id,th,rid,'refused',{errorCode:code},null]).catch(()=>{});throw e;}
  const onboarding=await status(actor);const {userId,...privateSession}=session;
  return{contractVersion:1,emailVerified:true,accountOpened:true,onboarding,session:privateSession};
 }
 return Object.freeze({paths,close:()=>crypto?.close(),async dispatch(req,res,url){try{
  if(!paths.has(url.pathname))return false;
  if(req.method!==paths.get(url.pathname)) {write(res,405,{error:{code:'METHOD_NOT_ALLOWED'}});return true;}
  if(!config.origins.includes(req.headers.origin)||url.search||req.headers.cookie)throw failure('INVALID_INPUT');if(!adminFreePaths.has(url.pathname))ready();
  let actor=null;if(actorPaths.has(url.pathname)){try{actor=verifier.verifyAuthorizationHeader(req.headers.authorization);}catch{throw failure('AUTH_REQUIRED');}}
  let result;const v=req.method==='POST'?await body(req):null;
  switch(url.pathname){
   case'/api/v2/onboarding/invite/check':{if(!inviteDigest)throw failure('AUTH_ADMISSION_NOT_READY');exact(v,['inviteCode','requestId']);const rid=requireUUID(v.requestId),dig=inviteDigest(v.inviteCode),id=randomUUID(),token=crypto.capability(id,rid,dig);
    const r=await query('website_check_shared_invite',[rid,dig,id,crypto.tokenHash(token),crypto.keyId]);if(r.errorCode)throw failure(r.errorCode);result={contractVersion:1,registrationId:r.registrationId,registrationToken:crypto.capability(r.registrationId,r.requestId,r.codeHash),expiresAt:r.expiresAt,nextStep:'email',invite:{tier:r.tier,dailyText:r.dailyText,durationDays:30,remaining:r.remaining,maxUses:20}};break;}
   case'/api/v2/onboarding/email/send':result=await send(v);result={...result};delete result.authType;break;
   case'/api/v2/onboarding/email/verify':result=await verify(v);break;
   case'/api/v2/onboarding/registration/status':{exact(v,['registrationId','registrationToken']);const {id,th}=capability(v),r=await query('onboarding_registration',[id,th]),e=await query('website_read_onboarding_email_state',[id,th]);result={contractVersion:1,registrationId:id,status:r.status==='pending'&&Date.parse(r.expiresAt)<=Date.now()?'expired':r.status,expiresAt:r.expiresAt,sendState:e.sendState,nextStep:r.status==='admitted'?'password':'email'};break;}
   case'/api/v2/onboarding/status':result={data:await status(actor)};break;
   case'/api/v2/account/password-status':result={data:await query('website_read_password_status',[],actor)};break;
   case'/api/v2/onboarding/password':{exact(v,['password','passwordConfirmation','requestId']);requireUUID(v.requestId);if(typeof v.password!=='string'||v.password.includes('\0')||Array.from(v.password).length<8||v.password.length>1024)throw failure('PASSWORD_TOO_SHORT');if(v.password!==v.passwordConfirmation)throw failure('PASSWORD_CONFIRMATION_MISMATCH');
    const before=await status(actor);if(!before.inviteRedeemed||!before.emailVerified)throw failure('INVITE_REQUIRED');
    const started=await query('website_begin_initial_password',[v.requestId,crypto.digest('password',[actor.accountId,v.password])],actor);
    if(!started.dispatch){if(started.state==='refused')throw failure('PASSWORD_POLICY_REJECTED');if(started.state==='completed'){result={contractVersion:1,passwordSet:true,onboarding:await status(actor)};break;}throw failure('PASSWORD_RESULT_UNKNOWN');}
    try{await auth.setPassword(req.headers.authorization.slice(7),v.password);const after=await status(actor);if(!after.passwordSet)throw failure('PASSWORD_RESULT_UNKNOWN');await query('website_finish_initial_password',[v.requestId,'completed'],actor);result={contractVersion:1,passwordSet:true,onboarding:after};}catch(e){await query('website_finish_initial_password',[v.requestId,e.code==='PASSWORD_POLICY_REJECTED'?'refused':'unknown'],actor).catch(()=>{});throw e;}break;}
  }
  write(res,url.pathname.endsWith('/email/send')?202:200,result);return true;
 }catch(e){const code=codes.has(e.code)?e.code:codes.has(e.message)?e.message:'ONBOARDING_UNAVAILABLE';write(res,codes.get(code),{error:{code,message:code,retryable:false}});return true;}}});
}
module.exports={createOnboarding,body,exact};
