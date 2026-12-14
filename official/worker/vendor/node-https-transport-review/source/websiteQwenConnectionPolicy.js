'use strict';
const {isIP}=require('node:net');
const fail=()=>{throw Object.assign(Error('LOCAL_QWEN_CONFIG_UNVERIFIED'),{code:'LOCAL_QWEN_CONFIG_UNVERIFIED'});},policies=new WeakSet(),approvals=new WeakSet(),transports=new WeakSet();
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const text=x=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.isWellFormed();
function createSyntheticHttpApproval(path){if(typeof path!=='string'||!/^\/__synthetic__\/[a-z-]+$/.test(path))fail();const a=Object.freeze({kind:'synthetic_fixture_only',origin:'https://example.invalid/redacted',path});approvals.add(a);return a;}
function createSyntheticTransport(fetch){if(typeof fetch!=='function'||fetch===globalThis.fetch)fail();const t=Object.freeze({kind:'synthetic_mock_transport',fetch});transports.add(t);return t;}
function compileConnectionPolicy(profile,{mode='production',deployment='local_node',httpApproval}={}){
 if(!exact(profile,['source','location','endpoint','apiModelId','authMode','verification','timeoutMs','capacity']))fail();
 const {source,location,endpoint,apiModelId,authMode,verification,timeoutMs,capacity}=profile;
 if(source!=='existing_local_qwen'||location!=='local_node'||deployment!=='local_node'||!['production','isolated_test'].includes(mode)||authMode!=='bearer'||!text(endpoint)||!text(apiModelId)||!exact(verification,['endpoint','model','auth','tls'])||typeof verification.tls!=='boolean'||!['endpoint','model','auth'].every(k=>verification[k]===true)||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>120000||!exact(capacity,['maxConcurrentTurns','maxQueuedTurns'])||capacity.maxConcurrentTurns!==1||capacity.maxQueuedTurns!==0)fail();
 let u;try{u=new URL(endpoint);}catch{fail();}
 const hostname=u.hostname.replace(/^\[|\]$/g,''),a=hostname.split('.').map(Number),local=isIP(hostname)===6?hostname==='::1':isIP(hostname)===4&&(a[0]===127||a[0]===10||a[0]===172&&a[1]>=16&&a[1]<=31||a[0]===192&&a[1]===168);
 if(!local||u.href!==endpoint||u.username||u.password||u.search||u.hash||u.pathname==='/'||/%|\\/.test(endpoint))fail();
 let security;if(u.protocol==='https:'){if(verification.tls!==true||httpApproval!==undefined)fail();security='tls';}
 else if(u.protocol==='http:'&&mode==='isolated_test'&&approvals.has(httpApproval)&&u.origin===httpApproval.origin&&u.pathname===httpApproval.path){security='synthetic_http_only';}
 else fail();
 const policy=Object.freeze({provider:'qwen',endpoint:u.href,model:apiModelId,timeoutMs,security,mode,networkVerified:false,actualHttpExceptionEnabled:false});policies.add(policy);return policy;
}
const native=require('./websiteNodeHttpsTransport');
function isApprovedTransport(t,p){return policies.has(p)&&(p.mode==='isolated_test'&&transports.has(t)||p.security==='tls'&&native.isNodeHttpsTransport(t)&&native.matchesNodeHttpsTarget(t,p.endpoint,p.timeoutMs));}
module.exports={isApprovedTransport,compileConnectionPolicy,createSyntheticHttpApproval,createSyntheticTransport,isConnectionPolicy:x=>policies.has(x),isSyntheticTransport:x=>transports.has(x)};
