"""Open the SCM's existing per-start events. The only input commands are READY and EOF."""
import ctypes
from ctypes import wintypes as w
import json
import re
import sys
import threading

k = ctypes.WinDLL("kernel32", use_last_error=True)


def win(name, returns, *args):
    f = getattr(k, name)
    f.restype, f.argtypes = returns, args
    return f


open_event = win("OpenEventW", w.HANDLE, w.DWORD, w.BOOL, w.LPCWSTR)
create_event = win("CreateEventW", w.HANDLE, w.LPVOID, w.BOOL, w.BOOL, w.LPCWSTR)
set_event = win("SetEvent", w.BOOL, w.HANDLE)
wait_one = win("WaitForSingleObject", w.DWORD, w.HANDLE, w.DWORD)
wait_many = win("WaitForMultipleObjects", w.DWORD, w.DWORD, ctypes.POINTER(w.HANDLE), w.BOOL, w.DWORD)
close = win("CloseHandle", w.BOOL, w.HANDLE)


def run():
    names = json.loads(sys.stdin.buffer.readline(256))
    match = re.fullmatch(r"(Local\\NanaWaStandalone-[0-9a-f]{32})-ready", names["ready"])
    if not match or names["stop"] != match[1] + "-stop":
        raise ValueError()
    stop = open_event(0x100000, False, names["stop"])
    ready = open_event(2, False, names["ready"])
    done = create_event(None, True, False, None)
    watcher = None
    try:
        if not all((stop, ready, done)):
            raise OSError()
        def observe():
            handles = (w.HANDLE * 2)(stop, done)
            result = wait_many(2, handles, False, 0xffffffff)
            if result != 1:
                print("STOP" if result == 0 else "FAULT", flush=True)
        # Start-up with a pending stop must never receive readiness.
        initial = wait_one(stop, 0)
        if initial not in (0, 258):
            raise OSError()
        if initial == 0:
            print("STOP", flush=True)
        watcher = threading.Thread(target=observe)
        watcher.start()
        print("ARMED", flush=True)
        for command in sys.stdin.buffer:
            if command != b"READY\n":
                raise ValueError()
            current = wait_one(stop, 0)
            if current == 0:
                print("STOP", flush=True)
            elif current == 258 and set_event(ready):
                print("ACK", flush=True)
            else:
                raise OSError()
            if sys.stdin.buffer.read(1):
                raise ValueError()
            break
    finally:
        if watcher:
            set_event(done)
            watcher.join()
        for handle in (ready, stop, done):
            if handle:
                close(handle)


if __name__ == "__main__":
    try:
        run()
    except (OSError, ValueError, KeyError, TypeError, BrokenPipeError):
        sys.exit(2)
