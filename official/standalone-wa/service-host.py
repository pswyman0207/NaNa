"""Windows process owner for the standalone WA entry. Run with Python -I -B."""
import ctypes
from ctypes import wintypes as wt
import hashlib
import json
import msvcrt
import os
from pathlib import Path
import stat
import subprocess
import sys
import uuid

import psutil

ROOT = Path(__file__).resolve().parent
HOST = ROOT / "service-host.py"
PROTECTED = Path(r"C:\Program Files\NANA\StandaloneWA")
CHILD = ROOT / "standalone-worker.cjs"
PYTHON = Path(r"C:\ComfyUI_windows_portable\python_embeded\python.exe")
NODE = Path(r"C:\Program Files\nodejs\node.exe")
NODE_SHA = "d702daa815eabbff763c7d3808e235cf031cf2ca70211b56847bc72f51e240e5"
kernel = ctypes.WinDLL("kernel32", use_last_error=True)


def api(name, result, *args):
    fn = getattr(kernel, name)
    fn.restype, fn.argtypes = result, args
    return fn


H, D, B = wt.HANDLE, wt.DWORD, wt.BOOL
create_job = api("CreateJobObjectW", H, H, wt.LPCWSTR)
open_job = api("OpenJobObjectW", H, D, B, wt.LPCWSTR)
open_process = api("OpenProcess", H, D, B, D)
assign = api("AssignProcessToJobObject", B, H, H)
in_job = api("IsProcessInJob", B, H, H, ctypes.POINTER(B))
times = api("GetProcessTimes", B, H, *([ctypes.POINTER(wt.FILETIME)] * 4))
close = api("CloseHandle", B, H)


class HostCondition(RuntimeError):
    """Only fixed reason literals from this module."""



def durable_start_exit(event, **fields):
    """Always-on append to ProgramData start/exit logs. Never requires truncate. No secrets."""
    try:
        import json as _json
        from datetime import datetime, timezone, timedelta
        macau = timezone(timedelta(hours=8))
        now = datetime.now(timezone.utc)
        row = {"at": now.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z",
               "at_macau": now.astimezone(macau).strftime("%Y-%m-%d %H:%M:%S") + " Asia/Macau",
               "event": event, "pid": os.getpid()}
        for k, v in fields.items():
            if v is None:
                continue
            if isinstance(v, str) and len(v) > 240:
                row[k] = v[:240]
            else:
                row[k] = v
        line = (_json.dumps(row, separators=(",", ":")) + "\n").encode("utf-8")
        base = Path(os.environ.get("ProgramData", r"C:\ProgramData")) / "NANA" / "StandaloneWA"
        try:
            base.mkdir(parents=True, exist_ok=True)
        except Exception:
            pass
        for name in ("standalone-start-exit.log", "proactive-rewrite-runtime.log"):
            try:
                with open(base / name, "ab", buffering=0) as fh:
                    fh.write(line)
                    fh.flush()
                    try:
                        os.fsync(fh.fileno())
                    except Exception:
                        pass
            except Exception:
                pass
    except Exception:
        pass

diagnostic_child = None


def host_record(line):
    # Only the scoped main invocation writes. Empty or incomplete is unknown.
    try:
        if ROOT != PROTECTED or sys.argv[1:] != ["--scoped-input"]:
            return
        data = (line + "\n").encode("ascii")
        if len(data) > 96:
            return
        path = PROTECTED / "ROW543-host-outcome.log"
        leaf = os.lstat(path)
        if leaf.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            return
        fd = os.open(path, os.O_WRONLY | os.O_BINARY | os.O_NOINHERIT)
        try:
            opened = os.fstat(fd)
            if (stat.S_ISREG(opened.st_mode) and opened.st_nlink == 1 and opened.st_size == 0
                    and os.path.samestat(leaf, opened)):
                os.write(fd, data)  # A short write is never retried.
        finally:
            os.close(fd)
    except Exception:
        pass


def handler_record(error):
    if type(error) is HostCondition:
        label = error.args[0]
    elif isinstance(error, OSError):
        label = "OSError"
    elif isinstance(error, ValueError):
        label = "ValueError"
    elif isinstance(error, KeyError):
        label = "KeyError"
    elif isinstance(error, RuntimeError):
        label = "RuntimeError"
    else:
        label = "psutil.Error"
    host_record("handler reason=" + label)
    durable_start_exit("exit", reason="handler:" + label)


def require(condition, reason):
    if not condition:
        raise HostCondition(reason)


def birth(handle):
    fields = [wt.FILETIME() for _ in range(4)]
    require(times(handle, *(ctypes.byref(f) for f in fields)), "PROCESS_TIMES_UNAVAILABLE")
    return str((fields[0].dwHighDateTime << 32) | fields[0].dwLowDateTime)


def identity(pid, job):
    handle = open_process(0x1000, False, pid)
    require(handle, "PROCESS_UNAVAILABLE")
    try:
        member = B()
        require(in_job(handle, job, ctypes.byref(member)) and member.value, "JOB_MEMBERSHIP_MISMATCH")
        return birth(handle)
    finally:
        close(handle)


def exact_program(process, program, args):
    require(Path(process.exe()).resolve() == program and process.cmdline()[1:] == args, "ENTRY_IDENTITY_MISMATCH")


def job_name(instance):
    require(str(uuid.UUID(instance)) == instance, "INSTANCE_INVALID")
    return "Local\\NanaStandaloneWa-" + instance


def check_issuer(host_process):
    require(ROOT == PROTECTED, "PROTECTED_HOST_REQUIRED")
    provider = host_process.parent()
    scm_host = provider.parent()
    scm = psutil.win_service_get("NanaWaStandalone").as_dict()
    require(scm["pid"] == scm_host.pid and scm["username"].lower() == r"nt service\nanawastandalone",
            "SCM_ISSUER_REQUIRED")
    exact_program(scm_host, PROTECTED / "NanaWaStandalone.exe", [])
    exact_program(provider, Path(os.environ["SystemRoot"]) / r"System32\WindowsPowerShell\v1.0\powershell.exe",
                  ["-NoProfile", "-NoLogo", "-NonInteractive", "-File", str(PROTECTED / "Start-StandaloneDbProvider.ps1")])


def read_binding(database, env):
    request = json.dumps({"transportPassword": database["transportPassword"]}).encode("utf-8")
    read = subprocess.run([str(NODE), str(ROOT / "host-service-binding.cjs")], input=request,
                          capture_output=True, timeout=25, cwd=ROOT, env=env, close_fds=True,
                          creationflags=subprocess.CREATE_NO_WINDOW)
    require(read.returncode == 0, "HOST_BINDING_SELECT_DENIED" if read.stderr == b"HOST_BINDING_SELECT_DENIED" else "HOST_BINDING_READ_FAILED")
    require(len(read.stdout) <= 512, "HOST_BINDING_SIZE_INVALID")
    binding = json.loads(read.stdout)
    require(set(binding) == {"serviceAccountRef", "bridgeKeyId"}, "HOST_BINDING_INVALID")
    return binding


def issue(frame, binding):
    enrollment = dict(version=1, enrollmentId=str(uuid.uuid4()), workerPid=frame["workerPid"],
                      supervisorPid=frame["hostPid"], workerCreation=frame["workerCreation"],
                      workerInstance=frame["instance"], **binding)
    data = json.dumps(enrollment, sort_keys=True, separators=(",", ":")).encode("ascii")
    return {"enrollment": enrollment, "enrollmentDigest": hashlib.sha256(data).hexdigest()}


def verify_from_child():
    # The verifier is a grandchild. Derive both identities from Windows, not the input.
    child = psutil.Process().parent()
    parent = child.parent()
    exact_program(child, NODE, [str(CHILD)])
    args = parent.cmdline()[1:]
    require(args in (["-I", "-B", str(HOST)], ["-I", "-B", str(HOST), "--scoped-input"]), "HOST_COMMAND_MISMATCH")
    exact_program(parent, PYTHON, args)
    check_issuer(parent)
    frame = json.loads(sys.stdin.buffer.readline(4096))
    require(frame["workerPid"] == child.pid and frame["hostPid"] == parent.pid, "PARENT_MISMATCH")
    job = open_job(4, False, job_name(frame["instance"]))  # JOB_OBJECT_QUERY
    require(job, "JOB_UNAVAILABLE")
    try:
        require(identity(child.pid, job) == frame["workerCreation"], "CHILD_BIRTH_MISMATCH")
        print("STANDALONE_CHILD_VERIFIED", flush=True)
    finally:
        close(job)


def scoped_input():
    # Optional input from the service's credential provider. Never load a legacy
    # DPAPI bundle or inherit general credentials from the launching shell.
    typ = api("GetFileType", D, H)
    require(typ(msvcrt.get_osfhandle(sys.stdin.fileno())) == 3, "SCOPED_SERVICE_PIPE_REQUIRED")
    raw = sys.stdin.buffer.read(8193)
    require(0 < len(raw) <= 8192, "SCOPED_HANDOFF_SIZE_INVALID")
    value = json.loads(raw)
    require(isinstance(value, dict) and set(value) == {"phonePassword","transportPassword"},
            "SCOPED_HANDOFF_FIELDS_INVALID")
    require(all(isinstance(v,str) and v and "\x00" not in v for v in value.values()), "SCOPED_HANDOFF_FIELDS_INVALID")
    return value


def start(scoped=False):
    global diagnostic_child
    durable_start_exit("start_stage", stage="service-host-start", scoped=bool(scoped))
    require(Path(sys.executable).resolve() == PYTHON, "HOST_EXECUTABLE_MISMATCH")
    with NODE.open("rb") as executable:
        require(hashlib.file_digest(executable, "sha256").hexdigest() == NODE_SHA, "NODE_PIN_MISMATCH")
    instance = str(uuid.uuid4())
    job = create_job(None, job_name(instance))
    require(job, "JOB_CREATE_FAILED")
    child = None
    try:
        require(ctypes.get_last_error() != 183, "JOB_ALREADY_EXISTS")
        # This child only reads its private stdin until verified. No inherited
        # loader options, legacy owner variables, DB credentials or SDK session.
        env = {k: os.environ[k] for k in ("SystemRoot", "TEMP", "TMP", "LOCALAPPDATA", "USERPROFILE", "ProgramFiles") if k in os.environ}
        require(scoped, "SCOPED_SERVICE_PIPE_REQUIRED")
        check_issuer(psutil.Process())
        database = scoped_input()
        binding = read_binding(database, env)
        durable_start_exit("start_stage", stage="host-binding-ok")
        child = subprocess.Popen([str(NODE), str(CHILD)], stdin=subprocess.PIPE,
                                 env=env, cwd=ROOT, close_fds=True,
                                 creationflags=subprocess.CREATE_NO_WINDOW)
        process = psutil.Process(child.pid)
        require(process.ppid() == os.getpid(), "WRONG_CHILD")
        require(assign(job, int(child._handle)), "JOB_ASSIGN_FAILED")
        frame = {"instance": instance, "hostPid": os.getpid(), "workerPid": child.pid,
                 "workerCreation": identity(child.pid, job)}
        diagnostic_child = (child.pid, frame["workerCreation"])
        envelope = {"identity":frame, "database":database, "producer":issue(frame, binding)}
        if scoped:
            envelope["signals"] = {"ready": os.environ["NANA_SCM_READY_EVENT"],
                                   "stop": os.environ["NANA_SCM_STOP_EVENT"]}
        child.stdin.write(json.dumps(envelope).encode("ascii"))
        child.stdin.close()
        return child.wait()
    finally:
        if child is not None and not child.stdin.closed:
            child.stdin.close()  # EOF makes an unenrolled child exit normally.
        close(job)


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["--verify-parent"]:
            verify_from_child()
        elif sys.argv[1:] in ([], ["--scoped-input"]):
            code = start(bool(sys.argv[1:]))
            pid, creation = diagnostic_child
            host_record(f"child-return pid={pid} birth={creation} code={code}")
            durable_start_exit("exit", reason=f"child-return:{code}", childPid=pid, childCode=code)
            sys.exit(code)
        else:
            raise HostCondition("HOST_USAGE_INVALID")
    except (OSError, ValueError, KeyError, RuntimeError, psutil.Error) as error:
        if sys.argv[1:] == ["--scoped-input"]:
            handler_record(error)
        print(str(error) if isinstance(error, RuntimeError) else type(error).__name__, file=sys.stderr)
        sys.exit(2)
