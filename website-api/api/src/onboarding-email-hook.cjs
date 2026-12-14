'use strict';
const {createHmac,timingSafeEqual}=require('node:crypto');
const {normalizeEmail,sha,failure}=require('./onboarding-crypto.cjs');
function createEmailHook({query,secret,mailer,now=Date.now}={}){
 let key=Buffer.alloc(0);if(typeof secret==='string'&&secret.startsWith('v1,whsec_')){const raw=secret.slice(9);key=Buffer.from(raw,'base64');if(key.toString('base64')!==raw)key=Buffer.alloc(0);}
 return Object.freeze({close:()=>key.fill(0),async dispatch(req,res){
  const respond=status=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(status===200?'{}':JSON.stringify({error:{http_code:status,message:'EMAIL_ADMISSION_REFUSED'}}));};
  try{if(req.method!=='POST'||req.headers.origin||key.length<32||!mailer?.configured)throw failure('AUTH_ADMISSION_NOT_READY');const chunks=[];let size=0;for await(const b of req){size+=b.length;if(size>65536)throw failure('INVALID_INPUT');chunks.push(b);}const raw=Buffer.concat(chunks);
   const id=req.headers['webhook-id'],stamp=req.headers['webhook-timestamp'],signatures=req.headers['webhook-signature'];if(typeof id!=='string'||id.length>256||/[\x00-\x20\x7f]/.test(id)||typeof stamp!=='string'||!/^\d{10}$/.test(stamp)||Math.abs(now()/1000-Number(stamp))>300||typeof signatures!=='string'||signatures.length>4096)throw failure('AUTH_REQUIRED');
   const expected=createHmac('sha256',key).update(id+'.'+stamp+'.').update(raw).digest();let valid=false;for(const signature of signatures.split(' ')){const [v,b64]=signature.split(',');if(v!=='v1'||!b64)continue;const received=Buffer.from(b64,'base64');if(received.length===expected.length&&received.toString('base64')===b64&&timingSafeEqual(received,expected))valid=true;}if(!valid)throw failure('AUTH_REQUIRED');
   const payload=JSON.parse(raw.toString('utf8'));const email=normalizeEmail(payload.user?.email),data=payload.email_data;
   if(!['invite','magiclink','recovery','reauthentication'].includes(data?.email_action_type)||typeof data.token!=='string'||!/^\d{6,10}$/.test(data.token))throw failure('INVALID_INPUT');
   const messageHash=sha('nana-auth-email:'+id),claim=await query('website_claim_onboarding_email',[sha(email),messageHash]);if(!claim.claimed){respond(200);return;}
   let state='unknown';try{await mailer.send({email,token:data.token,kind:data.email_action_type});state='accepted';}catch{}
   await query('website_finish_onboarding_email',[messageHash,state]).catch(()=>{});
   // Once attempted, unknown is acknowledged to Auth to preserve a token that may already have reached its owner.
   // It remains unknown in the durable receipt and is never automatically re-sent.
   respond(200);
  }catch{respond(403);}
 }});
}
function createSmtpMailer(config={}){
 const configured=typeof config.host==='string'&&/^[a-z0-9.-]+$/i.test(config.host)&&typeof config.user==='string'&&config.user.length>0&&typeof config.password==='string'&&config.password.length>0&&typeof config.from==='string'&&/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(config.from);
 let transport=null;if(configured){const nodemailer=require('nodemailer');transport=nodemailer.createTransport({host:config.host,port:465,secure:true,auth:{user:config.user,pass:config.password},tls:{rejectUnauthorized:true,servername:config.host,minVersion:'TLSv1.2'},connectionTimeout:10000,greetingTimeout:10000,socketTimeout:15000,pool:false,logger:false,debug:false});}
 return Object.freeze({configured,async send({email,token,kind}){if(!configured)throw failure('AUTH_ADMISSION_NOT_READY');const result=await transport.sendMail({from:config.from,to:email,subject:kind==='recovery'?'NANA password recovery code':'NANA email verification code',text:'Your NANA verification code is: '+token+'\nIf you did not request this code, ignore this email.'});if(!result.accepted?.includes(email)||result.rejected?.length)throw failure('EMAIL_RESULT_UNKNOWN');},close(){transport?.close();}});
}
module.exports={createEmailHook,createSmtpMailer};
