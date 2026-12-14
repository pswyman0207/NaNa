'use strict';
const {failure,uuid}=require('./onboarding-crypto.cjs');
function createOnboardingStore(pool){return async function query(fn,args=[],actor=null){
 if(!/^(website_|onboarding_registration$)/.test(fn)||!/^[a-z_]+$/.test(fn))throw failure('ONBOARDING_UNAVAILABLE');
 const c=await pool.connect();let poison;
 try{await c.query('begin');await c.query('set local role authenticated');
 if(actor){if(!uuid(actor.accountId)||actor.authOrigin!=='supabase_jwt')throw failure('AUTH_REQUIRED');await c.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claim.auth_origin','supabase_jwt',true)",[actor.accountId]);}
 else await c.query("select set_config('request.jwt.claim.sub','',true),set_config('request.jwt.claim.auth_origin','',true)");
 const value=(await c.query('select local_sandbox.'+fn+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as state',args)).rows[0]?.state;await c.query('commit');return value;
 }catch(e){try{await c.query('rollback');}catch{poison=failure('ONBOARDING_TRANSACTION_UNUSABLE');}throw e;}finally{c.release(poison);}
 };}
module.exports={createOnboardingStore};
