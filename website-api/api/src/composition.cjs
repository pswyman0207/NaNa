'use strict';
const {createWebsiteApiRoutes}=require('../vendor/phone-binding-review/websitePhoneApiRoutes.js');
const {createWebsitePgQueries}=require('../vendor/member-profile-runtime-review/source/websitePgQueries.js');
const {createSupabaseJwtVerifier}=require('../vendor/wa-routing-review/source/websiteJwtVerifier.js');
const {createMemberProfileStore}=require('../vendor/quota-runtime-review/source/websiteMemberProfile.js');
const {createPublicQuota}=require('./public-quota.cjs');
const {randomUUID}=require('node:crypto');
const {createPublicPhoneBridge}=require('./public-phone-bridge.cjs');
const {createGallerySelection}=require('./gallery-selection.cjs');
const {createOnboarding}=require('./onboarding.cjs');
const {createOnboardingStore}=require('./onboarding-store.cjs');
const {createEmailHook,createSmtpMailer}=require('./onboarding-email-hook.cjs');
const {createProductionPixelDecoder}=require('./media/cloudPixelDecoder.cjs');
const {createProductionFaceCropper}=require('./media/faceCropper.cjs');
const {createPrivateImageApi}=require('./media/privateImageApi.cjs');
const {createPublicAppearance}=require('./media/publicAppearance.cjs');
const data=require('../vendor/dog-registry-review/data/public-catalogs.json');
const supported=new Map([
 ['/api/v2/whatsapp/binding',['GET']],['/api/v2/whatsapp/phone-intents/current',['GET']],['/api/v2/whatsapp/phone-intents',['POST']],['/api/v2/whatsapp/revoke',['POST']],
 ['/api/v2/auth/whoami',['GET']],['/api/v2/studio/state',['GET']],['/api/v2/studio/draft',['PUT']],
 ['/api/v2/studio/character/publish',['POST']],['/api/v2/member/profile',['GET','PUT']],
 ['/api/v2/account/quota',['GET']],['/api/v2/pet-breeds',['GET']],['/api/v2/appearance/state',['GET']],
 ['/api/v2/appearance/analysis',['POST']],['/api/v2/appearance/gallery',['GET']],['/api/v2/appearance/uploads',['POST']],['/api/v2/appearance/selection',['PUT']],['/api/v2/voice/catalog',['GET']],['/api/v2/voice/state',['GET']],
 ['/api/v2/voice/selection',['PUT']]
]);
function reply(res,status,code){res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify({error:{code,message:code,retryable:false}}));}
function createComposition(pool,config){
 const q=createWebsitePgQueries(pool),verifier=createSupabaseJwtVerifier({issuer:config.issuer,jwks:config.jwks});
 const onboarding=createOnboarding({pool,config,verifier});
 const mailer=createSmtpMailer(config.onboarding?.smtp);
 const emailHook=createEmailHook({query:createOnboardingStore(pool),secret:config.onboarding?.hookSecret,mailer});
 const decoder=createProductionPixelDecoder();
 const faceCrop=createProductionFaceCropper();
 const privateImages=createPrivateImageApi({actorQuery:q.actorQuery,decode:decoder,faceCrop});
 const bridge=createPublicPhoneBridge({actorQuery:q.actorQuery,encodedKey:config.waBridgeKey});
 const dynamicMethods=path=>/^\/api\/v2\/appearance\/assets\/[a-f0-9-]{36}\/content$/i.test(path)?['GET']:/^\/api\/v2\/whatsapp\/phone-work\/[a-f0-9-]{36}$/i.test(path)?['GET']:/^\/api\/v2\/whatsapp\/phone-intents\/[a-f0-9-]{36}\/(verify|resend)$/i.test(path)?['POST']:null;
 const verifyRequestContext=req=>{try{return verifier.verifyAuthorizationHeader(req.headers.authorization);}catch{throw Object.assign(Error('AUTH_REQUIRED'),{code:'AUTH_REQUIRED'});}};
 const handler=createWebsiteApiRoutes({actorQuery:q.actorQuery,pool,verifyRequestContext,data,allowedOrigins:config.origins,
  phoneBinding:bridge.phone,whatsApp:bridge.owner,appearanceRuntime:createGallerySelection(pool,data),appearanceAnalysis:createPublicAppearance({actorQuery:q.actorQuery}),memberProfile:createMemberProfileStore({pool}),quota:createPublicQuota({actorQuery:q.actorQuery,bridge})});
 return Object.freeze({data,async mediaCapabilities(){let ready=false;try{const r=await pool.query('select local_sandbox.website_public_openai_vision_health() state');ready=r.rows[0]?.state?.appearanceAnalysis===true;}catch{}return{privateUploads:privateImages.inspect().configured,appearanceAnalysis:ready};},async close(){await privateImages.close();await bridge.close();onboarding.close();emailHook.close();mailer.close();},async dispatch(req,res,url){
  if(!url.pathname.startsWith('/api/')){reply(res,404,'NOT_FOUND');return;}
  if(url.pathname==='/api/v2/auth/hooks/send-email'){if(url.search){reply(res,400,'INVALID_INPUT');return;}await emailHook.dispatch(req,res);return;}
  const origin=req.headers.origin;if(origin&&!config.origins.includes(origin)){reply(res,403,'ORIGIN_DENIED');return;}
  if(origin){res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Vary','Origin');res.setHeader('Access-Control-Allow-Credentials','true');}
  const methods=onboarding.paths.has(url.pathname)?[onboarding.paths.get(url.pathname)]:supported.get(url.pathname)||dynamicMethods(url.pathname);
  if(req.method==='OPTIONS'){if(!methods){reply(res,404,'NOT_FOUND');return;}res.writeHead(204,{'Access-Control-Allow-Methods':methods.join(',')+',OPTIONS','Access-Control-Allow-Headers':url.pathname==='/api/v2/appearance/uploads'?'Authorization,Content-Type,X-Upload-Id,X-Expected-Draft-Version,X-Expected-Config-Version,X-Expected-Epoch':'Authorization,Content-Type','Access-Control-Max-Age':'300'});res.end();return;}
  if(await onboarding.dispatch(req,res,url))return;
  let actor;try{actor=verifyRequestContext(req);}catch{reply(res,401,'AUTH_REQUIRED');return;}
  if(!methods){reply(res,url.pathname.startsWith('/api/v2/')?503:404,url.pathname.startsWith('/api/v2/')?'CAPABILITY_NOT_DEPLOYED':'NOT_FOUND');return;}
  if(!methods.includes(req.method)){reply(res,405,'METHOD_NOT_ALLOWED');return;}
  if((req.headers.cookie||'').includes('nana_local_session=')){reply(res,401,'AUTH_REQUIRED');return;}
  const imageReply=(status,data,error)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(error?{error:{code:error,message:error,retryable:false},meta:{requestId:randomUUID(),authMode:'SUPABASE_JWT',committed:false}}:{data,meta:{requestId:randomUUID(),contractVersion:'nana-studio-v2',authMode:'SUPABASE_JWT',committed:status===201}}));};
  if(await privateImages.dispatch(req,res,url,actor,imageReply))return;
  const work=/^\/api\/v2\/whatsapp\/phone-work\/([a-f0-9-]{36})$/i.exec(url.pathname);if(work){if(url.search||(req.headers.cookie||'').includes('nana_local_session=')||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(work[1])){reply(res,422,'INVALID_INPUT');return;}try{const result=await bridge.readWork(actor,work[1].toLowerCase());res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify({data:result,meta:{requestId:randomUUID(),contractVersion:'nana-studio-v2',authMode:'SUPABASE_JWT',committed:false}}));}catch(e){reply(res,e.status===404?404:503,e.status===404?'WORK_NOT_FOUND':'WA_BINDING_RESULT_UNKNOWN');}return;}
  await handler(req,res,url);
 }});
}
module.exports={createComposition,reply};
