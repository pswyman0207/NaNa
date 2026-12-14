"""Private parent pipe only; no socket, credential, model prompt or broad PID access."""
import ctypes
from ctypes import wintypes
import importlib.util
import hashlib
import json
import os
from pathlib import Path
import sys

module = Path(__file__).parent.parent / 'model-sidecar-release-review/service/gpu_hold.py'
if hashlib.sha256(module.read_bytes()).hexdigest() != '77d2304ad220243db734b1cf4148fbc06d7a11c76c51c55176561c8638bdce2c':
    raise RuntimeError('HOLD_SOURCE_CHANGED')
spec = importlib.util.spec_from_file_location('website_real_test_hold', module)
hold = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = hold
spec.loader.exec_module(hold)

def emit(value):
    print(json.dumps(value, separators=(',', ':')), flush=True)

def main():
    line = sys.stdin.buffer.readline(8193)
    if len(line) > 8192: raise ValueError()
    setup = json.loads(line)
    root = Path(r'C:/Users/USER-REDACTED')
    class Filetime(ctypes.Structure):
        _fields_ = [('low', wintypes.DWORD), ('high', wintypes.DWORD)]
    k=ctypes.WinDLL(r'C:\Windows\System32\kernel32.dll', use_last_error=True)
    k.GetCurrentProcess.restype=wintypes.HANDLE
    k.GetProcessTimes.argtypes=[wintypes.HANDLE,*([ctypes.POINTER(Filetime)]*4)]
    values=[Filetime() for _ in range(4)]
    if not k.GetProcessTimes(k.GetCurrentProcess(),*[ctypes.byref(v) for v in values]):raise ValueError()
    authority=hold.create_isolated_authority(root,mode='isolated_test',process_identity={'pid':os.getpid(),'creationId':str((values[0].high<<32)|values[0].low)},model=setup['model'],runner=setup['digest'])
    lease=hold.acquire(authority)
    emit({'state':'acquired'})
    try:
        for _ in range(3):
            raw=sys.stdin.buffer.readline(1048577)
            if not raw or len(raw)>1048576:break
            command=json.loads(raw)
            if command['action']=='not_started':lease.release_not_started();emit({'state':'released_not_started'});return 0
            if command['action']=='dispatch':lease.prepare_dispatch(command['id']);lease.begin_dispatch();emit({'state':'started'});continue
            if command['action']=='terminal':
                proof=authority.prove_terminal(lease.dispatch,command['result']);lease.mark_terminal(proof);lease.release();emit({'state':'released_terminal'});return 0
            if command['action']=='unknown':lease.mark_unknown();emit({'state':'unknown_held'});return 1
    finally:
        if lease.state not in ('released','terminal'):
            if lease.state in ('prepared','started','unknown'):
                lease.mark_unknown()
    return 1

if __name__=='__main__':
    try:raise SystemExit(main())
    except Exception as error:
        code=getattr(error,'code',None)
        emit({'state':'unavailable','code':code if code in ['SIDECAR_DISPOSITION_UNCERTAIN', 'SIDECAR_HANDLE_CLOSE_UNCERTAIN', 'SIDECAR_HOLD_INVALID', 'SIDECAR_HOLD_IO_UNCERTAIN', 'SIDECAR_MARKER_CHANGED', 'SIDECAR_NATIVE_GUARD_REQUIRED', 'SIDECAR_OWNER_CHANGED', 'SIDECAR_PRODUCTION_AUTHORITY_MISSING', 'SIDECAR_RELEASE_UNCERTAIN', 'SIDECAR_RESOURCE_HELD', 'SIDECAR_TERMINAL_REQUIRED'] else 'GPU_LEASE_UNAVAILABLE'})
        raise SystemExit(2)
