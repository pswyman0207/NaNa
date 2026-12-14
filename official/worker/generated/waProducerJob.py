"""Candidate: pre-start NANA-only Job guardian. Controlled exact-Job force; never GPU proof."""
import ctypes, hashlib, importlib.util, json, os, re, sys, time, uuid, queue, threading
from ctypes import wintypes as w
from pathlib import Path
from datetime import datetime, timezone, timedelta
ROOT=Path(r'C:/Users/USER-REDACTED')
PROFILE=Path(r'C:/Users/USER-REDACTED')
ACL_SHA='d31ee347fa3bcfe6ca4ac0c485d63e5b70e5f463a8a0497a1975fc4d23d0ddee'
k=ctypes.WinDLL(r'C:\Windows\System32\kernel32.dll',use_last_error=True)
QWAIT=0x1000|0x100000
class ACCOUNTING(ctypes.Structure):
 _fields_=[('TotalUserTime',ctypes.c_longlong),('TotalKernelTime',ctypes.c_longlong),('ThisPeriodTotalUserTime',ctypes.c_longlong),('ThisPeriodTotalKernelTime',ctypes.c_longlong),('TotalPageFaultCount',w.DWORD),('TotalProcesses',w.DWORD),('ActiveProcesses',w.DWORD),('TotalTerminatedProcesses',w.DWORD)]
class PROCESSENTRY(ctypes.Structure):
 _fields_=[('dwSize',w.DWORD),('cntUsage',w.DWORD),('th32ProcessID',w.DWORD),('th32DefaultHeapID',ctypes.c_size_t),('th32ModuleID',w.DWORD),('cntThreads',w.DWORD),('th32ParentProcessID',w.DWORD),('pcPriClassBase',w.LONG),('dwFlags',w.DWORD),('szExeFile',w.WCHAR*260)]
def setup(name,args,result):
 f=getattr(k,name);f.argtypes=args;f.restype=result;return f
open_process=setup('OpenProcess',[w.DWORD,w.BOOL,w.DWORD],w.HANDLE)
close=setup('CloseHandle',[w.HANDLE],w.BOOL)
get_times=setup('GetProcessTimes',[w.HANDLE,*([ctypes.POINTER(w.FILETIME)]*4)],w.BOOL)
wait=setup('WaitForSingleObject',[w.HANDLE,w.DWORD],w.DWORD)
create_job=setup('CreateJobObjectW',[w.LPVOID,w.LPCWSTR],w.HANDLE)
assign=setup('AssignProcessToJobObject',[w.HANDLE,w.HANDLE],w.BOOL)
query_job=setup('QueryInformationJobObject',[w.HANDLE,ctypes.c_int,w.LPVOID,w.DWORD,ctypes.POINTER(w.DWORD)],w.BOOL)
current=setup('GetCurrentProcess',[],w.HANDLE)
duplicate=setup('DuplicateHandle',[w.HANDLE,w.HANDLE,w.HANDLE,ctypes.POINTER(w.HANDLE),w.DWORD,w.BOOL,w.DWORD],w.BOOL)
image_name=setup('QueryFullProcessImageNameW',[w.HANDLE,w.DWORD,w.LPWSTR,ctypes.POINTER(w.DWORD)],w.BOOL)
snapshot=setup('CreateToolhelp32Snapshot',[w.DWORD,w.DWORD],w.HANDLE)
first=setup('Process32FirstW',[w.HANDLE,ctypes.POINTER(PROCESSENTRY)],w.BOOL)
next_process=setup('Process32NextW',[w.HANDLE,ctypes.POINTER(PROCESSENTRY)],w.BOOL)
move=setup('MoveFileExW',[w.LPCWSTR,w.LPCWSTR,w.DWORD],w.BOOL)
def check(v,code):
 if not v:raise RuntimeError(code)
def canonical(v):return json.dumps(v,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode('utf-8')
def emit(v):print(canonical(v).decode('utf-8'),flush=True)
def born(h):
 a,b,c,d=(w.FILETIME() for _ in range(4));check(get_times(h,ctypes.byref(a),ctypes.byref(b),ctypes.byref(c),ctypes.byref(d)),'PROCESS_IDENTITY_UNAVAILABLE');return str((a.dwHighDateTime<<32)|a.dwLowDateTime)
def image(h):
 b=ctypes.create_unicode_buffer(32768);n=w.DWORD(len(b));check(image_name(h,0,b,ctypes.byref(n)),'PROCESS_IMAGE_UNAVAILABLE');return os.path.normcase(b.value)
def parent(pid):
 h=snapshot(2,0);check(h and h!=w.HANDLE(-1).value,'PROCESS_SNAPSHOT_UNAVAILABLE')
 try:
  e=PROCESSENTRY();e.dwSize=ctypes.sizeof(e);ok=first(h,ctypes.byref(e))
  while ok:
   if e.th32ProcessID==pid:return e.th32ParentProcessID
   ok=next_process(h,ctypes.byref(e))
  raise RuntimeError('ORIGINAL_WORKER_NOT_FOUND')
 finally:close(h)
def has_children(pid):
 h=snapshot(2,0);check(h and h!=w.HANDLE(-1).value,'PROCESS_SNAPSHOT_UNAVAILABLE')
 try:
  e=PROCESSENTRY();e.dwSize=ctypes.sizeof(e);ok=first(h,ctypes.byref(e))
  while ok:
   if e.th32ParentProcessID==pid:return True
   ok=next_process(h,ctypes.byref(e))
  return False
 finally:close(h)

def reduced(h,rights):
 out=w.HANDLE();check(duplicate(current(),h,current(),ctypes.byref(out),rights,False,0),'HANDLE_REDUCTION_FAILED');close(h);return out

def trusted():
 p=Path(__file__).with_name('photoReceiptAcl.py');check(p.is_file() and not p.is_symlink() and p.stat().st_nlink==1 and hashlib.sha256(p.read_bytes()).hexdigest()==ACL_SHA,'PRODUCER_ACL_SOURCE_CHANGED')
 spec=importlib.util.spec_from_file_location('wa_producer_acl',p);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);check(m.main(),'PRODUCER_ROOT_UNTRUSTED')
def atomic_certificate(e):
 trusted();raw=canonical(e);check(len(raw)<=4096,'PRODUCER_CERTIFICATE_TOO_LARGE')
 dest=ROOT/('WA-PRODUCER-EXIT-'+e['enrollmentId']+'.json');temp=ROOT/('WA-PRODUCER-TEMP-'+str(uuid.uuid4())+'.json')
 check(not dest.exists(),'PRODUCER_CERTIFICATE_EXISTS')
 with open(temp,'xb') as f:f.write(raw);f.flush();os.fsync(f.fileno())
 check(move(str(temp),str(dest),8),'PRODUCER_CERTIFICATE_PUBLISH_FAILED')
 return hashlib.sha256(raw).hexdigest()
def atomic_force_audit(e):
 trusted();raw=canonical(e);check(len(raw)<=4096,'FORCE_AUDIT_TOO_LARGE')
 dest=ROOT/('WA-PRODUCER-FORCE-REQUEST-'+e['enrollmentId']+'.json');temp=ROOT/('WA-PRODUCER-TEMP-'+str(uuid.uuid4())+'.json')
 check(not dest.exists(),'FORCE_AUDIT_ALREADY_EXISTS')
 with open(temp,'xb') as f:f.write(raw);f.flush();os.fsync(f.fileno())
 check(move(str(temp),str(dest),8),'FORCE_AUDIT_PUBLISH_FAILED')
 return hashlib.sha256(raw).hexdigest()

def observe(pid):
 check(type(pid) is int and 0<pid<=0xffffffff,'PID_INVALID');h=open_process(QWAIT,False,pid);check(h,'PROCESS_OPEN_FAILED')
 try:check(wait(h,0)==0x102,'PROCESS_ALREADY_EXITED');emit({'pid':pid,'createdFiletime':born(h)})
 finally:close(h)

# This guardian verifies protected local evidence produced by the hash-pinned
# integration after authoritative RPC/readback. It does not independently query
# or authenticate the database, and never upgrades unknown to not-submitted.
terminate_job=setup('TerminateJobObject',[w.HANDLE,w.UINT],w.BOOL)
create_file=setup('CreateFileW',[w.LPCWSTR,w.DWORD,w.DWORD,w.LPVOID,w.DWORD,w.DWORD,w.HANDLE],w.HANDLE)
read_file=setup('ReadFile',[w.HANDLE,w.LPVOID,w.DWORD,ctypes.POINTER(w.DWORD),w.LPVOID],w.BOOL)
class FILEINFO(ctypes.Structure):
 _fields_=[('attributes',w.DWORD),('created',w.FILETIME),('accessed',w.FILETIME),('written',w.FILETIME),('volume',w.DWORD),('sizeHigh',w.DWORD),('sizeLow',w.DWORD),('links',w.DWORD),('indexHigh',w.DWORD),('indexLow',w.DWORD)]
file_info=setup('GetFileInformationByHandle',[w.HANDLE,ctypes.POINTER(FILEINFO)],w.BOOL)
a32=ctypes.WinDLL(r'C:\Windows\System32\advapi32.dll',use_last_error=True)
a32.GetSecurityInfo.argtypes=[w.HANDLE,ctypes.c_int,w.DWORD,w.LPVOID,w.LPVOID,w.LPVOID,w.LPVOID,ctypes.POINTER(w.LPVOID)];a32.GetSecurityInfo.restype=w.DWORD
a32.GetFileSecurityW.argtypes=[w.LPCWSTR,w.DWORD,w.LPVOID,w.DWORD,ctypes.POINTER(w.DWORD)];a32.GetFileSecurityW.restype=w.BOOL
a32.ConvertSecurityDescriptorToStringSecurityDescriptorW.argtypes=[w.LPVOID,w.DWORD,w.DWORD,ctypes.POINTER(w.LPWSTR),ctypes.POINTER(w.ULONG)];a32.ConvertSecurityDescriptorToStringSecurityDescriptorW.restype=w.BOOL
local_free=setup('LocalFree',[w.HLOCAL],w.HLOCAL)

def text_sd(sd):
 out=w.LPWSTR();n=w.ULONG();check(a32.ConvertSecurityDescriptorToStringSecurityDescriptorW(sd,1,7,ctypes.byref(out),ctypes.byref(n)),'GATE_ACL_READ_FAILED')
 try:return out.value
 finally:local_free(out)

def root_sd():
 n=w.DWORD();a32.GetFileSecurityW(str(ROOT),7,None,0,ctypes.byref(n));check(0<n.value<=65536,'GATE_ACL_SIZE_INVALID')
 b=ctypes.create_string_buffer(n.value);check(a32.GetFileSecurityW(str(ROOT),7,b,len(b),ctypes.byref(n)),'GATE_ACL_READ_FAILED');return text_sd(b)

def protected_file_acl(h):
 root=root_sd();sd=w.LPVOID();check(a32.GetSecurityInfo(h,1,7,None,None,None,None,ctypes.byref(sd))==0,'GATE_ACL_READ_FAILED')
 try:s=text_sd(sd)
 finally:local_free(sd)
 check(s.split('D:',1)[0]==root.split('D:',1)[0],'GATE_OWNER_CHANGED')
 roots=[a.split(';') for a in re.findall(r'\(([^()]*)\)',root)];aces=[a.split(';') for a in re.findall(r'\(([^()]*)\)',s)]
 check(bool(aces) and all(len(a)==6 and 'ID' in a[1] and any(a[0]==r[0] and a[2:]==r[2:] for r in roots) for a in aces),'GATE_ACL_NOT_INHERITED')

def read_gate(name,digest):
 check(type(name) is str and re.fullmatch(r'WA-PRODUCER-(?:CLOSE|FORCE)-[a-f0-9-]+\.json',name) and '/' not in name and '\\' not in name,'GATE_NAME_INVALID')
 check(type(digest) is str and re.fullmatch(r'[a-f0-9]{64}',digest),'GATE_HASH_INVALID');trusted()
 # Deny write/delete sharing while inspecting; open the leaf itself, not a reparse target.
 h=create_file('\\\\?\\'+str(ROOT/name),0x80000000|0x20000,1,None,3,0x00200000,None)
 check(h and h!=w.HANDLE(-1).value,'GATE_OPEN_FAILED')
 try:
  info=FILEINFO();check(file_info(h,ctypes.byref(info)) and not info.attributes&(0x400|0x10) and info.links==1 and info.sizeHigh==0 and 0<info.sizeLow<=1048576,'GATE_FILE_IDENTITY_INVALID')
  protected_file_acl(h);b=ctypes.create_string_buffer(info.sizeLow);n=w.DWORD();check(read_file(h,b,len(b),ctypes.byref(n),None) and n.value==info.sizeLow,'GATE_READ_FAILED')
  raw=b.raw;check(hashlib.sha256(raw).hexdigest()==digest,'GATE_HASH_CHANGED')
  value=json.loads(raw);check(canonical(value)==raw,'GATE_NOT_CANONICAL');return value
 finally:close(h)

def uid(v):return type(v) is str and re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}',v) is not None

def when(v):
 check(type(v) is str and len(v)<=40,'GATE_TIME_INVALID')
 try:t=datetime.fromisoformat(v.replace('Z','+00:00'))
 except Exception:raise RuntimeError('GATE_TIME_INVALID')
 check(t.tzinfo is not None and t.utcoffset()==timedelta(0),'GATE_TIME_INVALID');return t

def validate_gate(g,v,digest):
 fields={'version','purpose','enrollment','enrollmentDigest','shutdownNonce','phase','admissionClosedAt','normalCloseRequestedAt','forceNotBefore','observedAt','admittedDispatches','dbEvidence','evidenceOrigin','noResend','gpuTerminationProven','quiescence'}
 check(type(g) is dict and set(g)==fields and type(g['version']) is int and g['version']==1 and g['purpose']=='wa_producer_shutdown_gate_v1','GATE_SCHEMA_INVALID')
 check(canonical(g['enrollment'])==canonical(v) and g['enrollmentDigest']==digest and uid(g['shutdownNonce']),'GATE_ENROLLMENT_CHANGED')
 check(g['phase']=='admission_fenced_normal_close_requested' and g['evidenceOrigin']=='runtime_rpc_confirmed' and g['noResend'] is True and g['gpuTerminationProven'] is False,'GATE_SCOPE_INVALID')
 q=g['quiescence']
 channel_names={'text','voice','reference_photo','welcome','binding_confirmation','manual_resend','direct_fallback','ingress'}
 check(type(q) is dict and set(q)=={'admissionClosed','servicePending','channelTasks','readyTasks','schedulers','channels','gpu'},'GATE_QUIESCENCE_SCHEMA_INVALID')
 check(type(q['channels']) is list and len(q['channels'])==8 and all(type(c) is dict and type(c.get('name')) is str for c in q['channels']) and {c['name'] for c in q['channels']}==channel_names,'GATE_CHANNEL_COVERAGE_INVALID')
 expected_q={'admissionClosed':True,'servicePending':0,'channelTasks':0,'readyTasks':0,'schedulers':{'turns':0,'media':0,'generation':0,'binding':0},'channels':[{'name':n,'activeSdk':0,'activeBusinessTasks':0,'settlementPending':0,'admissionClosed':True} for n in sorted(channel_names)],'gpu':{'sidecarActive':False,'generatedLeaseActive':False,'unknownGatePreserved':True}}
 normalized_q=dict(q);normalized_q['channels']=sorted(q['channels'],key=lambda c:c['name'])
 check(canonical(normalized_q)==canonical(expected_q),'GATE_NONPHOTO_OR_GPU_NOT_QUIESCENT')
 # These counters are observations of the pinned integration, not independent
 # OS/DB/GPU verification. Missing or unavailable inspectors must not produce zero.
 now=datetime.now(timezone.utc);admitted=when(g['admissionClosedAt']);requested=when(g['normalCloseRequestedAt']);deadline=when(g['forceNotBefore']);observed=when(g['observedAt'])
 check(admitted<=requested<=observed<=now and 0<=(now-observed).total_seconds()<=5 and (deadline-requested).total_seconds()==30,'GATE_TIME_INVALID')
 check((now-requested).total_seconds()<=300,'GATE_EXPIRED')
 ds=g['admittedDispatches'];es=g['dbEvidence'];check(type(ds) is list and type(es) is list and len(ds)==len(es)<=1000,'GATE_DISPATCH_COUNT_INVALID')
 dfields={'accountId','operationId','sendToken','quotaAttempt','dispatchToken','originalWorker','generationId','serviceAccountRef','peerRef','contentHash','producer'}
 efields={'operationId','intentEventId','intentEvidenceDigest','nativeOutcomeEventId','nativeOutcomeRequestDigest','nativeDisposition','readbackVerified'}
 ids=[]
 for d,e in zip(ds,es):
  check(type(d) is dict and set(d)==dfields and type(e) is dict and set(e)==efields,'GATE_DISPATCH_SCHEMA_INVALID')
  check(all(uid(d[x]) for x in ('accountId','operationId','sendToken','quotaAttempt','dispatchToken','originalWorker','generationId')),'GATE_DISPATCH_ID_INVALID')
  check(d['originalWorker']==v['workerInstance'] and d['serviceAccountRef']==v['serviceAccountRef'] and d['producer']=={'enrollmentId':v['enrollmentId'],'workerCreation':v['workerCreation'],'enrollmentDigest':digest},'GATE_DISPATCH_OWNER_CHANGED')
  check(type(d['peerRef']) is str and re.fullmatch(r'\d{1,32}@(c\.us|lid)',d['peerRef']) and type(d['contentHash']) is str and re.fullmatch(r'[a-f0-9]{64}',d['contentHash']),'GATE_DISPATCH_SCOPE_INVALID')
  check(e['operationId']==d['operationId'] and uid(e['intentEventId']) and uid(e['nativeOutcomeEventId']) and all(type(e[x]) is str and re.fullmatch(r'[a-f0-9]{64}',e[x]) for x in ('intentEvidenceDigest','nativeOutcomeRequestDigest')),'GATE_DB_REFERENCE_INVALID')
  check(e['nativeDisposition'] in ('unknown','accepted','not_submitted') and e['readbackVerified'] is True,'GATE_DB_OUTCOME_UNVERIFIED')
  # Native outcome event identity is taken from the authoritative readback, not inferred.
  ids.append(d['operationId'])
 check(ids==sorted(set(ids)),'GATE_DISPATCH_SET_INVALID');return deadline

def command_reader(q,failed):
 try:
  while True:
   line=sys.stdin.buffer.readline(8193)
   if not line:failed.set();return
   if len(line)>8192 or not line.endswith(b'\n'):failed.set();return
   q.put_nowait(json.loads(line))
 except BaseException:failed.set()

def main():
 if len(sys.argv)==3 and sys.argv[1]=='--observe':observe(int(sys.argv[2]));return
 check(len(sys.argv)==1,'ARGS_INVALID');raw=sys.stdin.buffer.readline(8193);check(len(raw)<=8192 and raw.endswith(b'\n'),'ENROLLMENT_TOO_LARGE');v=json.loads(raw)
 fields={'version','enrollmentId','workerPid','workerCreation','workerInstance','supervisorPid','serviceAccountRef','profile'}
 check(type(v) is dict and set(v)==fields and type(v['version']) is int and v['version']==1,'ENROLLMENT_INVALID')
 for key in ('enrollmentId','workerInstance'):check(str(uuid.UUID(v[key]))==v[key],'ENROLLMENT_UUID_INVALID')
 check(type(v['workerPid']) is int and 0<v['workerPid']<=0xffffffff and type(v['supervisorPid']) is int and v['supervisorPid']==os.getppid(),'ENROLLMENT_PARENT_INVALID')
 check(type(v['workerCreation']) is str and re.fullmatch(r'\d{17,18}',v['workerCreation']),'ENROLLMENT_CREATION_INVALID')
 check(re.fullmatch(r'wwebjs:[a-f0-9]{64}',v['serviceAccountRef']) and os.path.normcase(os.path.abspath(v['profile']))==os.path.normcase(str(PROFILE)),'ENROLLMENT_SCOPE_INVALID')
 trusted();wh=ph=jh=None
 try:
  wh=open_process(QWAIT|0x100|0x1,False,v['workerPid']);check(wh,'WORKER_ASSIGN_HANDLE_DENIED')
  check(born(wh)==v['workerCreation'] and wait(wh,0)==0x102 and parent(v['workerPid'])==v['supervisorPid'],'WORKER_IDENTITY_CHANGED')
  ph=open_process(QWAIT,False,v['supervisorPid']);check(ph,'SUPERVISOR_HANDLE_DENIED');supervisor_creation=born(ph);check(image(wh)==image(ph),'WORKER_EXECUTABLE_CHANGED')
  check(not has_children(v['workerPid']),'WORKER_ALREADY_HAS_CHILDREN')
  jh=create_job(None,None);check(jh,'JOB_CREATE_FAILED');check(assign(jh,wh),'JOB_ASSIGN_FAILED')
  # Retained private Job permits only query and exact Job termination. It has no
  # name/exported handle and no breakaway or kill-on-close flags are installed.
  wh=reduced(wh,QWAIT);jh=reduced(jh,0x4|0x8)
  a=ACCOUNTING();check(query_job(jh,1,ctypes.byref(a),ctypes.sizeof(a),None) and a.ActiveProcesses==1 and a.TotalProcesses==1 and wait(wh,0)==0x102,'JOB_ENROLLMENT_NOT_SINGLE_WORKER')
  digest=hashlib.sha256(canonical(v)).hexdigest()
  emit({'event':'job_ready','version':1,'enrollmentId':v['enrollmentId'],'enrollmentDigest':digest,'workerPid':v['workerPid'],'workerCreation':v['workerCreation'],'workerInstance':v['workerInstance'],'jobName':None})
  q=queue.Queue(maxsize=4);failed=threading.Event();threading.Thread(target=command_reader,args=(q,failed),daemon=True).start()
  armed=None;forced=False;control_failed_reported=False
  while True:
   check(query_job(jh,1,ctypes.byref(a),ctypes.sizeof(a),None),'JOB_QUERY_FAILED')
   if a.ActiveProcesses==0:
    check(wait(wh,0)==0,'ORIGINAL_WORKER_EXIT_UNCONFIRMED')
    cert={**v,'purpose':'website_wa_producer_job_exit_v1','enrollmentDigest':digest,'activeProcesses':0,'workerExitConfirmed':True,'noSendAuthority':True,'endedAt':datetime.now(timezone.utc).isoformat()}
    cert_digest=atomic_certificate(cert);emit({'event':'producer_exited','version':1,'enrollmentId':v['enrollmentId'],'enrollmentDigest':digest,'workerCreation':v['workerCreation'],'certificateDigest':cert_digest,'activeProcesses':0,'workerExitConfirmed':True});return
   if failed.is_set():
    if not control_failed_reported:emit({'event':'control_rejected','code':'CONTROL_CHANNEL_CLOSED_OR_INVALID'});control_failed_reported=True
    # Keep objective monitoring, but never force following EOF/parser overflow.
    time.sleep(.2);continue
   try:cmd=q.get_nowait()
   except queue.Empty:time.sleep(.2);continue
   try:
    check(type(cmd) is dict and cmd.get('enrollmentId')==v['enrollmentId'] and cmd.get('enrollmentDigest')==digest,'CONTROL_ENROLLMENT_CHANGED')
    check(wait(ph,0)==0x102 and born(ph)==supervisor_creation,'ORIGINAL_SUPERVISOR_EXITED')
    if cmd.get('command')=='arm_normal_shutdown_v1':
     check(set(cmd)=={'command','enrollmentId','enrollmentDigest','gateFile','gateSha256'} and not forced,'ARM_COMMAND_INVALID')
     g=read_gate(cmd['gateFile'],cmd['gateSha256']);deadline=validate_gate(g,v,digest)
     check(cmd['gateFile']=='WA-PRODUCER-CLOSE-'+v['enrollmentId']+'-'+g['shutdownNonce']+'.json','GATE_NAME_BINDING_INVALID')
     if armed:check(armed['gate']==g and armed['hash']==cmd['gateSha256'],'SHUTDOWN_ALREADY_ARMED')
     else:
      not_before=max(deadline,datetime.now(timezone.utc)+timedelta(seconds=30))
      armed={'gate':g,'hash':cmd['gateSha256'],'name':cmd['gateFile'],'monotonic':time.monotonic()+30,'notBefore':not_before}
     emit({'event':'shutdown_armed','enrollmentId':v['enrollmentId'],'enrollmentDigest':digest,'shutdownNonce':g['shutdownNonce'],'notBeforeUtc':armed['notBefore'].isoformat()})
    elif cmd.get('command')=='force_enrolled_job_v1':
     check(set(cmd)=={'command','enrollmentId','enrollmentDigest','gateSha256','confirmationId','confirmationSha256'} and armed is not None and not forced,'FORCE_COMMAND_INVALID')
     check(cmd['gateSha256']==armed['hash'] and uid(cmd['confirmationId']),'FORCE_GATE_CHANGED')
     check(time.monotonic()>=armed['monotonic'] and datetime.now(timezone.utc)>=armed['notBefore'],'NORMAL_CLOSE_DEADLINE_NOT_REACHED')
     original=read_gate(armed['name'],armed['hash']);check(original==armed['gate'],'ARMED_GATE_CHANGED')
     confirmation_name='WA-PRODUCER-FORCE-'+v['enrollmentId']+'-'+original['shutdownNonce']+'-'+cmd['confirmationId']+'.json'
     g=read_gate(confirmation_name,cmd['confirmationSha256']);validate_gate(g,v,digest)
     left=dict(g);right=dict(original);left.pop('observedAt');right.pop('observedAt');check(left==right,'FORCE_CONFIRMATION_CHANGED')
     check(when(g['observedAt'])>=when(original['observedAt']),'FORCE_CONFIRMATION_REGRESSED')
     check(wait(ph,0)==0x102 and born(ph)==supervisor_creation,'ORIGINAL_SUPERVISOR_EXITED')
     check(query_job(jh,1,ctypes.byref(a),ctypes.sizeof(a),None),'JOB_QUERY_FAILED')
     audit_digest=atomic_force_audit({'version':1,'purpose':'wa_producer_force_request_v1','enrollmentId':v['enrollmentId'],'enrollmentDigest':digest,'workerPid':v['workerPid'],'workerCreation':v['workerCreation'],'shutdownNonce':original['shutdownNonce'],'gateSha256':armed['hash'],'confirmationId':cmd['confirmationId'],'confirmationSha256':cmd['confirmationSha256'],'activeProcessesBefore':a.ActiveProcesses,'requestedAt':datetime.now(timezone.utc).isoformat(),'noSendAuthority':True,'gpuTerminationProven':False})
     check(not failed.is_set() and wait(ph,0)==0x102 and born(ph)==supervisor_creation,'CONTROL_OWNER_LOST_BEFORE_FORCE')
     check(0<=(datetime.now(timezone.utc)-when(g['observedAt'])).total_seconds()<=5,'FORCE_CONFIRMATION_EXPIRED')
     check(query_job(jh,1,ctypes.byref(a),ctypes.sizeof(a),None),'JOB_QUERY_FAILED')
     if a.ActiveProcesses>0:check(terminate_job(jh,125),'EXACT_JOB_TERMINATE_FAILED')
     forced=True;emit({'event':'force_requested','enrollmentId':v['enrollmentId'],'enrollmentDigest':digest,'shutdownNonce':original['shutdownNonce'],'confirmationId':cmd['confirmationId'],'forceAuditDigest':audit_digest})
    else:raise RuntimeError('CONTROL_COMMAND_INVALID')
   except Exception as e:
    code=str(e) if isinstance(e,RuntimeError) and re.fullmatch(r'[A-Z0-9_]{1,80}',str(e)) else 'CONTROL_INVALID'
    emit({'event':'control_rejected','command':cmd.get('command') if type(cmd) is dict and cmd.get('command') in ('arm_normal_shutdown_v1','force_enrolled_job_v1') else None,'code':code})
 finally:
  for h in (wh,ph,jh):
   if h:close(h)

if __name__=='__main__':
 try:main()
 except BaseException as e:
  code=str(e) if isinstance(e,RuntimeError) and re.fullmatch(r'[A-Z0-9_]{1,80}',str(e)) else 'PRODUCER_HELPER_FAILED'
  emit({'event':'producer_error','code':code});sys.exit(2)
