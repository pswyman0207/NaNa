"""Native GPU handoff controller. Candidate only: no generic model APIs or process termination.
All ambiguous effects retain original lease/ticket. Caller cancellation is not terminal evidence.
"""
import ctypes
from ctypes import wintypes as W
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import socket
import sys
import threading
import time
import uuid
from urllib.request import build_opener, ProxyHandler, HTTPRedirectHandler, Request
ROOT=Path(r'C:/Users/USER-REDACTED')
SOURCE_ROOT=ROOT.parents[1]/'integrated-media-r7-realpath-candidate/source'
COMFY=Path(r'C:\ComfyUI_windows_portable\ComfyUI')
MODEL={'name':'qwen3.8:27b-q4','digest':'a6404b765687a85cd4a88a179fc6590daf23d7984b98863484dd24b632fe6c2a'}
ROOT_ACL_SHA256='7cb927eda7877b20204deef1602bb28225476a673dc5626fb6b6dfcbd81d4579'
FIXED={
 'helper':SOURCE_ROOT/'worker/generated/comfy-lease-worker.py',
 'python':Path(r'C:\ComfyUI_windows_portable\python_embeded\python.exe'),
 'daemon':ROOT/'ollama-release/ollama.exe',
 'runner':ROOT/'ollama-release/lib/ollama/llama-server.exe',
 'runnerImpl':ROOT/'ollama-release/lib/ollama/llama-server-impl.dll',
 'comfyGate':COMFY/'gpu_prompt_admission.py','comfyServer':COMFY/'server.py',
 'comfyMain':COMFY/'main.py','comfyExecution':COMFY/'execution.py'}
HEX=re.compile(r'[0-9a-f]{64}')
DEC=re.compile(r'(?:0|[1-9][0-9]{0,19})')
class HandoffError(Exception):
 def __init__(self,code): self.code=code;super().__init__(code)
def need(ok,code='COMFY_HANDOFF_EVIDENCE_UNCONFIRMED'):
 if not ok: raise HandoffError(code)
def canonical(v): return json.dumps(v,sort_keys=True,separators=(',',':'),ensure_ascii=True,allow_nan=False).encode('ascii')
def unique(items):
 d=dict(items);need(len(d)==len(items),'COMFY_HANDOFF_PROTOCOL_INVALID');return d
def decode(raw): return json.loads(raw.decode('utf-8','strict'),object_pairs_hook=unique,parse_constant=lambda _:need(False))
def tick():
 k=ctypes.WinDLL('kernel32',use_last_error=True);k.GetTickCount64.restype=ctypes.c_ulonglong
 return int(k.GetTickCount64())
def decimal(v): return type(v) is str and DEC.fullmatch(v) is not None
def integer(v): return type(v) is int and v>=0
def ident(v): return type(v) is dict and set(v)=={'pid','creation'} and integer(v['pid']) and v['pid']>0 and decimal(v['creation'])
class NoRedirect(HTTPRedirectHandler):
 def redirect_request(self,*a,**kw):return None
CLIENT=build_opener(ProxyHandler({}),NoRedirect())
NATIVE_DIAGNOSTIC_CODES=frozenset(('OK','HANDOFF_BUSY','HANDOFF_EXPIRED','HANDOFF_CANCELLED','HANDOFF_IDENTITY_CHANGED','HANDOFF_GATE_HELD','HANDOFF_EVIDENCE_UNCONFIRMED','HANDOFF_IO_UNCONFIRMED','HANDOFF_PROTOCOL_INVALID'))
LOCAL_DIAGNOSTIC_CODES=frozenset(('COMFY_HANDOFF_CANCELLED', 'COMFY_HANDOFF_CANCEL_UNCONFIRMED', 'COMFY_HANDOFF_EVIDENCE_UNCONFIRMED', 'COMFY_HANDOFF_EXPIRED', 'COMFY_HANDOFF_GATE_HELD', 'COMFY_HANDOFF_HTTP_REFUSED', 'COMFY_HANDOFF_HTTP_TIMEOUT', 'COMFY_HANDOFF_IDENTITY_CHANGED', 'COMFY_HANDOFF_IDENTITY_UNKNOWN', 'COMFY_HANDOFF_NATIVE_REFUSED', 'COMFY_HANDOFF_NOT_DRAINED', 'COMFY_HANDOFF_NOT_PUBLISHED', 'COMFY_HANDOFF_PARTIAL_FENCE', 'COMFY_HANDOFF_PHOTO_MAY_HAVE_STARTED', 'COMFY_HANDOFF_PROTOCOL_INVALID', 'COMFY_HANDOFF_RESPONSE_INVALID', 'COMFY_HANDOFF_ROOT_AUTHORITY_CHANGED', 'COMFY_HANDOFF_RUNNER_EXIT_UNCONFIRMED', 'COMFY_HANDOFF_SOURCE_CHANGED', 'COMFY_HANDOFF_UNLOAD_UNCONFIRMED'))
DIAGNOSTIC_LOCK=threading.Lock()
DIAGNOSTICS=[]
def take_diagnostics():
 try:
  with DIAGNOSTIC_LOCK:
   result=DIAGNOSTICS[:];DIAGNOSTICS.clear();return result
 except Exception:return []
def diagnostic(component,phase,status=None,native_code=None,error=None):
 # Diagnostics never grant no-effect evidence or change the original exception.
 try:
  if component not in ('ollama','runner','comfy','controller') or phase not in ('control','status','identity','release_not_started'):return
  value={'event':'PUBLIC_GPU_HANDOFF_REFUSAL','component':component,'phase':phase}
  if type(status) is int and 100<=status<=599:value['httpStatus']=status
  if native_code is not None:value['nativeCode']=native_code if native_code in NATIVE_DIAGNOSTIC_CODES else 'UNRECOGNIZED'
  if error is not None:
   code=getattr(error,'code',None);value['code']=code if type(code) is str and code in LOCAL_DIAGNOSTIC_CODES else 'COMFY_HANDOFF_EVIDENCE_UNCONFIRMED'
  with DIAGNOSTIC_LOCK:
   if len(DIAGNOSTICS)<16:DIAGNOSTICS.append(value)
 except Exception:pass

def request(port,route,body=None,timeout=2,component='controller',phase='status'):
 # Fixed loopback HTTP/1.0 with absolute I/O deadline, not urllib per-read renewal.
 # A timed-out request is still a possibly committed native command.
 import select
 need(type(port) is int and 1<=port<=65535 and route.startswith('/__nana_gpu_handoff/'))
 raw=b'' if body is None else canonical(body);need(len(raw)<=1024)
 header=(('GET' if body is None else 'POST')+' '+route+' HTTP/1.0\r\nHost: 127.0.0.1\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: '+str(len(raw))+'\r\n\r\n').encode('ascii')
 payload=header+raw;end=time.monotonic()+max(.05,min(timeout,2));sock=socket.socket(socket.AF_INET,socket.SOCK_STREAM);sock.setblocking(False)
 try:
  code=sock.connect_ex(('127.0.0.1',port));need(code in (0,10035,10036,10037),'COMFY_HANDOFF_HTTP_REFUSED')
  offset=0;data=bytearray()
  while offset<len(payload):
   remaining=end-time.monotonic();need(remaining>0,'COMFY_HANDOFF_HTTP_TIMEOUT')
   _,w,e=select.select([],[sock],[sock],remaining);need(not e and w,'COMFY_HANDOFF_HTTP_TIMEOUT')
   need(sock.getsockopt(socket.SOL_SOCKET,socket.SO_ERROR)==0,'COMFY_HANDOFF_HTTP_REFUSED')
   sent=sock.send(payload[offset:]);need(sent>0);offset+=sent
  while True:
   remaining=end-time.monotonic();need(remaining>0,'COMFY_HANDOFF_HTTP_TIMEOUT')
   r,_,e=select.select([sock],[],[sock],remaining);need(not e and r,'COMFY_HANDOFF_HTTP_TIMEOUT')
   part=sock.recv(min(4096,12289-len(data)))
   if not part:break
   data.extend(part);need(len(data)<=12288,'COMFY_HANDOFF_RESPONSE_INVALID')
  header,sep,raw=bytes(data).partition(b'\r\n\r\n');need(sep and len(header)<=8192 and len(raw)<=4096)
  lines=header.split(b'\r\n')
  if lines[0] not in (b'HTTP/1.0 200 OK',b'HTTP/1.1 200 OK'):
   status=None;native_code='UNRECOGNIZED'
   try:
    parts=lines[0].split(b' ',2)
    if len(parts)>=2 and parts[0] in (b'HTTP/1.0',b'HTTP/1.1') and len(parts[1])==3 and parts[1].isdigit():status=int(parts[1])
    rejected=decode(raw)
    if type(rejected) is dict and set(rejected)=={'code'} and type(rejected['code']) is str:native_code=rejected['code']
   except Exception:pass
   diagnostic(component,phase,status,native_code)
   need(False,'COMFY_HANDOFF_HTTP_REFUSED')
  headers={}
  for line in lines[1:]:
   k,sep,v=line.partition(b':');k=k.lower();need(sep and k not in headers);headers[k]=v.strip()
  need(b'transfer-encoding' not in headers and b'content-encoding' not in headers,'COMFY_HANDOFF_RESPONSE_INVALID')
  if b'content-length' in headers:need(headers[b'content-length'].isdigit() and int(headers[b'content-length'])==len(raw))
  v=decode(raw);need(type(v) is dict);return v
 finally:sock.close()

def acl_hash(path):
 a=ctypes.WinDLL('advapi32',use_last_error=True);k=ctypes.WinDLL('kernel32',use_last_error=True)
 a.GetFileSecurityW.argtypes=[W.LPCWSTR,W.DWORD,W.LPVOID,W.DWORD,ctypes.POINTER(W.DWORD)];a.GetFileSecurityW.restype=W.BOOL
 a.ConvertSecurityDescriptorToStringSecurityDescriptorW.argtypes=[W.LPVOID,W.DWORD,W.DWORD,ctypes.POINTER(W.LPWSTR),ctypes.POINTER(W.ULONG)];a.ConvertSecurityDescriptorToStringSecurityDescriptorW.restype=W.BOOL
 k.LocalFree.argtypes=[W.HLOCAL];k.LocalFree.restype=W.HLOCAL
 n=W.DWORD();a.GetFileSecurityW(str(path),7,None,0,ctypes.byref(n));need(0<n.value<=65536)
 b=ctypes.create_string_buffer(n.value);need(a.GetFileSecurityW(str(path),7,b,len(b),ctypes.byref(n)))
 p=W.LPWSTR();size=W.ULONG();need(a.ConvertSecurityDescriptorToStringSecurityDescriptorW(b,1,7,ctypes.byref(p),ctypes.byref(size)))
 try:return hashlib.sha256(p.value.encode('ascii')).hexdigest()
 finally:k.LocalFree(p)

class Entry(ctypes.Structure):
    _fields_=[('size',W.DWORD),('usage',W.DWORD),('pid',W.DWORD),('heap',ctypes.c_size_t),
      ('module',W.DWORD),('threads',W.DWORD),('parent',W.DWORD),('priority',W.LONG),('flags',W.DWORD),('exe',W.WCHAR*260)]
class Tcp(ctypes.Structure):
    _fields_=[(n,W.DWORD) for n in ('state','local','port','remote','remote_port','pid')]

def process_rows():
    k=ctypes.WinDLL('kernel32',use_last_error=True)
    k.CreateToolhelp32Snapshot.argtypes=[W.DWORD,W.DWORD];k.CreateToolhelp32Snapshot.restype=W.HANDLE
    k.Process32FirstW.argtypes=[W.HANDLE,ctypes.POINTER(Entry)];k.Process32FirstW.restype=W.BOOL
    k.Process32NextW.argtypes=[W.HANDLE,ctypes.POINTER(Entry)];k.Process32NextW.restype=W.BOOL
    k.CloseHandle.argtypes=[W.HANDLE];k.CloseHandle.restype=W.BOOL
    h=k.CreateToolhelp32Snapshot(2,0);need(h!=ctypes.c_void_p(-1).value,'COMFY_HANDOFF_IDENTITY_UNKNOWN')
    rows=[]
    try:
        e=Entry();e.size=ctypes.sizeof(e)
        ok=k.Process32FirstW(h,ctypes.byref(e))
        while ok:
            rows.append((int(e.pid),int(e.parent),str(e.exe).lower()))
            ok=k.Process32NextW(h,ctypes.byref(e))
        need(ctypes.get_last_error()==18,'COMFY_HANDOFF_IDENTITY_UNKNOWN')
        return rows
    finally:k.CloseHandle(h)

def image_path(handle):
    k=ctypes.WinDLL('kernel32',use_last_error=True)
    k.QueryFullProcessImageNameW.argtypes=[W.HANDLE,W.DWORD,W.LPWSTR,ctypes.POINTER(W.DWORD)]
    k.QueryFullProcessImageNameW.restype=W.BOOL
    n=W.DWORD(32768);b=ctypes.create_unicode_buffer(n.value)
    need(k.QueryFullProcessImageNameW(handle,0,b,ctypes.byref(n)),'COMFY_HANDOFF_IDENTITY_UNKNOWN')
    return str(Path(b.value).resolve()).casefold()

def listener_owner(port,pid,component):
    api=ctypes.WinDLL('iphlpapi',use_last_error=True).GetExtendedTcpTable
    api.argtypes=[ctypes.c_void_p,ctypes.POINTER(W.DWORD),W.BOOL,W.ULONG,ctypes.c_int,W.ULONG];api.restype=W.DWORD
    size=W.DWORD(0);need(api(None,ctypes.byref(size),False,2,5,0)==122,'COMFY_HANDOFF_IDENTITY_UNKNOWN')
    need(4<=size.value<=8388608,'COMFY_HANDOFF_IDENTITY_UNKNOWN')
    data=ctypes.create_string_buffer(size.value);need(api(data,ctypes.byref(size),False,2,5,0)==0,'COMFY_HANDOFF_IDENTITY_UNKNOWN')
    count=W.DWORD.from_buffer(data).value;need(4+count*ctypes.sizeof(Tcp)<=len(data),'COMFY_HANDOFF_IDENTITY_UNKNOWN')
    rows=[Tcp.from_buffer_copy(data,4+i*ctypes.sizeof(Tcp)) for i in range(count)]
    matches=[r for r in rows if r.state==2 and socket.ntohs(r.port&0xffff)==port]
    if component=='comfy' and port==8188:
        allowed={0x0100007f,int.from_bytes(socket.inet_aton('0.0.0.0'),'little')}
        need(matches and any(r.local==0x0100007f for r in matches) and all(r.pid==pid and r.local in allowed for r in matches),'COMFY_HANDOFF_IDENTITY_UNKNOWN')
    else:
        need(matches and all(r.pid==pid and r.local==0x0100007f for r in matches),'COMFY_HANDOFF_IDENTITY_UNKNOWN')


class Controller:
 def __init__(self,lease,hold,unknown,gid,workflow,issued,deadline,cancelled,producer):
  self.lease,self.hold,self.unknown=lease,hold,unknown
  self.gid,self.workflow,self.issued,self.deadline=gid,workflow,issued,deadline
  self.producer=decode(canonical(producer));self.witness_client=None;self.native_witness=None;self.database_records={}
  self.cancelled=cancelled;self.lock=threading.RLock();self.publish_lock=threading.RLock()
  self.seq={'ollama':0,'runner':0,'comfy':0};self.attempted=set();self.accepted=set()
  self.ticket=None;self.ticket_hash=None;self.marker=None;self.published=False;self.closed=False
  self.native=hold._Native() if lease is None else lease._native;self.files=[];self.parent_handles={};self.witnesses={};self.pe=None
  self.unload_seq=None;self.ports={'ollama':11434,'comfy':8188}
  self.stage='preflight';self.grant_issued=False;self.closure_evidence=None;self.helper_identity=None;self.lease_identity=None;self.enrollment_started=False;self.native_enrollment=None;self.native_observation=None;self.prelease_ack=None;self.binding_ack=None;self.ticket_ack=None;self.continue_attempted=False
 def setup_prelease(self,identity):
  # Candidate gate remains until owner PRELEASE/SETUP-ENDED full lifecycle is reviewed.
  need(self.lease is None and self.witness_client is None and self.native_observation is None)
  need(type(identity) is dict and set(identity)=={'pid','creationId'} and identity['pid']==os.getpid() and decimal(identity['creationId']))
  need(type(self.producer) is dict and set(self.producer)=={'enrollmentId','workerCreation','enrollmentDigest'})
  need(str(uuid.UUID(self.producer['enrollmentId']))==self.producer['enrollmentId'] and decimal(self.producer['workerCreation']) and HEX.fullmatch(self.producer['enrollmentDigest']))
  raw=self.read_raw(FIXED['helper'],2097152,retain=True,protected=False)
  self.helper_identity={'pid':identity['pid'],'creation':identity['creationId'],'sourceHash':hashlib.sha256(raw).hexdigest()}
  g=self.load_witness_module('waProducerJob.py','bc92b62c837ba00a7827498f969570a9880b2d82b31f0d86998ccb5382991bf3')
  core=self.load_witness_module('gpuExecutionWitness.py','1707d16a179ccf40244d550e4667430364a7cb7b31f0f960bb0ce14fcacc3cf9')
  client=self.load_witness_module('gpuExecutionWitnessClient.py','904f5535abd6d8a799d3a5970618e13e719c83a881b1dd9cd6e403509fa8b252')
  self.witness_client=client.WitnessClient(g,core)
  self.witness_client.capture_ancestors()
  self.capture_prelease_observation()
  self.prelease_ack=self.witness_client.prelease(self.native_observation,self.producer,self.deadline,self.cancelled.is_set)
  self.fresh()
  return self.native_observation
 def attach_lease(self,lease):
  need(self.lease is None and self.prelease_ack is not None and self.native_observation is not None)
  # Same controller retains all original files, ancestry and native process witnesses.
  self.lease=lease
  need(lease.owner['pid']==self.helper_identity['pid'] and lease.owner['process_creation']==self.helper_identity['creation'])
  return self.setup_identity()
 def setup_identity(self):
  need(self.lease is not None and self.prelease_ack is not None and self.native_observation is not None)
  self.lease._check_owner(self.lease.marker is not None)
  raw=self.read_raw(self.lease.directory/'owner.json');did=self.lease._native_directory_id
  self.lease_identity={'directoryVolume':str(did[0]),'directoryIndex':str((did[1]<<32)|did[2]),'ownerToken':self.lease.owner['token'],'ownerRecordHash':hashlib.sha256(raw).hexdigest()}
  self.recheck_native_enrollment()
  o=self.native_observation
  e={k:v for k,v in o.items() if k not in ('purpose','preleaseId','observationDigest')}
  e.update(purpose='nana_gpu_execution_enrollment_v1',enrollmentId=o['preleaseId'],leaseIdentity=self.lease_identity)
  e['enrollmentDigest']=hashlib.sha256(canonical(e)).hexdigest()
  self.enrollment_started=True
  self.write_closure_evidence('GPU-EXECUTION-ENROLLMENT-'+e['enrollmentId']+'.json',e)
  self.native_enrollment=e
  self.native_witness=self.witness_client.enroll(e,self.producer,self.deadline,self.cancelled.is_set)
  self.fresh()
  return {'helperIdentity':self.helper_identity,'leaseIdentity':self.lease_identity,'bootId':e['bootId'],'nativeEnrollment':e,'nativeWitness':self.native_witness}
 def load_witness_module(self,leaf,expected):
  # Fixed call sites only. Captured, hash-checked bytes are also the executed bytes.
  need(leaf in ('waProducerJob.py','gpuExecutionWitness.py','gpuExecutionWitnessClient.py'))
  path=SOURCE_ROOT/'worker/generated'/leaf
  raw=self.read_raw(path,2097152,retain=True,protected=False)
  need(hashlib.sha256(raw).hexdigest()==expected,'COMFY_HANDOFF_SOURCE_CHANGED')
  name='nana_pinned_'+leaf[:-3]
  spec=importlib.util.spec_from_file_location(name,path);module=importlib.util.module_from_spec(spec)
  sys.modules[name]=module;exec(compile(raw,str(path),'exec'),module.__dict__)
  return module
 def write_closure_evidence(self,leaf,value):
  # Exclusive immutable creation, root authority and exact retained readback. No caller path.
  need(re.fullmatch(r'(?:GPU-HANDOFF-(?:NOT-STARTED|TERMINAL)-[a-f0-9-]{36}-(?:PRE|RELEASED)|GPU-EXECUTION-ENROLLMENT-[a-f0-9-]{36}|GPU-EXECUTION-BINDING-[a-f0-9-]{36}-(?:ACQUIRED|PUBLISHED))\.json',leaf))
  path=ROOT/leaf;self.retain_parents(path)
  need(acl_hash(ROOT)==ROOT_ACL_SHA256,'COMFY_HANDOFF_ROOT_AUTHORITY_CHANGED')
  raw=canonical(value);need(len(raw)<=32768)
  fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_BINARY,0o600)
  with os.fdopen(fd,'wb') as f:f.write(raw);f.flush();os.fsync(f.fileno())
  need(self.read_raw(path,32768,retain=True)==raw)
  return hashlib.sha256(raw).hexdigest()
 def release_not_started_evidenced(self,graph):
  need(type(graph) is str and HEX.fullmatch(graph) and self.helper_identity is not None and self.lease_identity is not None)
  need(not self.grant_issued and self.lease.dispatch is None and self.lease.state in ('acquired','prepared'),'COMFY_HANDOFF_PHOTO_MAY_HAVE_STARTED')
  if self.stage=='preflight':
   need(not self.attempted and not self.published and self.ticket is None and self.marker is None)
   basis='pre_publication';proof={'stage':'preflight','nativeCommandsAttempted':0,'publicationStarted':False,'dispatchGrantIssued':False}
  else:
   need(self.closed and self.closure_evidence is not None and self.stage=='native_closed_no_photo')
   basis='native_closed_no_photo';proof=self.closure_evidence
  self.root_guard();receipt_id=str(uuid.uuid4())
  common={'version':1,'purpose':'nana_gpu_handoff_not_started_v1','receiptId':receipt_id,'bootId':self.unknown.boot_identity(),'generationId':self.gid,'workflowHash':self.workflow,'graphHash':graph,'helper':self.helper_identity,'lease':self.lease_identity,'basis':basis,'handoffId':None if self.ticket is None else self.ticket['handoffId'],'ticketHash':self.ticket_hash,'submitNeverStarted':True}
  pre={**common,'purpose':'nana_gpu_handoff_not_started_pre_release_v1','evidence':proof,'observedTickMs':str(tick())}
  prehash=self.write_closure_evidence('GPU-HANDOFF-NOT-STARTED-'+receipt_id+'-PRE.json',pre)
  self.close_lease_directory_handle();self.lease.release_not_started()
  need(self.lease.state=='released')
  result={**common,'leaseReleased':True,'preReleaseEvidenceHash':prehash,'observedTickMs':str(tick())}
  result['receiptDigest']=hashlib.sha256(canonical(result)).hexdigest()
  self.write_closure_evidence('GPU-HANDOFF-NOT-STARTED-'+receipt_id+'-RELEASED.json',result)
  return result
 def release_terminal_evidenced(self,graph,command,native_evidence,authority):
  need(self.closed and self.closure_evidence is not None and self.stage=='native_closed_terminal')
  need(self.lease.dispatch is not None and self.lease.state in ('started','unknown'))
  # The helper has already independently verified original native history and image bytes.
  terminal=authority.prove_terminal(self.lease.dispatch,native_evidence)
  self.root_guard();receipt_id=str(uuid.uuid4())
  common={'version':1,'purpose':'nana_gpu_handoff_terminal_v1','receiptId':receipt_id,'bootId':self.unknown.boot_identity(),'generationId':self.gid,'workflowHash':self.workflow,'graphHash':graph,'dispatchToken':self.lease.dispatch.nonce,'helper':self.helper_identity,'lease':self.lease_identity,'handoffId':self.ticket['handoffId'],'ticketHash':self.ticket_hash,'promptId':command['promptId'],'contentHash':command['contentHash'],'byteLength':command['byteLength'],'mime':command['mime'],'nativeCompleted':True}
  pre={**common,'purpose':'nana_gpu_handoff_terminal_pre_release_v1','evidence':self.closure_evidence,'observedTickMs':str(tick())}
  prehash=self.write_closure_evidence('GPU-HANDOFF-TERMINAL-'+receipt_id+'-PRE.json',pre)
  self.close_lease_directory_handle();self.lease.mark_terminal(terminal);self.lease.release();need(self.lease.state=='released')
  result={**common,'leaseReleased':True,'preReleaseEvidenceHash':prehash,'observedTickMs':str(tick())}
  result['receiptDigest']=hashlib.sha256(canonical(result)).hexdigest()
  self.write_closure_evidence('GPU-HANDOFF-TERMINAL-'+receipt_id+'-RELEASED.json',result)
  return result
 def handle_sddl(self,handle):
     adv=ctypes.WinDLL('advapi32',use_last_error=True)
     adv.GetSecurityInfo.argtypes=[W.HANDLE,W.DWORD,W.DWORD,ctypes.c_void_p,ctypes.c_void_p,ctypes.c_void_p,ctypes.c_void_p,ctypes.POINTER(ctypes.c_void_p)]
     adv.GetSecurityInfo.restype=W.DWORD
     adv.ConvertSecurityDescriptorToStringSecurityDescriptorW.argtypes=[ctypes.c_void_p,W.DWORD,W.DWORD,ctypes.POINTER(W.LPWSTR),ctypes.POINTER(W.ULONG)]
     sd=ctypes.c_void_p();text=W.LPWSTR();size=W.ULONG()
     self.native.k.LocalFree.argtypes=[W.HLOCAL]
     need(adv.GetSecurityInfo(handle,1,7,None,None,None,None,ctypes.byref(sd))==0)
     try:
         need(adv.ConvertSecurityDescriptorToStringSecurityDescriptorW(sd,1,7,ctypes.byref(text),ctypes.byref(size)))
         try:return text.value
         finally:self.native.k.LocalFree(text)
     finally:self.native.k.LocalFree(sd)
 def protected_leaf(self,handle):
     sid='S-1-5-21-1288204440-2098162040-1971883504-1001'
     expected='O:'+sid+'G:'+sid+'D:AI(A;ID;0x1200a9;;;S-1-5-21-1288204440-2098162040-1971883504-1002)(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;FA;;;'+sid+')'
     need(self.handle_sddl(handle)==expected,'COMFY_HANDOFF_IDENTITY_CHANGED')
 def retain_parents(self,path):
  for parent in reversed(path.parents):
   key=str(parent)
   if key not in self.parent_handles:
    h=self.native.k.CreateFileW(str(parent),0x20080,3,None,3,0x2200000,None)
    need(h not in (None,ctypes.c_void_p(-1).value))
    try:view=self.native.view(h,parent,True)
    except BaseException:self.native.close(h);raise
    self.parent_handles[key]=(h,view)
   h,view=self.parent_handles[key]
   need(self.native.view(h,parent,True)['id']==view['id'])
   if parent==ROOT:need(hashlib.sha256(self.handle_sddl(h).encode('ascii')).hexdigest()==ROOT_ACL_SHA256,'COMFY_HANDOFF_ROOT_AUTHORITY_CHANGED')
   if self.lease is not None and parent==self.lease.directory:need(view['id']==self.lease._native_directory_id)
 def close_lease_directory_handle(self):
  entry=self.parent_handles.pop(str(self.lease.directory),None)
  if entry is not None:self.native.close(entry[0])
 def read_raw(self,path,limit=8192,retain=False,protected=True):
  self.retain_parents(path)
  for parent in (path.parent,*path.parent.parents):self.hold.safe_info(parent,True)
  self.hold.safe_info(path);h=self.native.open(path)
  try:
   if protected:self.protected_leaf(h)
   before=self.native.view(h,path,False);need(before['size']<=limit)
   raw=bytearray()
   while len(raw)<=limit:
    buf=ctypes.create_string_buffer(min(65536,limit+1-len(raw)));n=W.DWORD()
    need(self.native.k.ReadFile(h,buf,len(buf),ctypes.byref(n),None))
    if not n.value:break
    raw.extend(buf.raw[:n.value])
   need(len(raw)==before['size'] and self.native.view(h,path,False)==before)
   if retain:self.files.append((h,path,before));h=None
   return bytes(raw)
  finally:
   if h is not None:self.native.close(h)
 def read(self,path):return decode(self.read_raw(path))
 def root_guard(self):
  self.retain_parents(ROOT/'HANDOFF-SOURCES.json')
  self.hold.safe_info(ROOT,True);need(HEX.fullmatch(ROOT_ACL_SHA256) and acl_hash(ROOT)==ROOT_ACL_SHA256,'COMFY_HANDOFF_ROOT_AUTHORITY_CHANGED')
  if self.lease is not None:self.lease._check_owner(self.lease.marker is not None)
  for leaf in ('MAINTENANCE-HOLD.json','ADMISSION-INTENT.json','REOPEN-INTENT.json','OLLAMA-STOP-REQUEST.json'):
   need(not (ROOT/leaf).exists(),'COMFY_HANDOFF_GATE_HELD')
  for leaf in ('recovery-quarantine.json','website-unknown.json','website-owner-witness.json'):
   if self.lease is not None:need(not (self.lease.directory/leaf).exists(),'COMFY_HANDOFF_GATE_HELD')
  need(not (ROOT.parents[1]/'nana-inference/service/private/quarantine.json').exists(),'COMFY_HANDOFF_GATE_HELD')
  for leaf in ('OLLAMA-ADMISSION.json','RUNNER-ADMISSION.json','COMFY-ADMISSION.json'):
   v=self.read(ROOT/leaf)
   need(set(v)=={'version','phase','incident'} and type(v['version']) is int and v['version']==1 and v['phase']=='open' and type(v['incident']) is str and HEX.fullmatch(v['incident']),'COMFY_HANDOFF_GATE_HELD')
  for h,p,before in self.files:need(self.native.view(h,p,False)==before,'COMFY_HANDOFF_SOURCE_CHANGED')
 def fresh(self):
  self.root_guard();need(not self.cancelled.is_set(),'COMFY_HANDOFF_CANCELLED')
  need(self.issued<=tick()<self.deadline,'COMFY_HANDOFF_EXPIRED')
 def pin_sources(self):
  raw=self.read_raw(ROOT/'HANDOFF-SOURCES.json',retain=True);m=decode(raw)
  need(set(m)=={'version','purpose','model','files'} and m['version']==1 and type(m['version']) is int and m['purpose']=='nana_gpu_handoff_sources_v1' and m['model']==MODEL)
  need(type(m['files']) is dict and set(m['files'])==set(FIXED));self.manifest=m
  for key,p in FIXED.items():
   entry=m['files'][key];need(type(entry) is dict and set(entry)=={'path','sha256'} and type(entry['path']) is str and os.path.normcase(entry['path'].replace('/',os.sep))==os.path.normcase(str(p)) and type(entry['sha256']) is str and HEX.fullmatch(entry['sha256']))
   data=self.read_raw(p,limit=268435456,retain=True,protected=False);need(hashlib.sha256(data).hexdigest()==entry['sha256'],'COMFY_HANDOFF_SOURCE_CHANGED')
  source=ROOT/'control/process_exit.py'
  data=self.read_raw(source,65536,retain=True,protected=False);need(hashlib.sha256(data).hexdigest()=='eef6e6a961b4748088d4f6dd9638dd0db70b684393050b12affcc78dfd17b1a9')
  spec=importlib.util.spec_from_file_location('gpu_handoff_process_exit',source);self.pe=importlib.util.module_from_spec(spec);sys.modules[spec.name]=self.pe;spec.loader.exec_module(self.pe)
 def witness(self,name,identity,path):
  need(ident(identity));w=self.pe.ExitWitness(self.pe.Identity(identity['pid'],int(identity['creation'])))
  w.__enter__();self.witnesses[name]=w
  need(not w.exited() and image_path(w._handle)==str(path).casefold(),'COMFY_HANDOFF_IDENTITY_CHANGED')
  return w
 def owner(self,name):
  leaf='OLLAMA-OWNER.json' if name=='ollama' else 'COMFY-OWNER.json'
  v=self.read(ROOT/leaf);keys={'pid','process_creation','boot','nonce' if name=='ollama' else 'generation'}
  need(type(v) is dict and set(v)==keys and type(v['pid']) is int and v['pid']>0 and type(v['process_creation']) is int and v['process_creation']>0 and v['boot']==self.unknown.boot_identity())
  return v
 def check_process(self,component):
  w=self.witnesses[component];need(not w.exited(),'COMFY_HANDOFF_IDENTITY_CHANGED')
  listener_owner(self.ports[component],self.identities[component]['pid'],component)
 def capture_prelease_observation(self):
  need(self.lease is None and self.native_observation is None)
  self.pin_sources();self.fresh()
  daemon=self.owner('ollama');comfy=self.owner('comfy')
  self.identities={'ollama':{'pid':daemon['pid'],'creation':str(daemon['process_creation'])},'comfy':{'pid':comfy['pid'],'creation':str(comfy['process_creation'])}}
  self.witness('ollama',self.identities['ollama'],FIXED['daemon']);self.witness('comfy',self.identities['comfy'],FIXED['python'])
  self.check_process('ollama');self.check_process('comfy')
  v=request(11434,'/__nana_gpu_handoff/identity',component='ollama',phase='identity')
  need(set(v)=={'version','purpose','daemon','model','runner','observedTickMs'} and type(v['version']) is int and v['version']==1 and v['purpose']=='nana_gpu_handoff_identity_v1' and v['daemon']==self.identities['ollama'] and v['model']==MODEL and decimal(v['observedTickMs']) and self.issued<=int(v['observedTickMs'])<=tick())
  runner=v['runner']
  if runner is not None:
   need(type(runner) is dict and set(runner)=={'pid','creation','port'} and type(runner['port']) is int and 1<=runner['port']<=65535)
   ri={'pid':runner['pid'],'creation':runner['creation']};need(ident(ri) and int(ri['creation'])>=daemon['process_creation'])
   need(any(p==ri['pid'] and parent==daemon['pid'] and name=='llama-server.exe' for p,parent,name in process_rows()))
   self.identities['runner']=ri;self.ports['runner']=runner['port'];self.witness('runner',ri,FIXED['runner']);self.check_process('runner')
  self.capture_runner=runner
  self.capture_owners={'ollama':daemon,'comfy':comfy}
  def managed(name,key):
   return {**self.identities[name],'imageHash':self.manifest['files'][key]['sha256'],'ownerRecordHash':hashlib.sha256(self.read_raw(ROOT/('OLLAMA-OWNER.json' if name=='ollama' else 'COMFY-OWNER.json'))).hexdigest()}
  e={'version':1,'purpose':'nana_gpu_prelease_observation_v1','preleaseId':str(uuid.uuid4()),
   'bootId':self.unknown.boot_identity(),'generationId':self.gid,'workflowHash':self.workflow,
   'helperIdentity':self.helper_identity,
   'managedOwners':{'ollama':managed('ollama','daemon'),'comfy':managed('comfy','python')},
   'runner':None if runner is None else {**runner,'imageHash':self.manifest['files']['runner']['sha256']},
   'manifestHash':hashlib.sha256(self.read_raw(ROOT/'HANDOFF-SOURCES.json')).hexdigest(),'observedTickMs':str(tick())}
  e['observationDigest']=hashlib.sha256(canonical(e)).hexdigest()
  self.native_observation=e
 def recheck_native_enrollment(self):
  original=self.native_enrollment if self.native_enrollment is not None else self.native_observation
  need(original is not None and original['bootId']==self.unknown.boot_identity())
  for name in ('ollama','comfy'):
   need(self.owner(name)==self.capture_owners[name],'COMFY_HANDOFF_ENROLLMENT_CHANGED')
   self.check_process(name)
  v=request(11434,'/__nana_gpu_handoff/identity',component='ollama',phase='identity')
  need(type(v) is dict and v.get('daemon')==self.identities['ollama'] and v.get('model')==MODEL and v.get('runner')==self.capture_runner,'COMFY_HANDOFF_ENROLLMENT_CHANGED')
  if self.capture_runner is not None:self.check_process('runner')
  need(hashlib.sha256(self.read_raw(ROOT/'HANDOFF-SOURCES.json')).hexdigest()==original['manifestHash'])
 def publish_database_prepared(self,stage,readback):
  # Input is the runtime's formal DB readback over the original private pipe.
  # This helper binds its own producer/ticket; it does not independently query DB.
  from datetime import datetime,timezone
  need(stage in ('acquired','published') and stage not in self.database_records)
  self.fresh();need(self.native_witness is not None and self.witness_client is not None)
  self.witness_client.alive()
  r=decode(canonical(readback))
  keys={'found','bindingId','bindingDigest','accountId','operationId','generationId','originalWorkerInstance','quotaAttempt','serviceAccountRef','graphHash','workflowHash','binding','generationState','ticket','retirement','sendAuthorized','generationAuthorized','resourceReleaseAuthorized','scope','requestDigest','readObservedAt'}
  need(type(r) is dict and set(r)==keys and r['found'] is True and r['retirement'] is None and all(r[k] is False for k in ('sendAuthorized','generationAuthorized','resourceReleaseAuthorized')))
  for k in ('bindingId','accountId','operationId','originalWorkerInstance','quotaAttempt'):need(type(r[k]) is str and str(uuid.UUID(r[k]))==r[k])
  for k in ('bindingDigest','graphHash','workflowHash','requestDigest'):need(type(r[k]) is str and HEX.fullmatch(r[k]))
  need(r['generationId']==self.gid and r['workflowHash']==self.workflow and type(r['scope']) is dict and r['scope'].get('accountId')==r['accountId'])
  expected={'version':1,'producer':self.producer,'helperIdentity':self.helper_identity,'leaseIdentity':self.lease_identity,'bootId':self.native_enrollment['bootId'],'nativeEnrollment':self.native_enrollment,'nativeWitness':self.native_witness}
  need(r['binding']==expected)
  wid=self.native_witness['witnessId'];eraw=self.read_raw(ROOT/('GPU-EXECUTION-'+wid+'-ENROLLED.json'),65536)
  need(hashlib.sha256(eraw).hexdigest()==self.native_witness['recordHash']);e=decode(eraw)
  need(str(uuid.UUID(e['episodeId']))==e['episodeId'])
  worker=decode(self.read_raw(ROOT/('WA-SUPERVISOR-EPISODE-'+e['episodeId']+'-WORKER.json'),16384))
  v=worker['enrollment']
  need(v['workerInstance']==r['originalWorkerInstance'] and v['serviceAccountRef']==r['serviceAccountRef'] and v['workerPid']==self.witness_client.actors['worker']['pid'] and v['workerCreation']==self.witness_client.actors['worker']['creation'] and worker['enrollmentDigest']==self.producer['enrollmentDigest'])
  if stage=='acquired':
   need(self.ticket is None and self.binding_ack is None and r['ticket'] is None and r['generationState']=='prepared')
  else:
   need('acquired' in self.database_records and self.ticket is not None and self.binding_ack is not None and not self.continue_attempted and r['generationState']=='started')
   a=self.database_records['acquired']['readback'];stable=set(a)-{'ticket','generationState','retirement','readObservedAt'}
   need(all(a[k]==r[k] for k in stable))
   t=r['ticket'];need(type(t) is dict and set(t)=={'eventId','ticketRaw','ticketHash','comfyIdentity','requestDigest'})
   need(str(uuid.UUID(t['eventId']))==t['eventId'] and HEX.fullmatch(t['requestDigest']) and t['ticketRaw']==canonical(self.ticket).decode('ascii') and t['ticketHash']==self.ticket_hash and t['comfyIdentity']==self.identities['comfy'])
  now=datetime.now(timezone.utc);observed=datetime.fromisoformat(r['readObservedAt'].replace('Z','+00:00'))
  need(observed.tzinfo is not None and observed<=now)
  record={'version':1,'purpose':'nana_gpu_execution_database_prepared_v1','recordId':str(uuid.uuid4()),'bindingId':r['bindingId'],'witnessId':wid,'ownerEnrollmentRecordHash':self.native_witness['recordHash'],'stage':stage,'readback':r,'recordedAt':now.isoformat().replace('+00:00','Z'),'noSendAuthority':True,'noResourceReleaseAuthority':True}
  raw=canonical(record);need(len(raw)<=32768)
  digest=self.write_closure_evidence('GPU-EXECUTION-BINDING-'+r['bindingId']+'-'+stage.upper()+'.json',record)
  self.database_records[stage]=record
  return {'state':'database_prepared','stage':stage,'bindingId':r['bindingId'],'recordId':record['recordId'],'recordHash':digest}
 def publish_bound(self,graph,ack):
  need(type(ack) is dict and set(ack)=={'recorded','bindingId','bindingDigest','quotaAttempt','originalWorkerInstance','noSendAuthority'})
  need(ack['recorded'] is True and ack['noSendAuthority'] is True and type(ack['bindingDigest']) is str and HEX.fullmatch(ack['bindingDigest']))
  for k in ('bindingId','quotaAttempt','originalWorkerInstance'):need(type(ack[k]) is str and str(uuid.UUID(ack[k]))==ack[k])
  need('acquired' in self.database_records);a=self.database_records['acquired']['readback']
  need(all(ack[k]==a[k] for k in ('bindingId','bindingDigest','quotaAttempt','originalWorkerInstance')) and graph==a['graphHash'])
  need(self.binding_ack is None and self.ticket is None);self.binding_ack=dict(ack)
  self.publish(graph)
  return {'state':'ticket_published','bindingId':ack['bindingId'],'ticketRaw':canonical(self.ticket).decode('ascii'),'ticketHash':self.ticket_hash,'comfyIdentity':self.identities['comfy']}
 def publish(self,graph):
  self.fresh();need(self.ticket is None and HEX.fullmatch(graph))
  self.recheck_native_enrollment();self.fresh();runner=self.capture_runner
  owner_raw=self.read_raw(self.lease.directory/'owner.json');did=self.lease._native_directory_id
  def image(name,key):return {**self.identities[name],'imageHash':self.manifest['files'][key]['sha256']}
  t={'version':1,'purpose':'nana_gpu_photo_handoff_v1','handoffId':str(uuid.uuid4()),'bootId':self.unknown.boot_identity(),
   'owner':{'pid':os.getpid(),'creation':self.lease.owner['process_creation'],'sourceHash':self.manifest['files']['helper']['sha256']},
   'lease':{'directoryVolume':str(did[0]),'directoryIndex':str((did[1]<<32)|did[2]),'ownerToken':self.lease.owner['token'],'ownerRecordHash':hashlib.sha256(owner_raw).hexdigest()},
   'generationId':self.gid,'workflowHash':self.workflow,'graphHash':graph,'model':MODEL,
   'daemon':image('ollama','daemon'),'runner':None if runner is None else image('runner','runner'),
   'issuedTickMs':str(self.issued),'deadlineTickMs':str(self.deadline)}
  raw=canonical(t);need(len(raw)<=8192);self.stage='publication_started';self.ticket=t;self.ticket_hash=hashlib.sha256(raw).hexdigest()
  self.marker={'version':1,'purpose':'nana_gpu_photo_handoff_lease_v1','handoffId':t['handoffId'],'ticketHash':self.ticket_hash}
  # Marker makes existing exact-inventory unknown recovery fail closed, never overrides its authority.
  with self.publish_lock:
   self.fresh();self.lease._write('website-handoff.json',self.marker,'handoff')
   p=ROOT/('GPU-HANDOFF-'+t['handoffId']+'.json');fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_BINARY,0o600)
   try:
    with os.fdopen(fd,'wb') as f:f.write(raw);f.flush();os.fsync(f.fileno())
   finally:pass
   need(self.read_raw(p,retain=True)==raw);self.published=True;self.stage='published'
 def ack(self,c,v,status=False):
  keys={'version','purpose','component','handoffId','ticketHash','sequence','pid','creation','state','cancelled','sideEffectStarted','sideEffectTerminal','observedTickMs','code'}
  need(set(v)==keys|({'nativeObservation'} if status else set()))
  need(type(v['version']) is int and v['version']==1 and v['purpose']=='nana_gpu_handoff_ack_v1' and v['component']==c and v['handoffId']==self.ticket['handoffId'] and v['ticketHash']==self.ticket_hash)
  need(integer(v['sequence']) and v['pid']==self.identities[c]['pid'] and type(v['pid']) is int and v['creation']==self.identities[c]['creation'])
  need(v['state'] in ('sealed','draining','drained','effect_pending','effect_terminal','closed','held_unknown'))
  need(all(type(v[k]) is bool for k in ('cancelled','sideEffectStarted','sideEffectTerminal')) and decimal(v['observedTickMs']) and self.issued<=int(v['observedTickMs'])<=tick())
  need(v['code'] in ('OK','HANDOFF_BUSY','HANDOFF_EXPIRED','HANDOFF_CANCELLED','HANDOFF_IDENTITY_CHANGED','HANDOFF_GATE_HELD','HANDOFF_EVIDENCE_UNCONFIRMED','HANDOFF_IO_UNCONFIRMED','HANDOFF_PROTOCOL_INVALID'))
  return v
 def command(self,c,cmd):
  if cmd in ('prepare','unload'):self.fresh()
  else:self.root_guard()
  self.check_process(c)
  with self.lock:
   if cmd in ('prepare','unload'):need(not self.cancelled.is_set(),'COMFY_HANDOFF_CANCELLED')
   self.seq[c]+=1;n=self.seq[c];self.attempted.add(c)
   if c=='ollama' and cmd=='unload':self.unload_seq=n
  body={'version':1,'handoffId':self.ticket['handoffId'],'ticketHash':self.ticket_hash,'sequence':n,'command':cmd}
  # No retries with a new effect sequence: uncertainty is resolved by bound read-only status.
  try:
   v=self.ack(c,request(self.ports[c],'/__nana_gpu_handoff/control',body,component=c,phase='control'));need(v['sequence']==n)
  except Exception:
   v=self.status(c);need(v['sequence']==n)
  need(v['code']=='OK','COMFY_HANDOFF_NATIVE_REFUSED')
  self.accepted.add(c);return v
 def status(self,c):
  self.root_guard();self.check_process(c)
  route='/__nana_gpu_handoff/status?handoffId='+self.ticket['handoffId']+'&ticketHash='+self.ticket_hash
  return self.ack(c,request(self.ports[c],route,component=c,phase='status'),True)
 def drained(self,c,v,unloaded=False):
  o=v.get('nativeObservation')
  keys={'ollama':{'httpActive','schedulerPending','activeLoading','runnerReferences','loadedRunners'},'runner':{'httpActive','pending','deferred','unhandled','activeSlots'},'comfy':{'validating','pending','running','resourceActions','pendingResourceFlags'}}[c]
  need(type(o) is dict and set(o)==keys)
  for k,value in o.items():
   if k=='activeLoading':need(type(value) is bool and not value)
   elif k=='loadedRunners':need(integer(value) and value in ((0,) if unloaded else (0,1)))
   else:need(integer(value) and value==0,'COMFY_HANDOFF_NOT_DRAINED')
  need(v['state'] in ('drained','effect_terminal','closed'))
 def wait_drained(self,c,unloaded=False,allow_cancel=False):
  end=min(self.deadline,tick()+10000) if not allow_cancel else tick()+10000
  while True:
   if not allow_cancel:self.fresh()
   v=self.status(c)
   try:self.drained(c,v,unloaded);return v
   except HandoffError:
    need(tick()<end,'COMFY_HANDOFF_NOT_DRAINED');time.sleep(.1)
 def runner_ended(self):
  need(self.ticket['runner'] is not None and self.witnesses['runner'].exited(),'COMFY_HANDOFF_RUNNER_EXIT_UNCONFIRMED')
  raw=self.read_raw(ROOT/('GPU-HANDOFF-'+self.ticket['handoffId']+'-runner-ENDED.json'));v=decode(raw)
  keys={'version','purpose','handoffId','ticketHash','bootId','daemon','runner','model','unloadSequence','startRevision','terminalRevision','exitSource','exitCode','originalChildExitConfirmed','endedTickMs','closureDigest'}
  need(set(v)==keys and canonical(v)==raw)
  need(v['version']==1 and type(v['version']) is int and v['purpose']=='nana_gpu_handoff_runner_ended_v1' and v['handoffId']==self.ticket['handoffId'] and v['ticketHash']==self.ticket_hash)
  need(all(v[k]==self.ticket[k] for k in ('bootId','daemon','runner','model')) and v['unloadSequence']==self.unload_seq and type(v['unloadSequence']) is int)
  need(integer(v['startRevision']) and v['startRevision']>0 and integer(v['terminalRevision']) and v['terminalRevision']>v['startRevision'])
  need(v['exitSource']=='owned_stdin_original_child_reaper' and type(v['exitCode']) is int and v['exitCode']==0 and v['originalChildExitConfirmed'] is True and decimal(v['endedTickMs']) and self.issued<=int(v['endedTickMs'])<=tick())
  need(v['closureDigest']==hashlib.sha256(canonical({k:value for k,value in v.items() if k!='closureDigest'})).hexdigest())
  return v
 def dispatch_continue(self,graph,ack):
  need(type(ack) is dict and set(ack)=={'recorded','bindingId','eventId','ticketHash','noSendAuthority'})
  need(ack['recorded'] is True and ack['noSendAuthority'] is True and self.binding_ack is not None and self.ticket is not None)
  need(ack['bindingId']==self.binding_ack['bindingId'] and ack['ticketHash']==self.ticket_hash and graph==self.ticket['graphHash'])
  need(type(ack['eventId']) is str and str(uuid.UUID(ack['eventId']))==ack['eventId'])
  need('published' in self.database_records);b=self.database_records['published']['readback']
  need(ack['bindingId']==b['bindingId'] and ack['eventId']==b['ticket']['eventId'] and ack['ticketHash']==b['ticket']['ticketHash'])
  need(not self.continue_attempted);self.fresh();self.continue_attempted=True;self.ticket_ack=dict(ack)

  # Establish every fence before any native unload.
  for c in ('ollama','runner','comfy'):
   if c in self.identities:self.command(c,'prepare')
  # Comfy seq2 is permanently reserved for parent's single prompt submission.
  with self.lock:need(self.seq['comfy']==1);self.seq['comfy']=2
  for c in ('ollama','runner','comfy'):
   if c in self.identities:self.wait_drained(c)
  self.command('ollama','unload')
  d=self.wait_drained('ollama',True);need(d['sideEffectTerminal'] is True,'COMFY_HANDOFF_UNLOAD_UNCONFIRMED')
  if self.ticket['runner'] is not None:self.runner_ended()
  self.wait_drained('comfy');self.fresh()
  self.stage='native_dispatch_starting';self.lease.prepare_dispatch(self.gid);self.fresh();self.lease.begin_dispatch();self.grant_issued=True;self.stage='started_grant'
  return {'state':'started','dispatchToken':self.lease.dispatch.nonce,'handoffSubmission':{'version':1,'handoffId':self.ticket['handoffId'],'ticketHash':self.ticket_hash,'sequence':2},'comfyIdentity':self.identities['comfy']}
 def cancel(self):
  self.cancelled.set();result={}
  if self.ticket_ack is None:
   return {'state':'cancellation_pending','code':'COMFY_HANDOFF_DB_BARRIER_UNCONFIRMED'}

  with self.publish_lock:
   if not self.published:return {'state':'cancellation_pending','code':'COMFY_HANDOFF_NOT_PUBLISHED'}
  for c in ('comfy','runner','ollama'):
   if c not in self.identities:continue
   if c=='runner' and self.witnesses[c].exited():
    try:self.runner_ended();result[c]='runner_ended'
    except Exception:result[c]='unconfirmed'
   else:
    try:
     # Reserve Comfy submit2 even cancellation arrives during its prepare1 await.
     with self.lock:
      if c=='comfy':self.seq[c]=max(self.seq[c],2)
     v=self.command(c,'cancel');need(v['cancelled']);result[c]='cancelled'
    except Exception:result[c]='unconfirmed'
  return {'state':'cancel_accepted' if result and all(x in ('cancelled','runner_ended') for x in result.values()) else 'cancellation_pending','nativeCancellation':result}
 def close_fences(self,photo_terminal=False):
  need(self.published)
  if not photo_terminal:need(not self.grant_issued and self.lease.dispatch is None,'COMFY_HANDOFF_PHOTO_MAY_HAVE_STARTED')
  # All targets must have accepted this exact episode. Unknown partial prepare stays held.
  need(self.accepted==set(self.identities),'COMFY_HANDOFF_PARTIAL_FENCE')
  observed={};closures={}
  d=self.wait_drained('ollama',self.unload_seq is not None,True);observed['ollama']=d
  if d['sideEffectStarted']:need(d['sideEffectTerminal'])
  if not photo_terminal:need(d['cancelled'],'COMFY_HANDOFF_CANCEL_UNCONFIRMED')
  runner_dead='runner' in self.witnesses and self.witnesses['runner'].exited()
  if runner_dead:observed['runnerEnded']=self.runner_ended()
  elif 'runner' in self.identities:
   r=self.wait_drained('runner',allow_cancel=True);observed['runner']=r;need(not r['sideEffectStarted'] or r['sideEffectTerminal'])
   if not photo_terminal:need(r['cancelled'],'COMFY_HANDOFF_CANCEL_UNCONFIRMED')
  c=self.wait_drained('comfy',allow_cancel=True);observed['comfy']=c
  if photo_terminal:need(c['sideEffectStarted'] and c['sideEffectTerminal'])
  else:
   need(c['cancelled'],'COMFY_HANDOFF_CANCEL_UNCONFIRMED')
   need(not c['sideEffectStarted'],'COMFY_HANDOFF_PHOTO_MAY_HAVE_STARTED')
  # Close remains valid past deadline, but no expiry alone ever opens anything.
  # Abort closes Comfy after daemon cancellation, then daemon, then the alive runner.
  # Runner independently requires daemon closed+no-effect; Go does not wait for runner close.
  # A dead runner uses original ENDED and retained exit instead of any HTTP close.
  for target in ('comfy','ollama','runner'):
   if target not in self.identities or target=='runner' and runner_dead:continue
   reply=self.command(target,'close');need(reply['state']=='closed');closures[target]=reply
  self.root_guard();self.close_lease_directory_handle()
  path=self.lease.directory/'website-handoff.json';h=self.native.open(path,delete=True)
  try:
   self.protected_leaf(h)
   need(self.native.view(h,path,False)['id']==self.lease._native_file_ids['website-handoff.json'])
   need(self.native.read_json(h,path)==self.marker);self.native.dispose(h)
  finally:self.native.close(h)
  self.closed=True
  self.closure_evidence={'observations':observed,'closedAcknowledgements':closures,'dispatchGrantIssued':photo_terminal}
  self.stage='native_closed_terminal' if photo_terminal else 'native_closed_no_photo'
 def close_handles(self):
  # Does not remove tickets, clear native state, terminate processes or release a lease.
  if self.witness_client is not None:self.witness_client.close()
  for w in self.witnesses.values():w.__exit__(None,None,None)
  for h,p,b in reversed(self.files):self.native.close(h)
  self.files=[]
  for h,b in reversed(list(self.parent_handles.values())):self.native.close(h)
  self.parent_handles={}
