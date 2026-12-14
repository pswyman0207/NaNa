"""Candidate only: existing external owner retains original GPU observations.
No GPU termination, Job assignment, delivery, lease deletion or DB authority.
"""
import ctypes,hashlib,json,os,re,time,uuid
from pathlib import Path
from datetime import datetime,timezone
from ctypes import wintypes as w
HEX=re.compile(r'[a-f0-9]{64}')
CANON=lambda v:json.dumps(v,sort_keys=True,separators=(',',':'),ensure_ascii=True,allow_nan=False).encode('ascii')
SHA=lambda b:hashlib.sha256(b).hexdigest()
O=Path(r'C:/Users/USER-REDACTED')
WORKER=O/'integrated-media-r7-realpath-candidate/source/worker'
LOCK=Path(r'C:/Users/USER-REDACTED')
PYTHON=Path(r'C:\ComfyUI_windows_portable\python_embeded\python.exe')
CONSOLE=Path(r'C:\Windows\System32\conhost.exe')
CONSOLE_SHA='dd5c3514132d92052004d302c66c756ffb6beef572de6538b4fc55f62579eb11'
def need(v,c):
 if not v:raise RuntimeError(c)
def stamp():return datetime.now(timezone.utc).isoformat()
def unique(items):
 d={}
 for k,v in items:
  need(k not in d,'WITNESS_DUPLICATE_KEY');d[k]=v
 return d
INNER_CODE=re.compile(r'[A-Z][A-Z0-9_]{2,80}')
def inner_need_code(error):
 if isinstance(error,RuntimeError) and len(error.args)==1 and type(error.args[0]) is str and INNER_CODE.fullmatch(error.args[0]):
  return error.args[0]
 return None
def observation_detail(request):
 out={'requestKeys':None,'hasNativeObservation':False,'observationKeys':None,'runner':None,'managedOwners':None,'helperPid':None}
 if type(request) is not dict:return out
 out['requestKeys']=sorted(request.keys())
 e=request.get('nativeObservation')
 if type(e) is not dict:return out
 out['hasNativeObservation']=True;out['observationKeys']=sorted(e.keys())
 runner=e.get('runner')
 if runner is None:out['runner']=None
 elif type(runner) is dict:
  detail={}
  if 'pid' in runner:detail['pid']=runner['pid']
  if 'creation' in runner:detail['creation']=str(runner['creation'])
  out['runner']=detail
 else:out['runner']={'unparsed':True}
 mo=e.get('managedOwners')
 if type(mo) is dict:
  owners={}
  for role,value in mo.items():
   if type(role) is not str:continue
   if type(value) is dict:
    item={}
    if 'pid' in value:item['pid']=value['pid']
    if 'creation' in value:item['creation']=str(value['creation'])
    owners[role]=item
   else:owners[role]={'unparsed':True}
  out['managedOwners']=owners
 hi=e.get('helperIdentity')
 if type(hi) is dict and 'pid' in hi:out['helperPid']=hi['pid']
 return out
def process_tree_from_snapshot(rows,managed_owners,runner,inspect_pid,console_path,captured_at):
 tree={'version':1,'purpose':'nana_gpu_prelease_process_tree_v1','complete':False,'captureFailed':False,'capturedAt':captured_at,'runner':None,'owners':[],'descendants':[]}
 if runner is None:tree['runner']=None
 elif type(runner) is dict:
  item={}
  if 'pid' in runner:item['pid']=runner['pid']
  if 'creation' in runner:item['creation']=str(runner['creation'])
  tree['runner']=item
 else:tree['runner']={'unparsed':True}
 if type(rows) is not dict:rows={}
 roots={}
 if type(managed_owners) is dict:
  for role,value in managed_owners.items():
   if type(role) is not str or type(value) is not dict or type(value.get('pid')) is not int:continue
   pid=value['pid'];roots[pid]=role
   owner={'role':role,'pid':pid,'parentPid':rows.get(pid),'creation':str(value['creation']) if 'creation' in value else None,'inSnapshot':pid in rows,'imagePath':None,'creationObserved':None,'classifiedAs':'unobserved'}
   inspected=None
   try:inspected=inspect_pid(pid) if callable(inspect_pid) else None
   except Exception:inspected=None
   if type(inspected) is dict:
    owner['imagePath']=inspected.get('imagePath');owner['creationObserved']=None if inspected.get('creation') is None else str(inspected.get('creation'))
    image=inspected.get('imagePath')
    owner['classifiedAs']='console' if image is not None and os.path.normcase(str(image))==os.path.normcase(str(console_path)) else 'non-console' if image is not None else 'unobserved'
   tree['owners'].append(owner)
 allowed=set(roots);desc=set();changed=True
 while changed:
  changed=False
  for pid,parent in rows.items():
   if parent in allowed and pid not in allowed:allowed.add(pid);desc.add(pid);changed=True
 for pid in sorted(desc,key=lambda v:(0 if type(v) is int else 1,v)):
  parent=rows.get(pid)
  item={'pid':pid,'parentPid':parent,'imagePath':None,'creation':None,'classifiedAs':'unobserved','wouldRequireRunner':False}
  inspected=None
  try:inspected=inspect_pid(pid) if callable(inspect_pid) else None
  except Exception:inspected=None
  if type(inspected) is dict:
   image=inspected.get('imagePath');item['imagePath']=image;item['creation']=None if inspected.get('creation') is None else str(inspected.get('creation'))
   if image is not None and os.path.normcase(str(image))==os.path.normcase(str(console_path)):item['classifiedAs']='console';item['wouldRequireRunner']=False
   elif image is not None:item['classifiedAs']='non-console';item['wouldRequireRunner']=True
  tree['descendants'].append(item)
 tree['complete']=True
 return tree
def build_rejected_record(prelease_id,error,request=None,process_tree=None,recorded_at=None):
 inner=inner_need_code(error)
 tree=process_tree if type(process_tree) is dict else {'version':1,'purpose':'nana_gpu_prelease_process_tree_v1','complete':False,'captureFailed':True,'runner':None,'owners':[],'descendants':[]}
 return {'version':1,'purpose':'nana_gpu_prelease_rejected_v1','preleaseId':prelease_id,'code':'PRELEASE_ENROLLMENT_UNCONFIRMED','recordedAt':recorded_at or stamp(),'noSendAuthority':True,'innerCode':inner if inner is not None else 'PRELEASE_EXCEPTION_UNCLASSIFIED','innerKind':'need' if inner is not None else 'exception','observationDetail':observation_detail(request),'processTree':tree}
class Witnesses:
 def __init__(self,g,episode,job,publish):
  self.g=g;self.root=g.ROOT;self.episode=episode;self.job=job;self.publish=publish;self.records={};self.preleases={};self.prelease_seen=set();self.seen=set();self.owner={'pid':os.getpid(),'creation':g.born(g.current())};self.blocked=False
  self.fixed={'helper':WORKER/'generated/comfy-lease-worker.py','python':PYTHON,'daemon':self.root/'ollama-release/ollama.exe','runner':self.root/'ollama-release/lib/ollama/llama-server.exe','runnerImpl':self.root/'ollama-release/lib/ollama/llama-server-impl.dll','comfyGate':Path(r'C:\ComfyUI_windows_portable\ComfyUI\gpu_prompt_admission.py'),'comfyServer':Path(r'C:\ComfyUI_windows_portable\ComfyUI\server.py'),'comfyMain':Path(r'C:\ComfyUI_windows_portable\ComfyUI\main.py'),'comfyExecution':Path(r'C:\ComfyUI_windows_portable\ComfyUI\execution.py')}
  self.osboot,self.boot=self.boot_identity()
 def boot_identity(self):
  n=ctypes.WinDLL('ntdll');f=n.NtQuerySystemInformation;f.argtypes=[w.ULONG,w.LPVOID,w.ULONG,ctypes.POINTER(w.ULONG)];f.restype=w.LONG
  timebuf=ctypes.create_string_buffer(48);used=w.ULONG();need(f(3,timebuf,len(timebuf),ctypes.byref(used))>=0 and used.value==48,'WITNESS_OS_BOOT_UNAVAILABLE');ft=ctypes.c_longlong.from_buffer(timebuf).value
  guid=ctypes.create_string_buffer(32);used=w.ULONG();need(f(90,guid,len(guid),ctypes.byref(used))>=0 and used.value==32,'WITNESS_OS_BOOT_GUID_UNAVAILABLE');need(ft>0,'WITNESS_OS_BOOT_INVALID');return str(ft),guid.raw[:16].hex()
 def retain_parents(self,path):
  # Per-read lifetime only, including dynamic lease directory: never obstruct release.
  g=self.g;handles=[]
  try:
   for parent in reversed(Path(path).parents):
    if str(parent)==parent.anchor:continue
    h=g.create_file(str(parent),0x20000,1,None,3,0x02200000,None);need(h and h!=w.HANDLE(-1).value,'WITNESS_PARENT_OPEN');handles.append(h)
    info=g.FILEINFO();need(g.file_info(h,ctypes.byref(info)) and info.attributes&16 and not info.attributes&0x400,'WITNESS_PARENT_REPARSE')
    self.final_path(h,parent)
    if parent==self.root:
     sd=w.LPVOID();need(g.a32.GetSecurityInfo(h,1,7,None,None,None,None,ctypes.byref(sd))==0,'WITNESS_ROOT_ACL_READ')
     try:need(g.text_sd(sd)==g.root_sd(),'WITNESS_ROOT_HANDLE_ACL')
     finally:g.local_free(sd)
   return handles
  except BaseException:
   for h in reversed(handles):g.close(h)
   raise
 def final_path(self,h,path):
  f=self.g.setup('GetFinalPathNameByHandleW',[w.HANDLE,w.LPWSTR,w.DWORD,w.DWORD],w.DWORD);buf=ctypes.create_unicode_buffer(32768);n=f(h,buf,len(buf),0)
  need(0<n<len(buf) and os.path.normcase(buf.value.removeprefix('\\\\?\\'))==os.path.normcase(str(Path(path).absolute())),'WITNESS_FINAL_PATH')
 def raw(self,path,protected=True,limit=1048576,directory=False,max_links=1):
  g=self.g;parents=self.retain_parents(path);h=None
  try:
   h=g.create_file(str(path),0x20000|(0 if directory else 0x80000000),1,None,3,0x00200000|(0x02000000 if directory else 0),None)
   need(h and h!=w.HANDLE(-1).value,'WITNESS_FILE_OPEN');self.final_path(h,path)
   i=g.FILEINFO();need(g.file_info(h,ctypes.byref(i)) and not i.attributes&0x400 and bool(i.attributes&16)==directory,'WITNESS_FILE_IDENTITY')
   if protected:g.protected_file_acl(h)
   ident=(int(i.volume),str(int(i.indexHigh)<<32|int(i.indexLow)))
   if directory:return ident
   need(1<=i.links<=max_links and i.sizeHigh==0 and 0<i.sizeLow<=limit,'WITNESS_FILE_SIZE');b=ctypes.create_string_buffer(i.sizeLow);n=w.DWORD();need(g.read_file(h,b,len(b),ctypes.byref(n),None) and n.value==len(b),'WITNESS_FILE_READ');return b.raw
  finally:
   if h and h!=w.HANDLE(-1).value:g.close(h)
   for parent in reversed(parents):g.close(parent)
 def read(self,leaf):
  need(type(leaf) is str and re.fullmatch(r'[A-Za-z0-9_-]+\.json',leaf),'WITNESS_LEAF_INVALID');raw=self.raw(self.root/leaf);v=json.loads(raw.decode('ascii'),object_pairs_hook=unique);need(CANON(v)==raw,'WITNESS_NONCANONICAL');return v,raw
 def rows(self):
  g=self.g;h=g.snapshot(2,0);need(h and h!=w.HANDLE(-1).value,'WITNESS_PROCESS_SNAPSHOT')
  try:
   e=g.PROCESSENTRY();e.dwSize=ctypes.sizeof(e);ok=g.first(h,ctypes.byref(e));out={}
   while ok:out[int(e.th32ProcessID)]=int(e.th32ParentProcessID);ok=g.next_process(h,ctypes.byref(e))
   return out
  finally:g.close(h)
 def command(self,h):
  class US(ctypes.Structure):_fields_=[('Length',w.USHORT),('MaximumLength',w.USHORT),('Buffer',ctypes.c_void_p)]
  n=ctypes.WinDLL('ntdll');f=n.NtQueryInformationProcess;f.argtypes=[w.HANDLE,w.ULONG,w.LPVOID,w.ULONG,ctypes.POINTER(w.ULONG)];f.restype=w.LONG
  size=w.ULONG();f(h,60,None,0,ctypes.byref(size));need(0<size.value<=131072,'WITNESS_COMMAND_SIZE');b=ctypes.create_string_buffer(size.value);need(f(h,60,b,len(b),ctypes.byref(size))>=0,'WITNESS_COMMAND_READ');u=US.from_buffer(b);start=ctypes.addressof(b);need(u.Length%2==0 and start<=u.Buffer and u.Buffer+u.Length<=start+len(b),'WITNESS_COMMAND_BUFFER');text=ctypes.wstring_at(u.Buffer,u.Length//2)
  shell=ctypes.WinDLL('shell32');f=shell.CommandLineToArgvW;f.argtypes=[w.LPCWSTR,ctypes.POINTER(ctypes.c_int)];f.restype=ctypes.POINTER(w.LPWSTR);count=ctypes.c_int();p=f(text,ctypes.byref(count));need(p and 0<count.value<=128,'WITNESS_COMMAND_ARGV')
  try:return [p[i] for i in range(count.value)]
  finally:self.g.local_free(p)
 def observe(self,pid,created,image,sha,role,rows):
  g=self.g;need(type(pid) is int and pid>0 and pid in rows,'WITNESS_PROCESS_MISSING');h=g.open_process(g.QWAIT,False,pid);need(h,'WITNESS_PROCESS_OPEN')
  try:
   need(g.wait(h,0)==0x102 and g.born(h)==str(created),'WITNESS_PROCESS_CHANGED');need(os.path.normcase(str(image))==g.image(h),'WITNESS_IMAGE_CHANGED');need(SHA(self.raw(image,False,100000000,max_links=2))==sha,'WITNESS_IMAGE_HASH')
   session=w.DWORD();f=g.setup('ProcessIdToSessionId',[w.DWORD,ctypes.POINTER(w.DWORD)],w.BOOL);need(f(pid,ctypes.byref(session)),'WITNESS_SESSION')
   return h,{'role':role,'pid':pid,'creation':str(created),'imagePath':str(image),'imageHash':sha,'parentPid':rows[pid],'sessionId':int(session.value)}
  except BaseException:g.close(h);raise
 def retain_observation(self,e,manifest,worker):
  g=self.g;hi=e['helperIdentity']
  rows=self.rows();handles=[];cohort=[]
  try:
   h,identity=self.observe(hi['pid'],hi['creation'],PYTHON,manifest['files']['python']['sha256'],'helper',rows);handles.append(h);cohort.append(identity)
   f=g.setup('IsProcessInJob',[w.HANDLE,w.HANDLE,ctypes.POINTER(w.BOOL)],w.BOOL);member=w.BOOL();need(f(h,self.job,ctypes.byref(member)) and member.value and rows[hi['pid']]==worker['workerPid'],'WITNESS_HELPER_NOT_OWNED');need(self.command(h)==[str(PYTHON),'-I','-S','-B',str(self.fixed['helper'])],'WITNESS_HELPER_COMMAND')
   need(set(e['managedOwners'])=={'ollama','comfy'},'WITNESS_MANAGED_SCHEMA')
   roots={}
   for role,key,leaf in [('ollama','daemon','OLLAMA-OWNER.json'),('comfy','python','COMFY-OWNER.json')]:
    m=e['managedOwners'][role];need(set(m)=={'pid','creation','imageHash','ownerRecordHash'},'WITNESS_MANAGED_IDENTITY');o,rawowner=self.read(leaf);need(SHA(rawowner)==m['ownerRecordHash'] and o['pid']==m['pid'] and str(o['process_creation'])==m['creation'] and m['imageHash']==manifest['files'][key]['sha256'],'WITNESS_OWNER_RECORD');h,i=self.observe(m['pid'],m['creation'],self.fixed[key],m['imageHash'],role,rows);handles.append(h);cohort.append(i);roots[m['pid']]=role
   runner=e['runner'];allowed=set(roots);desc=set();changed=True
   while changed:
    changed=False
    for pid,parent in rows.items():
     if parent in allowed and pid not in allowed:allowed.add(pid);desc.add(pid);changed=True
   found_runner=False
   for pid in sorted(desc):
    h=g.open_process(g.QWAIT,False,pid);need(h,'WITNESS_CHILD_OPEN')
    try:image=g.image(h);creation=g.born(h)
    finally:g.close(h)
    if image==os.path.normcase(str(CONSOLE)):path=CONSOLE;sha=CONSOLE_SHA;role='console'
    else:
     need(runner is not None and pid==runner['pid'] and creation==runner['creation'] and rows[pid]==e['managedOwners']['ollama']['pid'],'WITNESS_UNKNOWN_NATIVE_CHILD');path=self.fixed['runner'];sha=manifest['files']['runner']['sha256'];role='runner';found_runner=True
    h,i=self.observe(pid,creation,path,sha,role,rows);handles.append(h);cohort.append(i)
   fresh=self.rows();freshset=set(roots);changed=True
   while changed:
    changed=False
    for pid,parent in fresh.items():
     if parent in freshset and pid not in freshset:freshset.add(pid);changed=True
   need((runner is not None)==found_runner and freshset==allowed and all(fresh.get(pid)==rows[pid] for pid in allowed),'WITNESS_NATIVE_TREE_CHANGED')
   for handle,identity in zip(handles,cohort):need(g.wait(handle,0)==0x102 and g.born(handle)==identity['creation'] and fresh.get(identity['pid'])==identity['parentPid'],'WITNESS_RETAINED_IDENTITY_CHANGED')
   return handles,cohort
  except BaseException:
   for h in handles:g.close(h)
   raise
 def publish_fixed(self,leaf,value):
  expected=CANON(value)
  if (self.root/leaf).exists():
   actual,raw=self.read(leaf);need(raw==expected and actual==value,'PRELEASE_FIXED_RECEIPT_CHANGED');return SHA(raw)
  result=self.publish(leaf,value);actual,raw=self.read(leaf);need(raw==expected and actual==value and result==SHA(expected),'PRELEASE_FIXED_PUBLISH_UNCONFIRMED');return result
 def prelease(self,request,raw,worker,digest):
  g=self.g;need(set(request)=={'version','purpose','preleaseId','producer','nativeObservation','requestedAt'} and request['version']==1 and request['purpose']=='nana_gpu_prelease_request_v1','PRELEASE_REQUEST_SCHEMA')
  wid=request['preleaseId'];need(g.uid(wid) and wid not in self.preleases and wid not in self.records,'PRELEASE_ID');need(0<=(datetime.now(timezone.utc)-g.when(request['requestedAt'])).total_seconds()<=20,'PRELEASE_REQUEST_EXPIRED')
  producer={'enrollmentId':worker['enrollmentId'],'workerCreation':worker['workerCreation'],'enrollmentDigest':digest};need(request['producer']==producer,'PRELEASE_PRODUCER_CHANGED');e=request['nativeObservation']
  need(type(e) is dict and set(e)=={'version','purpose','preleaseId','bootId','generationId','workflowHash','helperIdentity','managedOwners','runner','manifestHash','observedTickMs','observationDigest'},'PRELEASE_OBSERVATION_SCHEMA')
  need(e['version']==1 and e['purpose']=='nana_gpu_prelease_observation_v1' and e['preleaseId']==wid and e['bootId']==self.boot and self.boot_identity()==(self.osboot,self.boot),'PRELEASE_BOOT_CHANGED')
  need(g.uid(e['generationId']) and type(e['workflowHash']) is str and HEX.fullmatch(e['workflowHash']) and SHA(CANON({k:v for k,v in e.items() if k!='observationDigest'}))==e['observationDigest'],'PRELEASE_OBSERVATION_DIGEST')
  manifest,mraw=self.read('HANDOFF-SOURCES.json');need(SHA(mraw)==e['manifestHash'] and set(manifest['files'])==set(self.fixed),'PRELEASE_SOURCE_MANIFEST')
  for key,path in self.fixed.items():
   m=manifest['files'][key];need(m['path']==str(path) and HEX.fullmatch(m['sha256']) and SHA(self.raw(path,False,100000000))==m['sha256'],'PRELEASE_SOURCE_CHANGED')
  hi=e['helperIdentity'];need(set(hi)=={'pid','creation','sourceHash'} and hi['sourceHash']==manifest['files']['helper']['sha256'],'PRELEASE_HELPER_SCHEMA')
  handles,cohort=self.retain_observation(e,manifest,worker)
  try:
   record={'version':1,'purpose':'nana_gpu_prelease_ack_v1','preleaseId':wid,'episodeId':self.episode,'owner':self.owner,'producer':producer,'nativeObservation':e,'requestHash':SHA(raw),'osBootTimeFiletime':self.osboot,'cohort':{'processes':cohort},'recordedAt':stamp(),'noSendAuthority':True,'noResourceReleaseAuthority':True}
   rh=SHA(CANON(record));self.preleases[wid]={'record':record,'recordHash':rh,'request':request,'handles':handles,'helperExited':False,'ended':False,'linked':None,'linkRecord':None,'exitRecord':None,'dischargeRecord':None,'cohortRecord':None,'ackPublished':False};handles=[]
   need(self.publish_fixed('GPU-PRELEASE-'+wid+'-ACK.json',record)==rh,'PRELEASE_ACK_PUBLISH_HASH');self.preleases[wid]['ackPublished']=True
  finally:
   for h in handles:g.close(h)
 def finish_prelease_link(self,wid):
  x=self.preleases[wid]
  if x['ended']:return
  need(x['linked'] is not None and wid in self.records and self.records[wid]['recordHash']==x['linked'],'PRELEASE_LINK_REQUIRED')
  need(self.publish_fixed('GPU-PRELEASE-'+wid+'-ACK.json',x['record'])==x['recordHash'],'PRELEASE_ACK_PUBLISH_HASH');x['ackPublished']=True
  full=self.records[wid];need(self.publish_fixed('GPU-EXECUTION-'+wid+'-ENROLLED.json',full['record'])==full['recordHash'],'WITNESS_ENROLLED_PUBLISH_HASH')
  if x['linkRecord'] is None:x['linkRecord']={'version':1,'purpose':'nana_gpu_prelease_attached_v1','preleaseId':wid,'preleaseRecordHash':x['recordHash'],'enrollmentRecordHash':x['linked'],'owner':self.owner,'recordedAt':stamp(),'noSendAuthority':True}
  leaf='GPU-PRELEASE-'+wid+'-ATTACHED.json'
  self.publish_fixed(leaf,x['linkRecord'])
  for h in x['handles']:self.g.close(h)
  x['handles']=[];x['ended']=True
 def capture_managed_process_tree(self,observation):
  # Diagnostic only: never raises, never changes retain_observation success or failure.
  failed={'version':1,'purpose':'nana_gpu_prelease_process_tree_v1','complete':False,'captureFailed':True,'runner':None,'owners':[],'descendants':[]}
  try:
   try:rows=self.rows()
   except Exception:rows={}
   obs=observation if type(observation) is dict else {}
   mo=obs.get('managedOwners') if type(obs.get('managedOwners')) is dict else {}
   def inspect_pid(pid):
    g=self.g;h=None
    try:
     h=g.open_process(g.QWAIT,False,pid)
     if not h:return None
     return {'imagePath':g.image(h),'creation':g.born(h)}
    except Exception:
     return None
    finally:
     if h:
      try:g.close(h)
      except Exception:pass
   return process_tree_from_snapshot(rows,mo,obs.get('runner') if type(obs) is dict else None,inspect_pid,CONSOLE,stamp())
  except Exception:
   return failed
 def poll_preleases(self,worker,digest,admission):
  g=self.g
  if admission and worker:
   for p in self.root.glob('GPU-PRELEASE-*-REQUEST.json'):
    if p.name in self.prelease_seen:continue
    self.prelease_seen.add(p.name)
    request=None
    try:
     request,raw=self.read(p.name);need(p.name=='GPU-PRELEASE-'+request['preleaseId']+'-REQUEST.json','PRELEASE_REQUEST_NAME');self.prelease(request,raw,worker,digest)
    except Exception as error:
     match=re.fullmatch(r'GPU-PRELEASE-([a-f0-9-]{36})-REQUEST.json',p.name)
     if match and g.uid(match.group(1)) and match.group(1) not in self.preleases:
      leaf='GPU-PRELEASE-'+match.group(1)+'-REJECTED.json'
      if not (self.root/leaf).exists():
       obs=request.get('nativeObservation') if type(request) is dict else None
       try:tree=self.capture_managed_process_tree(obs)
       except Exception:tree=None
       self.publish(leaf,build_rejected_record(match.group(1),error,request,tree))
  for wid,x in self.preleases.items():
   if x['ended']:continue
   if not x['ackPublished']:
    need(self.publish_fixed('GPU-PRELEASE-'+wid+'-ACK.json',x['record'])==x['recordHash'],'PRELEASE_ACK_PUBLISH_HASH');x['ackPublished']=True
   if x['linked'] is not None:self.finish_prelease_link(wid);continue
   state=g.wait(x['handles'][0],0);need(state in (0,0x102),'PRELEASE_HELPER_WAIT_UNCERTAIN')
   if state!=0:continue
   if not x['helperExited']:
    if x['exitRecord'] is None:x['exitRecord']={'version':1,'purpose':'nana_gpu_prelease_helper_exit_v1','preleaseId':wid,'preleaseRecordHash':x['recordHash'],'helperIdentity':x['record']['nativeObservation']['helperIdentity'],'originalHandleExited':True,'recordedAt':stamp(),'noSendAuthority':True}
    self.publish_fixed('GPU-PRELEASE-'+wid+'-HELPER-EXITED.json',x['exitRecord']);x['helperExited']=True
   if self.discharge_prelease_without_lease(wid,x):continue
   states=[g.wait(h,0) for h in x['handles']];need(all(v in (0,0x102) for v in states),'PRELEASE_COHORT_WAIT_UNCERTAIN')
   if all(v==0 for v in states):
    if x['cohortRecord'] is None:x['cohortRecord']={'version':1,'purpose':'nana_gpu_prelease_observed_cohort_exit_v1','preleaseId':wid,'preleaseRecordHash':x['recordHash'],'owner':self.owner,'osBootTimeFiletime':self.osboot,'cohort':x['record']['cohort'],'allRetainedHandlesExited':True,'coversObservedCohortOnly':True,'coldWindowProven':False,'waJobZeroProven':False,'recordedAt':stamp(),'noSendAuthority':True,'noResourceReleaseAuthority':True}
    self.publish_fixed('GPU-PRELEASE-'+wid+'-COHORT-EXITED.json',x['cohortRecord'])
    for h in x['handles']:g.close(h)
    x['handles']=[];x['ended']=True;continue
 def discharge_prelease_without_lease(self,wid,x):
  g=self.g
  leaf='GPU-PRELEASE-'+wid+'-SETUP-ENDED.json'
  if not (self.root/leaf).exists():return False
  v,raw=self.read(leaf)
  need(set(v)=={'version','purpose','preleaseId','requestHash','preleaseRecordHash','helperIdentity','acquisition','noLeaseAcquired','leaseIdentity','code','recordedAt','noSendAuthority'},'PRELEASE_END_SCHEMA')
  need(v['version']==1 and v['purpose']=='nana_gpu_prelease_setup_ended_v1' and v['preleaseId']==wid and v['requestHash']==x['record']['requestHash'] and v['preleaseRecordHash'] in (None,x['recordHash']) and v['helperIdentity']==x['record']['nativeObservation']['helperIdentity'] and v['noSendAuthority'] is True and g.when(v['recordedAt'])>=g.when(x['request']['requestedAt']),'PRELEASE_END_BINDING')
  if v['preleaseRecordHash'] is not None:need(g.when(v['recordedAt'])>=g.when(x['record']['recordedAt']),'PRELEASE_END_ACK_TIME')
  if v['acquisition'] not in ('not_attempted','mkdir_not_acquired'):return False
  need(v['noLeaseAcquired'] is True and v['leaseIdentity'] is None,'PRELEASE_NO_LEASE_CONTRADICTION')
  # Positive pinned-helper control-flow proof + original exit, never absence alone.
  if LOCK.exists():
   lr=self.raw(LOCK/'owner.json');lo=json.loads(lr,object_pairs_hook=unique);hi=v['helperIdentity'];need(not (lo.get('pid')==hi['pid'] and str(lo.get('process_creation'))==hi['creation']),'PRELEASE_OWNED_LOCK_CONTRADICTION')
  if x['dischargeRecord'] is None:x['dischargeRecord']={'version':1,'purpose':'nana_gpu_prelease_observation_discharged_v1','preleaseId':wid,'preleaseRecordHash':x['recordHash'],'setupEndedHash':SHA(raw),'owner':self.owner,'originalHelperExitConfirmed':True,'noLeaseAcquired':True,'gpuExitProven':False,'noSendAuthority':True,'noResourceReleaseAuthority':True,'recordedAt':stamp()}
  need(x['dischargeRecord']['setupEndedHash']==SHA(raw),'PRELEASE_END_CHANGED');self.publish_fixed('GPU-PRELEASE-'+wid+'-DISCHARGED.json',x['dischargeRecord'])
  for h in x['handles']:g.close(h)
  x['handles']=[];x['ended']=True
  return True
 def enroll(self,request,raw,worker,digest):
  g=self.g;need(set(request)=={'version','purpose','witnessId','producer','nativeEnrollment','requestedAt'} and type(request['version']) is int and request['version']==1 and request['purpose']=='nana_gpu_execution_witness_request_v1','WITNESS_REQUEST_SCHEMA')
  wid=request['witnessId'];need(g.uid(wid),'WITNESS_ID');need(wid in self.preleases and not self.preleases[wid]['ended'],'WITNESS_PRELEASE_REQUIRED');need(0<=(datetime.now(timezone.utc)-g.when(request['requestedAt'])).total_seconds()<=20,'WITNESS_REQUEST_EXPIRED')
  producer={'enrollmentId':worker['enrollmentId'],'workerCreation':worker['workerCreation'],'enrollmentDigest':digest};need(request['producer']==producer,'WITNESS_PRODUCER_CHANGED');e=request['nativeEnrollment']
  need(type(e) is dict and set(e)=={'version','purpose','enrollmentId','bootId','generationId','workflowHash','helperIdentity','leaseIdentity','managedOwners','runner','manifestHash','observedTickMs','enrollmentDigest'},'WITNESS_CAPTURE_SCHEMA');need(e['version']==1 and e['purpose']=='nana_gpu_execution_enrollment_v1' and e['enrollmentId']==wid and e['bootId']==self.boot and self.boot_identity()==(self.osboot,self.boot),'WITNESS_BOOT_CHANGED');need(g.uid(e['generationId']) and HEX.fullmatch(e['workflowHash']),'WITNESS_GENERATION')
  pre=self.preleases[wid];pe=pre['record']['nativeObservation'];need(request['producer']==pre['record']['producer'] and e['enrollmentId']==pe['preleaseId'] and all(e[k]==pe[k] for k in ('bootId','generationId','workflowHash','helperIdentity','managedOwners','runner','manifestHash')) and all(g.wait(h,0)==0x102 for h in pre['handles']),'WITNESS_PRELEASE_ATTACH_CHANGED')
  unsigned={k:v for k,v in e.items() if k!='enrollmentDigest'};need(SHA(CANON(unsigned))==e['enrollmentDigest'],'WITNESS_CAPTURE_DIGEST')
  saved,eraw=self.read('GPU-EXECUTION-ENROLLMENT-'+wid+'.json');need(saved==e,'WITNESS_CAPTURE_FILE_CHANGED')
  manifest,mraw=self.read('HANDOFF-SOURCES.json');need(SHA(mraw)==e['manifestHash'] and set(manifest['files'])==set(self.fixed),'WITNESS_SOURCE_MANIFEST')
  for key,path in self.fixed.items():
   m=manifest['files'][key];need(m['path']==str(path) and HEX.fullmatch(m['sha256']) and SHA(self.raw(path,False,100000000))==m['sha256'],'WITNESS_SOURCE_CHANGED')
  hi=e['helperIdentity'];li=e['leaseIdentity'];need(set(hi)=={'pid','creation','sourceHash'} and hi['sourceHash']==manifest['files']['helper']['sha256'],'WITNESS_HELPER_SCHEMA');need(set(li)=={'directoryVolume','directoryIndex','ownerToken','ownerRecordHash'},'WITNESS_LEASE_SCHEMA')
  did=self.raw(LOCK,False,directory=True);lraw=self.raw(LOCK/'owner.json');owner=json.loads(lraw);need(str(did[0])==li['directoryVolume'] and did[1]==li['directoryIndex'] and SHA(lraw)==li['ownerRecordHash'] and owner['token']==li['ownerToken'] and owner['pid']==hi['pid'] and str(owner['process_creation'])==hi['creation'],'WITNESS_LEASE_CHANGED')
  handles,cohort=self.retain_observation(e,manifest,worker)
  try:
   need(cohort==pre['record']['cohort']['processes'],'WITNESS_PRELEASE_COHORT_CHANGED')
   record={'version':1,'purpose':'nana_gpu_execution_witness_enrolled_v1','witnessId':wid,'episodeId':self.episode,'owner':self.owner,'producer':producer,'nativeEnrollment':e,'requestHash':SHA(raw),'osBootTimeFiletime':self.osboot,'cohort':{'processes':cohort},'recordedAt':stamp(),'noSendAuthority':True,'noResourceReleaseAuthority':True}
   recordhash=SHA(CANON(record));self.records[wid]={'record':record,'recordHash':recordhash,'handles':handles,'helperExited':False,'ended':False,'exitRecord':None,'dischargeRecord':None,'cohortRecord':None};handles=[]
   pre['linked']=recordhash;self.finish_prelease_link(wid)
  finally:
   for h in handles:g.close(h)
 def released(self,x):
  # A normal release discharges observation only. It NEVER asserts GPU exit.
  # REQUEST/ACK timeout does not affect this: every enrolled record remains tracked.
  e=x['record']['nativeEnrollment'];matches=[]
  for kind in ('NOT-STARTED','TERMINAL'):
   for path in self.root.glob('GPU-HANDOFF-'+kind+'-*-RELEASED.json'):
    r,raw=self.read(path.name)
    if r.get('helper')!=e['helperIdentity'] or r.get('lease')!=e['leaseIdentity']:continue
    need(r.get('generationId')==e['generationId'] and r.get('workflowHash')==e['workflowHash'] and r.get('bootId')==e['bootId'],'WITNESS_RELEASE_BINDING')
    rid=r.get('receiptId');need(self.g.uid(rid) and path.name=='GPU-HANDOFF-'+kind+'-'+rid+'-RELEASED.json','WITNESS_RELEASE_NAME')
    purpose='nana_gpu_handoff_'+('not_started' if kind=='NOT-STARTED' else 'terminal')
    commonkeys={'version','purpose','receiptId','bootId','generationId','workflowHash','graphHash','helper','lease','handoffId','ticketHash'}
    commonkeys|=({'basis','submitNeverStarted'} if kind=='NOT-STARTED' else {'dispatchToken','promptId','contentHash','byteLength','mime','nativeCompleted'})
    need(set(r)==commonkeys|{'leaseReleased','preReleaseEvidenceHash','observedTickMs','receiptDigest'} and type(r['version']) is int and r['version']==1 and r['purpose']==purpose+'_v1' and r['leaseReleased'] is True,'WITNESS_RELEASE_SCHEMA')
    need(SHA(CANON({k:v for k,v in r.items() if k!='receiptDigest'}))==r['receiptDigest'] and HEX.fullmatch(r['graphHash']),'WITNESS_RELEASE_DIGEST')
    preleaf='GPU-HANDOFF-'+kind+'-'+rid+'-PRE.json';pre,praw=self.read(preleaf)
    need(set(pre)==commonkeys|{'evidence','observedTickMs'} and SHA(praw)==r['preReleaseEvidenceHash'] and pre['purpose']==purpose+'_pre_release_v1' and all(pre[k]==r[k] for k in commonkeys-{'purpose'}),'WITNESS_RELEASE_PRE')
    need(str(pre['observedTickMs']).isdigit() and str(r['observedTickMs']).isdigit() and int(e['observedTickMs'])<=int(pre['observedTickMs'])<=int(r['observedTickMs']),'WITNESS_RELEASE_ORDER')
    terminal=kind=='TERMINAL';proof=pre['evidence']
    if not terminal and r['basis']=='pre_publication':
     need(r['submitNeverStarted'] is True and r['handoffId'] is None and r['ticketHash'] is None and proof=={'stage':'preflight','nativeCommandsAttempted':0,'publicationStarted':False,'dispatchGrantIssued':False},'WITNESS_PREPUBLICATION_PROOF')
    else:
     need(terminal or (r['basis']=='native_closed_no_photo' and r['submitNeverStarted'] is True),'WITNESS_RELEASE_BASIS')
     need(self.g.uid(r['handoffId']) and HEX.fullmatch(r['ticketHash']),'WITNESS_RELEASE_TICKET')
     ticket,traw=self.read('GPU-HANDOFF-'+r['handoffId']+'.json')
     need(SHA(traw)==r['ticketHash'] and ticket['handoffId']==r['handoffId'] and ticket['owner']==e['helperIdentity'] and ticket['lease']==e['leaseIdentity'] and all(ticket[k]==r[k] for k in ('generationId','workflowHash','graphHash','bootId')),'WITNESS_RELEASE_TICKET_BINDING')
     need(set(proof)=={'observations','closedAcknowledgements','dispatchGrantIssued'} and proof['dispatchGrantIssued'] is terminal,'WITNESS_NATIVE_RELEASE_PROOF')
     observed=proof['observations'];closed=proof['closedAcknowledgements'];need(type(observed) is dict and type(closed) is dict and {'ollama','comfy'}<=set(observed) and {'ollama','comfy'}<=set(closed),'WITNESS_NATIVE_RELEASE_TARGETS')
     need(set(observed)<= {'ollama','comfy','runner','runnerEnded'} and set(closed)<={'ollama','comfy','runner'},'WITNESS_NATIVE_RELEASE_EXTRA')
     for name in ('ollama','comfy'):
      original=e['managedOwners'][name]
      for ack in (observed[name],closed[name]):
       need(type(ack) is dict and ack.get('component')==name and ack.get('handoffId')==r['handoffId'] and ack.get('ticketHash')==r['ticketHash'] and ack.get('pid')==original['pid'] and str(ack.get('creation'))==original['creation'],'WITNESS_NATIVE_RELEASE_IDENTITY')
      need(closed[name].get('state')=='closed','WITNESS_NATIVE_NOT_CLOSED')
      counters=observed[name].get('nativeObservation');keys={'ollama':{'httpActive','schedulerPending','activeLoading','runnerReferences','loadedRunners'},'comfy':{'validating','pending','running','resourceActions','pendingResourceFlags'}}[name]
      need(type(counters) is dict and set(counters)==keys,'WITNESS_NATIVE_COUNTER_SCHEMA')
      for key,value in counters.items():
       if key=='activeLoading':need(value is False,'WITNESS_NATIVE_NOT_DRAINED')
       elif key=='loadedRunners':need(type(value) is int and value in ((0,) if observed[name]['sideEffectStarted'] else (0,1)),'WITNESS_NATIVE_NOT_DRAINED')
       else:need(type(value) is int and value==0,'WITNESS_NATIVE_NOT_DRAINED')
      need(not observed[name].get('sideEffectStarted') or observed[name].get('sideEffectTerminal') is True,'WITNESS_NATIVE_EFFECT_PENDING')
      if not terminal:need(observed[name].get('cancelled') is True,'WITNESS_NATIVE_CANCEL_UNCONFIRMED')
     need((observed['comfy'].get('sideEffectStarted') is True and observed['comfy'].get('sideEffectTerminal') is True) if terminal else observed['comfy'].get('sideEffectStarted') is False,'WITNESS_PHOTO_TERMINAL')
     if e['runner'] is not None:
      need(('runnerEnded' in observed) != ('runner' in observed),'WITNESS_RUNNER_RELEASE_BRANCH')
      if 'runner' in observed:
       need('runner' in closed and closed['runner'].get('state')=='closed','WITNESS_RUNNER_NOT_CLOSED')
       for ack in (observed['runner'],closed['runner']):
        need(ack.get('purpose')=='nana_gpu_handoff_ack_v1' and ack.get('component')=='runner' and ack.get('handoffId')==r['handoffId'] and ack.get('ticketHash')==r['ticketHash'] and ack.get('pid')==e['runner']['pid'] and ack.get('creation')==e['runner']['creation'],'WITNESS_RUNNER_RELEASE_IDENTITY')
       ro=observed['runner'];rc=ro.get('nativeObservation');need(type(rc) is dict and set(rc)=={'httpActive','pending','deferred','unhandled','activeSlots'} and all(type(v) is int and v==0 for v in rc.values()),'WITNESS_RUNNER_NOT_DRAINED')
       need(ro.get('state') in ('drained','effect_terminal','closed') and (ro.get('sideEffectStarted') is False or ro.get('sideEffectTerminal') is True) and (terminal or ro.get('cancelled') is True),'WITNESS_RUNNER_EFFECT_PENDING')
      else:
       ended,eraw=self.read('GPU-HANDOFF-'+r['handoffId']+'-runner-ENDED.json')
       need(set(ended)=={'version','purpose','handoffId','ticketHash','bootId','daemon','runner','model','unloadSequence','startRevision','terminalRevision','exitSource','exitCode','originalChildExitConfirmed','endedTickMs','closureDigest'} and ended==observed['runnerEnded'],'WITNESS_RUNNER_ENDED_SCHEMA')
       need(type(ended['version']) is int and ended['version']==1 and ended['purpose']=='nana_gpu_handoff_runner_ended_v1' and ended['handoffId']==r['handoffId'] and ended['ticketHash']==r['ticketHash'] and all(ended[k]==ticket[k] for k in ('bootId','daemon','runner','model')),'WITNESS_RUNNER_ENDED_BINDING')
       need(type(ended['unloadSequence']) is int and ended['unloadSequence']>0 and type(ended['startRevision']) is int and type(ended['terminalRevision']) is int and 0<ended['startRevision']<ended['terminalRevision'],'WITNESS_RUNNER_ENDED_REVISION')
       need(ended['exitSource']=='owned_stdin_original_child_reaper' and type(ended['exitCode']) is int and ended['exitCode']==0 and ended['originalChildExitConfirmed'] is True and str(ended['endedTickMs']).isdigit() and int(ticket['issuedTickMs'])<=int(ended['endedTickMs'])<=int(pre['observedTickMs']),'WITNESS_RUNNER_ENDED_EXIT')
       need(ended['closureDigest']==SHA(CANON({k:v for k,v in ended.items() if k!='closureDigest'})),'WITNESS_RUNNER_ENDED_DIGEST')
       originals=[h for h,i in zip(x.get('handles',[]),x['record']['cohort']['processes']) if i['role']=='runner']
       if 'handles' in x:need(len(originals)==1 and self.g.wait(originals[0],0)==0,'WITNESS_ORIGINAL_RUNNER_EXIT')
     if terminal:need(r['nativeCompleted'] is True and r['promptId']==e['generationId'] and HEX.fullmatch(r['contentHash']) and type(r['byteLength']) is int and r['byteLength']>0,'WITNESS_TERMINAL_FIELDS')
    # A subsequent lease may exist, but the exact original directory must be gone.
    if LOCK.exists():need(self.raw(LOCK,False,directory=True)!=(int(e['leaseIdentity']['directoryVolume']),e['leaseIdentity']['directoryIndex']),'WITNESS_ORIGINAL_LEASE_PRESENT')
    matches.append({'releasedLeaf':path.name,'releasedHash':SHA(raw),'preLeaf':preleaf,'preHash':SHA(praw),'receiptDigest':r['receiptDigest'],'handoffId':r['handoffId'],'ticketHash':r['ticketHash']})
  need(len(matches)<=1,'WITNESS_AMBIGUOUS_RELEASE')
  return matches[0] if matches else None
 def poll(self,worker,digest,admission=True):
  self.poll_preleases(worker,digest,admission)
  if admission and worker:
   for p in self.root.glob('GPU-EXECUTION-*-REQUEST.json'):
    if p.name in self.seen:continue
    self.seen.add(p.name)
    try:
     r,raw=self.read(p.name);need(p.name=='GPU-EXECUTION-'+r['witnessId']+'-REQUEST.json','WITNESS_REQUEST_NAME');self.enroll(r,raw,worker,digest)
    except Exception:
     # Closed diagnostic code only: no input values or raw exceptions in the result.
     match=re.fullmatch(r'GPU-EXECUTION-([a-f0-9-]{36})-REQUEST.json',p.name)
     if match and self.g.uid(match.group(1)) and match.group(1) not in self.records:
      leaf='GPU-EXECUTION-'+match.group(1)+'-REJECTED.json'
      if not (self.root/leaf).exists():
       self.publish(leaf,{'version':1,'purpose':'nana_gpu_execution_witness_rejected_v1','witnessId':match.group(1),'code':'ENROLLMENT_UNCONFIRMED','recordedAt':stamp(),'noSendAuthority':True})
     continue
  for wid,x in self.records.items():
   if x['ended']:continue
   states=[self.g.wait(h,0) for h in x['handles']];need(all(v in (0,0x102) for v in states),'WITNESS_WAIT_UNCERTAIN')
   if states[0]==0 and not x['helperExited']:
    if x['exitRecord'] is None:x['exitRecord']={'version':1,'purpose':'nana_gpu_original_helper_exit_v1','witnessId':wid,'enrollmentRecordHash':x['recordHash'],'helper':x['record']['nativeEnrollment']['helperIdentity'],'originalHandleExited':True,'recordedAt':stamp(),'noSendAuthority':True}
    self.publish_fixed('GPU-EXECUTION-'+wid+'-HELPER-EXITED.json',x['exitRecord']);x['helperExited']=True
   if x['helperExited']:
    try:release=self.released(x)
    except Exception:release=None
    if release is not None:
     if x['dischargeRecord'] is None:x['dischargeRecord']={'version':1,'purpose':'nana_gpu_observation_normally_released_v1','witnessId':wid,'enrollmentRecordHash':x['recordHash'],'owner':self.owner,'releaseEvidence':release,'originalHelperExitConfirmed':True,'gpuExitProven':False,'coldWindowProven':False,'noSendAuthority':True,'noResourceReleaseAuthority':True,'recordedAt':stamp()}
     self.publish_fixed('GPU-EXECUTION-'+wid+'-DISCHARGED.json',x['dischargeRecord'])
     for h in x['handles']:self.g.close(h)
     x['handles']=[];x['ended']=True;continue
   if all(v==0 for v in states):
    if x['cohortRecord'] is None:x['cohortRecord']={'version':1,'purpose':'nana_gpu_observed_cohort_exit_v1','witnessId':wid,'enrollmentRecordHash':x['recordHash'],'owner':self.owner,'osBootTimeFiletime':self.osboot,'cohort':x['record']['cohort'],'allRetainedHandlesExited':True,'coversObservedCohortOnly':True,'coldWindowProven':False,'waJobZeroProven':False,'recordedAt':stamp(),'noSendAuthority':True,'noResourceReleaseAuthority':True}
    self.publish_fixed('GPU-EXECUTION-'+wid+'-COHORT-EXITED.json',x['cohortRecord']);x['ended']=True
 def pending(self):return any(not x['ended'] for x in (*self.records.values(),*self.preleases.values()))
 def close(self):
  for x in (*self.records.values(),*self.preleases.values()):
   for h in x['handles']:self.g.close(h)
  self.records.clear();self.preleases.clear()

def prelease_history_blocked(g,cold_validator=None,prelease_id=None):
 """Historical PRELEASE disposition only: never grants new cold, C, or send."""
 view=Witnesses(g,None,None,None)
 if prelease_id is not None and (not g.uid(prelease_id) or not (g.ROOT/('GPU-PRELEASE-'+prelease_id+'-ACK.json')).exists()):return True
 for path in g.ROOT.glob('GPU-PRELEASE-*-ACK.json'):
  if prelease_id is not None and path.name!='GPU-PRELEASE-'+prelease_id+'-ACK.json':continue
  try:
   a,araw=view.read(path.name);wid=a['preleaseId'];need(g.uid(wid) and path.name=='GPU-PRELEASE-'+wid+'-ACK.json','PRELEASE_HISTORY_NAME')
   need(set(a)=={'version','purpose','preleaseId','episodeId','owner','producer','nativeObservation','requestHash','osBootTimeFiletime','cohort','recordedAt','noSendAuthority','noResourceReleaseAuthority'} and a['version']==1 and a['purpose']=='nana_gpu_prelease_ack_v1' and a['noSendAuthority'] is True and a['noResourceReleaseAuthority'] is True,'PRELEASE_HISTORY_ACK')
   r,rr=view.read('GPU-PRELEASE-'+wid+'-REQUEST.json');need(SHA(rr)==a['requestHash'] and set(r)=={'version','purpose','preleaseId','producer','nativeObservation','requestedAt'} and r['version']==1 and r['purpose']=='nana_gpu_prelease_request_v1' and r['preleaseId']==wid and r['producer']==a['producer'] and r['nativeObservation']==a['nativeObservation'] and g.when(a['recordedAt'])>=g.when(r['requestedAt']),'PRELEASE_HISTORY_REQUEST')
   attached=g.ROOT/('GPU-PRELEASE-'+wid+'-ATTACHED.json');discharged=g.ROOT/('GPU-PRELEASE-'+wid+'-DISCHARGED.json')
   cold=g.ROOT/('GPU-PRELEASE-'+wid+'-COLD-CLOSED.json')
   need(sum((attached.exists(),discharged.exists(),cold.exists()))<=1,'PRELEASE_HISTORY_CONFLICT')
   if attached.exists():
    link,_=view.read(attached.name);en,enraw=view.read('GPU-EXECUTION-'+wid+'-ENROLLED.json')
    need(set(link)=={'version','purpose','preleaseId','preleaseRecordHash','enrollmentRecordHash','owner','recordedAt','noSendAuthority'} and link['version']==1 and link['purpose']=='nana_gpu_prelease_attached_v1' and link['preleaseId']==wid and link['preleaseRecordHash']==SHA(araw) and link['enrollmentRecordHash']==SHA(enraw) and link['owner']==a['owner'] and link['noSendAuthority'] is True and g.when(link['recordedAt'])>=g.when(a['recordedAt']),'PRELEASE_HISTORY_LINK')
    obs=a['nativeObservation'];e=en['nativeEnrollment'];need(en['witnessId']==wid and en['owner']==a['owner'] and en['episodeId']==a['episodeId'] and en['producer']==a['producer'] and en['cohort']==a['cohort'] and en['osBootTimeFiletime']==a['osBootTimeFiletime'] and e['enrollmentId']==wid and obs['preleaseId']==wid and all(e[k]==obs[k] for k in ('bootId','generationId','workflowHash','helperIdentity','managedOwners','runner','manifestHash')),'PRELEASE_HISTORY_ATTACHED_IDENTITY')
    # Caller must still verify the existing complete ENROLLED history chain.
    continue
   if not discharged.exists():
    if not cold.exists() or cold_validator is None:return True
    value,raw=view.read(cold.name);proof=cold_validator(wid)
    need(proof['purpose']=='nana_gpu_prelease_cold_history_verified_v1' and proof['preleaseId']==wid and proof['receiptDigest']==SHA(raw) and proof['originalBootId']==a['nativeObservation']['bootId'] and proof['noNewRetirementAuthority'] is True and proof['noDatabaseRetirementAuthority'] is True and proof['noSendAuthority'] is True and proof['noResourceReleaseAuthority'] is True,'PRELEASE_HISTORY_COLD_PROOF')
    continue
   d,_=view.read(discharged.name);end,eraw=view.read('GPU-PRELEASE-'+wid+'-SETUP-ENDED.json');exit,_=view.read('GPU-PRELEASE-'+wid+'-HELPER-EXITED.json')
   need(set(d)=={'version','purpose','preleaseId','preleaseRecordHash','setupEndedHash','owner','originalHelperExitConfirmed','noLeaseAcquired','gpuExitProven','noSendAuthority','noResourceReleaseAuthority','recordedAt'} and d['version']==1 and d['purpose']=='nana_gpu_prelease_observation_discharged_v1' and d['preleaseId']==wid and d['preleaseRecordHash']==SHA(araw) and d['setupEndedHash']==SHA(eraw) and d['owner']==a['owner'] and d['originalHelperExitConfirmed'] is True and d['noLeaseAcquired'] is True and d['gpuExitProven'] is False and d['noSendAuthority'] is True and d['noResourceReleaseAuthority'] is True,'PRELEASE_HISTORY_DISCHARGE')
   need(set(end)=={'version','purpose','preleaseId','requestHash','preleaseRecordHash','helperIdentity','acquisition','noLeaseAcquired','leaseIdentity','code','recordedAt','noSendAuthority'} and end['version']==1 and end['purpose']=='nana_gpu_prelease_setup_ended_v1' and end['preleaseId']==wid and end['requestHash']==a['requestHash'] and end['preleaseRecordHash'] in (None,SHA(araw)) and end['helperIdentity']==a['nativeObservation']['helperIdentity'] and end['acquisition'] in ('not_attempted','mkdir_not_acquired') and end['noLeaseAcquired'] is True and end['leaseIdentity'] is None and end['noSendAuthority'] is True,'PRELEASE_HISTORY_NO_LEASE_PROOF')
   need(set(exit)=={'version','purpose','preleaseId','preleaseRecordHash','helperIdentity','originalHandleExited','recordedAt','noSendAuthority'} and exit['version']==1 and exit['purpose']=='nana_gpu_prelease_helper_exit_v1' and exit['preleaseId']==wid and exit['preleaseRecordHash']==SHA(araw) and exit['helperIdentity']==end['helperIdentity'] and exit['originalHandleExited'] is True and exit['noSendAuthority'] is True,'PRELEASE_HISTORY_EXIT')
   need(g.when(end['recordedAt'])>=g.when(r['requestedAt']) and g.when(exit['recordedAt'])>=g.when(a['recordedAt']) and g.when(d['recordedAt'])>=max(g.when(end['recordedAt']),g.when(exit['recordedAt'])),'PRELEASE_HISTORY_TIME')
  except Exception:return True
 return False

def history_blocked(g,cold_validator=None,witness_id=None,prelease_cold_validator=None):
 """Crash does not lose unresolved GPU cohorts merely because WA CLOSED exists.
 Only evidenced normal discharge or the fixed-source full cold verifier passes.
 Observed-cohort exit alone is insufficient.
 """
 if prelease_history_blocked(g,prelease_cold_validator):return True
 view=Witnesses(g,None,None,None)
 if witness_id is not None and (not g.uid(witness_id) or not (g.ROOT/('GPU-EXECUTION-'+witness_id+'-ENROLLED.json')).exists()):return True
 try:
  for path in g.ROOT.glob('GPU-EXECUTION-*-ENROLLED.json'):
   if witness_id is not None and path.name!='GPU-EXECUTION-'+witness_id+'-ENROLLED.json':continue
   enrolled,raw=view.read(path.name);wid=enrolled['witnessId'];need(g.uid(wid) and path.name=='GPU-EXECUTION-'+wid+'-ENROLLED.json','WITNESS_HISTORY_NAME')
   digest=SHA(raw);leaf='GPU-EXECUTION-'+wid+'-DISCHARGED.json'
   if not (g.ROOT/leaf).exists():
    coldleaf='GPU-EXECUTION-'+wid+'-COLD-CLOSED.json'
    if cold_validator is None or not (g.ROOT/coldleaf).exists():return True
    cold,_=view.read(coldleaf);proof=cold_validator(cold['bindingId'],wid)
    need(proof['nativeWitness']=={'version':1,'purpose':'nana_gpu_execution_enrollment_ref_v1','witnessId':wid,'recordHash':digest} and proof['purpose']=='nana_gpu_execution_cold_history_verified_v1' and proof['noSendAuthority'] is True and proof['noNewRetirementAuthority'] is True,'WITNESS_COLD_HISTORY_BINDING')
    continue
   discharged,_=view.read(leaf);exited,_=view.read('GPU-EXECUTION-'+wid+'-HELPER-EXITED.json')
   need(set(discharged)=={'version','purpose','witnessId','enrollmentRecordHash','owner','releaseEvidence','originalHelperExitConfirmed','gpuExitProven','coldWindowProven','noSendAuthority','noResourceReleaseAuthority','recordedAt'},'WITNESS_HISTORY_DISCHARGE_SCHEMA')
   need(discharged['version']==1 and discharged['purpose']=='nana_gpu_observation_normally_released_v1' and discharged['witnessId']==wid and discharged['enrollmentRecordHash']==digest and discharged['owner']==enrolled['owner'] and discharged['originalHelperExitConfirmed'] is True and discharged['gpuExitProven'] is False and discharged['coldWindowProven'] is False and discharged['noSendAuthority'] is True and discharged['noResourceReleaseAuthority'] is True,'WITNESS_HISTORY_DISCHARGE_BINDING')
   need(exited['purpose']=='nana_gpu_original_helper_exit_v1' and exited['witnessId']==wid and exited['enrollmentRecordHash']==digest and exited['helper']==enrolled['nativeEnrollment']['helperIdentity'] and exited['originalHandleExited'] is True and exited['noSendAuthority'] is True,'WITNESS_HISTORY_HELPER_EXIT')
   proof=view.released({'record':enrolled});need(proof is not None and proof==discharged['releaseEvidence'],'WITNESS_HISTORY_RELEASE_CHANGED')
  return False
 except Exception:return True
