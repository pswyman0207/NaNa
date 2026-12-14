'use strict';
const fs=require('node:fs');
const path=require('node:path');
const DIR=path.join(process.env.ProgramData||'C:\\ProgramData','NANA','StandaloneWA');
const LOG=path.join(DIR,'proactive-rewrite-runtime.log');
const START_EXIT_LOG=path.join(DIR,'standalone-start-exit.log');

function macauNow(){
  const t=new Date(Date.now()+8*3600*1000);
  const p=n=>String(n).padStart(2,'0');
  return t.getUTCFullYear()+'-'+p(t.getUTCMonth()+1)+'-'+p(t.getUTCDate())+' '+p(t.getUTCHours())+':'+p(t.getUTCMinutes())+':'+p(t.getUTCSeconds())+' Asia/Macau';
}

function sanitizeFields(fields){
  const row={};
  if(!fields||typeof fields!=='object')return row;
  for(const [k,v] of Object.entries(fields)){
    if(v===undefined)continue;
    if(typeof v==='string'&&v.length>240)row[k]=v.slice(0,240);
    else if(typeof v==='number'||typeof v==='boolean'||v===null)row[k]=v;
    else if(typeof v==='string')row[k]=v;
    else try{row[k]=JSON.stringify(v).slice(0,240);}catch{row[k]='[unprintable]';}
  }
  return row;
}

function appendSync(file,row){
  try{
    try{fs.mkdirSync(DIR,{recursive:true});}catch{}
    fs.appendFileSync(file,JSON.stringify(row)+'\n','utf8');
  }catch{}
}

function rwDurableLog(event,fields={}){
  const row={at:new Date().toISOString(),at_macau:macauNow(),event,...sanitizeFields(fields)};
  appendSync(LOG,row);
  if(typeof event==='string'&&(event==='exit'||event.startsWith('start_')||event.startsWith('exit_'))){
    appendSync(START_EXIT_LOG,row);
  }
  try{process.stdout.write(JSON.stringify({event:'RW_DURABLE',name:event,at:row.at})+'\n');}catch{}
}

function startStage(stage,fields={}){
  rwDurableLog('start_stage',{stage,...fields});
}

function startExit(reason,fields={}){
  rwDurableLog('exit',{reason,...fields});
}

module.exports={rwDurableLog,startStage,startExit,LOG_PATH:LOG,START_EXIT_LOG_PATH:START_EXIT_LOG,macauNow};