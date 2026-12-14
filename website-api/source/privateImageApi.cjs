'use strict';
const crypto=require('node:crypto'),{isPixelDecoder}=require('./cloudPixelDecoder.cjs'),{isFaceCropper}=require('./faceCropper.cjs');
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(x),hash=b=>crypto.createHash('sha256').update(b).digest('hex'),fail=code=>Object.assign(Error(code),{code});
const versions=x=>typeof x==='string'&&/^(0|[1-9][0-9]{0,9})$/.test(x)&&Number(x)<=2147483647;
/** Deterministic archive upload_key for the retained original (not selected / not generation reference). */
function archiveUploadKey(uploadId){
 const dig=crypto.createHash('sha256').update('nana.aly14.original-archive.v1\0').update(String(uploadId).toLowerCase()).digest();
 const b=Buffer.from(dig.subarray(0,16));
 b[6]=(b[6]&0x0f)|0x50;b[8]=(b[8]&0x3f)|0x80;
 const h=b.toString('hex');
 return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}
function createPrivateImageApi({actorQuery,decode,faceCrop}={}){
 if(typeof actorQuery!=='function'||!isPixelDecoder(decode)||!isFaceCropper(faceCrop))throw fail('PRIVATE_MEDIA_CAPABILITY_REQUIRED');const jobs=new Set(),controllers=new Set();let closed=false;
 function statusCode(e){const code=typeof e?.code==='string'?e.code:'';if(code==='23505'&&e?.message==='request_id_reused')return[409,'REQUEST_ID_REUSED'];if(code==='40001')return[409,e.message==='request_id_reused'?'REQUEST_ID_REUSED':'VERSION_CONFLICT'];if(code==='42501')return[403,'MEDIA_AUTHORITY_REQUIRED'];if(e?.message==='human_upload_only')return[422,'HUMAN_UPLOAD_ONLY'];if(e?.message==='MEDIA_STORAGE_CAPACITY')return[503,'MEDIA_STORAGE_CAPACITY'];const allowed={IMAGE_DECODER_UNAVAILABLE:503,IMAGE_DECODER_BUSY:429,IMAGE_DECODER_TIMEOUT:503,UPLOAD_CANCELLED:503,INVALID_IMAGE:422,INVALID_INPUT:422,IMAGE_FORMAT_UNSUPPORTED:415,IMAGE_MIME_MISMATCH:422,BODY_TOO_LARGE:413,MEDIA_REGISTRATION_UNCONFIRMED:503,MEDIA_STORAGE_UNAVAILABLE:503,FACE_CROP_UNAVAILABLE:503,FACE_CROP_BUSY:429,FACE_CROP_TIMEOUT:503,FACE_CROP_INVALID:503,FACE_NOT_DETECTED:422,EMPTY_CROP:422,CROP_TOO_LARGE:422};return[allowed[code]||503,allowed[code]?code:'MEDIA_REGISTRATION_UNCONFIRMED'];}
 async function run(req,res,url,actor,send){
  const match=/^\/api\/v2\/appearance\/assets\/([a-f0-9-]{36})\/content$/i.exec(url.pathname),upload=url.pathname==='/api/v2/appearance/uploads';if(!upload&&!match)return false;
  if(closed)throw fail('MEDIA_STORAGE_UNAVAILABLE');if(url.search)throw fail('INVALID_INPUT');
  if(match){if(req.method!=='GET'){send(405,null,'METHOD_NOT_ALLOWED');return true;}if(!uuid(match[1])){send(404,null,'NOT_FOUND');return true;}
   const descriptor=await actorQuery(actor,'select local_sandbox.media_read_asset($1::uuid) state',[match[1]],true);if(!descriptor){send(404,null,'NOT_FOUND');return true;}
   const bytes=await actorQuery(actor,'select local_sandbox.website_read_private_image($1::uuid) state',[match[1]],true);
   if(!Buffer.isBuffer(bytes)||bytes.length!==descriptor.byteSize||hash(bytes)!==descriptor.contentHash){send(404,null,'NOT_FOUND');return true;}
   try{res.writeHead(200,{'Content-Type':descriptor.mime,'Content-Length':bytes.length,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox",'Content-Disposition':'inline'});await new Promise(resolve=>{let settled=false;const done=()=>{if(settled)return;settled=true;res.off('close',done);res.off('error',done);resolve();};res.once('close',done);res.once('error',done);res.end(bytes,done);});}finally{bytes.fill(0);}return true;
  }
  if(req.method!=='POST'){send(405,null,'METHOD_NOT_ALLOWED');return true;}if(!decode.configured)throw fail('IMAGE_DECODER_UNAVAILABLE');if(!faceCrop.configured)throw fail('FACE_CROP_UNAVAILABLE');if(controllers.size>=2)throw fail('IMAGE_DECODER_BUSY');
  const h=req.headers;if(!uuid(h['x-upload-id'])||!versions(h['x-expected-draft-version'])||!versions(h['x-expected-config-version'])||typeof h['x-expected-epoch']!=='string'||!/^[1-9][0-9]{0,18}$/.test(h['x-expected-epoch'])||BigInt(h['x-expected-epoch'])>9223372036854775807n)throw fail('INVALID_INPUT');if(!['image/png','image/jpeg','image/webp'].includes(h['content-type']))throw fail('IMAGE_FORMAT_UNSUPPORTED');
  const state=await actorQuery(actor,'select local_sandbox.read_state_v2() state',[],true);if(!['male','female'].includes(state?.draftConfig?.roleType))throw Object.assign(Error('human_upload_only'),{code:'22023'});if(!uuid(state.characterId))throw fail('INVALID_INPUT');
  const controller=new AbortController();controllers.add(controller);const aborted=()=>controller.abort();const responseClosed=()=>{if(!res.writableEnded)aborted();};req.once('aborted',aborted);res.once('close',responseClosed);let bytes,cropBytes,timer,chunks=[];
  try{let size=0;timer=setTimeout(()=>{aborted();req.destroy();},10000);for await(const b of req){size+=b.length;if(size>5242880)throw fail('BODY_TOO_LARGE');chunks.push(b);}clearTimeout(timer);if(size<1)throw fail('INVALID_IMAGE');if(controller.signal.aborted)throw fail('UPLOAD_CANCELLED');bytes=Buffer.concat(chunks);const pixels=await decode.decode(bytes,controller.signal);if(pixels.mime!==h['content-type'])throw fail('IMAGE_MIME_MISMATCH');if(controller.signal.aborted||closed)throw fail('UPLOAD_CANCELLED');
   // ALY-14 keep-original: crop first (fail closed), then commit ORIGINAL archive + CROP reference (no schema change).
   const cropped=await faceCrop.crop(bytes,controller.signal);cropBytes=cropped.bytes;
   if(controller.signal.aborted||closed)throw fail('UPLOAD_CANCELLED');
   const archiveId=archiveUploadKey(h['x-upload-id']);
   // 1) Retain original bytes under deterministic archive upload_key (not returned; not selected).
   try{await actorQuery(actor,'select local_sandbox.website_commit_private_image($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) state',[state.characterId,h['x-expected-epoch'],Number(h['x-expected-draft-version']),Number(h['x-expected-config-version']),archiveId,crypto.randomUUID(),pixels.mime,pixels.width,pixels.height,bytes],false);}catch(e){if(['40001','42501','22023','23505','P0001'].includes(e?.code))throw e;throw fail('MEDIA_REGISTRATION_UNCONFIRMED');}
   if(controller.signal.aborted||closed)throw fail('UPLOAD_CANCELLED');
   // 2) Commit head crop as the client-facing private reference (generation / appearance selection).
   let result;try{result=await actorQuery(actor,'select local_sandbox.website_commit_private_image($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) state',[state.characterId,h['x-expected-epoch'],Number(h['x-expected-draft-version']),Number(h['x-expected-config-version']),h['x-upload-id'],crypto.randomUUID(),cropped.mime,cropped.width,cropped.height,cropBytes],false);}catch(e){if(['40001','42501','22023','23505','P0001'].includes(e?.code))throw e;throw fail('MEDIA_REGISTRATION_UNCONFIRMED');}
   if(!result||result.characterId!==state.characterId||result.contentHash!==cropped.contentHash||result.byteSize!==cropBytes.length||!uuid(result.assetId))throw fail('MEDIA_REGISTRATION_UNCONFIRMED');if(!controller.signal.aborted)send(201,result);return true;
  }finally{clearTimeout(timer);req.off('aborted',aborted);res.off('close',responseClosed);controllers.delete(controller);bytes?.fill(0);cropBytes?.fill(0);for(const chunk of chunks)chunk.fill(0);}
 }
 return Object.freeze({async dispatch(req,res,url,actor,send){const work=run(req,res,url,actor,send);jobs.add(work);try{return await work;}catch(e){const [status,code]=statusCode(e);if(!res.headersSent)send(status,null,code);return true;}finally{jobs.delete(work);}},inspect:()=>({configured:!closed&&decode.configured&&faceCrop.configured,activeRequests:jobs.size,closed}),async close(){closed=true;for(const c of controllers)c.abort();await decode.close();await faceCrop.close();await Promise.allSettled([...jobs]);}});
}
module.exports={createPrivateImageApi,archiveUploadKey};