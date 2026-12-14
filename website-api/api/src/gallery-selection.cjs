'use strict';
const {createHash}=require('node:crypto');
const {HttpError}=require('../vendor/wa-routing-review/source/websiteSettingsValidation.js');
const SQL='select local_sandbox.website_select_appearance_with_runtime_fence($1::jsonb,$2::int,$3::int,$4::int,$5::bigint,$6::uuid,$7::text) as state';
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
const version=value=>Number.isInteger(value)&&value>=0&&value<=2147483647;
const epoch=value=>typeof value==='string'&&/^[1-9][0-9]{0,18}$/.test(value)&&BigInt(value)<=9223372036854775807n;
function createGallerySelection(pool,data){
 const assets=new Set(data.gallery.assets.map(asset=>asset.galleryAssetId));
 return Object.freeze({async query(actor,sql,params,role){
  if(!uuid(actor?.accountId)||actor.authOrigin!=='supabase_jwt')throw new HttpError(401,'AUTH_REQUIRED');
  if(sql!==SQL||role!=='authenticated'||!Array.isArray(params)||params.length!==7)throw new HttpError(503,'APPEARANCE_CAPABILITY_UNAVAILABLE');
  const [source,ei,ed,ec,ee,rid,rhash]=params;
  if(source!==null){
   if(source?.kind==='upload'){if(Object.keys(source).length!==2||!uuid(source.assetId))throw new HttpError(422,'INVALID_INPUT');}
   else if(!source||Array.isArray(source)||Object.keys(source).length!==2||source.kind!=='gallery'||!Object.hasOwn(source,'galleryAssetId')||!assets.has(source.galleryAssetId))throw new HttpError(422,'INVALID_INPUT');
  }
  if(![ei,ed,ec].every(version)||!epoch(ee)||!uuid(rid)||rhash!==createHash('sha256').update(JSON.stringify({source,ei,ed,ec,ee})).digest('hex'))throw new HttpError(422,'INVALID_INPUT');
  const client=await pool.connect();let poison;
  try{
   await client.query('begin');
   await client.query('set local role authenticated');
   await client.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claim.auth_origin',$2,true)",[actor.accountId,'supabase_jwt']);
   await client.query('select local_sandbox.bind_actor_v6($1::text)',['supabase_jwt']);
   // The original native wrapper owns authority, current C/epoch, CAS, request replay,
   // advisory lock and cancellation/quota fence. Analysis queue composition is separately fenced; selection itself does not claim pixel observations.
   const result=await client.query(SQL,params);
   await client.query('commit');
   return result.rows[0]?.state;
  }catch(error){
   try{await client.query('rollback');}catch{poison=Object.assign(Error('APPEARANCE_TRANSACTION_UNUSABLE'),{code:'APPEARANCE_TRANSACTION_UNUSABLE'});}
   throw error;
  }finally{client.release(poison);}
 }});
}
module.exports={createGallerySelection};
