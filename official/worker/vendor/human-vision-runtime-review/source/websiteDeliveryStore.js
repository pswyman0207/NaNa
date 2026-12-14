'use strict';
function createDeliveryStore({query,scope,channel='website',bindingId=null,bindingVersion=null,actor,quota,appearanceRuntime,appearanceInput}={}){
 const failure=code=>Object.assign(Error(code),{code});
 if(quota?.kind!=='isolated_runtime_quota_v1'||quota.ready!==true||typeof quota.captureDispatch!=='function'||typeof quota.settle!=='function')throw failure('QUOTA_UNAVAILABLE');
 if(!appearanceRuntime||!appearanceInput)throw failure('APPEARANCE_RUNTIME_UNAVAILABLE');appearanceRuntime.assertInput(appearanceInput);
 const p=[scope.characterId,scope.epoch,scope.configVersion,scope.approvedMemoryVersion,scope.profileVersion],instance=quota.instance;
 async function state(name,args,withInput=true){if(withInput)appearanceRuntime.assertInput(appearanceInput);const result=await query('select local_sandbox.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+(withInput?', $'+(args.length+1)+'::jsonb':'')+') as state',withInput?[...args,JSON.stringify(appearanceInput)]:args);return appearanceRuntime.afterCommit(result);}
 const read=(id,kind)=>state('website_read_appearance_delivery_operation',[...p,id,kind,channel,bindingId,bindingVersion,instance]);
 return Object.freeze({
  begin:(id,kind,message)=>state('website_begin_appearance_delivery_operation',[...p,id,kind,JSON.stringify(message),channel,bindingId,bindingVersion,instance]),
  read,
  storeGeneration:(id,kind,token,parts,media,failed)=>state('website_store_appearance_delivery_generation',[...p,id,kind,token,parts===null?null:JSON.stringify(parts),media===null?null:JSON.stringify(media),failed,instance]),
  storeDiagnostic:(id,kind,token,d)=>state('website_store_appearance_delivery_diagnostic',[...p,id,kind,token,JSON.stringify(d),instance]),
  readDiagnostic:async(id,kind)=>(await read(id,kind)).generationDiagnostic,
  beginDispatch:async(id,kind,token)=>{const r=await state('website_begin_appearance_dispatch',[...p,id,kind,token,instance]);return r.action==='dispatch'?{...r,capability:quota.captureDispatch({actor,channel,query:channel==='website_wa'?query:undefined},r)}:r;},
  finish:async(cap,receipt)=>quota.settle(cap,receipt),
  cancel:(id,kind)=>state('website_cancel_appearance_delivery_operation',[id,kind,instance],false)
 });
}
module.exports={createDeliveryStore};
