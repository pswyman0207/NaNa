'use strict';
// Preserve the legacy character set. The only additional form is the documented AQ. auth-key prefix.
function isCredentialText(value){return typeof value==='string'&&value.length>=8&&value.length<=4096&&(/^[A-Za-z0-9_-]+$/.test(value)||/^AQ\.[A-Za-z0-9_-]+$/.test(value));}
function isCredentialBytes(bytes){return Buffer.isBuffer(bytes)&&bytes.length>=8&&bytes.length<=4096&&bytes.every(x=>x<128)&&isCredentialText(bytes.toString('ascii'));}
module.exports={isCredentialText,isCredentialBytes};
