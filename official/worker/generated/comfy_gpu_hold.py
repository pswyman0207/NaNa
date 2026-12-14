"""Isolated sidecar lease candidate. No production resource/terminal authority exists here."""
import json
import os
import stat
import time
import uuid
import ctypes
import msvcrt
from ctypes import wintypes
from dataclasses import dataclass
from pathlib import Path


class HoldError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def need(condition, code='SIDECAR_HOLD_INVALID'):
    if not condition:
        raise HoldError(code)


def identity(info):
    return (info.st_dev, info.st_ino)


def safe_info(file, directory=False):
    info = file.lstat()
    need(not stat.S_ISLNK(info.st_mode) and not getattr(info, 'st_file_attributes', 0) & 0x400)
    need(stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode))
    if not directory:
        need(info.st_nlink == 1)
    return info


class FileOps:
    def checkpoint(self, phase):
        pass

    def write(self, fd, data, phase):
        return os.write(fd, data)

    def fsync(self, fd, phase):
        os.fsync(fd)


_OPEN_HANDLES = set()


class _HandleInfo(ctypes.Structure):
    _fields_ = [('attributes', wintypes.DWORD), ('created', wintypes.FILETIME),
                ('accessed', wintypes.FILETIME), ('written', wintypes.FILETIME),
                ('volume', wintypes.DWORD), ('size_high', wintypes.DWORD),
                ('size_low', wintypes.DWORD), ('links', wintypes.DWORD),
                ('index_high', wintypes.DWORD), ('index_low', wintypes.DWORD)]


class _Disposition(ctypes.Structure):
    _fields_ = [('delete', wintypes.BOOL)]


class _Native:
    def __init__(self):
        need(os.name == 'nt', 'SIDECAR_NATIVE_GUARD_REQUIRED')
        try:
            self.k = ctypes.WinDLL('kernel32', use_last_error=True)
            self.k.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
            self.k.CreateFileW.restype = wintypes.HANDLE
            self.k.GetFileInformationByHandle.argtypes = [wintypes.HANDLE, ctypes.POINTER(_HandleInfo)]
            self.k.GetFileInformationByHandle.restype = wintypes.BOOL
            self.k.GetVolumeInformationByHandleW.argtypes = [wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(wintypes.DWORD), wintypes.LPWSTR, wintypes.DWORD]
            self.k.GetVolumeInformationByHandleW.restype = wintypes.BOOL
            self.k.GetFinalPathNameByHandleW.argtypes = [wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD, wintypes.DWORD]
            self.k.GetFinalPathNameByHandleW.restype = wintypes.DWORD
            self.k.ReadFile.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p]
            self.k.ReadFile.restype = wintypes.BOOL
            self.k.SetFileInformationByHandle.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
            self.k.SetFileInformationByHandle.restype = wintypes.BOOL
            self.k.CloseHandle.argtypes = [wintypes.HANDLE]
            self.k.CloseHandle.restype = wintypes.BOOL
        except Exception:
            raise HoldError('SIDECAR_NATIVE_GUARD_REQUIRED') from None

    def close(self, handle):
        if handle is not None:
            need(bool(self.k.CloseHandle(handle)), 'SIDECAR_HANDLE_CLOSE_UNCERTAIN')
            _OPEN_HANDLES.discard(handle)

    def view(self, handle, path, directory):
        info = _HandleInfo()
        need(bool(self.k.GetFileInformationByHandle(handle, ctypes.byref(info))))
        need(not info.attributes & 0x400 and bool(info.attributes & 0x10) == directory)
        need(directory or info.links == 1)
        final = ctypes.create_unicode_buffer(32768)
        length = self.k.GetFinalPathNameByHandleW(handle, final, len(final), 0)
        need(0 < length < len(final) and final.value.startswith('\\\\?\\') and not final.value.startswith('\\\\?\\UNC\\'))
        need(os.path.normcase(final.value[4:]) == os.path.normcase(str(path.absolute())))
        volume, maximum, flags = wintypes.DWORD(), wintypes.DWORD(), wintypes.DWORD()
        label, filesystem = ctypes.create_unicode_buffer(256), ctypes.create_unicode_buffer(32)
        need(bool(self.k.GetVolumeInformationByHandleW(handle, label, len(label), ctypes.byref(volume), ctypes.byref(maximum), ctypes.byref(flags), filesystem, len(filesystem))))
        need(filesystem.value == 'NTFS', 'SIDECAR_NATIVE_GUARD_REQUIRED')
        return {'id': (info.volume, info.index_high, info.index_low),
                'size': (info.size_high << 32) | info.size_low,
                'written': (info.written.dwHighDateTime, info.written.dwLowDateTime)}

    def open(self, path, directory=False, delete=False):
        access = (0x80 if directory else 0x80000000) | (0x10000 if delete else 0)
        flags = 0x200000 | (0x2000000 if directory else 0)
        handle = self.k.CreateFileW(str(path), access, 3 if directory else 1, None, 3, flags, None)
        need(handle not in (None, ctypes.c_void_p(-1).value), 'SIDECAR_NATIVE_GUARD_REQUIRED')
        _OPEN_HANDLES.add(handle)
        try:
            self.view(handle, path, directory)
            return handle
        except Exception:
            self.close(handle)
            raise

    def capture(self, path, directory=True):
        handle = self.open(path, directory)
        try:
            return self.view(handle, path, directory)['id']
        finally:
            self.close(handle)

    def capture_fd(self, fd, path):
        return self.view(msvcrt.get_osfhandle(fd), path, False)['id']

    def read_json(self, handle, path):
        before = self.view(handle, path, False)
        need(before['size'] <= 8192)
        raw = bytearray()
        while len(raw) <= 8192:
            buffer = ctypes.create_string_buffer(min(4096, 8193 - len(raw)))
            count = wintypes.DWORD()
            need(bool(self.k.ReadFile(handle, buffer, len(buffer), ctypes.byref(count), None)))
            if count.value == 0:
                break
            raw.extend(buffer.raw[:count.value])
        need(len(raw) == before['size'] and len(raw) <= 8192 and self.view(handle, path, False) == before)
        def pairs(items):
            result = {}
            for key, value in items:
                need(key not in result)
                result[key] = value
            return result
        return json.loads(raw.decode('utf-8'), object_pairs_hook=pairs)

    def dispose(self, handle):
        disposition = _Disposition(True)
        need(bool(self.k.SetFileInformationByHandle(handle, 4, ctypes.byref(disposition), ctypes.sizeof(disposition))), 'SIDECAR_DISPOSITION_UNCERTAIN')


@dataclass(frozen=True)
class _Dispatch:
    lease: object
    request_id: str
    nonce: str
    model: str
    runner: str


@dataclass(frozen=True)
class _Terminal:
    authority: object
    dispatch: object


@dataclass(frozen=True)
class _ComfyEvidence:
    dispatch_id: str
    workflow_hash: str
    prompt_id: str
    output_hash: str
    terminal: bool


class _Authority:
    def __init__(self, root, mode, process_identity, model, runner, io):
        need(mode in ('isolated_test', 'website_owned_comfy'), 'SIDECAR_PRODUCTION_AUTHORITY_MISSING')
        self.mode = mode
        self.root = Path(root).absolute()
        self.root_identity = identity(safe_info(self.root, True))
        need(isinstance(process_identity, dict) and set(process_identity) == {'pid', 'creationId'})
        need(type(process_identity['pid']) is int and process_identity['pid'] > 0)
        need(isinstance(process_identity['creationId'], str) and 1 <= len(process_identity['creationId']) <= 128)
        need(all(isinstance(v, str) and 1 <= len(v) <= 128 for v in (model, runner)))
        self.process_identity = dict(process_identity)
        self.model, self.runner = model, runner
        self.instance = str(uuid.uuid4())
        self.io = io or FileOps()

    def prove_terminal(self, dispatch, native_result):
        if self.mode == 'website_owned_comfy':
            need(isinstance(dispatch, _Dispatch) and dispatch.lease.authority is self)
            need(dispatch is dispatch.lease.dispatch and dispatch.lease.state in ('started', 'unknown'))
            need(isinstance(native_result, _ComfyEvidence))
            need(native_result.dispatch_id == dispatch.request_id and native_result.workflow_hash == dispatch.runner)
            need(native_result.prompt_id and native_result.terminal and native_result.output_hash)
            return _Terminal(self, dispatch)
        need(isinstance(dispatch, _Dispatch) and dispatch.lease.authority is self)
        need(dispatch is dispatch.lease.dispatch and dispatch.lease.state in ('started', 'unknown'))
        # This authority is fixture-only. A real worker's trusted native evidence is a separate gate.
        need(isinstance(native_result, dict) and native_result.get('done') is True)
        need(native_result.get('done_reason') == 'stop' and native_result.get('model') == dispatch.model)
        need(not native_result.get('error') and isinstance(native_result.get('message'), dict))
        need(isinstance(native_result['message'].get('content'), str))
        return _Terminal(self, dispatch)


def create_isolated_authority(root, *, mode, process_identity, model, runner, io=None):
    return _Authority(root, mode, process_identity, model, runner, io)


def create_website_comfy_authority(root, *, process_identity, workflow_hash, io=None):
    need(isinstance(workflow_hash, str) and len(workflow_hash) == 64 and all(c in '0123456789abcdef' for c in workflow_hash))
    return _Authority(root, 'website_owned_comfy', process_identity, 'website_owned_comfy_photo_v1', workflow_hash, io)


def acquire(authority):
    need(isinstance(authority, _Authority), 'SIDECAR_PRODUCTION_AUTHORITY_MISSING')
    need(identity(safe_info(authority.root, True)) == authority.root_identity)
    directory = authority.root / 'gpu-lock'
    try:
        directory.mkdir()
    except FileExistsError:
        raise HoldError('SIDECAR_RESOURCE_HELD') from None
    lease = Lease(authority, directory)
    try:
        authority.io.checkpoint('after_mkdir')
        lease._write('owner.json', lease.owner, 'owner')
        authority.io.checkpoint('after_owner')
        lease._check_owner()
        return lease
    except Exception:
        # An incomplete ownership write is not permission to clean a shared lock.
        lease.state = 'unknown'
        raise HoldError('SIDECAR_HOLD_IO_UNCERTAIN') from None


class Lease:
    def __init__(self, authority, directory):
        self.authority, self.directory = authority, directory
        self.directory_identity = identity(safe_info(directory, True))
        self.owner = {'pid': authority.process_identity['pid'], 'token': str(uuid.uuid4()),
                      'created': int(time.time() * 1000), 'schema_version': 1,
                      'service': 'website_inference', 'instance': authority.instance,
                      'process_creation': authority.process_identity['creationId']}
        self.marker = None
        self.dispatch = None
        self.terminal = None
        self.file_ids = {}
        self._native = _Native()
        self._native_root_id = self._native.capture(authority.root)
        self._native_directory_id = self._native.capture(directory)
        self._native_file_ids = {}
        self.state = 'acquired'

    def _check_directory(self):
        need(identity(safe_info(self.authority.root, True)) == self.authority.root_identity)
        need(identity(safe_info(self.directory, True)) == self.directory_identity, 'SIDECAR_OWNER_CHANGED')

    def _read(self, name):
        self._check_directory()
        file = self.directory / name
        before = safe_info(file)
        if name in self.file_ids:
            need(identity(before) == self.file_ids[name], 'SIDECAR_OWNER_CHANGED')
        fd = os.open(file, os.O_RDONLY | getattr(os, 'O_BINARY', 0))
        try:
            need(identity(os.fstat(fd)) == identity(before))
            value = os.read(fd, 8193)
            need(len(value) <= 8192)
            after = safe_info(file)
            need(identity(after) == identity(before) and after.st_size == before.st_size and after.st_mtime_ns == before.st_mtime_ns)
            return json.loads(value.decode('utf-8'))
        finally:
            os.close(fd)

    def _write(self, name, value, phase):
        self._check_directory()
        raw = json.dumps(value, separators=(',', ':'), sort_keys=True).encode('utf-8')
        need(len(raw) <= 8192)
        file = self.directory / name
        fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_BINARY', 0), 0o600)
        try:
            opened = os.fstat(fd)
            need(stat.S_ISREG(opened.st_mode) and opened.st_nlink == 1)
            self.file_ids[name] = identity(opened)
            self._native_file_ids[name] = self._native.capture_fd(fd, file)
            self.authority.io.checkpoint('after_' + phase + '_open')
            offset = 0
            while offset < len(raw):
                count = self.authority.io.write(fd, raw[offset:], phase)
                need(type(count) is int and 0 < count <= len(raw) - offset)
                offset += count
            self.authority.io.checkpoint('after_' + phase + '_write')
            self.authority.io.fsync(fd, phase)
            self.authority.io.checkpoint('after_' + phase + '_flush')
            need(identity(os.fstat(fd)) == identity(safe_info(file)))
        finally:
            os.close(fd)
        need(self._read(name) == value)
        self.authority.io.checkpoint('after_' + phase + '_readback')

    def _check_owner(self, marker=False):
        need(self._read('owner.json') == self.owner, 'SIDECAR_OWNER_CHANGED')
        if marker:
            need(self.marker is not None and self._read('website-hold.json') == self.marker, 'SIDECAR_MARKER_CHANGED')

    def prepare_dispatch(self, request_id):
        need(self.state == 'acquired')
        try:
            need(str(uuid.UUID(request_id)) == request_id and uuid.UUID(request_id).int != 0)
            self._check_owner()
            self.marker = {'schema_version': 1, 'service': 'website_inference',
                           'lease_token': self.owner['token'], 'instance': self.owner['instance'],
                           'process_creation': self.owner['process_creation'],
                           'request_id': request_id, 'state': 'dispatch_pending'}
            self._write('website-hold.json', self.marker, 'marker')
            self._check_owner(True)
            self.state = 'prepared'
        except Exception:
            self.state = 'unknown'
            raise HoldError('SIDECAR_HOLD_IO_UNCERTAIN') from None

    def begin_dispatch(self):
        need(self.state == 'prepared')
        try:
            self._check_owner(True)
            self.authority.io.checkpoint('before_dispatch')
            self.dispatch = _Dispatch(self, self.marker['request_id'], str(uuid.uuid4()), self.authority.model, self.authority.runner)
            self.state = 'started'
            self.authority.io.checkpoint('after_dispatch')
            return self.dispatch
        except Exception:
            self.state = 'unknown'
            raise HoldError('SIDECAR_HOLD_IO_UNCERTAIN') from None

    def mark_unknown(self):
        need(self.state in ('prepared', 'started', 'unknown'))
        self.state, self.terminal = 'unknown', None
        # The original marker remains continuously present; startup treats any marker as a hold.

    def mark_terminal(self, proof):
        need(isinstance(proof, _Terminal) and proof.authority is self.authority and proof.dispatch is self.dispatch)
        need(self.state in ('started', 'unknown'))
        self._check_owner(True)
        self.authority.io.checkpoint('before_terminal')
        self.terminal, self.state = proof, 'terminal'

    def release(self):
        need(self.state == 'terminal' and isinstance(self.terminal, _Terminal), 'SIDECAR_TERMINAL_REQUIRED')
        self._remove(True)

    def release_not_started(self):
        need(self.state in ('acquired', 'prepared') and self.dispatch is None, 'SIDECAR_TERMINAL_REQUIRED')
        self._remove(self.marker is not None)

    def _remove(self, marker):
        handles = []
        def opened(path, directory, expected, delete=False):
            handle = self._native.open(path, directory, delete)
            handles.append(handle)
            need(self._native.view(handle, path, directory)['id'] == expected, 'SIDECAR_OWNER_CHANGED')
            return handle
        def closed(handle):
            self._native.close(handle)
            handles.remove(handle)
        try:
            opened(self.authority.root, True, self._native_root_id)
            resource = opened(self.directory, True, self._native_directory_id, True)
            owner_path = self.directory / 'owner.json'
            owner = opened(owner_path, False, self._native_file_ids['owner.json'], True)
            hold = None
            if marker:
                marker_path = self.directory / 'website-hold.json'
                hold = opened(marker_path, False, self._native_file_ids['website-hold.json'], True)
            need(self._native.read_json(owner, owner_path) == self.owner, 'SIDECAR_OWNER_CHANGED')
            if marker:
                need(self.marker is not None and self._native.read_json(hold, marker_path) == self.marker, 'SIDECAR_MARKER_CHANGED')
                self.authority.io.checkpoint('before_release_marker')
                self._native.dispose(hold)
                closed(hold)
                self.authority.io.checkpoint('after_release_marker')
            self._native.dispose(owner)
            closed(owner)
            self.authority.io.checkpoint('after_release_owner')
            self._native.dispose(resource)
            closed(resource)
            self.state = 'released'
        except Exception:
            self.state = 'unknown'
            raise HoldError('SIDECAR_RELEASE_UNCERTAIN') from None
        finally:
            close_failed = False
            for handle in reversed(handles):
                try:
                    self._native.close(handle)
                except Exception:
                    close_failed = True
            if close_failed:
                self.state = 'unknown'
                raise HoldError('SIDECAR_HANDLE_CLOSE_UNCERTAIN') from None
