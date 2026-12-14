'use strict';
const expected=require('../database/EXPECTED-SCHEMA.json'),{fail}=require('./config.cjs');
const forbiddenRoles=['postgres','website_app_owner','website_schema_installer','service_role','website_chat_worker','website_wa_runtime','website_wa_transport','website_memory_approver','website_phone_worker','website_onboarding_auth_owner'];
async function readiness(pool,config,data){
 const c=await pool.connect();let poison;try{
  await c.query('begin read only');
  const r=(await c.query('select session_user name,rolsuper,rolbypassrls,rolinherit,rolcreatedb,rolcreaterole,rolreplication from pg_roles where rolname=session_user')).rows[0];
  if(!r||r.name!==config.runtimeRole||r.rolsuper||r.rolbypassrls||r.rolinherit||r.rolcreatedb||r.rolcreaterole||r.rolreplication)throw fail('DATABASE_RUNTIME_ROLE_UNSAFE');
  // On PG17+, MEMBER plus NOINHERIT does not prove the SET option. Check it explicitly.
  if(!(await c.query("select pg_has_role(session_user,'authenticated','SET') allowed")).rows[0]?.allowed)throw fail('DATABASE_AUTH_ROLE_UNAVAILABLE');
  for(const role of forbiddenRoles){const found=(await c.query('select oid from pg_roles where rolname=$1',[role])).rows[0];if(found&&(await c.query("select pg_has_role(session_user,$1::oid,'MEMBER') allowed",[found.oid])).rows[0]?.allowed)throw fail('DATABASE_RUNTIME_ROLE_UNSAFE');}
  const rows=(await c.query('select version,source_hash from local_sandbox.schema_meta')).rows,actual=new Map(rows.map(r=>[String(r.version),r.source_hash]));
  const exact=xs=>Array.isArray(xs)&&actual.size===xs.length&&xs.every(x=>actual.get(String(x.version))===x.sha256);
  if (!exact(expected.components)&&!exact(expected.transitionComponents))throw fail('DATABASE_SCHEMA_INCOMPATIBLE');
  const gallery=new Map((await c.query('select gallery_id,content_hash from local_sandbox.gallery_assets where enabled')).rows.map(r=>[r.gallery_id,r.content_hash]));
  if(data.gallery.assets.some(a=>gallery.get(a.galleryAssetId)!==a.contentHash))throw fail('DATABASE_CATALOG_NOT_INSTALLED');
  await c.query('set local role authenticated');
  if(!(await c.query("select to_regprocedure('auth.uid()') is not null and to_regclass('auth.users') is not null ok")).rows[0]?.ok)throw fail('MANAGED_AUTH_DATABASE_REQUIRED');
  const bridgeCapabilities=(await c.query('select local_sandbox.website_public_bridge_health($1) as state',[config.waBridgeKeyId])).rows[0]?.state;if(!bridgeCapabilities||typeof bridgeCapabilities.waBinding!=='boolean'||typeof bridgeCapabilities.model!=='boolean')throw fail('DATABASE_SCHEMA_INCOMPATIBLE');
  await c.query('commit');return {ready:true,scope:'settings_api',schemaComponents:actual.size,bridgeCapabilities};
 }catch(e){try{await c.query('rollback');}catch{poison=fail('DATABASE_TRANSACTION_UNUSABLE');}throw e;}finally{c.release(poison);}
}
module.exports={readiness};
