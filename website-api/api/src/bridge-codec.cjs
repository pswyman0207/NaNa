'use strict';
const crypto=require('node:crypto');
const failure=code=>Object.assign(Error(code),{code});
function createBridgeCodec(encoded){
 const master=typeof encoded==='string'?Buffer.from(encoded,'base64'):Buffer.alloc(0);
 if(master.length!==32||master.toString('base64')!==encoded)throw failure('WA_BRIDGE_CONFIG_REQUIRED');
 const keyId=crypto.createHash('sha256').update('nana.public.phone.bridge.v1:').update(master).digest('hex');
 const encryption=crypto.createHmac('sha256',master).update('encryption.v1').digest(),mac=crypto.createHmac('sha256',master).update('digest.v1').digest();master.fill(0);
 const aad=w=>Buffer.from(JSON.stringify(['nana.public.phone.work.v1',w.accountId,w.requestId,w.opcode,w.intentId||null]));
 const digest=(w,body)=>crypto.createHmac('sha256',mac).update(aad(w)).update(JSON.stringify(body)).digest('hex');
 return Object.freeze({keyId,seal(w,body){const plain=Buffer.from(JSON.stringify(body));if(plain.length>4096)throw failure('PHONE_INVALID');const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',encryption,iv);c.setAAD(aad(w));const encrypted=Buffer.concat([c.update(plain),c.final()]);plain.fill(0);return{requestDigest:digest(w,body),cipher:{version:1,iv:iv.toString('base64url'),data:encrypted.toString('base64url'),tag:c.getAuthTag().toString('base64url')}};},open(w){const x=w.cipher;if(!x||x.version!==1||Object.keys(x).sort().join(',')!=='data,iv,tag,version')throw failure('WA_BRIDGE_CIPHER_INVALID');let plain;try{const iv=Buffer.from(x.iv,'base64url'),tag=Buffer.from(x.tag,'base64url');if(iv.length!==12||tag.length!==16||typeof x.data!=='string'||x.data.length>8192)throw Error();const d=crypto.createDecipheriv('aes-256-gcm',encryption,iv);d.setAAD(aad(w));d.setAuthTag(tag);plain=Buffer.concat([d.update(Buffer.from(x.data,'base64url')),d.final()]);const body=JSON.parse(plain.toString('utf8')),actual=Buffer.from(digest(w,body),'hex'),expected=Buffer.from(w.requestDigest,'hex');if(expected.length!==32||!crypto.timingSafeEqual(actual,expected))throw Error();return body;}catch{throw failure('WA_BRIDGE_CIPHER_INVALID');}finally{plain?.fill(0);}},close(){encryption.fill(0);mac.fill(0);}});
}
module.exports={createBridgeCodec};
