"""Private owned pipe; independent same-job Comfy terminal readback. No secrets."""
import ctypes
from ctypes import wintypes
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import sys
import time
from urllib.request import build_opener, HTTPRedirectHandler, ProxyHandler


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


urlopen = build_opener(ProxyHandler({}), NoRedirect()).open

SOURCE = Path(__file__).with_name('comfy_gpu_hold.py')
hold_raw = SOURCE.read_bytes()
if hashlib.sha256(hold_raw).hexdigest() != 'c2c0b683a03b45031bec189ca095a59d856b8fc81983f28468b06d4e8700affa':
    raise RuntimeError('COMFY_HOLD_SOURCE_CHANGED')
spec = importlib.util.spec_from_file_location('website_owned_comfy_hold', SOURCE)
hold = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = hold
exec(compile(hold_raw,str(SOURCE),'exec'),hold.__dict__)
unknown_source = Path(__file__).with_name("website_unknown.py")
unknown_raw = unknown_source.read_bytes()
if hashlib.sha256(unknown_raw).hexdigest() != '0bc01850601b3a6bfbdd090537803d39947fc6c4103e637a5449223f0c1c5416':
    raise RuntimeError('COMFY_UNKNOWN_CONTRACT_CHANGED')
unknown_spec = importlib.util.spec_from_file_location("website_unknown", unknown_source)
unknown = importlib.util.module_from_spec(unknown_spec)
sys.modules[unknown_spec.name] = unknown
exec(compile(unknown_raw,str(unknown_source),'exec'),unknown.__dict__)
UUID = re.compile(r'^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$')
HASH = re.compile(r'^[a-f0-9]{64}$')


def emit(value):
    print(json.dumps(value, separators=(',', ':')), flush=True)

def acquire_error_code(error):
    if isinstance(error, hold.HoldError):
        return {
            'SIDECAR_RESOURCE_HELD': 'COMFY_LOCK_HELD',
            'SIDECAR_HOLD_IO_UNCERTAIN': 'COMFY_LOCK_IO_UNCONFIRMED',
            'SIDECAR_NATIVE_GUARD_REQUIRED': 'COMFY_LOCK_NATIVE_GUARD_REQUIRED',
        }.get(error.code, 'COMFY_LOCK_GUARD_REFUSED')
    return 'COMFY_ACQUIRE_UNCONFIRMED'


def read_json(port, route, limit=262144):
    with urlopen('http://127.0.0.1:' + str(port) + route, timeout=5) as response:
        hold.need(response.status == 200)
        data = response.read(limit + 1)
        hold.need(len(data) <= limit)
        return json.loads(data.decode('utf-8'))


def js_canonical(value):
    if isinstance(value, dict):
        # JSON.stringify enumerates integer-index keys before string keys.
        numeric = sorted((k for k in value if k.isdigit() and str(int(k)) == k and int(k) < 4294967295), key=int)
        keys = numeric + sorted(k for k in value if k not in numeric)
        return '{' + ','.join(json.dumps(k, ensure_ascii=False) + ':' + js_canonical(value[k]) for k in keys) + '}'
    if isinstance(value, list):
        return '[' + ','.join(js_canonical(v) for v in value) + ']'
    if type(value) is float:
        hold.need(__import__('math').isfinite(value) and abs(value) <= 9007199254740991)
        if value.is_integer(): return str(int(value))
        decimal = format(value, '.6f').rstrip('0').rstrip('.')
        hold.need(float(decimal) == value and abs(value) >= 0.000001)
        return decimal
    if type(value) is int: hold.need(abs(value) <= 9007199254740991)
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'), allow_nan=False)


def terminal_evidence(gid, workflow_hash, graph_hash, command):
    job_id = command.get('promptId')
    hold.need(isinstance(job_id, str) and UUID.fullmatch(job_id) and job_id == gid)
    hold.need(command.get('graphHash') == graph_hash and command.get('workflowHash') == workflow_hash)
    history = read_json(8188, '/history/' + job_id)
    job = history.get(job_id)
    hold.need(isinstance(job, dict) and job.get('status', {}).get('completed') is True)
    hold.need(job['status'].get('status_str') == 'success')
    # Comfy history includes the original submitted graph in prompt[2]. A missing
    # graph is unconfirmed; outputs alone never prove the native dispatch.
    prompt = job.get('prompt')
    hold.need(isinstance(prompt, list) and len(prompt) >= 3 and prompt[1] == job_id)
    hold.need(hashlib.sha256(js_canonical(prompt[2]).encode('utf-8')).hexdigest() == graph_hash)
    images = job.get('outputs', {}).get('8', {}).get('images')
    hold.need(isinstance(images, list) and len(images) == 1)
    image = images[0]
    filename = image.get('filename')
    hold.need(isinstance(filename, str) and re.fullmatch('NANA_WEBSITE_' + re.escape(gid) + r'_[A-Za-z0-9_-]+\.(png|jpg|jpeg)', filename))
    hold.need(image.get('type') == 'output' and image.get('subfolder', '') == '')
    with urlopen('http://127.0.0.1:8188/view?filename=' + filename + '&subfolder=&type=output', timeout=5) as response:
        hold.need(response.status == 200)
        data = response.read(5242881)
    hold.need(0 < len(data) <= 5242880 and len(data) == command.get('byteLength'))
    output_hash = hashlib.sha256(data).hexdigest()
    hold.need(output_hash == command.get('contentHash'))
    mime = 'image/png' if data[:8] == b'\x89PNG\r\n\x1a\n' else 'image/jpeg' if data[:3] == b'\xff\xd8\xff' else None
    hold.need(mime is not None and mime == command.get('mime'))
    return hold._ComfyEvidence(gid, workflow_hash, job_id, output_hash, True)


def process_identity():
    class Filetime(ctypes.Structure):
        _fields_ = [('low', wintypes.DWORD), ('high', wintypes.DWORD)]
    kernel = ctypes.WinDLL(r'C:\Windows\System32\kernel32.dll', use_last_error=True)
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    kernel.GetProcessTimes.argtypes = [wintypes.HANDLE, *([ctypes.POINTER(Filetime)] * 4)]
    values = [Filetime() for _ in range(4)]
    hold.need(kernel.GetProcessTimes(kernel.GetCurrentProcess(), *[ctypes.byref(v) for v in values]))
    return {'pid': __import__('os').getpid(), 'creationId': str((values[0].high << 32) | values[0].low)}


def wait_for_owner_witness(lease, receipt, timeout=75):
    expected = unknown.witness_record(receipt)
    path = lease.directory / unknown.WITNESS
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            hold.safe_info(path)
            with path.open("rb") as record:
                value = json.loads(record.read(4097))
            if value == expected:
                lease._check_owner(True)
                return True
        except (OSError, ValueError, hold.HoldError):
            pass
        time.sleep(0.2)
    return False



# Controller is pinned by this helper; the final native source manifest pins this helper.
controller_source=Path(__file__).with_name('gpuHandoffController.py')
controller_raw = controller_source.read_bytes()
if hashlib.sha256(controller_raw).hexdigest() != '604cf9dbbab467c4132bbcf253ce66af6528cbfe5d326ef1d070e4fadb436849':
    raise RuntimeError('COMFY_HANDOFF_CONTROLLER_SOURCE_CHANGED')
controller_spec=importlib.util.spec_from_file_location('website_gpu_handoff_controller',controller_source)
handoff=importlib.util.module_from_spec(controller_spec);sys.modules[controller_spec.name]=handoff;exec(compile(controller_raw,str(controller_source),'exec'),handoff.__dict__)
import queue
import threading
OUTPUT_LOCK=threading.Lock()
def correlated(value,request_id):
    with OUTPUT_LOCK:
        diagnostics=handoff.take_diagnostics()
        emit({**value,'requestId':request_id,**({'diagnostics':diagnostics} if diagnostics else {})})

SAFE_SETUP_CODES=frozenset(('CLIENT_ACK_BINDING', 'CLIENT_ACK_BOOT', 'CLIENT_ACK_LATE', 'CLIENT_ACK_OWNER', 'CLIENT_ACK_SCHEMA', 'CLIENT_ACK_TIME', 'CLIENT_ANCESTOR_IDENTITY', 'CLIENT_ANCESTOR_OPEN', 'CLIENT_ANCESTRY_MISSING', 'CLIENT_CANCELLED', 'CLIENT_CAPTURE_HELPER', 'CLIENT_CAPTURE_ONCE', 'CLIENT_DEADLINE', 'CLIENT_ENROLLMENT_REJECTED', 'CLIENT_ENROLLMENT_TIMEOUT', 'CLIENT_ENROLL_ONCE', 'CLIENT_NO_CAPTURE', 'CLIENT_OPEN_BINDING', 'CLIENT_ORIGINAL_ANCESTRY_CHANGED', 'CLIENT_ORIGINAL_LAUNCHER_CHANGED', 'CLIENT_OWNER_LAUNCHER_IDENTITY', 'CLIENT_OWNER_LAUNCHER_MISSING', 'CLIENT_OWNER_LAUNCHER_OPEN', 'CLIENT_OWNER_LAUNCHER_REQUIRED', 'CLIENT_OWNER_LAUNCH_CONFIG', 'CLIENT_OWNER_VENV_HOME', 'CLIENT_PRELEASE_ACK_BINDING', 'CLIENT_PRELEASE_ACK_LATE', 'CLIENT_PRELEASE_ACK_OWNER', 'CLIENT_PRELEASE_ACK_SCHEMA', 'CLIENT_PRELEASE_ACQUISITION', 'CLIENT_PRELEASE_ATTACH_CHANGED', 'CLIENT_PRELEASE_CANCELLED', 'CLIENT_PRELEASE_DEADLINE', 'CLIENT_PRELEASE_DIGEST', 'CLIENT_PRELEASE_END_CHANGED', 'CLIENT_PRELEASE_END_ONCE', 'CLIENT_PRELEASE_END_REQUEST', 'CLIENT_PRELEASE_EPISODE', 'CLIENT_PRELEASE_EXISTING_CHANGED', 'CLIENT_PRELEASE_HELPER', 'CLIENT_PRELEASE_LEAF', 'CLIENT_PRELEASE_LEASE_SCHEMA', 'CLIENT_PRELEASE_NO_LEASE_CONFLICT', 'CLIENT_PRELEASE_ONCE', 'CLIENT_PRELEASE_PUBLISH', 'CLIENT_PRELEASE_PUBLISHED_READBACK', 'CLIENT_PRELEASE_READBACK', 'CLIENT_PRELEASE_REJECTED', 'CLIENT_PRELEASE_REQUEST_CHANGED', 'CLIENT_PRELEASE_REQUIRED', 'CLIENT_PRELEASE_SCHEMA', 'CLIENT_PRELEASE_SIZE', 'CLIENT_PRELEASE_TIMEOUT', 'CLIENT_PRODUCER_BINDING', 'CLIENT_PRODUCER_SCHEMA', 'CLIENT_REQUEST_PUBLISH', 'CLIENT_REQUEST_PUBLISHED_READBACK', 'CLIENT_REQUEST_READBACK', 'CLIENT_REQUEST_SIZE', 'CLIENT_ROLE_SOURCE_CHANGED', 'CLIENT_SUP_BINDING', 'CLIENT_WITNESS_ID', 'CLIENT_WORKER_BINDING', 'CLIENT_WORKER_SCHEMA', 'COMFY_ACQUIRE_UNCONFIRMED', 'COMFY_HANDOFF_CANCELLED', 'COMFY_HANDOFF_ENROLLMENT_CHANGED', 'COMFY_HANDOFF_EXPIRED', 'COMFY_HANDOFF_GATE_HELD', 'COMFY_HANDOFF_IDENTITY_CHANGED', 'COMFY_HANDOFF_SOURCE_CHANGED', 'COMFY_LOCK_GUARD_REFUSED', 'COMFY_LOCK_HELD', 'COMFY_LOCK_IO_UNCONFIRMED', 'COMFY_LOCK_NATIVE_GUARD_REQUIRED', 'PRELEASE_SETUP_UNCONFIRMED', 'WITNESS_AMBIGUOUS_RELEASE', 'WITNESS_BOOT_CHANGED', 'WITNESS_CAPTURE_DIGEST', 'WITNESS_CAPTURE_FILE_CHANGED', 'WITNESS_CAPTURE_SCHEMA', 'WITNESS_CHILD_OPEN', 'WITNESS_COLD_HISTORY_BINDING', 'WITNESS_COMMAND_ARGV', 'WITNESS_COMMAND_BUFFER', 'WITNESS_COMMAND_READ', 'WITNESS_COMMAND_SIZE', 'WITNESS_DUPLICATE_KEY', 'WITNESS_ENROLLED_PUBLISH_HASH', 'WITNESS_FILE_IDENTITY', 'WITNESS_FILE_OPEN', 'WITNESS_FILE_READ', 'WITNESS_FILE_SIZE', 'WITNESS_FINAL_PATH', 'WITNESS_GENERATION', 'WITNESS_HELPER_COMMAND', 'WITNESS_HELPER_NOT_OWNED', 'WITNESS_HELPER_SCHEMA', 'WITNESS_HISTORY_DISCHARGE_BINDING', 'WITNESS_HISTORY_DISCHARGE_SCHEMA', 'WITNESS_HISTORY_HELPER_EXIT', 'WITNESS_HISTORY_NAME', 'WITNESS_HISTORY_RELEASE_CHANGED', 'WITNESS_ID', 'WITNESS_IMAGE_CHANGED', 'WITNESS_IMAGE_HASH', 'WITNESS_LEAF_INVALID', 'WITNESS_LEASE_CHANGED', 'WITNESS_LEASE_SCHEMA', 'WITNESS_MANAGED_IDENTITY', 'WITNESS_MANAGED_SCHEMA', 'WITNESS_NATIVE_CANCEL_UNCONFIRMED', 'WITNESS_NATIVE_COUNTER_SCHEMA', 'WITNESS_NATIVE_EFFECT_PENDING', 'WITNESS_NATIVE_NOT_CLOSED', 'WITNESS_NATIVE_NOT_DRAINED', 'WITNESS_NATIVE_RELEASE_EXTRA', 'WITNESS_NATIVE_RELEASE_IDENTITY', 'WITNESS_NATIVE_RELEASE_PROOF', 'WITNESS_NATIVE_RELEASE_TARGETS', 'WITNESS_NATIVE_TREE_CHANGED', 'WITNESS_NONCANONICAL', 'WITNESS_ORIGINAL_LEASE_PRESENT', 'WITNESS_ORIGINAL_RUNNER_EXIT', 'WITNESS_OS_BOOT_GUID_UNAVAILABLE', 'WITNESS_OS_BOOT_INVALID', 'WITNESS_OS_BOOT_UNAVAILABLE', 'WITNESS_OWNER_RECORD', 'WITNESS_PARENT_OPEN', 'WITNESS_PARENT_REPARSE', 'WITNESS_PHOTO_TERMINAL', 'WITNESS_PRELEASE_ATTACH_CHANGED', 'WITNESS_PRELEASE_COHORT_CHANGED', 'WITNESS_PRELEASE_REQUIRED', 'WITNESS_PREPUBLICATION_PROOF', 'WITNESS_PROCESS_CHANGED', 'WITNESS_PROCESS_MISSING', 'WITNESS_PROCESS_OPEN', 'WITNESS_PROCESS_SNAPSHOT', 'WITNESS_PRODUCER_CHANGED', 'WITNESS_RELEASE_BASIS', 'WITNESS_RELEASE_BINDING', 'WITNESS_RELEASE_DIGEST', 'WITNESS_RELEASE_NAME', 'WITNESS_RELEASE_ORDER', 'WITNESS_RELEASE_PRE', 'WITNESS_RELEASE_SCHEMA', 'WITNESS_RELEASE_TICKET', 'WITNESS_RELEASE_TICKET_BINDING', 'WITNESS_REQUEST_EXPIRED', 'WITNESS_REQUEST_NAME', 'WITNESS_REQUEST_SCHEMA', 'WITNESS_RETAINED_IDENTITY_CHANGED', 'WITNESS_ROOT_ACL_READ', 'WITNESS_ROOT_HANDLE_ACL', 'WITNESS_RUNNER_EFFECT_PENDING', 'WITNESS_RUNNER_ENDED_BINDING', 'WITNESS_RUNNER_ENDED_DIGEST', 'WITNESS_RUNNER_ENDED_EXIT', 'WITNESS_RUNNER_ENDED_REVISION', 'WITNESS_RUNNER_ENDED_SCHEMA', 'WITNESS_RUNNER_NOT_CLOSED', 'WITNESS_RUNNER_NOT_DRAINED', 'WITNESS_RUNNER_RELEASE_BRANCH', 'WITNESS_RUNNER_RELEASE_IDENTITY', 'WITNESS_SESSION', 'WITNESS_SOURCE_CHANGED', 'WITNESS_SOURCE_MANIFEST', 'WITNESS_TERMINAL_FIELDS', 'WITNESS_UNKNOWN_NATIVE_CHILD', 'WITNESS_WAIT_UNCERTAIN'))
def safe_setup_code(error,phase):
    if phase=='acquire' and isinstance(error,hold.HoldError):
        value=acquire_error_code(error)
    elif isinstance(error,handoff.HandoffError):
        value=error.code
    elif type(error) is RuntimeError and len(error.args)==1 and type(error.args[0]) is str:
        value=error.args[0]
    else:
        value=None
    return value if value in SAFE_SETUP_CODES else 'PRELEASE_SETUP_UNCONFIRMED'

def main(root=None):
    incoming=queue.Queue(maxsize=16);cancelled=threading.Event();done=threading.Event()
    ids=set();holder={'controller':None,'deadline':None};cancel_lock=threading.Lock();cancel_results={}
    def cancellation():
        # Independent from dispatch HTTP wait; never waits behind its command queue.
        while not done.is_set():
            deadline_tick=holder['deadline']
            if deadline_tick is not None and handoff.tick()>=deadline_tick:cancelled.set()
            if not cancelled.wait(.05):continue
            if done.is_set():return
            c=holder['controller']
            if c is not None and c.published:
                with cancel_lock:
                    if 'value' not in cancel_results:
                        try:cancel_results['value']=c.cancel()
                        except Exception:cancel_results['value']={'state':'cancellation_pending','code':'COMFY_HANDOFF_CANCEL_UNCONFIRMED'}
                return
            time.sleep(.05)
    def reader():
        while not done.is_set():
            raw=sys.stdin.buffer.readline(65537)
            if not raw:
                cancelled.set()
                try:incoming.put_nowait(None)
                except queue.Full:pass
                return
            try:
                handoff.need(len(raw)<=65536 and raw.endswith(b'\n'))
                cmd=handoff.decode(raw)
                handoff.need(type(cmd) is dict and len(raw)<=(65536 if cmd.get('action')=='publish_database_prepared' else 8192))
                handoff.need(type(cmd) is dict and type(cmd.get('requestId')) is int and 0<cmd['requestId']<=9007199254740991 and cmd['requestId'] not in ids)
                handoff.need(len(ids)<64);ids.add(cmd['requestId'])
                if cmd.get('action')=='cancel':cancelled.set()
                incoming.put_nowait(cmd)
            except Exception:
                cancelled.set()
                try:incoming.put_nowait({'invalid':True})
                except queue.Full:pass
                return
    threading.Thread(target=reader,name='comfy-ipc-reader',daemon=True).start()
    cancel_worker=threading.Thread(target=cancellation,name='comfy-native-cancel',daemon=True);cancel_worker.start()
    setup=incoming.get();rid=setup.get('requestId',0) if type(setup) is dict else 0
    lease=None;c=None
    acquisition='not_attempted';setup_phase='prelease';setup_success=False;setup_code='PRELEASE_SETUP_UNCONFIRMED'
    try:
        handoff.need(type(setup) is dict and set(setup)=={'action','requestId','generationId','workflowHash','budgetMs','producer'} and setup['action']=='setup')
        gid=setup['generationId'];workflow_hash=setup['workflowHash'];budget=setup['budgetMs']
        handoff.need(type(gid) is str and UUID.fullmatch(gid) and type(workflow_hash) is str and HASH.fullmatch(workflow_hash) and type(budget) is int and 0<budget<=90000)
        issued=handoff.tick();deadline=issued+budget;holder['deadline']=deadline
        if root is None:root=Path(r'C:/Users/USER-REDACTED')
        try:
            identity=process_identity()
            c=handoff.Controller(None,hold,unknown,gid,workflow_hash,issued,deadline,cancelled,setup['producer'])
            holder['controller']=c
            c.setup_prelease(identity)
            c.fresh()
            setup_phase='acquire'
            authority=hold.create_website_comfy_authority(root,process_identity=identity,workflow_hash=workflow_hash)
            # Set before calling: exceptions after mkdir/owner write are never absence proof.
            acquisition='acquired_unconfirmed'
            try:lease=hold.acquire(authority)
            except Exception as error:
                if isinstance(error,hold.HoldError) and error.code=='SIDECAR_RESOURCE_HELD':
                    acquisition='mkdir_not_acquired'
                raise
            setup_phase='attach'
            setup_identity=c.attach_lease(lease)
            setup_success=True
        except Exception as error:
            setup_code=safe_setup_code(error,setup_phase)
            no_lease=acquisition in ('not_attempted','mkdir_not_acquired')
            correlated({'state':'not_acquired' if no_lease else 'unconfirmed','noLeaseAcquired':no_lease,'code':setup_code,'setupPhase':setup_phase},rid)
            return 2
        correlated({'state':'acquired','deadlineTickMs':str(deadline),'remainingMs':max(0,deadline-handoff.tick()),**setup_identity},rid)
        graph_hash=None
        while True:
            cmd=incoming.get()
            if cmd is None:break
            handoff.need(type(cmd) is dict and 'invalid' not in cmd)
            rid=cmd['requestId'];action=cmd.get('action')
            try:
                if action=='cancel':
                    handoff.need(set(cmd)=={'action','requestId'})
                    cancelled.set()
                    if c.published:
                        cancel_worker.join(15)
                        with cancel_lock:value=cancel_results.get('value',{'state':'cancellation_pending'})
                    else:value={'state':'cancellation_pending','code':'COMFY_HANDOFF_NOT_PUBLISHED'}
                    correlated(value,rid);continue
                if action=='publish_database_prepared':
                    handoff.need(set(cmd)=={'action','requestId','stage','readback'} and lease.state=='acquired')
                    prepared_reply=c.publish_database_prepared(cmd['stage'],cmd['readback'])
                    if cmd['stage']=='acquired':graph_hash=c.database_records['acquired']['readback']['graphHash']
                    correlated(prepared_reply,rid);continue
                if action=='dispatch_publish':
                    handoff.need(set(cmd)=={'action','requestId','graphHash','bindingAck'} and type(cmd['graphHash']) is str and HASH.fullmatch(cmd['graphHash']) and lease.state=='acquired' and c.ticket is None)
                    graph_hash=cmd['graphHash'];correlated(c.publish_bound(graph_hash,cmd['bindingAck']),rid);continue
                if action=='dispatch_continue':
                    handoff.need(set(cmd)=={'action','requestId','graphHash','ticketAck'} and cmd['graphHash']==graph_hash and lease.state=='acquired')
                    correlated(c.dispatch_continue(graph_hash,cmd['ticketAck']),rid);continue
                if action=='not_started':
                    handoff.need(set(cmd)=={'action','requestId'} and lease.dispatch is None and lease.state in ('acquired','prepared'))
                    if c.ticket is not None:
                        cancelled.set();cancel_worker.join(15);handoff.need(not cancel_worker.is_alive())
                        c.close_fences(False)
                    if graph_hash is not None:
                        receipt=c.release_not_started_evidenced(graph_hash)
                        correlated({'state':'released_not_started','notStartedReceipt':receipt},rid)
                    else:
                        c.close_lease_directory_handle();lease.release_not_started();correlated({'state':'released_not_started'},rid)
                    return 0
                if action=='terminal':
                    handoff.need(lease.dispatch is not None)
                    evidence=terminal_evidence(gid,workflow_hash,graph_hash,cmd)
                    done.set();cancel_worker.join(15);handoff.need(not cancel_worker.is_alive())
                    c.close_fences(True)
                    receipt=c.release_terminal_evidenced(graph_hash,cmd,evidence,authority)
                    correlated({'state':'released_terminal','terminalReceipt':receipt},rid);return 0
                if action=='unknown':
                    handoff.need(set(cmd)=={'action','requestId','dispatchToken'})
                    if lease.dispatch is None:
                        # Unload may have happened even without photo begin. Preserve lease and native audit.
                        correlated({'state':'unknown_held','recoveryReceipt':False},rid);return 1
                    lease.mark_unknown()
                    handoff.need(cmd.get('dispatchToken')==lease.dispatch.nonce)
                    lease._check_owner(True)
                    receipt=unknown.make_receipt(lease.owner,lease.marker,lease.dispatch.nonce,graph_hash,unknown.boot_identity())
                    lease._write(unknown.RECEIPT,receipt,'known_unknown');lease._check_owner(True)
                    # website-handoff.json keeps legacy recovery from bypassing native unresolved fences.
                    correlated({'state':'unknown_held','recoveryReceipt':True},rid);return 1
                handoff.need(False,'COMFY_HANDOFF_PROTOCOL_INVALID')
            except Exception as error:
                cancelled.set()
                code=getattr(error,'code','COMFY_HANDOFF_EVIDENCE_UNCONFIRMED')
                if not isinstance(code,str) or not code.startswith(('COMFY_','SIDECAR_')):code='COMFY_HANDOFF_EVIDENCE_UNCONFIRMED'
                if action=='dispatch' and lease.dispatch is None:
                    try:
                        if c.published:
                            cancel_worker.join(15);handoff.need(not cancel_worker.is_alive());c.close_fences(False)
                        else:handoff.need(c.stage=='preflight')
                        receipt=c.release_not_started_evidenced(graph_hash)
                    except Exception as closure_error:
                        handoff.diagnostic('controller','release_not_started',error=closure_error)
                    else:
                        correlated({'state':'released_not_started','code':code,'notStartedReceipt':receipt},rid);return 0
                correlated({'state':'unconfirmed','code':code},rid)
                if done.is_set():return 1
        return 1
    except Exception:
        correlated({'state':'unconfirmed','code':'COMFY_SETUP_INVALID' if lease is None else 'COMFY_OWNED_LEASE_UNCONFIRMED'},rid)
        return 2
    finally:
        if lease is not None and lease.state == 'released':done.set()
        cancelled.set()
        if c is not None and c.published:
            cancel_worker.join(15)
            # Any live cancellation I/O must finish before original process handles are closed.
            if cancel_worker.is_alive():
                with OUTPUT_LOCK:emit({'state':'unconfirmed','code':'COMFY_NATIVE_CANCEL_IO_UNCONFIRMED','requestId':rid})
                cancel_worker.join()
        done.set()
        if not setup_success and c is not None and c.witness_client is not None:
            # Client writes only its fixed original PRELEASE receipt; owner confirms actual child exit.
            for end_attempt in range(2):
                try:
                    c.witness_client.setup_ended(acquisition,setup_code,c.lease_identity if acquisition=='acquired_unconfirmed' else None)
                    break
                except Exception:
                    # Client caches the first immutable value; retry never invents a new time/event.
                    if end_attempt==0:time.sleep(.05)
                    # Missing/partial receipt remains unknown and never authorizes unlock.
        if lease is not None and lease.state in ('started','unknown'):lease.mark_unknown()
        # No implicit release for an acquired/partially attached setup. Explicit native terminal paths only.
        if c is not None:c.close_handles()

if __name__=='__main__':
    try:raise SystemExit(main())
    except Exception:
        with OUTPUT_LOCK:emit({'state':'unconfirmed','code':'COMFY_OWNED_LEASE_UNCONFIRMED','requestId':0})
        raise SystemExit(2)
