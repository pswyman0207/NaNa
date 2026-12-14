'use strict';
// One-shot: clear Dec3 stuck photo intents + plant a fresh 2601 user photo inbound for capability verify.
const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const markerDir=path.join(process.env.ProgramData||'C:\\ProgramData','NANA','StandaloneWA','agent-once');
const marker=path.join(markerDir,'clear-and-inject-2601.json');
const done=path.join(markerDir,'clear-and-inject-2601.done.json');
function run(){
  if(!fs.existsSync(marker) || fs.existsSync(done)) return {skipped:true};
  let cfg={}; try{cfg=JSON.parse(fs.readFileSync(marker,'utf8'));}catch{cfg={};}
  const dbPath=path.join(process.env.ProgramData||'C:\\ProgramData','NANA','StandaloneWA','fresh-wa-queue.sqlite');
  const d=new DatabaseSync(dbPath);
  const out={at:new Date().toISOString(),actions:[]};
  d.exec('BEGIN IMMEDIATE');
  try{
    const stuck=['eb10fa2e-ca42-8490-a89f-81571fa6b252','f8ad2a95-8943-8a53-88d6-418fd6acf398','5e97d81f-7056-89bb-988d-19b312ba4f7b'];
    for(const op of stuck){
      const row=d.prepare('select phase from requests where op=?').get(op);
      if(row && (row.phase==='submit_intent'||row.phase==='send_intent')){
        d.prepare('update requests set phase=? where op=? and phase=?').run('failed',op,row.phase);
        out.actions.push({clear:op.slice(0,8),from:row.phase});
      }
    }
    const templateOp='9736bac5-42e3-8359-a219-9c42dc52f457';
    const tpl=d.prepare('select * from fresh_wa_inbox where operation=?').get(templateOp);
    if(!tpl) throw new Error('template missing');
    const op=crypto.randomUUID();
    const inbound='sdk-key-v1:'+crypto.randomBytes(32).toString('hex');
    const ev=JSON.parse(tpl.original_event);
    ev.text = (cfg.text && String(cfg.text).trim()) || '比我見下你';
    // Keep peer/service from template; do not print phone.
    d.prepare(`insert into fresh_wa_inbox(operation,account,inbound,binding,original_event,phase)
      values(?,?,?,?,?,?)`).run(op, tpl.account, inbound, tpl.binding, JSON.stringify(ev), 'received');
    out.actions.push({inject:op.slice(0,8),phase:'received',text:ev.text});
    d.exec('COMMIT');
  }catch(e){
    try{d.exec('ROLLBACK');}catch{}
    out.error=String(e&&e.message||e);
    try{fs.writeFileSync(done,JSON.stringify(out,null,2));}catch{}
    throw e;
  }
  try{
    if(!fs.existsSync(markerDir)) fs.mkdirSync(markerDir,{recursive:true});
    fs.writeFileSync(done,JSON.stringify(out,null,2));
    try{fs.unlinkSync(marker);}catch{}
  }catch{}
  console.log('AGENT_ONCE_REPAIR', JSON.stringify(out));
  return out;
}
module.exports={run};
try{run();}catch(e){console.log('AGENT_ONCE_REPAIR_FAIL', e&&e.message||e);}
