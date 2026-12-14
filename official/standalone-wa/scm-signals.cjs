'use strict';
const path = require('node:path');
const {rwDurableLog} = require('./worker/proactive/rwDurableLog.cjs');
const {spawn} = require('node:child_process');
const {createInterface} = require('node:readline');

async function openScmSignals(names) {
  const helper = spawn('C:/ComfyUI_windows_portable/python_embeded/python.exe',
    ['-I', '-B', path.join(__dirname, 'scm-event-bridge.py')],
    {stdio:['pipe', 'pipe', 'ignore'], windowsHide:true});
  const owner = new AbortController();
  let intentional = false;
  let armed, ack;
  const pending = new Promise(resolve => { armed = resolve; });
  const acknowledged = new Promise(resolve => { ack = resolve; });
  function halt(reason) {
    if (!owner.signal.aborted) owner.abort(reason);
    armed(false);
    ack(false);
  }
  let faultRecorded = false;
  function fault(cause, fields = {}) {
    if (!faultRecorded && !owner.signal.aborted) {
      faultRecorded = true;
      try { rwDurableLog('exit_scm_channel_fault', {cause, pid:process.pid, helperPid:helper.pid, ...fields}); } catch {}
    }
    halt('STANDALONE_SCM_CHANNEL_LOST');
  }
  const exited = new Promise(resolve => helper.once('close', (code, signal) => {
    if (!intentional || code !== 0) fault('helper-exit', {exitCode:code, exitSignal:signal});
    resolve(code);
  }));
  helper.on('error', e => fault('helper-process-error', {errorCode:e?.code}));
  helper.stdin.on('error', e => fault('helper-input-error', {errorCode:e?.code}));
  createInterface({input:helper.stdout}).on('line', line => {
    if (line === 'STOP') halt('SCM_STOP');
    else if (line === 'ARMED') armed(true);
    else if (line === 'ACK') ack(true);
    else fault(line === 'FAULT' ? 'windows-event-wait-failed' : 'unexpected-helper-output');
  });
  helper.stdin.write(JSON.stringify(names) + '\n');
  const timer = setTimeout(() => fault('arm-timeout'), 10000);
  try { await pending; } finally { clearTimeout(timer); }
  return {
    signal:owner.signal,
    fail: () => fault('runtime-notified'),
    async ready() {
      if (owner.signal.aborted) return false;
      helper.stdin.write('READY\n');
      const timeout = setTimeout(() => fault('ready-timeout'), 5000);
      try { return await acknowledged && !owner.signal.aborted; } finally { clearTimeout(timeout); }
    },
    async close() {
      intentional = true;
      helper.stdin.end();
      if ((await exited) !== 0) throw Error('STANDALONE_SCM_CHANNEL_LOST');
    }
  };
}

// start resolves only after the SDK has published ingress readiness and verified ownership.
async function serveUntilStop(control, start) {
  let session;
  const {signal} = control;
  try {
    if (!signal.aborted) session = await start(signal);
    if (session && !signal.aborted && await control.ready() && !signal.aborted) {
      await new Promise(resolve => signal.addEventListener('abort', resolve, {once:true}));
    }
    if (signal.reason !== 'SCM_STOP') throw Error('STANDALONE_SCM_CHANNEL_LOST');
  } finally {
    try { await session?.close(); } finally { await control.close(); }
  }
}
module.exports = {openScmSignals, serveUntilStop};
