'use strict';
// node --test test/  — no network, no real DB, no secrets. Fake pool records every local_sandbox.* call.
const test=require('node:test');const assert=require('node:assert/strict');const {Readable}=require('node:stream');
const {createOnboarding}=require('../src/onboarding.cjs');
const ORIGIN='https://example.invalid/redacted';const UID='a46f5275-0000-4000-8000-000000000001';
function fakePool(handlers){const calls=[];return{calls,async connect(){return{async query(sql,args){const m=/^select local_sandbox\.([a-z_]+)\(/.exec(sql);if(!m)return{rows:[]};calls.push({fn:m[1],args});const h=handlers[m[1]];if(!h)throw Object.assign(Error('UNEXPECTED_FN_'+m[1]),{});return{rows:[{state:await h(args)}]};},release(){}};}};}
const verifier={verifyAuthorizationHeader(h){if(h==='Bearer good')return{accountId:UID,authOrigin:'supabase_jwt',exp:Math.floor(Date.now()/1000)+600};throw Object.assign(Error('JWT_INVALID'),{code:'JWT_INVALID'});}};
const notReadyAuth={configured:false,async publicSettings(){throw Error('must not be called');},async send(){throw Error('must not be called');},async verify(){throw Error('must not be called');},async setPassword(){throw Error('must not be called');}};
const statusRow={contractVersion:1,nextStep:'character',inviteRedeemed:true,emailVerified:true,passwordSet:true,bindingVerified:false,serviceReady:true,canCreateCharacter:true,characterRegistered:false,legacyAccount:true,tier:null,dailyText:null,durationDays:null,minimumPasswordLength:8};
function make(handlers={}){const pool=fakePool({website_read_password_status:()=>({hasPassword:false,minimumLength:8}),website_read_onboarding_status:()=>statusRow,...handlers});
 // config.onboarding = {} → no NANA_ONBOARDING_KEY_B64 and no legacy JWT keys → ready() must fail (mirrors live Render today)
 const ob=createOnboarding({pool,config:{origins:[ORIGIN],onboarding:{}},verifier,authGateway:notReadyAuth});return{ob,pool};}
async function call(ob,method,path,{auth,origin=ORIGIN,body,search=''}={}){
 const headers={};if(origin)headers.origin=origin;if(auth)headers.authorization=auth;let req;
 if(body!==undefined){req=Readable.from([Buffer.from(JSON.stringify(body))]);headers['content-type']='application/json';}else req=Readable.from([]);
 req.method=method;req.headers=headers;let status,out='';const res={writeHead(s){status=s;},setHeader(){},end(b){out=b||'';}};
 const handled=await ob.dispatch(req,res,new URL('https://api.example'+path+search));return{handled,status,json:out?JSON.parse(out):null};}

test('password-status: no JWT → 401 AUTH_REQUIRED, DB not touched',async()=>{const {ob,pool}=make();const r=await call(ob,'GET','/api/v2/account/password-status');assert.equal(r.status,401);assert.equal(r.json.error.code,'AUTH_REQUIRED');assert.equal(pool.calls.length,0);});
test('password-status: bad JWT → 401',async()=>{const {ob,pool}=make();const r=await call(ob,'GET','/api/v2/account/password-status',{auth:'Bearer bad'});assert.equal(r.status,401);assert.equal(pool.calls.length,0);});
test('password-status: logged in + ready() failing → 200 from DB',async()=>{const {ob,pool}=make();const r=await call(ob,'GET','/api/v2/account/password-status',{auth:'Bearer good'});assert.equal(r.status,200);assert.deepEqual(r.json,{data:{hasPassword:false,minimumLength:8}});assert.deepEqual(pool.calls.map(c=>c.fn),['website_read_password_status']);});
test('onboarding/status: no JWT → 401',async()=>{const {ob}=make();const r=await call(ob,'GET','/api/v2/onboarding/status');assert.equal(r.status,401);assert.equal(r.json.error.code,'AUTH_REQUIRED');});
test('onboarding/status: logged in + ready() failing → 200 wrapped in {data} (shape auth-client.js + local-studio.js read)',async()=>{const {ob}=make();const r=await call(ob,'GET','/api/v2/onboarding/status',{auth:'Bearer good'});assert.equal(r.status,200);assert.deepEqual(r.json,{data:statusRow});assert.equal(r.json.data.emailVerified,true);});
test('origin still enforced on admin-free reads',async()=>{const {ob,pool}=make();for(const o of ['https://evil.example',null]){const r=await call(ob,'GET','/api/v2/account/password-status',{auth:'Bearer good',origin:o});assert.equal(r.status,422);assert.equal(r.json.error.code,'INVALID_INPUT');}assert.equal(pool.calls.length,0);});
test('query string / wrong method still refused',async()=>{const {ob}=make();assert.equal((await call(ob,'GET','/api/v2/account/password-status',{auth:'Bearer good',search:'?x=1'})).status,422);assert.equal((await call(ob,'POST','/api/v2/account/password-status',{auth:'Bearer good',body:{}})).status,405);});
test('DB-side refusals map correctly (AUTH_REQUIRED→401, PASSWORD_STATUS_UNAVAILABLE→503, unknown→503)',async()=>{
 for(const [msg,st,code] of [['AUTH_REQUIRED',401,'AUTH_REQUIRED'],['PASSWORD_STATUS_UNAVAILABLE',503,'PASSWORD_STATUS_UNAVAILABLE'],['ONBOARDING_AUTHORITY_REQUIRED',503,'ONBOARDING_UNAVAILABLE']]){
  const {ob}=make({website_read_password_status:()=>{throw Error(msg);}});const r=await call(ob,'GET','/api/v2/account/password-status',{auth:'Bearer good'});assert.equal(r.status,st,msg);assert.equal(r.json.error.code,code);}});
test('admin/custody routes remain gated: 503 AUTH_ADMISSION_NOT_READY, no DB and no Auth call',async()=>{const {ob,pool}=make();
 const rid='11111111-1111-4111-8111-111111111111';
 const cases=[['POST','/api/v2/onboarding/password',{auth:'Bearer good',body:{password:'abcdefgh1',passwordConfirmation:'abcdefgh1',requestId:rid}}],['POST','/api/v2/onboarding/password',{body:{password:'abcdefgh1',passwordConfirmation:'abcdefgh1',requestId:rid}}],['POST','/api/v2/onboarding/invite/check',{body:{inviteCode:'x'.repeat(32),requestId:rid}}],['POST','/api/v2/onboarding/email/send',{body:{}}],['POST','/api/v2/onboarding/email/verify',{body:{}}],['POST','/api/v2/onboarding/registration/status',{body:{}}]];
 for(const [m,p,o] of cases){const r=await call(ob,m,p,o);assert.equal(r.status,503,p);assert.equal(r.json.error.code,'AUTH_ADMISSION_NOT_READY',p);}
 assert.equal(pool.calls.length,0);});
test('unknown path not handled',async()=>{const {ob}=make();const r=await call(ob,'GET','/api/v2/member/profile',{auth:'Bearer good'});assert.equal(r.handled,false);});
