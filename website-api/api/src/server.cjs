'use strict';
// Diagnostic only: startup filesystem snapshot of this entrypoint, not loaded-code attestation.
const startupIdentity=(()=>{
 const identity={schemaVersion:1,component:'nana-settings-api',releaseId:'nana-settings-api-startup-identity-r1',sourceKind:'startup_source_snapshot',sourceScope:'server_entrypoint_only',sourceSha256:null,sourceStatus:'unavailable',loadedCodeAttestation:false};
 try{const fs=require('node:fs'),crypto=require('node:crypto');if(fs.statSync(__filename).size<=2097152){const bytes=fs.readFileSync(__filename);if(bytes.length<=2097152){identity.sourceSha256=crypto.createHash('sha256').update(bytes).digest('hex');identity.sourceStatus='available';}}}catch{/* Diagnostic failure must not affect startup or readiness. */}
 return Object.freeze(identity);
})();
const http=require('node:http'),{Pool}=require('pg'),{loadConfig}=require('./config.cjs'),{readiness}=require('./database.cjs'),{createComposition,reply}=require('./composition.cjs');
const safeCodes=new Set(['DATABASE_RUNTIME_ROLE_UNSAFE','DATABASE_AUTH_ROLE_UNAVAILABLE','DATABASE_SCHEMA_INCOMPATIBLE','DATABASE_CATALOG_NOT_INSTALLED','MANAGED_AUTH_DATABASE_REQUIRED']);
let startupPhase='config';
const startupCodes=new Set([
 'PRODUCTION_CONFIG_REQUIRED','PRODUCTION_ORIGIN_INVALID','PRODUCTION_MODE_REQUIRED',
 'PRODUCTION_PORT_REQUIRED','PRODUCTION_CONFIG_INVALID','PRODUCTION_AUTH_INVALID',
 'PRODUCTION_DATABASE_INVALID','PRODUCTION_DATABASE_TLS_INVALID','PRODUCTION_DATABASE_ROLE_INVALID',
 'EXTERNAL_PG_REQUIRED','MEMBER_PROFILE_UNAVAILABLE','QUOTA_UNAVAILABLE',
 'EADDRINUSE','EACCES','EADDRNOTAVAIL','ERR_SOCKET_BAD_PORT','ERR_INVALID_ARG_TYPE',
 'ERR_INVALID_ARG_VALUE','ERR_CRYPTO_INVALID_JWK','ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE','ERR_OSSL_UNSUPPORTED'
]);
const constructorMessages=new Map([
 ['Supabase issuer URL is required','JWT_ISSUER_REQUIRED'],
 ['Supabase issuer URL must be a valid URL','JWT_ISSUER_INVALID'],
 ['Supabase issuer URL must use http or https','JWT_ISSUER_SCHEME_INVALID'],
 ['Supabase JWKS with at least one public key is required','JWT_JWKS_REQUIRED'],
 ['Every JWKS entry must have a non-empty kid','JWT_JWK_KID_REQUIRED'],
 ['No usable signature verification keys in JWKS','JWT_JWKS_NO_USABLE_KEYS']
]);
function startupDiagnostic(error){
 let code=startupCodes.has(error?.code)?error.code:constructorMessages.get(error?.message);
 if(!code&&typeof error?.message==='string'){
  if(/^Duplicate JWKS kid: .+$/.test(error.message))code='JWT_JWK_KID_DUPLICATE';
  else if(/^JWKS entry .+ contains private key material$/.test(error.message))code='JWT_JWK_PRIVATE_MATERIAL_REFUSED';
  else if(/^Unsupported JWK algorithm\/curve for kid .+$/.test(error.message))code='JWT_JWK_ALGORITHM_UNSUPPORTED';
 }
 return {kind:'settings_api_startup_refusal_v1',phase:['config','pool','composition','listen'].includes(startupPhase)?startupPhase:'unknown',
  code:code||'STARTUP_UNCLASSIFIED',errorClass:['Error','TypeError','RangeError','SyntaxError','AggregateError'].includes(error?.name)?error.name:'Other'};
}
const readinessNativeCodes=new Map([["28P01","DATABASE_AUTHENTICATION_REFUSED"],["28000","DATABASE_AUTHORIZATION_REFUSED"],["42501","DATABASE_PRIVILEGE_MISSING"],["42P01","DATABASE_SCHEMA_OBJECT_MISSING"],["42883","DATABASE_SCHEMA_OBJECT_MISSING"],["3F000","DATABASE_SCHEMA_OBJECT_MISSING"],["42703","DATABASE_SCHEMA_COLUMN_MISMATCH"],["53300","DATABASE_CONNECTION_CAPACITY"],["53400","DATABASE_CONFIGURATION_LIMIT"],["57P03","DATABASE_STARTING_OR_UNAVAILABLE"],["57014","DATABASE_QUERY_CANCELLED_OR_TIMEOUT"],["55P03","DATABASE_LOCK_NOT_AVAILABLE"],["08000","DATABASE_CONNECTION_FAILURE"],["08001","DATABASE_CONNECTION_FAILURE"],["08003","DATABASE_CONNECTION_FAILURE"],["08004","DATABASE_CONNECTION_FAILURE"],["08006","DATABASE_CONNECTION_FAILURE"],["08007","DATABASE_CONNECTION_FAILURE"],["08P01","DATABASE_CONNECTION_FAILURE"],["SELF_SIGNED_CERT_IN_CHAIN","DATABASE_TLS_CA_UNTRUSTED"],["DEPTH_ZERO_SELF_SIGNED_CERT","DATABASE_TLS_CA_UNTRUSTED"],["UNABLE_TO_GET_ISSUER_CERT_LOCALLY","DATABASE_TLS_CA_UNTRUSTED"],["UNABLE_TO_VERIFY_LEAF_SIGNATURE","DATABASE_TLS_CA_UNTRUSTED"],["CERT_HAS_EXPIRED","DATABASE_TLS_CERTIFICATE_EXPIRED"],["CERT_NOT_YET_VALID","DATABASE_TLS_CERTIFICATE_NOT_YET_VALID"],["ERR_TLS_CERT_ALTNAME_INVALID","DATABASE_TLS_HOSTNAME_MISMATCH"],["ENOTFOUND","DATABASE_DNS_UNAVAILABLE"],["EAI_AGAIN","DATABASE_DNS_UNAVAILABLE"],["ETIMEDOUT","DATABASE_CONNECT_TIMEOUT"],["ECONNREFUSED","DATABASE_CONNECTION_REFUSED"],["ECONNRESET","DATABASE_CONNECTION_RESET"],["EPIPE","DATABASE_CONNECTION_RESET"],["ENETUNREACH","DATABASE_NETWORK_UNREACHABLE"],["EHOSTUNREACH","DATABASE_NETWORK_UNREACHABLE"]]);
const readinessTimeoutMessages=new Map([["timeout exceeded when trying to connect","DATABASE_POOL_ACQUIRE_TIMEOUT"],["Connection terminated due to connection timeout","DATABASE_CONNECT_TIMEOUT"],["Query read timeout","DATABASE_QUERY_TIMEOUT"]]);
function readinessFailureCode(error){
 const candidates=[error,error?.cause];
 for(const candidate of candidates){const code=candidate?.code;if(safeCodes.has(code))return code;const mapped=readinessNativeCodes.get(code);if(mapped)return mapped;}
 for(const candidate of candidates){const mapped=readinessTimeoutMessages.get(candidate?.message);if(mapped)return mapped;}
 return 'READINESS_UNCLASSIFIED';
}
async function start(env=process.env){
 startupPhase='config';
 const config=loadConfig(env);
 startupPhase='pool';
 const pool=new Pool({connectionString:config.connectionString,ssl:config.ssl,max:5,connectionTimeoutMillis:5000,query_timeout:10000,application_name:'nana-settings-production'});
 pool.on('error',()=>{process.stderr.write('DATABASE_POOL_UNAVAILABLE\n');});
 startupPhase='composition';
 let composition;try{composition=createComposition(pool,config);}catch(e){await pool.end();throw e;}
 startupPhase='listen';
 let draining=false,closing=null,lastReady=null,lastReadyAt=0,readyWork=null,lastReadinessRefusalCode=null;const jobs=new Set();
 async function checkReady(){if(draining)return {ready:false,code:'DRAINING'};if(readyWork)return readyWork;if(lastReady&&Date.now()-lastReadyAt<3000)return lastReady;readyWork=(async()=>{try{lastReady=await readiness(pool,config,composition.data);lastReadinessRefusalCode=null;}catch(e){const code=readinessFailureCode(e);lastReady={ready:false,code};if(code!==lastReadinessRefusalCode){lastReadinessRefusalCode=code;process.stdout.write('SETTINGS_API_READINESS_REFUSED '+code+'\n');}}finally{lastReadyAt=Date.now();readyWork=null;}return lastReady;})();return readyWork;}
 const server=http.createServer((req,res)=>{const work=(async()=>{
  if(draining){reply(res,503,'DRAINING');return;}
  const url=new URL(req.url,config.publicOrigin);if(url.origin!==config.publicOrigin){reply(res,400,'INVALID_REQUEST_TARGET');return;}
  if(req.method==='GET'&&url.pathname==='/healthz'){res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({live:true,scope:'settings_api',productionReadyNotImplied:true,identity:startupIdentity}));return;}
  if(req.method==='GET'&&url.pathname==='/readyz'){const r=await checkReady();const media=r.ready===true?await composition.mediaCapabilities():{};res.writeHead(r.ready?200:503,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({...r,identity:startupIdentity,capabilities:{settings:r.ready===true,privateUploads:r.ready===true&&media.privateUploads===true,appearanceAnalysis:r.ready===true&&media.appearanceAnalysis===true,waBinding:r.bridgeCapabilities?.waBinding===true,waDelivery:r.bridgeCapabilities?.waDelivery===true,model:r.bridgeCapabilities?.model===true,tts:false}}));return;}
  const r=await checkReady();if(!r.ready){reply(res,503,r.code||'DATABASE_UNAVAILABLE');return;}
  await composition.dispatch(req,res,url);
 })();jobs.add(work);work.catch(()=>{if(!res.headersSent)reply(res,503,'REQUEST_UNAVAILABLE');else res.end();}).finally(()=>jobs.delete(work));});
 server.requestTimeout=30000;server.headersTimeout=15000;server.keepAliveTimeout=5000;
 server.on('clientError',(_,socket)=>socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'));
 async function close(){if(closing)return closing;draining=true;closing=(async()=>{const overdue=setTimeout(()=>{process.exitCode=2;process.stderr.write('SHUTDOWN_UNCONFIRMED_INFLIGHT_PRESERVED\n');},25000);overdue.unref();try{await new Promise(resolve=>{server.close(resolve);server.closeIdleConnections?.();});await Promise.allSettled([...jobs]);if(readyWork)await readyWork;await composition.close?.();await pool.end();process.stdout.write('SETTINGS_API_STOPPED\n');}finally{clearTimeout(overdue);}})();return closing;}
 try{await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(config.port,config.host,()=>{server.removeListener('error',reject);resolve();});});}catch(e){await pool.end();throw e;}
 process.once('SIGTERM',()=>{close().catch(()=>{process.exitCode=2;process.stderr.write('SHUTDOWN_UNCONFIRMED\n');});});process.once('SIGINT',()=>{close().catch(()=>{process.exitCode=2;process.stderr.write('SHUTDOWN_UNCONFIRMED\n');});});
 process.stdout.write('SETTINGS_API_LISTENING_NOT_READINESS\n');return {close};
}
if(require.main===module)start().catch(error=>{process.stderr.write('SETTINGS_API_START_REFUSED\n');process.stderr.write(JSON.stringify(startupDiagnostic(error))+'\n');process.exitCode=2;});
module.exports={start};
