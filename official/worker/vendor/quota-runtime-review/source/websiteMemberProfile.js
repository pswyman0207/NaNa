'use strict';
// P1 owns persistence/DTO only. No chat, memory, engine, speech or quota capability.
const failure=code=>Object.assign(Error(code),{code}),exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x)&&x!=='00000000-0000-0000-0000-000000000000';
const version=x=>typeof x==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(x)&&BigInt(x)<=9223372036854775807n;
const POLICY='explicit_member_profile_v1',LANGUAGE_MAP=Object.freeze({
 en:Object.freeze({displayName:'英文',writing:'english',speechLanguage:'english'}),ja:Object.freeze({displayName:'日文',writing:'japanese',speechLanguage:'japanese'}),
 zh_hant:Object.freeze({displayName:'繁中',writing:'traditional_standard_chinese',speechLanguage:'mandarin'}),zh_hans:Object.freeze({displayName:'簡中',writing:'simplified_standard_chinese',speechLanguage:'mandarin'}),yue_hant:Object.freeze({displayName:'粵語',writing:'traditional_colloquial_cantonese',speechLanguage:'cantonese'})
});
function captureProfile(value){
 if(!exact(value,['selfIntroduction','location','languageChoice']))throw failure('MEMBER_PROFILE_INVALID');
 const {selfIntroduction:raw,location,languageChoice}=value;if(typeof raw!=='string'||!raw.isWellFormed())throw failure('MEMBER_PROFILE_INVALID');const selfIntroduction=raw.replace(/\r\n?/g,'\n');
 if(selfIntroduction.length>1000||/[\u0000-\u0009\u000b-\u001f\u007f]/u.test(selfIntroduction)||!(languageChoice===null||typeof languageChoice==='string'&&Object.hasOwn(LANGUAGE_MAP,languageChoice)))throw failure('MEMBER_PROFILE_INVALID');
 let capturedLocation=null;if(location!==null){if(!exact(location,['region','city']))throw failure('MEMBER_PROFILE_INVALID');const {region,city}=location;if(![region,city].every(x=>typeof x==='string'&&x.isWellFormed()&&x===x.trim()&&x.length<=40&&!/[\u0000-\u001f\u007f]/u.test(x))||(!region&&!city))throw failure('MEMBER_PROFILE_INVALID');capturedLocation=Object.freeze({region,city});}
 return Object.freeze({selfIntroduction,location:capturedLocation,languageChoice});
}
function captureActor(value){const accountId=value?.accountId,authOrigin=value?.authOrigin;if(!uuid(accountId)||authOrigin!=='supabase_jwt')throw failure('PG_ACTOR_REQUIRED');return Object.freeze({accountId:accountId.toLowerCase(),authOrigin});}
function projectMemberProfile(actor,s){
 if(!exact(s,['ownerAccountId','profileVersion','memberPolicyVersion','profile','updatedAt','mutation'])||s.ownerAccountId!==actor.accountId||!version(s.profileVersion)||s.memberPolicyVersion!==POLICY)throw failure('MEMBER_PROFILE_UNAVAILABLE');
 let profile;try{profile=captureProfile(s.profile);}catch{throw failure('MEMBER_PROFILE_UNAVAILABLE');}
 if((s.profileVersion==='0'&&(s.updatedAt!==null||s.mutation!==null||profile.selfIntroduction!==''||profile.location!==null||profile.languageChoice!==null))||(s.profileVersion!=='0'&&(typeof s.updatedAt!=='string'||!Number.isFinite(Date.parse(s.updatedAt)))))throw failure('MEMBER_PROFILE_UNAVAILABLE');
 let mutation=null;if(s.mutation!==null){const m=s.mutation;if(!exact(m,['requestId','appliedProfileVersion','replayed'])||!uuid(m.requestId)||!version(m.appliedProfileVersion)||m.appliedProfileVersion==='0'||BigInt(m.appliedProfileVersion)>BigInt(s.profileVersion)||typeof m.replayed!=='boolean')throw failure('MEMBER_PROFILE_UNAVAILABLE');mutation=Object.freeze({...m});}
 return Object.freeze({contractVersion:1,ownerAccountId:actor.accountId,profileVersion:s.profileVersion,memberPolicyVersion:POLICY,profile,
 language:profile.languageChoice===null?null:Object.freeze({mappingVersion:'member-language-map-v1',choice:profile.languageChoice,...LANGUAGE_MAP[profile.languageChoice]}),
 capabilities:Object.freeze({text:Object.freeze({status:profile.languageChoice===null?'unavailable':'not_verified',ready:false}),speech:Object.freeze({status:profile.languageChoice===null?'unavailable':'not_verified',ready:false,selectedVoiceCompatible:null})}),runtimeApplied:false,updatedAt:s.updatedAt,mutation});
}
function createMemberProfileStore({pool}={}){
 if(typeof pool?.connect!=='function')throw failure('MEMBER_PROFILE_UNAVAILABLE');
 async function query(actor,sql,args,readOnly){const c=await pool.connect();let poison;try{
  if(readOnly){await c.query('begin');await c.query('set local role authenticated');await c.query("select set_config('request.jwt.claim.sub',$1,true)",[actor.accountId]);await c.query("select local_sandbox.bind_actor_v6('supabase_jwt')");await c.query('commit');}
  await c.query(readOnly?'begin isolation level repeatable read read only':'begin isolation level read committed');await c.query('set local role authenticated');await c.query("select set_config('request.jwt.claim.sub',$1,true)",[actor.accountId]);await c.query(readOnly?"select local_sandbox.assert_actor_origin_v6('supabase_jwt')":"select local_sandbox.bind_actor_v6('supabase_jwt')");const r=await c.query(sql,args);await c.query('commit');return projectMemberProfile(actor,r.rows[0]?.state);
 }catch(error){try{await c.query('rollback');}catch{poison=failure('MEMBER_PROFILE_TRANSACTION_UNUSABLE');}throw error;}finally{c.release(poison);}}
 return Object.freeze({readOwn(actor){const captured=captureActor(actor);return query(captured,'select local_sandbox.website_read_my_member_profile() as state',[],true);},saveOwn(actor,input){
  const captured=captureActor(actor);if(!exact(input,['requestId','expectedProfileVersion','profile']))throw failure('MEMBER_PROFILE_INVALID');const {requestId,expectedProfileVersion}=input;if(!uuid(requestId)||!version(expectedProfileVersion))throw failure('MEMBER_PROFILE_INVALID');const profile=captureProfile(input.profile);
  return query(captured,'select local_sandbox.website_save_member_profile_with_quota_fence($1::jsonb,$2::bigint,$3::uuid) as state',[JSON.stringify(profile),expectedProfileVersion,requestId.toLowerCase()],false);
 }});
}
const SCOPE_KEYS=Object.freeze(['accountId','characterId','epoch','configVersion','approvedMemoryVersion','profileVersion','memberPolicyVersion']);
function captureProfileContext(expected,state){
 if(!exact(state,['scope','memberProfile','characterMemory'])||!exact(state.scope,SCOPE_KEYS))throw failure('MEMBER_PROFILE_UNAVAILABLE');
 const s=state.scope;
 if(!uuid(s.accountId)||!uuid(s.characterId)||!version(s.epoch)||s.epoch==='0'||!Number.isInteger(s.configVersion)||s.configVersion<1||s.configVersion>2147483647||!version(s.approvedMemoryVersion)||!version(s.profileVersion)||s.profileVersion==='0'||s.memberPolicyVersion!==POLICY||SCOPE_KEYS.some(k=>expected?.[k]!==undefined&&expected[k]!==s[k]))throw failure('MEMBER_PROFILE_STALE');
 const projected=projectMemberProfile({accountId:s.accountId},state.memberProfile),m=state.characterMemory;
 if(projected.profileVersion!==s.profileVersion||projected.profile.languageChoice===null)throw failure('MEMBER_LANGUAGE_REQUIRED');
 if(!exact(m,['scope','entries'])||!exact(m.scope,SCOPE_KEYS)||SCOPE_KEYS.some(k=>m.scope[k]!==s[k])||!Array.isArray(m.entries)||m.entries.length>8||m.entries.some(e=>!exact(e,['kind','text'])||!['preference','habit','self_fact'].includes(e.kind)||typeof e.text!=='string'||!e.text.trim()||!e.text.isWellFormed()||e.text.length>1000)||m.entries.reduce((n,e)=>n+e.text.length,0)>4000)throw failure('CHARACTER_MEMORY_INVALID');
 return Object.freeze({scope:Object.freeze({...s}),memberProfile:projected,characterMemory:Object.freeze({scope:Object.freeze({...s}),entries:Object.freeze(m.entries.map(e=>Object.freeze({...e})))})});
}
module.exports={createMemberProfileStore,projectMemberProfile,LANGUAGE_MAP,SCOPE_KEYS,captureProfileContext};
