'use strict';
const {releaseId}=require('./runtimeObservability.cjs');
const D=require('./pgSafeDiagnostics.cjs');
// step2-error-taxonomy 20261113: ONE shared error taxonomy + ONE safe logger for the public WA worker.
// kind: 'busy'    retryable contention; the statement was rolled back (55P03 lock_not_available incl. VISION_ENGINE_UNAVAILABLE /
//                 lock_timeout, 40001 serialization, 40P01 deadlock, *_BUSY / VISION_ENGINE_UNAVAILABLE codes)
//       'held'    a deliberate hold (HUMAN_REPLY_UNKNOWN_HELD, GENERATED_PRIOR_SUBMISSION_HELD, any *_HELD). Never retry like busy.
//       'unknown' ONLY when the outcome is truly unconfirmed (commit/rollback not confirmed, execution unknown).
//       'failed'  everything else (a real failure with a known outcome).
// Safe fields only: never message bodies, phones, emails, secrets or full UUIDs (UUIDs are cut to 8-char prefixes).
const BUSY_SQLSTATES=new Set(['55P03','40001','40P01']);
const BUSY_CODES=new Set(['VISION_ENGINE_UNAVAILABLE','WA_SERVICE_BUSY','HUMAN_REPLY_BUSY','GENERATED_RESOURCE_BUSY','MEDIA_QUEUE_BUSY','WA_REAL_TRANSPORT_BUSY']);
const CODE_RE=/^[A-Za-z0-9_]{1,80}$/,SQLSTATE_RE=/^[0-9A-Z]{5}$/,UPPER_CODE_RE=/^[A-Z][A-Z0-9_]{2,79}$/,STAGE_RE=/^(connect|begin|role|execute|commit|committed|release)$/;
const str=v=>typeof v==='string'?v:null;
const prefix8=s=>typeof s==='string'&&s.length>8?s.slice(0,8):s;
// PG message: our own RAISE messages are UPPER_SNAKE codes and pass as-is; anything else is redacted and truncated.
function safeText(v,max=160){
 if(typeof v!=='string'||!v)return null;
 if(UPPER_CODE_RE.test(v))return v;
 const UUID=/\b([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
 const clean=t=>t.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,'[email]')
  .replace(/https?:\/\/\S+/gi,'[url]')
  .replace(/[A-Za-z]:\\[^\s'"]*/g,'[path]')
  .replace(/"[^"]*"/g,'"…"').replace(/'[^']*'/g,"'…'")
  .replace(/\+?\d[\d\s-]{5,}\d/g,'[num]')
  .replace(/[A-Za-z0-9+/_=-]{40,}/g,'[blob]');
 // UUIDs -> 8-char prefix; every other segment is cleaned (so the kept prefix is not itself redacted as a number).
 let s='',last=0,m;UUID.lastIndex=0;while((m=UUID.exec(v))){s+=clean(v.slice(last,m.index))+m[1]+'…';last=m.index+m[0].length;}s+=clean(v.slice(last));
 return s.length>max?s.slice(0,max)+'…':s;
}
function isPgServerError(e){return Boolean(e&&typeof e==='object'&&typeof e.severity==='string'&&typeof e.code==='string'&&SQLSTATE_RE.test(e.code));}
// Raw PG error -> safe message. Used by PgAuthority BEFORE it builds its own error object.
function pgMessageOf(e){return isPgServerError(e)?safeText(e.message):null;}
function sqlStateOf(e){const s=str(e?.sqlState)||(isPgServerError(e)?e.code:null)||(typeof e?.code==='string'&&SQLSTATE_RE.test(e.code)?e.code:null);return s&&SQLSTATE_RE.test(s)?s:null;}
function classify(e){
 const code=str(e?.code),sqlState=sqlStateOf(e),msg=str(e?.pgMessage)||(isPgServerError(e)?e.message:null)||null;
 const txt=[code,msg].filter(Boolean).join(' ');
 const outcome=str(e?.transactionOutcome),execution=str(e?.execution);
 let kind;
 if(/(^|[^A-Z])[A-Z_]*_HELD\b/.test(txt)||/HELD$/.test(code||''))kind='held';
 else if(outcome==='unknown'||execution==='unknown'||code==='WA_PG_OUTCOME_UNKNOWN')kind='unknown';
 else if((sqlState&&BUSY_SQLSTATES.has(sqlState))||(code&&BUSY_CODES.has(code))||(msg&&BUSY_CODES.has(msg)))kind='busy';
 else kind='failed';
 return Object.freeze({kind,retryable:kind==='busy',code:code&&CODE_RE.test(code)?code:null,sqlState,pgMessage:safeText(msg),pgStage:STAGE_RE.test(str(e?.stage)||'')?e.stage:null,transactionOutcome:outcome==='rolled_back'||outcome==='unknown'?outcome:null,execution:['not_started','unknown','completed'].includes(execution)?execution:null});
}
const isBusy=e=>classify(e).kind==='busy',isHeld=e=>classify(e).kind==='held';
function errorClassOf(e){if(e===null)return 'null';if(e===undefined)return 'undefined';if(typeof e!=='object'&&typeof e!=='function')return typeof e;const n=e?.constructor?.name;return typeof n==='string'&&/^[A-Za-z]{1,40}$/.test(n)?n:'object';}
// Safe log fields for ANY caught value. Free-form JS messages are NOT logged (they can quote user text); only codes/classes.
function safeErrorFields(e){
 const c=classify(e);
 return{...D.safeDiagnosticFields(e),kind:c.kind,retryable:c.retryable,releaseId:releaseId(),errorClass:errorClassOf(e),code:c.code,sqlState:c.sqlState,pgMessage:c.pgMessage,pgStage:c.pgStage,transactionOutcome:c.transactionOutcome,execution:c.execution,
  errno:typeof e?.errno==='number'?e.errno:null,syscall:typeof e?.syscall==='string'&&/^[a-z_]{1,30}$/.test(e.syscall)?e.syscall:null,
  constantMessage:typeof e?.message==='string'&&UPPER_CODE_RE.test(e.message)?e.message:null};
}
// Rate-limited per site so a hot path can never flood the log: 30 lines / site / 10 min, then one suppressed summary.
const WINDOW_MS=600000,PER_SITE=30,sites=new Map();let dropped=0;
function write(o){try{process.stdout.write(JSON.stringify(o)+'\n');return true;}catch(e2){dropped++;return false;}}
function logCaught(site,e,extra){
 try{
  const now=Date.now();let s=sites.get(site);if(!s||now-s.start>WINDOW_MS){if(s&&s.suppressed)write({event:'WORKER_CAUGHT_ERROR_SUPPRESSED',site,suppressed:s.suppressed,windowMs:WINDOW_MS});s={start:now,n:0,suppressed:0};sites.set(site,s);}
  if(s.n>=PER_SITE){s.suppressed++;return undefined;}s.n++;
  const fields=safeErrorFields(e),add={};
  if(extra&&typeof extra==='object')for(const [k,v] of Object.entries(extra)){if(!['pgTable','pgConstraint','queryOperation'].includes(k)&&/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(k)&&(typeof v==='number'||typeof v==='boolean'||v===null||typeof v==='string'))add[k]=typeof v==='string'?(UPPER_CODE_RE.test(v)||/^[a-z_]{1,40}$/.test(v)?v:prefix8(safeText(v,60))):v;}
  write({event:'WORKER_CAUGHT_ERROR',site:String(site).slice(0,120),...fields,...add,atUtc:new Date(now).toISOString()});
 }catch(e3){dropped++;}
 return undefined;
}
const inspectLogger=()=>({dropped,sites:sites.size});
module.exports={classify,isBusy,isHeld,safeErrorFields,safeText,pgMessageOf,sqlStateOf,logCaught,prefix8,inspectLogger,BUSY_SQLSTATES};
