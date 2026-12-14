'use strict';
const c=require('node:crypto');
const failure=code=>Object.assign(Error(code),{code});
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(x);
const sha=x=>c.createHash('sha256').update(x).digest('hex');
function normalizeEmail(x){if(typeof x!=='string'||x.length>254)throw failure('EMAIL_INVALID');x=x.trim().toLowerCase();if(!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/.test(x)||/[\x00-\x20\x7f]/.test(x))throw failure('EMAIL_INVALID');return x;}
function inviteDigest(raw){if(typeof raw!=='string')throw failure('INVITE_INVALID');raw=raw.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g,'');if(!/^[A-Za-z0-9_-]{32}$/.test(raw))throw failure('INVITE_INVALID');return sha('nana_closed_shared_invite_v1:'+raw);}

const SHORT_INVITE_ALPHABET='23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function createInviteDigest(encodedHashes,crypto){
 if(encodedHashes===undefined)return inviteDigest;
 let hashes;
 try{hashes=JSON.parse(encodedHashes);}catch{throw failure('AUTH_ADMISSION_NOT_READY');}
 if(!hashes||Object.keys(hashes).sort().join('')!=='HLM'||
    !['L','M','H'].every(tier=>typeof hashes[tier]==='string'&&/^[a-f0-9]{64}$/.test(hashes[tier]))||
    new Set(Object.values(hashes)).size!==3)throw failure('AUTH_ADMISSION_NOT_READY');

 const byAlias=new Map();
 for(const tier of ['L','M','H']){
  const hash=hashes[tier];
  const bits=BigInt('0x'+crypto.digest('short-invite-v1',[tier,hash]).slice(0,10));
  let alias='';
  for(let shift=35n;shift>=0n;shift-=5n)alias+=SHORT_INVITE_ALPHABET[Number((bits>>shift)&31n)];
  if(byAlias.has(alias))throw failure('AUTH_ADMISSION_NOT_READY');
  byAlias.set(alias,hash);
 }

 return raw=>{
  if(typeof raw!=='string')throw failure('INVITE_INVALID');
  const input=raw.trim();
  if(!/^[2-9A-HJ-NP-Za-hj-np-z]{8}$/.test(input))throw failure('INVITE_INVALID');
  const alias=input.toUpperCase();
  // A miss uses the same native gate and rate limit as a matching code.
  return byAlias.get(alias)??crypto.digest('short-invite-miss-v1',alias);
 };
}
function createOnboardingCrypto(encoded){const master=typeof encoded==='string'?Buffer.from(encoded,'base64'):Buffer.alloc(0);if(master.length!==32||master.toString('base64')!==encoded)throw failure('ONBOARDING_UNAVAILABLE');const keyId=sha(Buffer.concat([Buffer.from('nana.onboarding.key.v1:'),master])),mac=c.createHmac('sha256',master).update('capabilities').digest(),key=c.createHmac('sha256',master).update('private-custody').digest();master.fill(0);
 const digest=(purpose,value)=>c.createHmac('sha256',mac).update(JSON.stringify([purpose,value])).digest('hex');
 return Object.freeze({keyId,digest,capability:(id,rid,codeHash)=>c.createHmac('sha256',mac).update(JSON.stringify(['registration',id,rid,codeHash])).digest('base64url'),tokenHash:token=>{if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token))throw failure('REGISTRATION_INVALID');return sha(token);},seal(purpose,id,value){const raw=Buffer.from(JSON.stringify(value));if(raw.length>32768)throw failure('ONBOARDING_UNAVAILABLE');const iv=c.randomBytes(12),x=c.createCipheriv('aes-256-gcm',key,iv);x.setAAD(Buffer.from(JSON.stringify([purpose,id])));const b=Buffer.concat([x.update(raw),x.final()]);raw.fill(0);return{keyId,iv:iv.toString('base64url'),data:b.toString('base64url'),tag:x.getAuthTag().toString('base64url')};},open(purpose,id,value){let raw;try{if(value?.keyId!==keyId)throw Error();const iv=Buffer.from(value.iv,'base64url'),tag=Buffer.from(value.tag,'base64url');if(iv.length!==12||tag.length!==16||typeof value.data!=='string'||value.data.length>45000)throw Error();const x=c.createDecipheriv('aes-256-gcm',key,iv);x.setAAD(Buffer.from(JSON.stringify([purpose,id])));x.setAuthTag(tag);raw=Buffer.concat([x.update(Buffer.from(value.data,'base64url')),x.final()]);return JSON.parse(raw.toString('utf8'));}catch{throw failure('ONBOARDING_CUSTODY_UNAVAILABLE');}finally{raw?.fill(0);}},close(){key.fill(0);mac.fill(0);}});
}
module.exports={createOnboardingCrypto,createInviteDigest,normalizeEmail,inviteDigest,uuid,sha,failure};
