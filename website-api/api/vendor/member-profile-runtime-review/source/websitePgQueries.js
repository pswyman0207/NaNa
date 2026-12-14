'use strict';
const failure=code=>Object.assign(new Error(code),{code});
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
// Pool is constructed and owned by the trusted host. No local DB/file fallback.
function createWebsitePgQueries(pool){
 if(!pool||typeof pool.connect!=='function'||typeof pool.query!=='function'||typeof pool.end!=='function')throw failure('EXTERNAL_PG_REQUIRED');
 async function query(actor,sql,params=[],readOnly=false,worker=false){
  if(!uuid(actor?.accountId)||actor.authOrigin!=='supabase_jwt')throw failure('PG_ACTOR_REQUIRED');
  const accountId=actor.accountId,authOrigin=actor.authOrigin,client=await pool.connect();let poison;
  try{
   // Preserve existing server's verified-JWT provisioning outside the read-only snapshot.
   if(readOnly){await client.query('begin');await client.query('set local role authenticated');await client.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claim.auth_origin',$2,true)",[accountId,authOrigin]);await client.query('select local_sandbox.bind_actor_v6($1::text)',[authOrigin]);await client.query('commit');}
   await client.query(readOnly?'begin isolation level repeatable read read only':'begin');
   await client.query(worker?'set local role website_chat_worker':'set local role authenticated');
   await client.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claim.auth_origin',$2,true)",[accountId,authOrigin]);
   await client.query(readOnly?'select local_sandbox.assert_actor_origin_v6($1::text)':'select local_sandbox.bind_actor_v6($1::text)',[authOrigin]);
   const result=await client.query(sql,params);await client.query('commit');return result.rows[0]?.state;
  }catch(error){try{await client.query('rollback');}catch{poison=failure('PROFILE_PG_TRANSACTION_UNUSABLE');}throw error;}finally{client.release(poison);}
 }
 return Object.freeze({actorQuery:(actor,sql,params,readOnly)=>query(actor,sql,params,readOnly,false),workerQuery:(actor,sql,params)=>query(actor,sql,params,false,true)});
}
module.exports={createWebsitePgQueries};
