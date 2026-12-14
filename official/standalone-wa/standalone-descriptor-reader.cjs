'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const tls = require('node:tls');
const {spawnSync} = require('node:child_process');
const strictUtf8 = new TextDecoder('utf-8', {fatal:true});
function requireValue(ok) {
  if (!ok) throw Error('STANDALONE_DESCRIPTOR_INVALID');
}
function text(v) { return typeof v === 'string' && v.trim().length > 0; }
function fileName(v) {
  // A single Windows filename, without a drive, alternate stream or device name.
  requireValue(text(v) && /^[a-z0-9_-][a-z0-9_.-]*$/i.test(v) &&
    !v.endsWith('.') && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(v));
  return v;
}
function abs(v) { requireValue(text(v) && path.isAbsolute(v)); return v; }
function pinned(root, relative, digest) {
  requireValue(typeof digest==='string' && /^[a-f0-9]{64}$/.test(digest));
  const file=path.join(root,relative);
  const base=fs.realpathSync.native(root);
  const actual=fs.realpathSync.native(file);
  requireValue(actual.toLowerCase()===path.join(base,relative).toLowerCase() && fs.statSync(file).isFile());
  const bytes=fs.readFileSync(file);
  requireValue(crypto.createHash('sha256').update(bytes).digest('hex')===digest);
  return bytes;
}
function readDescriptor(root, name, pins) {
  let envelope, answer;
  try {
    fileName(name);
    const d=JSON.parse(strictUtf8.decode(pinned(root,name,pins[name])));
    const {provider:p,media:m,voice:v,freshQueueFile}=d;
    requireValue(text(p.model) && p.visionEnabled===false && fs.statSync(abs(p.python)).isFile());
    requireValue(m.enabled===true && text(m.decoderVersion) && fs.statSync(abs(m.galleryRoot)).isDirectory());
    requireValue(/^[a-f0-9]{64}$/.test(m.pythonSha256) &&
      crypto.createHash('sha256').update(fs.readFileSync(abs(m.pythonExecutable))).digest('hex')===m.pythonSha256);
    requireValue(fs.statSync(path.dirname(abs(freshQueueFile))).isDirectory());
    if(fs.existsSync(freshQueueFile))requireValue(fs.statSync(freshQueueFile).isFile());
    requireValue(v.enabled===true && v.poolMetadata.version===2 && v.poolMetadata.purpose==='native_tier2_original16_v1' &&
      text(v.catalogId) && ['qualificationReceipts','profiles','parityEvidence'].every(k=>Array.isArray(v[k])));
    const bundle=fileName(p.cmsFile);
    requireValue(bundle.toLowerCase().endsWith('.p7m') && !/^nana_wa_(chat|transport)_v2\.p7m$/i.test(bundle));
    const relative=path.join('provider-v2',bundle);
    envelope=pinned(root,relative,pins['provider-v2/'+bundle]);
    const script='Read-StandaloneQwenEnvelope.ps1';
    pinned(root,script,pins[script]);
    const exe=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    answer=spawnSync(exe,['-NoLogo','-NoProfile','-NonInteractive','-File',path.join(root,script)],{
      cwd:root,windowsHide:true,input:envelope,stdio:['pipe','pipe','ignore'],timeout:30000,maxBuffer:1024*1024
    });
    requireValue(!answer.error && answer.status===0 && Buffer.isBuffer(answer.stdout));
    const material=JSON.parse(strictUtf8.decode(answer.stdout));
    requireValue(['apiKey','cert','key','ca'].every(k=>text(material[k])) && !/[\x00-\x1f]/.test(material.apiKey));
    const cert=new crypto.X509Certificate(material.cert);
    requireValue(cert.checkPrivateKey(crypto.createPrivateKey(material.key)));
    new crypto.X509Certificate(material.ca);
    tls.createSecureContext({cert:material.cert,key:material.key,ca:material.ca});
    return {provider:{model:p.model,python:p.python,visionEnabled:false,apiKey:material.apiKey,
      cert:material.cert,key:material.key,ca:material.ca},media:m,voice:v,freshQueueFile};
  } catch {throw Error('STANDALONE_DESCRIPTOR_UNAVAILABLE');}
  finally {envelope?.fill(0);answer?.stdout?.fill(0);}
}
module.exports={readDescriptor};
