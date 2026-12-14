'use strict';
const {randomBytes,createHash}=require('node:crypto');const T=require('../../errorTaxonomy.cjs');
const D=require('../../pgSafeDiagnostics.cjs');
const {createWebsitePgAdapters}=require('../human-vision-runtime-review/source/websitePgStorage');
const failure=code=>Object.assign(Error(code),{code}),sha=x=>createHash('sha256').update(x).digest('hex');
function createRealWaPgAuthority({pool,appearanceRuntime}={}){
 if(typeof pool?.connect!=='function')throw failure('WA_PG_REQUIRED');
 // Query owns its connection AND complete transaction. No connection escapes to callers.
 const safeStates=new Set(['22023','22P02','23502','23503','23505','23514','40001','40P01','42501','42601','42702','42703','42883','42P01','P0001']);
 const acceptSql='select local_sandbox.website_proactive_accept_generation_world_v1('+Array.from({length:11},(_,i)=>'$'+(i+1)).join(',')+') state';
 const acceptPhotoSql='select local_sandbox.website_proactive_accept_photo_world_v1('+Array.from({length:12},(_,i)=>'$'+(i+1)).join(',')+') state';
 function safeQueryError(e,{stage,rollbackConfirmed,sql,args}){
  const confirmed=e?.severity==='ERROR'&&rollbackConfirmed===true&&stage==='execute';
  const conflict=confirmed&&Array.isArray(args)&&((sql===acceptSql&&args.length===11)||(sql===acceptPhotoSql&&args.length===12))&&e.code==='P7C01'&&e.message==='GENERATION_RESULT_CONFLICT'&&e.detail==='PROACTIVE_GENERATION_DIGEST_CONFLICT_V1';
  // step2-error-taxonomy 20261113: ANY server SQLSTATE whose rollback was confirmed keeps its own code (e.g. 55P03) instead of
  // being collapsed into WA_PG_OUTCOME_UNKNOWN. 'unknown' is now reserved for a truly unconfirmed outcome.
  const known=confirmed&&(safeStates.has(e?.code)||(typeof e?.code==='string'&&/^[0-9A-Z]{5}$/.test(e.code)));
  const error=failure(conflict?'P7C01':known?e.code:'WA_PG_OUTCOME_UNKNOWN');
  error.message=conflict?'WA_PG_GENERATION_RESULT_CONFLICT':known?'WA_PG_STATEMENT_ROLLED_BACK':'WA_PG_OUTCOME_UNKNOWN';
  error.pgQueryContract='wa-pg-query-v1';error.safeKind=conflict?'generation_result_conflict':known?'statement_rolled_back':'outcome_unknown';
  error.sqlState=conflict?'P7C01':known?e.code:(typeof e?.code==='string'&&/^[0-9A-Z]{5}$/.test(e.code)?e.code:null);error.transactionOutcome=conflict||known?'rolled_back':'unknown';
  error.queryOperation=sql===acceptSql||sql===acceptPhotoSql?'proactive_accept_generation':D.queryOperationOf(sql);
  Object.assign(error,D.pgIdentityOf(e));
  error.stage=stage;if(conflict||known)error.severity='ERROR';
  // Original PG message: our own RAISE codes verbatim, anything else redacted (UUID->8 chars, no quoted values/emails/digits).
  error.pgMessage=T.pgMessageOf(e);error.errorKind=T.classify(error).kind;
  // No original error object/detail/SQL/args/cause/credential is copied to this error.
  return error;
 }
 async function query(sql,args=[]){
  let c,poison,result,problem,stage='connect';
  try{
   c=await pool.connect();stage='begin';await c.query('begin');
   stage='role';await c.query('set local role website_wa_transport');
   stage='execute';const r=await c.query(sql,args);
   stage='commit';await c.query('commit');stage='committed';result=r.rows[0]?.state;
  }catch(e){
   let rollbackConfirmed=false;
   if(c){try{await c.query('rollback');rollbackConfirmed=true;}catch{poison=failure('WA_PG_TRANSACTION_UNUSABLE');}}
   problem=safeQueryError(e,{stage,rollbackConfirmed,sql,args});
  }finally{
   if(c){try{c.release(poison);}catch{problem=safeQueryError(null,{stage:'release',rollbackConfirmed:false,sql,args});}}
  }
  if(problem)throw problem;return result;
 }

 function resolve({serviceAccountRef,peerRef,bindingId=null,bindingVersion=null,scope=null,operationId=null,appearanceInput=null}){if(!appearanceRuntime)throw failure('APPEARANCE_RUNTIME_UNAVAILABLE');return query('select local_sandbox.website_wa_resolve_real_route($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10::jsonb) as state',[serviceAccountRef,peerRef,bindingId,bindingVersion,scope===null?null:JSON.stringify(scope),operationId,...appearanceRuntime.tuple,appearanceInput===null?null:JSON.stringify(appearanceInput)]).then(appearanceRuntime.afterCommit);}
 return Object.freeze({query,resolve});
}
function createWaOwnerActions({actorQuery}={}){
 if(typeof actorQuery!=='function')throw failure('WA_PG_REQUIRED');
 async function readBinding(actor){return actorQuery(actor,'select local_sandbox.website_wa_binding_state() as state',[],true);}
 async function issueChallenge(actor,input){const ad=createWebsitePgAdapters({actorQuery,actor}),s=await ad.resolveVerifiedScope(),code=randomBytes(24).toString('base64url'),digest=sha(JSON.stringify({expectedBindingVersion:String(input.expectedBindingVersion),scope:[s.characterId,s.epoch,s.configVersion]})),r=await actorQuery(actor,'select local_sandbox.website_wa_issue_challenge($1,$2,$3,$4,$5,$6,$7) as state',[s.characterId,s.epoch,s.configVersion,String(input.expectedBindingVersion),input.requestId,digest,sha(code)]);return{...r,...(r.action==='created'?{code}:{})};}
 async function revokeBinding(actor,input){return actorQuery(actor,'select local_sandbox.website_revoke_binding_with_quota_fence($1,$2,$3,$4) as state',[input.bindingId,String(input.expectedBindingVersion),input.requestId,sha(JSON.stringify([input.bindingId,String(input.expectedBindingVersion)]))]);}
 return Object.freeze({kind:'synthetic_website_wa_owner_actions',readBinding,issueChallenge,revokeBinding});
}
module.exports={createRealWaPgAuthority,createWaOwnerActions};
