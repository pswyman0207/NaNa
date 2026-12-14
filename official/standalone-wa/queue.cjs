'use strict';
const {DatabaseSync} = require('node:sqlite');
const {isDeepStrictEqual} = require('node:util');

function openQueue(file,{freshSdkOnly=false}={}) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS requests (
      seq INTEGER PRIMARY KEY, op TEXT NOT NULL UNIQUE, account TEXT NOT NULL, inbound TEXT NOT NULL,
      origin TEXT NOT NULL CHECK (origin IN ('requested','proactive')), recipe TEXT NOT NULL,
      phase TEXT NOT NULL DEFAULT 'queued', prompt TEXT UNIQUE, digest TEXT, message TEXT UNIQUE,
      UNIQUE(account,inbound));
    CREATE TABLE IF NOT EXISTS fresh_wa_inbox (
      operation TEXT PRIMARY KEY, account TEXT NOT NULL, inbound TEXT NOT NULL,
      binding TEXT NOT NULL, original_event TEXT NOT NULL,
      phase TEXT NOT NULL CHECK (phase IN ('received','routing','queued','delivered','unconfirmed')),
      UNIQUE(account,inbound))`);
  // The nullable extension labels only newly admitted v2 work. Old rows are never rewritten.
  if(!db.prepare('PRAGMA table_info(requests)').all().some(c=>c.name==='record_v2'))
    db.exec('ALTER TABLE requests ADD COLUMN record_v2 TEXT');
  // Persist the original verified event before the SDK ingress marks its ID as seen.
  // A duplicate delivery cannot acquire a second routing turn, even after restart.
  const insertInbound=db.prepare('INSERT INTO fresh_wa_inbox VALUES(?,?,?,?,?,\'received\') ON CONFLICT DO NOTHING');
  db.exec('CREATE TABLE IF NOT EXISTS fresh_wa_failure (operation TEXT PRIMARY KEY, stage TEXT NOT NULL, code TEXT NOT NULL, recorded_at TEXT NOT NULL)');
  const recordFailure=db.prepare("INSERT INTO fresh_wa_failure SELECT operation,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM fresh_wa_inbox WHERE operation=? AND phase='routing' ON CONFLICT(operation) DO NOTHING");
  const readInbound=db.prepare('SELECT * FROM fresh_wa_inbox WHERE operation=?');
  const claimInbound=db.prepare("UPDATE fresh_wa_inbox SET phase='routing' WHERE operation=? AND phase='received'");
  const finishInbound=db.prepare("UPDATE fresh_wa_inbox SET phase=? WHERE operation=? AND phase='routing'");
  function retainInbound(event,context) {
    const {operationId,account,scope,binding}=context;
    const okSource=event.inputSource==='sdk_received'||(event.inputSource==='operator_test_v1'&&typeof event.eventRef==='string'&&event.eventRef.startsWith('operator-test-v1:'));
    if(!okSource||!['private_text','private_image'].includes(event.kind)||event.fromMe!==false||
      event.serviceAccountRef!==binding.serviceAccountRef||event.peerRef!==binding.peerRef||
      !scope.accountId||scope.accountId!==account||!operationId||!event.eventRef)throw Error('WA_INBOX_BINDING_REQUIRED');
    const identity={scope,binding};
    const original={service:event.serviceAccountRef,peer:event.peerRef,text:event.text,quote:event.replyQuote??null,...(event.kind==='private_image'?{kind:event.kind,nativeType:event.nativeType}: {})};
    const inserted=insertInbound.run(operationId,account,event.eventRef,JSON.stringify(identity),JSON.stringify(original));
    if(inserted.changes===1)return true;
    const saved=readInbound.get(operationId);
    if(!saved||saved.account!==account||saved.inbound!==event.eventRef||
      !isDeepStrictEqual(JSON.parse(saved.binding),identity)||!isDeepStrictEqual(JSON.parse(saved.original_event),original))
      throw Error('WA_INBOX_IDENTITY_CONFLICT');
    return saved.phase==='received';
  }
  const read = op => db.prepare('SELECT * FROM requests WHERE op=?').get(op);
  function enqueue(r,initial=null) {
    for (const k of ['op','account','inbound','character','recipient','outputNode','origin']) {
      if (typeof r[k] !== 'string' || !r[k]) throw Error('Incomplete reviewed request');
    }
    const positiveEpoch=typeof r.epoch==='string' ? /^[1-9]\d*$/.test(r.epoch) : Number.isSafeInteger(r.epoch) && r.epoch>0;
    if (!r.workflow || typeof r.workflow !== 'object' || !positiveEpoch) throw Error('Invalid recipe');
    db.exec('BEGIN IMMEDIATE');
    try {
      const inbound=readInbound.get(r.op);
      if(freshSdkOnly&&(inbound?.account!==r.account||inbound?.inbound!==r.inbound||inbound?.phase!=='routing')) throw Error('WA_FRESH_INBOUND_REQUIRED');
      if(freshSdkOnly && (!initial || initial.version!=='nana_photo_execution_record_v2' ||
        initial.op!==r.op || initial.account!==r.account || initial.inbound!==r.inbound || initial.phase!=='decision'))
        throw Error('ORIGINAL_DECISION_RECORD_REQUIRED');
      db.prepare('INSERT INTO requests(op,account,inbound,origin,recipe,record_v2) VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING')
        .run(r.op,r.account,r.inbound,r.origin,JSON.stringify(r),initial?JSON.stringify(initial):null);
      const job=read(r.op);
      if(!job||!isDeepStrictEqual(JSON.parse(job.recipe),r)||(freshSdkOnly&&(job.phase!=='queued'||job.record_v2!==JSON.stringify(initial))))throw Error('Conflicting inbound or operation identity');
      if(freshSdkOnly&&finishInbound.run('queued',r.op).changes!==1)throw Error('WA_INBOX_HANDOFF_FAILED');
      db.exec('COMMIT');
      return job;
    } catch(error){if(db.isTransaction)db.exec('ROLLBACK');throw error;}
  }
  // A single SQL statement claims one fresh request. Unknown jobs and age never filter the next request.
  const admitted=freshSdkOnly?"record_v2 IS NOT NULL AND EXISTS(SELECT 1 FROM fresh_wa_inbox i WHERE i.operation=requests.op AND i.account=requests.account AND i.inbound=requests.inbound AND i.phase='queued')":"1";
  const claim=db.prepare(`UPDATE requests SET phase='submit_intent' WHERE seq=(
    SELECT seq FROM requests WHERE phase='queued' AND ${admitted} ORDER BY CASE origin WHEN 'requested' THEN 0 ELSE 1 END,seq LIMIT 1)
    AND phase='queued' RETURNING *`);
  function move(op,from,to,fields={}) {
    const {prompt=null,digest=null,message=null}=fields;
    return db.prepare(`UPDATE requests SET phase=?,prompt=coalesce(?,prompt),
      digest=coalesce(?,digest),message=coalesce(?,message) WHERE op=? AND phase=? RETURNING *`)
      .get(to,prompt,digest,message,op,from);
  }
  function advanceRecord(r,old,next){
    return db.prepare('UPDATE requests SET record_v2=? WHERE op=? AND account=? AND inbound=? AND record_v2=?')
      .run(JSON.stringify(next),r.op,r.account,r.inbound,JSON.stringify(old)).changes===1;
  }
  // Land a completed proactive Comfy output into fresh-wa-queue at requests.phase=output
  // with record_v2.phase=output so native reviewOutput / reviewFreshOutput can read it.
  // Does not touch fresh_wa_inbox (no inbound forge). Never uses phase=queued (claim skips it).
  function plantProactiveOutput(r, record) {
    if (typeof r?.op !== 'string' || !r.op || typeof r.account !== 'string' || !r.account ||
        typeof r.inbound !== 'string' || !r.inbound || r.origin !== 'proactive')
      throw Error('PROACTIVE_QUEUE_ORIGIN_REQUIRED');
    if (!record || record.version !== 'nana_photo_execution_record_v2' || record.phase !== 'output' ||
        record.op !== r.op || record.account !== r.account || record.inbound !== r.inbound)
      throw Error('PROACTIVE_OUTPUT_RECORD_REQUIRED');
    for (const k of ['character', 'recipient', 'outputNode']) {
      if (typeof r[k] !== 'string' || !r[k]) throw Error('Incomplete reviewed request');
    }
    const positiveEpoch = typeof r.epoch === 'string' ? /^[1-9]\d*$/.test(r.epoch) : Number.isSafeInteger(r.epoch) && r.epoch > 0;
    if (!r.workflow || typeof r.workflow !== 'object' || !positiveEpoch) throw Error('Invalid recipe');
    const digest = typeof record.terminal?.contentHash === 'string' ? record.terminal.contentHash : null;
    const prompt = typeof record.prompt === 'string' ? record.prompt : null;
    db.exec('BEGIN IMMEDIATE');
    try {
      const inserted = db.prepare(
        `INSERT INTO requests(op,account,inbound,origin,recipe,phase,prompt,digest,record_v2)
         VALUES(?,?,?,?,?,'output',?,?,?) ON CONFLICT DO NOTHING`
      ).run(r.op, r.account, r.inbound, r.origin, JSON.stringify(r), prompt, digest, JSON.stringify(record));
      const job = read(r.op);
      if (!job || job.origin !== 'proactive' || !isDeepStrictEqual(JSON.parse(job.recipe), r))
        throw Error('PROACTIVE_QUEUE_PLANT_CONFLICT');
      if (inserted.changes === 1) {
        if (job.phase !== 'output' || job.record_v2 !== JSON.stringify(record))
          throw Error('PROACTIVE_QUEUE_PLANT_CONFLICT');
      } else {
        const existing = JSON.parse(job.record_v2 ?? 'null');
        if (job.phase !== 'output' || !existing || existing.phase !== 'output' ||
            existing.prompt !== record.prompt ||
            existing.terminal?.contentHash !== record.terminal?.contentHash)
          throw Error('PROACTIVE_QUEUE_PLANT_CONFLICT');
      }
      db.exec('COMMIT');
      return job;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }
  return {freshSdkOnly,enqueue,read,plantProactiveOutput,retainedFor(op){
    const row=readInbound.get(op);
    if(row?.phase!=='routing')return null;
    const original=JSON.parse(row.original_event);
    return {durableText:true,operationId:op,...JSON.parse(row.binding),event:{eventRef:row.inbound,text:original.text,replyQuote:original.quote}};
  },advanceRecord,claim:()=>claim.get(),move,close:()=>db.close(),retainInbound,
    recordFailure(op,stage,code,photoFailure){
      const saved=recordFailure.run(stage,code,op);
      if(saved.changes===1 && photoFailure){
        try{
          db.exec('CREATE TABLE IF NOT EXISTS fresh_wa_photo_failure_detail (operation TEXT PRIMARY KEY, detail TEXT NOT NULL)');
          db.prepare('INSERT INTO fresh_wa_photo_failure_detail(operation,detail) VALUES(?,?)').run(op,JSON.stringify(photoFailure));
        }catch(error){console.error('WA_PHOTO_FAILURE_DETAIL_WRITE_FAILED',error?.errcode??null);}
      }
    },
    beginInbound:op=>claimInbound.run(op).changes===1,
    finishInbound(op,phase){
      if(!['queued','delivered','unconfirmed'].includes(phase)||finishInbound.run(phase,op).changes!==1)
        throw Error('WA_INBOX_OUTCOME_UNCONFIRMED');
    },
    hasWaiting:()=>!!db.prepare(`SELECT 1 FROM requests WHERE phase='queued' AND ${admitted} LIMIT 1`).get(),
    pending:()=>db.prepare(`SELECT op,phase FROM requests WHERE ${admitted} AND phase IN ('submit_intent','submitted','send_intent','sdk_accepted','device_accepted') ORDER BY seq`).all()};
}
module.exports={openQueue};
