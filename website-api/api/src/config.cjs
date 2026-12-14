'use strict';
const fail=code=>Object.assign(Error(code),{code});
function required(env,name){const value=env[name];if(typeof value!=='string'||!value.trim())throw fail('PRODUCTION_CONFIG_REQUIRED');return value;}
function httpsOrigin(value){let u;try{u=new URL(value);}catch{throw fail('PRODUCTION_ORIGIN_INVALID');}if(u.protocol!=='https:'||u.username||u.password||u.origin!==value)throw fail('PRODUCTION_ORIGIN_INVALID');return value;}
function loadConfig(env){
 if(env.NODE_ENV!=='production')throw fail('PRODUCTION_MODE_REQUIRED');
 const port=Number(required(env,'PORT'));if(!Number.isInteger(port)||port<1||port>65535)throw fail('PRODUCTION_PORT_REQUIRED');
 const publicOrigin=httpsOrigin(required(env,'NANA_API_PUBLIC_ORIGIN'));
 let origins,jwks;try{origins=JSON.parse(required(env,'NANA_ALLOWED_ORIGINS_JSON'));jwks=JSON.parse(required(env,'NANA_AUTH_JWKS_JSON'));}catch{throw fail('PRODUCTION_CONFIG_INVALID');}
 if(!Array.isArray(origins)||!origins.length||new Set(origins).size!==origins.length)throw fail('PRODUCTION_ORIGIN_INVALID');origins.forEach(httpsOrigin);
 const issuer=required(env,'NANA_AUTH_ISSUER').replace(/\/+$/,'');let auth;try{auth=new URL(issuer);}catch{throw fail('PRODUCTION_AUTH_INVALID');}
 if(auth.protocol!=='https:'||auth.username||auth.password||auth.search||auth.hash||auth.pathname!=='/auth/v1')throw fail('PRODUCTION_AUTH_INVALID');
 const connectionString=required(env,'DATABASE_URL');let db;try{db=new URL(connectionString);}catch{throw fail('PRODUCTION_DATABASE_INVALID');}
 if(!['postgres:','postgresql:'].includes(db.protocol)||!db.hostname||['localhost','127.0.0.1','[::1]'].includes(db.hostname)||!db.username||db.password||db.pathname==='/')throw fail('PRODUCTION_DATABASE_INVALID');
 if([...db.searchParams.keys()].some(k=>/^ssl/i.test(k)))throw fail('PRODUCTION_DATABASE_TLS_INVALID');
 const runtimeRole=required(env,'NANA_DB_RUNTIME_ROLE');if(!/^[a-z][a-z0-9_]{1,62}$/.test(runtimeRole)||['postgres','service_role','supabase_admin','website_app_owner','website_schema_installer'].includes(runtimeRole))throw fail('PRODUCTION_DATABASE_ROLE_INVALID');
 const pgMode=required(env,'NANA_PG_CONNECTION_MODE');
 const projectRef='PROJECT-ID-REDACTED';
 if(pgMode!=='session')throw fail('PRODUCTION_DATABASE_ROLE_INVALID');
 if(pgMode==='session'){
  if(runtimeRole!=='website_app_runtime'||issuer!=='https://'+projectRef+'.supabase.co/auth/v1'||db.hostname!=='DB_HOST_REDACTED.example.invalid'||Number(db.port||5432)!==5432||db.pathname!=='/postgres'||decodeURIComponent(db.username)!==runtimeRole+'.'+projectRef)throw fail('PRODUCTION_DATABASE_ROLE_INVALID');
 }
 if(connectionString!=='postgresql://USER:PASS@DB_HOST_REDACTED.example.invalid:5432/postgres')throw fail('PRODUCTION_DATABASE_INVALID');
 const rawPassword=required(env,'NANA_DB_PASSWORD');
 if(rawPassword.includes('\u0000')||rawPassword.trim().toUpperCase()==='NULL')throw fail('PRODUCTION_CONFIG_REQUIRED');
 db.password=encodeURIComponent(rawPassword);
 const ca=env.NANA_PG_CA_PEM;if(ca!==undefined&&!ca.includes('-----BEGIN CERTIFICATE-----'))throw fail('PRODUCTION_DATABASE_TLS_INVALID');
 const waBridgeKey=required(env,'NANA_WA_BRIDGE_KEY_B64');if(Buffer.from(waBridgeKey,'base64').length!==32||Buffer.from(waBridgeKey,'base64').toString('base64')!==waBridgeKey)throw fail('PRODUCTION_CONFIG_REQUIRED');
 const waBridgeKeyId=require('node:crypto').createHash('sha256').update('nana.public.phone.bridge.v1:').update(Buffer.from(waBridgeKey,'base64')).digest('hex');
 const onboarding=Object.freeze({key:env.NANA_ONBOARDING_KEY_B64,shortInviteHashes:env.NANA_ONBOARDING_SHORT_INVITES,adminKey:env.NANA_AUTH_ADMIN_KEY,publicKey:env.NANA_AUTH_PUBLIC_KEY,hookSecret:env.NANA_AUTH_SEND_EMAIL_HOOK_SECRET,smtp:Object.freeze({host:env.NANA_AUTH_SMTP_HOST,user:env.NANA_AUTH_SMTP_USER,password:env.NANA_AUTH_SMTP_PASSWORD,from:env.NANA_AUTH_SMTP_FROM})});
 return Object.freeze({onboarding,waBridgeKey,waBridgeKeyId,port,host:'0.0.0.0',publicOrigin,origins:Object.freeze(origins),issuer,jwks,runtimeRole,connectionString:db.href,ssl:Object.freeze({rejectUnauthorized:true,servername:db.hostname,...(ca?{ca}:{})})});
}
module.exports={loadConfig,fail};
