'use strict';
const {createHash}=require('node:crypto');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
class VoiceError extends Error{constructor(status,code){super(code);this.status=status;this.code=code;}}
const invalid=()=>{throw new VoiceError(422,'INVALID_INPUT');};
function keys(value,allowed){if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==allowed.length||allowed.some(k=>!Object.hasOwn(value,k)))invalid();}
function evaluateVoiceSelectionPolicy(p){
 if(!p||typeof p!=='object')throw new Error('Invalid voice profile entry');
 if(!/^[a-z0-9-]{1,100}$/.test(p.voiceProfileId)||!Number.isInteger(p.profileVersion)||p.profileVersion<1||p.definitionHash!==hash(p.definition))throw new Error('Invalid voice identity/hash');
 if(!Array.isArray(p.supportedRoleTypes)||p.supportedRoleTypes.length===0||p.supportedRoleTypes.some(r=>!['female','male','cat','dog'].includes(r)))throw new Error('Invalid supportedRoleTypes');
 const v=p.verification??{};
 if(p.synthetic){
  if(!p.voiceProfileId.startsWith('local-test-voice-')||p.definition?.provider!=='LOCAL_SYNTHETIC_FAKE_TRANSPORT')throw new Error('Invalid synthetic voice fixture');
  const runtimeVerified=Boolean(v.transportParityVerified&&v.stylePayloadVerified&&v.runtimeDefinitionVerified);
  return {
   userAcceptedForSelection:false,
   transportVerified:Boolean(v.transportParityVerified),
   styleVerified:Boolean(v.stylePayloadVerified),
   runtimeVerified:Boolean(v.runtimeDefinitionVerified),
   selectable:Boolean(p.enabled)&&runtimeVerified
  };
 }
 // Real catalog profile: must preserve honest false verification flags; never forge transport/style/runtime parity
 if(p.definition?.provider!=='Google Gemini API'||p.definition?.apiMethod!=='streamGenerateContent'||v.transportParityVerified!==false||v.stylePayloadVerified!==false||v.runtimeDefinitionVerified!==false){
  throw new Error('Real voice transport is not verified in this slice; verification flags must remain false');
 }
 // Pets do not use human voices: only human roleTypes ('female'/'male') with a verified preview sample are accepted for selection
 const humanOnly=p.supportedRoleTypes.every(r=>r==='female'||r==='male');
 const hasSample=Boolean(p.sample?.available===true&&typeof p.sample?.file==='string'&&p.sample.file.length>0);
 const userAcceptedForSelection=Boolean(p.enabled)&&humanOnly&&hasSample&&(p.userAcceptedForSelection??true)===true;
 if(p.selectable!==undefined&&typeof p.selectable!=='boolean')throw new Error('Invalid selectable flag');
 return {
  userAcceptedForSelection,
  transportVerified:false,
  styleVerified:false,
  runtimeVerified:false,
  selectable:Boolean(p.enabled)&&userAcceptedForSelection
 };
}
async function syncVoices(pool,fixtures=[],{catalogOverride=null}={}){
 if(fixtures.some(p=>p.synthetic!==true||!p.voiceProfileId?.startsWith('local-test-voice-')||p.definition?.provider!=='LOCAL_SYNTHETIC_FAKE_TRANSPORT'))throw new Error('Only explicitly synthetic voice fixtures are allowed');
 const catalog=catalogOverride;if(!catalog)throw new Error('PUBLIC_VOICE_CATALOG_REQUIRED');
 if(catalog.catalogVersion!==2||!Array.isArray(catalog.profiles)||catalog.profiles.length!==16)throw new Error('Invalid runtime voice catalog');
 const profiles=[...catalog.profiles,...fixtures],seen=new Set(),client=await pool.connect();
 try{
  await client.query('begin');
  const hasPolicyCol=(await client.query(`select 1 from information_schema.columns where table_schema='local_sandbox' and table_name='voice_profiles' and column_name='user_accepted_for_selection'`)).rowCount>0;
  await client.query('update local_sandbox.voice_profiles set enabled=false');
  for(const p of profiles){
   const key=p.voiceProfileId+':'+p.profileVersion;
   if(seen.has(key))throw new Error('Duplicate voice profile identity');
   seen.add(key);
   const policy=evaluateVoiceSelectionPolicy(p);
   const prior=(await client.query('select definition_hash,synthetic from local_sandbox.voice_profiles where profile_id=$1 and profile_version=$2',[p.voiceProfileId,p.profileVersion])).rows[0];
   if(prior&&(prior.definition_hash!==p.definitionHash||prior.synthetic!==!!p.synthetic))throw new Error('Voice definition is immutable: publish a new version');
   if(hasPolicyCol){
    await client.query(`insert into local_sandbox.voice_profiles(profile_id,profile_version,definition_hash,definition,supported_role_types,synthetic,enabled,user_accepted_for_selection,transport_verified,style_verified,runtime_verified,sample)
     values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) on conflict(profile_id,profile_version) do update set enabled=excluded.enabled,user_accepted_for_selection=excluded.user_accepted_for_selection,transport_verified=excluded.transport_verified,style_verified=excluded.style_verified,runtime_verified=excluded.runtime_verified`,
     [p.voiceProfileId,p.profileVersion,p.definitionHash,p.definition,p.supportedRoleTypes,!!p.synthetic,!!p.enabled,policy.userAcceptedForSelection,policy.transportVerified,policy.styleVerified,policy.runtimeVerified,p.sample??{available:false,reason:'SYNTHETIC_TEST_NO_AUDIO'}]);
   }else{
    await client.query(`insert into local_sandbox.voice_profiles(profile_id,profile_version,definition_hash,definition,supported_role_types,synthetic,enabled,transport_verified,style_verified,runtime_verified,sample)
     values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict(profile_id,profile_version) do update set enabled=excluded.enabled,transport_verified=excluded.transport_verified,style_verified=excluded.style_verified,runtime_verified=excluded.runtime_verified`,
     [p.voiceProfileId,p.profileVersion,p.definitionHash,p.definition,p.supportedRoleTypes,!!p.synthetic,!!p.enabled,policy.transportVerified,policy.styleVerified,policy.runtimeVerified,p.sample??{available:false,reason:'SYNTHETIC_TEST_NO_AUDIO'}]);
   }
  }
  await client.query('commit');
 }catch(e){await client.query('rollback');throw e;}finally{client.release();}
}
function createVoices(actorQuery){return async({req,route,body,account,send})=>{
 if(!route.pathname.startsWith('/api/v2/voice/'))return false;
 if(req.method==='GET'&&['/api/v2/voice/catalog','/api/v2/voice/state'].includes(route.pathname)){
  send(200,await actorQuery(account,`select local_sandbox.${route.pathname.endsWith('catalog')?'voice_catalog':'voice_state'}() as state`,[],true));return true;
 }
 if(req.method!=='PUT'||route.pathname!=='/api/v2/voice/selection')return false;
 keys(body,['selection','expectedVoiceVersion','expectedDraftVersion','expectedConfigVersion','expectedEpoch','requestId']);
 for(const k of ['expectedVoiceVersion','expectedDraftVersion','expectedConfigVersion'])if(!Number.isInteger(body[k])||body[k]<0||body[k]>2147483647)invalid();
 if(typeof body.expectedEpoch!=='string'||! /^[1-9][0-9]{0,18}$/.test(body.expectedEpoch)||BigInt(body.expectedEpoch)>9223372036854775807n||typeof body.requestId!=='string'||! /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(body.requestId))invalid();
 let selection=null;
 if(body.selection!==null){keys(body.selection,['voiceProfileId','profileVersion','definitionHash']);const p=body.selection;
  if(typeof p.voiceProfileId!=='string'||! /^[a-z0-9-]{1,100}$/.test(p.voiceProfileId)||!Number.isInteger(p.profileVersion)||p.profileVersion<1||p.profileVersion>2147483647||typeof p.definitionHash!=='string'||! /^[a-f0-9]{64}$/.test(p.definitionHash))invalid();
  selection={voiceProfileId:p.voiceProfileId,profileVersion:p.profileVersion,definitionHash:p.definitionHash};
 }
 const stable={selection,expectedVoiceVersion:body.expectedVoiceVersion,expectedDraftVersion:body.expectedDraftVersion,expectedConfigVersion:body.expectedConfigVersion,expectedEpoch:body.expectedEpoch,requestId:body.requestId.toLowerCase()};
 try{send(200,await actorQuery(account,'select local_sandbox.website_select_voice_with_runtime_fence($1::jsonb,$2::int,$3::int,$4::int,$5::bigint,$6::uuid,$7::text) as state',[selection,body.expectedVoiceVersion,body.expectedDraftVersion,body.expectedConfigVersion,body.expectedEpoch,body.requestId,hash(stable)]),true);}
 catch(e){const codes={voice_transport_unverified:[422,'VOICE_TRANSPORT_UNVERIFIED'],voice_profile_unavailable:[422,'VOICE_PROFILE_UNAVAILABLE'],voice_definition_conflict:[409,'VOICE_DEFINITION_CONFLICT'],voice_role_incompatible:[422,'VOICE_ROLE_INCOMPATIBLE']};if(codes[e.message])throw new VoiceError(...codes[e.message]);throw e;}
 return true;
};}
module.exports={VoiceError,createVoices,syncVoices};
