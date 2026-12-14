'use strict';
// Rewrite schedule authority (7079). Reads/writes only website_pp_rw_* SQL.
// Never calls website_proactive_*, seed_v43, claim_v43, claim_reconnect.
// expireWorld wires CAP_3H_V1 / SLEEP_V1 via website_world_expire_due_v1 (was stub).
const owners=new WeakSet(),claims=new WeakMap();
const projectActivityClock=x=>typeof x?.isSleep==='boolean'&&typeof x.endsAt==='string'&&Number.isFinite(Date.parse(x.endsAt))?Object.freeze({isSleep:x.isSleep,endsAt:x.endsAt}):null;
const projectV2=(v,project)=>{const core=project(v,v.scope);return Object.freeze({...core,proactiveContextVersion:v.proactiveContextVersion,worldEvidence:v.worldEvidence??null,worldActivityClock:projectActivityClock(v.worldActivityClock),generationWorldRef:v.generationWorldRef??null,acceptedWorldRef:v.acceptedWorldRef??null,metaStatus:v.metaStatus??'META_MISSING'});};
const {assertValidation}=require('./rwValidation.cjs');
const {finishPhotoSettlement}=require('./photoSettlement.cjs');
const {logCaught}=require('../errorTaxonomy.cjs');
const {privateWindow}=require('./rwTextTiming.cjs'),{baselineMacauCalendar}=require('./rwMacauCalendar.cjs');
const ActivityCadence=require('./rwActivityCadence.cjs');
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(x)&&x!=='00000000-0000-0000-0000-000000000000';
const fail=code=>Object.assign(Error(code),{code});
const KNOWN_ROLLBACK_SQLSTATES=new Set(['22023','22P02','23502','23503','23505','23514','40001','40P01','42501','42601','42702','42703','42883','42P01','P0001']);
function createRwScheduleStore({query,instance,serviceAccountRef,appearanceTuple,projectContext,modelAccess}={}){
 if(typeof query!=='function'||!uuid(instance)||typeof serviceAccountRef!=='string'||!serviceAccountRef.trim()||serviceAccountRef.length>255||!Array.isArray(appearanceTuple)||appearanceTuple.length!==3||appearanceTuple.some(x=>x!==null&&(typeof x!=='string'||!/^[a-f0-9]{64}$/.test(x)))||typeof projectContext!=='function')throw fail('RW_SCHEDULE_AUTHORITY_REQUIRED');
 const tuple=Object.freeze([...appearanceTuple]);let closed=false,store;const seen=new Set(); let notifyTicks=0;
 const invoke=(name,args)=>query('select local_sandbox.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') state',args);
 const own=h=>{const c=claims.get(h);if(!c||c.store!==store)throw fail('RW_ORIGINAL_CLAIM_REQUIRED');return c;};
 const record=async(name,h,field)=>{const c=own(h),v=await invoke(name,[c.shareId,instance,c.claimToken]);if(v?.recorded!==true||v[field]!==true)throw fail('RW_SCHEDULE_BOOKKEEPING_UNKNOWN');return Object.freeze({recorded:true,[field]:true});};
 store=Object.freeze({
  async beginTick(){seen.clear();notifyTicks++;try{const ev=await store.expireWorld();try{require('fs').appendFileSync(require('path').join(process.env.PROGRAMDATA||'C:/ProgramData','NANA','StandaloneWA','expire-world-tick.log'),JSON.stringify({at:new Date().toISOString(),examined:ev&&ev.examined,advanced:ev&&ev.advanced,skipped:ev&&ev.raw&&ev.raw.skipped})+'\n');}catch(_e){}}catch(e){logCaught('proactive/rwScheduleStore.cjs:expireWorld',e);try{require('fs').appendFileSync(require('path').join(process.env.PROGRAMDATA||'C:/ProgramData','NANA','StandaloneWA','expire-world-tick.log'),JSON.stringify({at:new Date().toISOString(),error:String((e&&e.code)||(e&&e.message)||e),sqlState:e&&e.sqlState||null,msg:e&&e.message||null,pg:e&&e.pgMessage||null,safeKind:e&&e.safeKind||null})+'\n');}catch(_e){}}try{/* t2785/t2786 notify cut-in available via nudgeActivityNotifyDue + SQL; auto-call disabled after startup not_submitted storms — re-enable after soak */}catch(e){logCaught('proactive/rwScheduleStore.cjs:nudgeActivityNotifyDue',e);}try{const NextActivity=require('./rwNextActivity.cjs');await NextActivity.writeDueNextActivities({invoke,serviceAccountRef,openai:modelAccess&&modelAccess.openai,usage:modelAccess&&modelAccess.usage});}catch(e){logCaught('proactive/rwScheduleStore.cjs:nextActivity',e);}await store.openEligible();},
  // t2785u/t2786u: ~20% activity-change notify may cut in once before ordinary 75–120 idle is full.
  // Nudge only advances due for notify-selected accounts; successful send still settles last_chat so the next ordinary proactive waits a fresh 75–120.
  // Silent activity refresh (no notify) does not nudge — ordinary idle stays intact until natural due.
  async nudgeActivityNotifyDue(){
   if(closed)throw fail('RW_SCHEDULE_CLOSED');
   if(!privateWindow(baselineMacauCalendar(Date.now())))return Object.freeze({nudged:0,reason:'outside_window'});
   const listed=await invoke('website_pp_rw_activity_notify_candidates_v1',[serviceAccountRef]);
   const rows=Array.isArray(listed?.accounts)?listed.accounts:[];
   let nudged=0;
   for(const row of rows){
    if(!row||typeof row.accountId!=='string'||!uuid(row.accountId))continue;
    if(row.roleType==='cat'||row.roleType==='dog')continue;
    const scope={accountId:row.accountId,characterId:row.characterId,epoch:row.epoch};
    const plan=ActivityCadence.activityRefreshPlan({scope,worldActivityClock:projectActivityClock(row.worldActivityClock),clock,roleType:row.roleType});
    if(!plan?.needed)continue;
    const notify=ActivityCadence.activityNotifyRoll({scope,plan,clock,probability:0.20});
    if(!notify?.notify)continue;
    const r=await invoke('website_pp_rw_nudge_due_now_v1',[row.accountId,serviceAccountRef]);
    if(r?.nudged===true){nudged++; break;} // one cut-in per tick (t2786u)
   }
   return Object.freeze({nudged,examined:rows.length});
  },
  async expireWorld(){if(closed)throw fail('RW_SCHEDULE_CLOSED');const v=await invoke('website_world_expire_due_v1',[serviceAccountRef]);return Object.freeze({recorded:v?.recorded===true,examined:Number(v?.examined)||0,advanced:Number(v?.advanced)||0,raw:v||null});},
  async openEligible(){
   if(closed)throw fail('RW_SCHEDULE_CLOSED');
   // Unified path: open state + 75–120 idle for every eligible account missing rewrite state.
   const v=await invoke('website_pp_rw_open_eligible_v1',[serviceAccountRef,4500000,7200000]);
   return Object.freeze({initialized:Number(v?.opened)||0,raw:v||null});
  },
  async seedSchedules(){return store.openEligible();},
  async claimDue(){
   if(closed)throw fail('RW_SCHEDULE_CLOSED');
   if(!privateWindow(baselineMacauCalendar(Date.now())))return null;
   const v=await invoke('website_pp_rw_claim_v1',[instance,serviceAccountRef,[...seen]]);
   if(v===null)return null;
   if(v?.kind!=='proactive_text_claim_rw_v1'||v.instance!==instance||!['shareId','claimToken','accountId','characterId'].every(k=>uuid(v[k]))||typeof v.epoch!=='string'||!/^[1-9][0-9]{0,18}$/.test(v.epoch))throw fail('RW_SCHEDULE_CLAIM_INVALID');
   seen.add(v.accountId);const h=Object.freeze({});claims.set(h,{store,shareId:v.shareId,claimToken:v.claimToken,accountId:v.accountId,characterId:v.characterId,epoch:v.epoch});return h;
  },
  async readContext(h){
   const c=own(h),v=await invoke('website_pp_rw_context_v1',[c.shareId,instance,c.claimToken,serviceAccountRef,...tuple]);
   if(v?.origin!=='proactive_share_rw_v1'||v.shareId!==c.shareId||v.operationId!==c.shareId||v.scope?.accountId!==c.accountId||v.scope.characterId!==c.characterId||v.scope.epoch!==c.epoch||typeof v.contextDigest!=='string'||!/^[a-f0-9]{64}$/.test(v.contextDigest))throw fail('RW_CONTEXT_STALE');
   const projected=projectV2(v,projectContext);assertValidation(projected);return Object.freeze(structuredClone(projected));
  },
  async beginNative(h,digest){const c=own(h);if(typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest))throw fail('RW_CONTEXT_DIGEST_REQUIRED');return invoke('website_pp_rw_begin_v1',[c.shareId,instance,c.claimToken,serviceAccountRef,...tuple,digest]);},
  async current(h){const c=own(h),v=await invoke('website_pp_rw_current_v1',[c.shareId,instance,c.claimToken,serviceAccountRef,...tuple]);if(v?.origin!=='proactive_share_rw_v1'||v.shareId!==c.shareId||v.scope?.accountId!==c.accountId||v.scope.characterId!==c.characterId||v.scope.epoch!==c.epoch||!uuid(v.generationToken))throw fail('RW_CONTEXT_STALE');const projected=projectV2(v,projectContext);assertValidation(projected);return Object.freeze(structuredClone(projected));},
  async providerStart(h,proof){const c=own(h);if(!uuid(proof?.reservationId)||![1,2].includes(proof.attempt))throw fail('RW_ORIGINAL_USAGE_RESERVATION_REQUIRED');const v=await invoke('website_pp_rw_provider_start_v1',[c.shareId,instance,c.claimToken,serviceAccountRef,...tuple,proof.reservationId]);if(v?.recorded!==true||v.attempt!==proof.attempt)throw fail('RW_SUBMISSION_BOOKKEEPING_UNKNOWN');return v;},
  async acceptGeneration(h,{parts,topic,envelope,metaStatus,photoRecovery=null}){
   const c=own(h);let v;
   const args=[c.shareId,instance,c.claimToken,serviceAccountRef,...tuple,JSON.stringify(parts),topic,JSON.stringify(envelope),metaStatus];
   try{v=await invoke(photoRecovery===null?'website_pp_rw_accept_generation_v1':'website_pp_rw_accept_photo_v1',photoRecovery===null?args:[...args,photoRecovery]);}
   catch(e){
    const safe=e?.pgQueryContract==='wa-pg-query-v1'&&e.transactionOutcome==='rolled_back';
    if(safe&&e.safeKind==='generation_result_conflict'&&e.code==='P7C01'&&e.sqlState==='P7C01'&&e.queryOperation==='proactive_accept_generation')throw Object.assign(fail('GENERATION_RESULT_CONFLICT'),{sqlState:'P7C01'});
    const sqlState=safe&&e.safeKind==='statement_rolled_back'&&e.severity==='ERROR'&&KNOWN_ROLLBACK_SQLSTATES.has(e.sqlState)?e.sqlState:null;
    if(sqlState)throw Object.assign(fail('ACCEPTANCE_SQL_ROLLED_BACK'),{sqlState});
    throw fail('ACCEPTANCE_SQL_UNKNOWN');}
   if(v?.recorded!==true||typeof v.persisted!=='boolean'||typeof v.empty!=='boolean'||typeof v.blocked!=='boolean'||typeof v.phase!=='string'||typeof v.reason!=='string'||typeof v.persistence!=='string')throw fail('ACCEPTANCE_SQL_UNKNOWN');
   if(photoRecovery!==null&&(!['linked','not_linked','original_receipt_only'].includes(v.photoIntent)||(v.photoIntent==='linked'&&(v.photoLink?.recorded!==true||v.photoLink?.shareId!==c.shareId||!uuid(v.photoLink?.childId)))))throw fail('ACCEPTANCE_SQL_UNKNOWN');
   return v;
  },
  async readGenerationAcceptance(h){const c=own(h);return invoke('website_pp_rw_read_acceptance_v1',[c.shareId,instance,c.claimToken,serviceAccountRef]);},
  async recordOutcome(h,reason,sqlState=null){
   const c=own(h),allowed=['TEXT_FORMAT_EXHAUSTED','WORLD_ASSOCIATION_MISMATCH','CONTEXT_CHECK_REQUIRED','PROVIDER_OUTCOME_UNKNOWN','GENERATION_REFUSED','TECHNICAL_ACCEPTANCE_FAILED','GENERATION_RESULT_CONFLICT'];
   if(!allowed.includes(reason)||(reason==='TECHNICAL_ACCEPTANCE_FAILED'&&!KNOWN_ROLLBACK_SQLSTATES.has(sqlState))||(reason==='GENERATION_RESULT_CONFLICT'&&sqlState!=='P7C01')||(!['TECHNICAL_ACCEPTANCE_FAILED','GENERATION_RESULT_CONFLICT'].includes(reason)&&sqlState!==null))throw fail('RW_OUTCOME_INVALID');
   const v=await invoke('website_pp_rw_record_outcome_v1',[c.shareId,instance,c.claimToken,serviceAccountRef,...tuple,reason,sqlState]);
   if(v?.recorded!==true||typeof v.persisted!=='boolean'||typeof v.phase!=='string'||typeof v.reason!=='string'||typeof v.persistence!=='string')throw fail('RW_OUTCOME_PERSISTENCE_UNKNOWN');return v;
  },
  async finishPhoto(h,allowText=false){const c=own(h);return finishPhotoSettlement(query,[c.shareId,instance,c.claimToken,serviceAccountRef],allowText);},
  async beginDispatch(h,sendToken){const c=own(h);if(!uuid(sendToken))throw fail('RW_SEND_TOKEN_REQUIRED');return invoke('website_pp_rw_dispatch_v1',[c.shareId,instance,c.claimToken,serviceAccountRef,...tuple,sendToken]);},
  async noteSdk(h,event){const c=own(h);if(event?.operationId!==c.shareId||!uuid(event.attemptId)||!Number.isInteger(event.ordinal)||event.ordinal<1||event.ordinal>64||typeof event.submittedAt!=='string'||!Number.isFinite(Date.parse(event.submittedAt)))throw fail('RW_ORIGINAL_SDK_OBSERVATION_REQUIRED');const v=await invoke('website_pp_rw_sdk_invoked_v1',[c.shareId,instance,c.claimToken,event.attemptId,event.ordinal,event.submittedAt]);if(v?.recorded!==true)throw fail('RW_SDK_TIME_BOOKKEEPING_UNKNOWN');return v;},
  async result(h){const c=own(h),v=await invoke('website_pp_rw_result_v1',[c.shareId,instance,c.claimToken]);if(v?.recorded!==true)throw fail('RW_RESULT_BOOKKEEPING_UNKNOWN');return v;},
  cancel:h=>record('website_pp_rw_cancel_v1',h,'knownNotSubmitted'),
  releaseUnsubmitted:async(h,reason='RW_RELEASE_UNSUBMITTED')=>{const c=own(h);const code=(typeof reason==='string'&&reason.trim())?reason.trim().slice(0,80):'RW_RELEASE_UNSUBMITTED';const v=await invoke('website_pp_rw_release_v1',[c.shareId,instance,c.claimToken,code]);if(v?.recorded!==true||v.knownNotSubmitted!==true)throw fail('RW_SCHEDULE_BOOKKEEPING_UNKNOWN');return Object.freeze({recorded:true,knownNotSubmitted:true,reason_code:code});},
  holdUnknown:h=>record('website_pp_rw_hold_v1',h,'unknownPreserved'),
  async noteVerifiedPrivateArrival(peerRef,eventRef){
   if(closed)throw fail('RW_SCHEDULE_CLOSED');if(typeof peerRef!=='string'||!peerRef||peerRef.length>255||typeof eventRef!=='string'||!eventRef||eventRef.length>255)throw fail('RW_ARRIVAL_METADATA_REQUIRED');
   const v=await invoke('website_pp_rw_note_inbound_v1',[serviceAccountRef,peerRef,eventRef]);if(v?.recorded!==true)throw fail('RW_SCHEDULE_BOOKKEEPING_UNKNOWN');return Object.freeze({recorded:true});
  },
  inspect:()=>Object.freeze({closed,instance}),close(){closed=true;}
 });owners.add(store);return store;
}
module.exports={createRwScheduleStore,isRwScheduleStore:x=>owners.has(x)};
