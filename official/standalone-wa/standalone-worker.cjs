'use strict';
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const {startStage,startExit}=require('./worker/proactive/rwDurableLog.cjs');

// One protected empty leaf per authorized diagnostic run.
let diagnosticFd;
let records = 0;
let written = 0;
let stage = 'entry';
let initiatingStage;
let cleanupFailure;

function diagnosticReason(error) {
  if (stage !== 'website' && initiatingStage !== 'website') return 'stage-failed';
  for (const frame of String(error?.stack || '').split('\n').slice(1)) {
    const site = /(?:website-entry|wa-session|native-session-lease|local-text|bound-text|route)\.cjs:(\d{1,5}):\d+/.exec(frame);
    if (!site) continue;
    const file = site[0].split('.')[0];
    const reason = ['SDK_PROFILE_ACCESS','SDK_CHROME_LAUNCH','SDK_LINK_REQUIRED','SDK_AUTH_FAILED','SDK_DISCONNECTED','SDK_INIT_FAILED'].includes(error?.message) ? error.message : 'AT';
    return reason+'-'+file+'-'+site[1];
  }
  return 'website-unknown';
}

function endDiagnostic() {
  const fd = diagnosticFd;
  diagnosticFd = undefined;
  if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
}

function beginDiagnostic() {
  try {
    if (__dirname.toLowerCase() !== 'c:\\program files\\nana\\standalonewa') return;
    const file = path.join(__dirname, 'ROW543-worker-stages.log');
    const leaf = fs.lstatSync(file, {bigint:true});
    if (!leaf.isFile() || leaf.isSymbolicLink()) return;
    diagnosticFd = fs.openSync(file, fs.constants.O_WRONLY);
    const actual = fs.fstatSync(diagnosticFd, {bigint:true});
    if (!actual.isFile() || actual.nlink !== 1n || actual.size !== 0n ||
        actual.ino !== leaf.ino || actual.dev !== leaf.dev) endDiagnostic();
  } catch { endDiagnostic(); }
}

function record(outcome, label, detail = '') {
  try {
    if (outcome === 'failed') startExit(String(detail||'stage-failed').replace(/^\s*reason=\s*/,'').trim()||'stage-failed',{stage:label,pid:process.pid});
    else startStage(label,{outcome,pid:process.pid});
  } catch {}
  if (diagnosticFd === undefined) return;
  try {
    const line = outcome + ' stage=' + label + ' pid=' + process.pid + detail + '\n';
    const size = Buffer.byteLength(line, 'ascii');
    if (size > 96 || records >= (outcome === 'failed' ? 12 : 11) ||
        fs.fstatSync(diagnosticFd).size !== written) { endDiagnostic(); return; }
    records++;
    if (fs.writeSync(diagnosticFd, line, null, 'ascii') !== size) endDiagnostic();
    else written += size;
  } catch { endDiagnostic(); }
}

// Verification happens before opening any DB or browser. This protocol binds a
// live child to its Windows owner. It does not itself grant database access.
async function main() {
  beginDiagnostic();
  try{startStage('entry',{pid:process.pid});}catch{}
  record('entered', stage);
  stage = 'stdin-parse';
  const bytes = fs.readFileSync(0);
  if (!bytes.length || bytes.length > 16384) throw Error('STANDALONE_ENROLLMENT_MISSING');
  const {identity:frame,database,signals,producer} = JSON.parse(bytes);
  bytes.fill(0);
  record('ok', stage);
  stage = 'parent';
  if (frame.workerPid !== process.pid || frame.hostPid !== process.ppid) throw Error('STANDALONE_PARENT_MISMATCH');
  record('ok', stage);
  stage = 'os-verify';
  const result = spawnSync('C:/ComfyUI_windows_portable/python_embeded/python.exe',
    ['-I', '-B', path.join(__dirname,'service-host.py'), '--verify-parent'],
    {input:JSON.stringify(frame), encoding:'utf8', timeout:10000, windowsHide:true});
  if (result.status !== 0 || result.stdout.trim() !== 'STANDALONE_CHILD_VERIFIED') {
    throw Error('STANDALONE_OS_VERIFICATION_FAILED');
  }
  record('ok', stage);
  stage = 'enrollment';
  require('./host-enrollment.cjs').accept(frame,producer);
  const birth = frame.workerCreation;
  record('ok', stage, typeof birth === 'string' && /^[0-9]{1,20}$/.test(birth) ? ' birth=' + birth : '');
  console.log(JSON.stringify({event:'STANDALONE_CHILD_VERIFIED',hostPid:frame.hostPid,
    workerPid:process.pid,workerCreation:frame.workerCreation}));
  // Do not open the linked-device profile without a scoped transport connection.
  stage = 'db-handoff';
  if(!database)throw Error('STANDALONE_DB_HANDOFF_UNAVAILABLE');
  record('ok', stage);
  stage = 'signals';
  const {openScmSignals,serveUntilStop}=require('./scm-signals.cjs');
  const control=await openScmSignals(signals);
  record('ok', stage);
  stage = 'serve';
  await serveUntilStop(control, async signal=>{
    if(signal.aborted)return {close:async()=>{}};
    stage = 'descriptor-pins';
    const sha=bytes=>require('node:crypto').createHash('sha256').update(bytes).digest('hex');
    const indexBytes=fs.readFileSync(path.join(__dirname,'source-pins.json'));
    if(sha(indexBytes)!=='d46964366344349409e1d23c40d5d3d2fca27b92f041a1320df27346f4694d6d')throw Error('STANDALONE_DESCRIPTOR_PINS_CHANGED');
    const pins=JSON.parse(indexBytes);
    const readerName='standalone-descriptor-reader.cjs';
    if(sha(fs.readFileSync(path.join(__dirname,readerName)))!==pins[readerName])
      throw Error('STANDALONE_DESCRIPTOR_READER_CHANGED');
    stage = 'descriptor-read';
    const descriptor=require('./standalone-descriptor-reader.cjs').readDescriptor(__dirname,'standalone-config.json',pins);
    record('ok', stage);
    stage = 'transport-store';
    const {openTransportStore}=require('./transport-store.cjs');
    const store=await openTransportStore(database,control.fail);
    record('ok', stage);
    let runtime,session;
    async function close(){
      try {
        try {await session?.close();} catch(error){cleanupFailure='session';throw error;}
      } finally {
        try {
          try {await runtime?.close();} catch(error){cleanupFailure='runtime';throw error;}
        } finally {
          try {await store.close();} catch(error){cleanupFailure='store';throw error;}
        }
      }
    }
    try {
      if (signal.aborted) return {close};
      console.log('STANDALONE_SCOPED_DB_VERIFIED');
      stage = 'runtime';
      const {openConfiguredStandalone}=require('./protected-photo-composition.cjs');
      runtime=await openConfiguredStandalone({store,signal,identity:frame,descriptor});
      record('ok', stage);
      stage = 'website';
      if (!signal.aborted) {
        session=await require('./website-entry.cjs').connectWebsite({
          ...runtime, verifiedStore:store, signal, onLost:control.fail
        });
        record('ok', stage);
      }
      stage = 'serve';
      return {close};
    } catch(error){initiatingStage=stage;await close();throw error;}
  });
}
main().then(()=>{ try{startStage('worker-main-resolved',{pid:process.pid});}catch{} endDiagnostic(); }, error=>{
  record('failed', initiatingStage || stage, cleanupFailure ? ' cleanup=' + cleanupFailure : ' reason=' + diagnosticReason(error));
  try{startExit(diagnosticReason(error),{stage:initiatingStage||stage,pid:process.pid,message:(error&&error.message)||'STANDALONE_START_FAILED'});}catch{}
  endDiagnostic();
  console.error(/^STANDALONE_[A-Z_]+$/.test(error.message)?error.message:'STANDALONE_START_FAILED');
  process.exitCode=2;
});
