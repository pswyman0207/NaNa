"""Candidate trusted file-handshake client. No native effects or SQL authority.
Caller must raw-hash-pin both dependencies from fixed installed generated leaves.
"""
import os,time,uuid
from pathlib import Path
OWNER_LAUNCH=Path(r'C:/Users/USER-REDACTED')
OWNER_RUNTIME=Path(r'C:/Users/USER-REDACTED')
OWNER_CFG=OWNER_LAUNCH.parent.parent/'pyvenv.cfg'
BOOTSTRAP=Path(r'C:/Users/USER-REDACTED')
ROLE_SOURCE_PINS={
 str(OWNER_LAUNCH):'8e11f5c0c4cdea438059feea1b750721929433374b389674c8368ae8bfcbf525',
 str(OWNER_RUNTIME):'50f885251e42eb8cd1fbf5d4fbcc01efdbe8b9f4d4379e16664d4d0f3d4a9869',
 str(OWNER_CFG):'8179f548d5cb215fdf8e98992c05257c6c793a5702a5563bb12e077e298056b6',
 str(BOOTSTRAP):'10de763cf0d67d17a177a1d6418c1dad0ff681ae9d62d83f23584c345a77b0cf',
 r'C:\Program Files\nodejs\node.exe':'d702daa815eabbff763c7d3808e235cf031cf2ca70211b56847bc72f51e240e5'}

class WitnessClient:
 def __init__(self,g,core):
  self.g=g;self.c=core;self.view=core.Witnesses(g,None,None,None);self.actors={};self.launcher=None;self.sent=False;self.prelease_request=None;self.prelease_request_hash=None;self.prelease_ack_hash=None;self.prelease_ended=False;self.prelease_end_value=None
 def role_sources(self):
  import json
  captured={}
  for path,sha in ROLE_SOURCE_PINS.items():
   raw=self.view.raw(Path(path),False,100000000);self.c.need(self.c.SHA(raw)==sha,'CLIENT_ROLE_SOURCE_CHANGED');captured[path]=raw
  metadata=json.loads(captured[str(BOOTSTRAP)].decode('utf-8'),object_pairs_hook=self.c.unique)
  self.c.need(metadata.get('kind')=='public_wa_bootstrap_metadata_v1' and metadata.get('credentialPython')==str(OWNER_LAUNCH),'CLIENT_OWNER_LAUNCH_CONFIG')
  # Exact cfg raw pin fixes the executable resolution chain; no ambient Python.
  cfg=captured[str(OWNER_CFG)].decode('utf-8').splitlines()
  self.c.need([x for x in cfg if x.startswith('home = ')]==['home = '+str(OWNER_RUNTIME.parent)],'CLIENT_OWNER_VENV_HOME')
 def capture_ancestors(self):
  c=self.c;g=self.g;c.need(not self.actors and self.launcher is None,'CLIENT_CAPTURE_ONCE');self.role_sources();rows=self.view.rows();pid=os.getpid()
  paths={'helper':c.PYTHON,'worker':Path(r'C:\Program Files\nodejs\node.exe'),'supervisor':Path(r'C:\Program Files\nodejs\node.exe'),'owner':OWNER_RUNTIME}
  argv={'helper':[str(c.PYTHON),'-I','-S','-B',str(c.WORKER/'generated/comfy-lease-worker.py')], 'worker':[str(paths['worker']),str(c.WORKER/'wa-worker-bootstrap.cjs')], 'supervisor':[str(paths['supervisor']),str(c.WORKER/'supervise-worker.cjs')], 'owner':[str(OWNER_RUNTIME),'-I','-S','-B',str(c.WORKER/'generated/waSupervisorOwner.py')]}
  try:
   for role in ('helper','worker','supervisor','owner'):
    c.need(pid in rows and pid>0,'CLIENT_ANCESTRY_MISSING');h=g.open_process(g.QWAIT,False,pid);c.need(h,'CLIENT_ANCESTOR_OPEN')
    self.actors[role]={'handle':h,'pid':pid,'creation':None,'parentPid':rows[pid]};self.actors[role]['creation']=g.born(h)
    c.need(g.wait(h,0)==0x102 and g.image(h)==os.path.normcase(str(paths[role])) and self.view.command(h)==argv[role],'CLIENT_ANCESTOR_IDENTITY');pid=rows[pid]
   c.need(pid in rows and pid>0,'CLIENT_OWNER_LAUNCHER_MISSING');h=g.open_process(g.QWAIT,False,pid);c.need(h,'CLIENT_OWNER_LAUNCHER_OPEN')
   self.launcher={'handle':h,'pid':pid,'creation':None,'parentPid':rows[pid]};self.launcher['creation']=g.born(h)
   c.need(g.wait(h,0)==0x102 and g.image(h)==os.path.normcase(str(OWNER_LAUNCH)) and self.view.command(h)==[str(OWNER_LAUNCH),'-I','-S','-B',str(c.WORKER/'generated/waSupervisorOwner.py')],'CLIENT_OWNER_LAUNCHER_IDENTITY')
   self.alive();return None
  except BaseException:self.close();raise
 def alive(self):
  c=self.c;g=self.g;rows=self.view.rows();c.need(set(self.actors)=={'helper','worker','supervisor','owner'},'CLIENT_NO_CAPTURE')
  for a in self.actors.values():c.need(g.wait(a['handle'],0)==0x102 and g.born(a['handle'])==a['creation'] and rows.get(a['pid'])==a['parentPid'],'CLIENT_ORIGINAL_ANCESTRY_CHANGED')
  c.need(self.launcher is not None,'CLIENT_OWNER_LAUNCHER_REQUIRED');a=self.launcher;c.need(g.wait(a['handle'],0)==0x102 and g.born(a['handle'])==a['creation'] and rows.get(a['pid'])==a['parentPid'] and self.actors['owner']['parentPid']==a['pid'],'CLIENT_ORIGINAL_LAUNCHER_CHANGED')
 def verify(self,r,raw,request,requesthash):
  c=self.c;g=self.g;self.alive();a=self.actors;e=request['nativeEnrollment'];producer=request['producer']
  c.need(set(r)=={'version','purpose','witnessId','episodeId','owner','producer','nativeEnrollment','requestHash','osBootTimeFiletime','cohort','recordedAt','noSendAuthority','noResourceReleaseAuthority'},'CLIENT_ACK_SCHEMA')
  c.need(type(r['version']) is int and r['version']==1 and r['purpose']=='nana_gpu_execution_witness_enrolled_v1' and r['witnessId']==request['witnessId'] and r['nativeEnrollment']==e and r['producer']==producer and r['requestHash']==requesthash and r['noSendAuthority'] is True and r['noResourceReleaseAuthority'] is True,'CLIENT_ACK_BINDING')
  c.need(r['owner']=={'pid':a['owner']['pid'],'creation':a['owner']['creation']} and g.uid(r['episodeId']),'CLIENT_ACK_OWNER')
  c.need(self.view.boot_identity()==(r['osBootTimeFiletime'],e['bootId']),'CLIENT_ACK_BOOT')
  prefix='WA-SUPERVISOR-EPISODE-'+r['episodeId'];op,_=self.view.read(prefix+'-OPEN.json');sup,_=self.view.read(prefix+'-SUPERVISOR.json');worker,_=self.view.read(prefix+'-WORKER.json')
  c.need(set(op)=={'version','purpose','episodeId','ownerPid','ownerCreation','jobName','openedAt','noSendAuthority'} and op['purpose']=='wa_supervisor_episode_open_v1' and op['episodeId']==r['episodeId'] and op['ownerPid']==a['owner']['pid'] and op['ownerCreation']==a['owner']['creation'] and op['jobName']=='Local\\NanaWaOwner-'+r['episodeId'] and op['noSendAuthority'] is True,'CLIENT_OPEN_BINDING')
  c.need(set(sup)=={'version','episodeId','supervisorPid','supervisorCreation','recordedAt'} and sup['episodeId']==r['episodeId'] and sup['supervisorPid']==a['supervisor']['pid'] and sup['supervisorCreation']==a['supervisor']['creation'],'CLIENT_SUP_BINDING')
  c.need(set(worker)=={'version','episodeId','enrollment','enrollmentDigest','recordedAt'} and worker['episodeId']==r['episodeId'],'CLIENT_WORKER_SCHEMA');v=worker['enrollment']
  c.need(set(v)=={'version','enrollmentId','workerPid','workerCreation','workerInstance','supervisorPid','serviceAccountRef','profile'} and v['workerPid']==a['worker']['pid'] and v['workerCreation']==a['worker']['creation'] and v['supervisorPid']==a['supervisor']['pid'] and g.uid(v['workerInstance']),'CLIENT_WORKER_BINDING')
  c.need(c.SHA(g.canonical(v))==worker['enrollmentDigest'] and producer=={'enrollmentId':v['enrollmentId'],'workerCreation':v['workerCreation'],'enrollmentDigest':worker['enrollmentDigest']},'CLIENT_PRODUCER_BINDING')
  c.need(g.when(r['recordedAt'])>=g.when(request['requestedAt']),'CLIENT_ACK_TIME');self.alive()
  return {'version':1,'purpose':'nana_gpu_execution_enrollment_ref_v1','witnessId':r['witnessId'],'recordHash':c.SHA(raw)}
 def publish_prelease(self,leaf,value):
  c=self.c;g=self.g;c.need(c.re.fullmatch(r'GPU-PRELEASE-[a-f0-9-]{36}-(?:REQUEST|SETUP-ENDED)\.json',leaf),'CLIENT_PRELEASE_LEAF')
  raw=c.CANON(value);c.need(len(raw)<=16384,'CLIENT_PRELEASE_SIZE');g.trusted();dest=g.ROOT/leaf;temp=g.ROOT/('GPU-PRELEASE-TEMP-'+str(uuid.uuid4())+'.json')
  if dest.exists():
   actual,existing=self.view.read(leaf);c.need(actual==value and existing==raw,'CLIENT_PRELEASE_EXISTING_CHANGED');return c.SHA(existing)
  with open(temp,'xb') as f:f.write(raw);f.flush();os.fsync(f.fileno())
  c.need(self.view.raw(temp)==raw and not dest.exists(),'CLIENT_PRELEASE_READBACK');c.need(g.move(str(temp),str(dest),8),'CLIENT_PRELEASE_PUBLISH');c.need(self.view.raw(dest)==raw,'CLIENT_PRELEASE_PUBLISHED_READBACK');return c.SHA(raw)
 def prelease(self,observation,producer,deadlineTickMs,cancelled):
  import json
  c=self.c;g=self.g;c.need(self.prelease_request is None and not self.sent and callable(cancelled),'CLIENT_PRELEASE_ONCE');self.alive();self.role_sources()
  e=json.loads(c.CANON(observation));producer=json.loads(c.CANON(producer))
  c.need(set(e)=={'version','purpose','preleaseId','bootId','generationId','workflowHash','helperIdentity','managedOwners','runner','manifestHash','observedTickMs','observationDigest'} and e['version']==1 and e['purpose']=='nana_gpu_prelease_observation_v1' and g.uid(e['preleaseId']),'CLIENT_PRELEASE_SCHEMA')
  c.need(c.SHA(c.CANON({k:v for k,v in e.items() if k!='observationDigest'}))==e['observationDigest'],'CLIENT_PRELEASE_DIGEST')
  c.need(set(producer)=={'enrollmentId','workerCreation','enrollmentDigest'} and e['helperIdentity']['pid']==os.getpid() and e['helperIdentity']['creation']==self.actors['helper']['creation'],'CLIENT_PRELEASE_HELPER')
  tick=g.setup('GetTickCount64',[],__import__('ctypes').c_ulonglong);until=min(int(deadlineTickMs),int(tick())+20000);c.need(until>int(tick()) and not cancelled(),'CLIENT_PRELEASE_DEADLINE')
  request={'version':1,'purpose':'nana_gpu_prelease_request_v1','preleaseId':e['preleaseId'],'producer':producer,'nativeObservation':e,'requestedAt':c.stamp()}
  # Store the immutable request before publication: failure cannot forget a late ACK.
  self.prelease_request=request;self.prelease_request_hash=c.SHA(c.CANON(request))
  got=self.publish_prelease('GPU-PRELEASE-'+e['preleaseId']+'-REQUEST.json',request);c.need(got==self.prelease_request_hash,'CLIENT_PRELEASE_REQUEST_CHANGED')
  leaf='GPU-PRELEASE-'+e['preleaseId']+'-ACK.json'
  while int(tick())<until:
   c.need(not cancelled(),'CLIENT_PRELEASE_CANCELLED');self.alive()
   if (g.ROOT/leaf).exists():
    r,raw=self.view.read(leaf)
    c.need(set(r)=={'version','purpose','preleaseId','episodeId','owner','producer','nativeObservation','requestHash','osBootTimeFiletime','cohort','recordedAt','noSendAuthority','noResourceReleaseAuthority'},'CLIENT_PRELEASE_ACK_SCHEMA')
    c.need(r['version']==1 and r['purpose']=='nana_gpu_prelease_ack_v1' and r['preleaseId']==e['preleaseId'] and r['nativeObservation']==e and r['producer']==producer and r['requestHash']==self.prelease_request_hash and r['noSendAuthority'] is True and r['noResourceReleaseAuthority'] is True,'CLIENT_PRELEASE_ACK_BINDING')
    c.need(r['owner']=={'pid':self.actors['owner']['pid'],'creation':self.actors['owner']['creation']} and self.view.boot_identity()==(r['osBootTimeFiletime'],e['bootId']) and g.when(r['recordedAt'])>=g.when(request['requestedAt']),'CLIENT_PRELEASE_ACK_OWNER')
    self.verify_original_producer(r,producer);self.alive();c.need(int(tick())<until and not cancelled(),'CLIENT_PRELEASE_ACK_LATE')
    self.prelease_ack_hash=c.SHA(raw);return {'preleaseId':e['preleaseId'],'recordHash':self.prelease_ack_hash}
   if (g.ROOT/('GPU-PRELEASE-'+e['preleaseId']+'-REJECTED.json')).exists():raise RuntimeError('CLIENT_PRELEASE_REJECTED')
   time.sleep(min(.05,max(0,(until-int(tick()))/1000)))
  raise RuntimeError('CLIENT_PRELEASE_TIMEOUT')
 def verify_original_producer(self,r,producer):
  c=self.c;g=self.g;a=self.actors;c.need(g.uid(r['episodeId']),'CLIENT_PRELEASE_EPISODE');prefix='WA-SUPERVISOR-EPISODE-'+r['episodeId']
  op,_=self.view.read(prefix+'-OPEN.json');sup,_=self.view.read(prefix+'-SUPERVISOR.json');worker,_=self.view.read(prefix+'-WORKER.json')
  c.need(set(op)=={'version','purpose','episodeId','ownerPid','ownerCreation','jobName','openedAt','noSendAuthority'} and op['purpose']=='wa_supervisor_episode_open_v1' and op['episodeId']==r['episodeId'] and op['ownerPid']==a['owner']['pid'] and op['ownerCreation']==a['owner']['creation'] and op['jobName']=='Local\\NanaWaOwner-'+r['episodeId'] and op['noSendAuthority'] is True,'CLIENT_OPEN_BINDING')
  c.need(set(sup)=={'version','episodeId','supervisorPid','supervisorCreation','recordedAt'} and sup['episodeId']==r['episodeId'] and sup['supervisorPid']==a['supervisor']['pid'] and sup['supervisorCreation']==a['supervisor']['creation'],'CLIENT_SUP_BINDING')
  c.need(set(worker)=={'version','episodeId','enrollment','enrollmentDigest','recordedAt'} and worker['episodeId']==r['episodeId'],'CLIENT_WORKER_SCHEMA');v=worker['enrollment']
  c.need(set(v)=={'version','enrollmentId','workerPid','workerCreation','workerInstance','supervisorPid','serviceAccountRef','profile'} and v['workerPid']==a['worker']['pid'] and v['workerCreation']==a['worker']['creation'] and v['supervisorPid']==a['supervisor']['pid'] and g.uid(v['workerInstance']),'CLIENT_WORKER_BINDING')
  c.need(c.SHA(g.canonical(v))==worker['enrollmentDigest'] and producer=={'enrollmentId':v['enrollmentId'],'workerCreation':v['workerCreation'],'enrollmentDigest':worker['enrollmentDigest']},'CLIENT_PRODUCER_BINDING')
 def setup_ended(self,acquisition,code,lease_identity=None):
  c=self.c;g=self.g;c.need(not self.prelease_ended,'CLIENT_PRELEASE_END_ONCE');c.need(acquisition in ('not_attempted','mkdir_not_acquired','acquired_unconfirmed'),'CLIENT_PRELEASE_ACQUISITION')
  if self.prelease_request is None:return None
  req=self.prelease_request;leaf='GPU-PRELEASE-'+req['preleaseId']+'-REQUEST.json'
  # Only the same durable request can be ended; no invented request on error.
  saved,raw=self.view.read(leaf);c.need(saved==req and c.SHA(raw)==self.prelease_request_hash,'CLIENT_PRELEASE_END_REQUEST')
  c.need(acquisition=='acquired_unconfirmed' or lease_identity is None,'CLIENT_PRELEASE_NO_LEASE_CONFLICT')
  if lease_identity is not None:c.need(type(lease_identity) is dict and set(lease_identity)=={'directoryVolume','directoryIndex','ownerToken','ownerRecordHash'},'CLIENT_PRELEASE_LEASE_SCHEMA')
  allowed=frozenset(('CLIENT_ACK_BINDING', 'CLIENT_ACK_BOOT', 'CLIENT_ACK_LATE', 'CLIENT_ACK_OWNER', 'CLIENT_ACK_SCHEMA', 'CLIENT_ACK_TIME', 'CLIENT_ANCESTOR_IDENTITY', 'CLIENT_ANCESTOR_OPEN', 'CLIENT_ANCESTRY_MISSING', 'CLIENT_CANCELLED', 'CLIENT_CAPTURE_HELPER', 'CLIENT_CAPTURE_ONCE', 'CLIENT_DEADLINE', 'CLIENT_ENROLLMENT_REJECTED', 'CLIENT_ENROLLMENT_TIMEOUT', 'CLIENT_ENROLL_ONCE', 'CLIENT_NO_CAPTURE', 'CLIENT_OPEN_BINDING', 'CLIENT_ORIGINAL_ANCESTRY_CHANGED', 'CLIENT_ORIGINAL_LAUNCHER_CHANGED', 'CLIENT_OWNER_LAUNCHER_IDENTITY', 'CLIENT_OWNER_LAUNCHER_MISSING', 'CLIENT_OWNER_LAUNCHER_OPEN', 'CLIENT_OWNER_LAUNCHER_REQUIRED', 'CLIENT_OWNER_LAUNCH_CONFIG', 'CLIENT_OWNER_VENV_HOME', 'CLIENT_PRELEASE_ACK_BINDING', 'CLIENT_PRELEASE_ACK_LATE', 'CLIENT_PRELEASE_ACK_OWNER', 'CLIENT_PRELEASE_ACK_SCHEMA', 'CLIENT_PRELEASE_ACQUISITION', 'CLIENT_PRELEASE_ATTACH_CHANGED', 'CLIENT_PRELEASE_CANCELLED', 'CLIENT_PRELEASE_DEADLINE', 'CLIENT_PRELEASE_DIGEST', 'CLIENT_PRELEASE_END_CHANGED', 'CLIENT_PRELEASE_END_ONCE', 'CLIENT_PRELEASE_END_REQUEST', 'CLIENT_PRELEASE_EPISODE', 'CLIENT_PRELEASE_EXISTING_CHANGED', 'CLIENT_PRELEASE_HELPER', 'CLIENT_PRELEASE_LEAF', 'CLIENT_PRELEASE_LEASE_SCHEMA', 'CLIENT_PRELEASE_NO_LEASE_CONFLICT', 'CLIENT_PRELEASE_ONCE', 'CLIENT_PRELEASE_PUBLISH', 'CLIENT_PRELEASE_PUBLISHED_READBACK', 'CLIENT_PRELEASE_READBACK', 'CLIENT_PRELEASE_REJECTED', 'CLIENT_PRELEASE_REQUEST_CHANGED', 'CLIENT_PRELEASE_REQUIRED', 'CLIENT_PRELEASE_SCHEMA', 'CLIENT_PRELEASE_SIZE', 'CLIENT_PRELEASE_TIMEOUT', 'CLIENT_PRODUCER_BINDING', 'CLIENT_PRODUCER_SCHEMA', 'CLIENT_REQUEST_PUBLISH', 'CLIENT_REQUEST_PUBLISHED_READBACK', 'CLIENT_REQUEST_READBACK', 'CLIENT_REQUEST_SIZE', 'CLIENT_ROLE_SOURCE_CHANGED', 'CLIENT_SUP_BINDING', 'CLIENT_WITNESS_ID', 'CLIENT_WORKER_BINDING', 'CLIENT_WORKER_SCHEMA', 'COMFY_ACQUIRE_UNCONFIRMED', 'COMFY_HANDOFF_CANCELLED', 'COMFY_HANDOFF_ENROLLMENT_CHANGED', 'COMFY_HANDOFF_EXPIRED', 'COMFY_HANDOFF_GATE_HELD', 'COMFY_HANDOFF_IDENTITY_CHANGED', 'COMFY_HANDOFF_SOURCE_CHANGED', 'COMFY_LOCK_GUARD_REFUSED', 'COMFY_LOCK_HELD', 'COMFY_LOCK_IO_UNCONFIRMED', 'COMFY_LOCK_NATIVE_GUARD_REQUIRED', 'PRELEASE_SETUP_UNCONFIRMED', 'WITNESS_AMBIGUOUS_RELEASE', 'WITNESS_BOOT_CHANGED', 'WITNESS_CAPTURE_DIGEST', 'WITNESS_CAPTURE_FILE_CHANGED', 'WITNESS_CAPTURE_SCHEMA', 'WITNESS_CHILD_OPEN', 'WITNESS_COLD_HISTORY_BINDING', 'WITNESS_COMMAND_ARGV', 'WITNESS_COMMAND_BUFFER', 'WITNESS_COMMAND_READ', 'WITNESS_COMMAND_SIZE', 'WITNESS_DUPLICATE_KEY', 'WITNESS_ENROLLED_PUBLISH_HASH', 'WITNESS_FILE_IDENTITY', 'WITNESS_FILE_OPEN', 'WITNESS_FILE_READ', 'WITNESS_FILE_SIZE', 'WITNESS_FINAL_PATH', 'WITNESS_GENERATION', 'WITNESS_HELPER_COMMAND', 'WITNESS_HELPER_NOT_OWNED', 'WITNESS_HELPER_SCHEMA', 'WITNESS_HISTORY_DISCHARGE_BINDING', 'WITNESS_HISTORY_DISCHARGE_SCHEMA', 'WITNESS_HISTORY_HELPER_EXIT', 'WITNESS_HISTORY_NAME', 'WITNESS_HISTORY_RELEASE_CHANGED', 'WITNESS_ID', 'WITNESS_IMAGE_CHANGED', 'WITNESS_IMAGE_HASH', 'WITNESS_LEAF_INVALID', 'WITNESS_LEASE_CHANGED', 'WITNESS_LEASE_SCHEMA', 'WITNESS_MANAGED_IDENTITY', 'WITNESS_MANAGED_SCHEMA', 'WITNESS_NATIVE_CANCEL_UNCONFIRMED', 'WITNESS_NATIVE_COUNTER_SCHEMA', 'WITNESS_NATIVE_EFFECT_PENDING', 'WITNESS_NATIVE_NOT_CLOSED', 'WITNESS_NATIVE_NOT_DRAINED', 'WITNESS_NATIVE_RELEASE_EXTRA', 'WITNESS_NATIVE_RELEASE_IDENTITY', 'WITNESS_NATIVE_RELEASE_PROOF', 'WITNESS_NATIVE_RELEASE_TARGETS', 'WITNESS_NATIVE_TREE_CHANGED', 'WITNESS_NONCANONICAL', 'WITNESS_ORIGINAL_LEASE_PRESENT', 'WITNESS_ORIGINAL_RUNNER_EXIT', 'WITNESS_OS_BOOT_GUID_UNAVAILABLE', 'WITNESS_OS_BOOT_INVALID', 'WITNESS_OS_BOOT_UNAVAILABLE', 'WITNESS_OWNER_RECORD', 'WITNESS_PARENT_OPEN', 'WITNESS_PARENT_REPARSE', 'WITNESS_PHOTO_TERMINAL', 'WITNESS_PRELEASE_ATTACH_CHANGED', 'WITNESS_PRELEASE_COHORT_CHANGED', 'WITNESS_PRELEASE_REQUIRED', 'WITNESS_PREPUBLICATION_PROOF', 'WITNESS_PROCESS_CHANGED', 'WITNESS_PROCESS_MISSING', 'WITNESS_PROCESS_OPEN', 'WITNESS_PROCESS_SNAPSHOT', 'WITNESS_PRODUCER_CHANGED', 'WITNESS_RELEASE_BASIS', 'WITNESS_RELEASE_BINDING', 'WITNESS_RELEASE_DIGEST', 'WITNESS_RELEASE_NAME', 'WITNESS_RELEASE_ORDER', 'WITNESS_RELEASE_PRE', 'WITNESS_RELEASE_SCHEMA', 'WITNESS_RELEASE_TICKET', 'WITNESS_RELEASE_TICKET_BINDING', 'WITNESS_REQUEST_EXPIRED', 'WITNESS_REQUEST_NAME', 'WITNESS_REQUEST_SCHEMA', 'WITNESS_RETAINED_IDENTITY_CHANGED', 'WITNESS_ROOT_ACL_READ', 'WITNESS_ROOT_HANDLE_ACL', 'WITNESS_RUNNER_EFFECT_PENDING', 'WITNESS_RUNNER_ENDED_BINDING', 'WITNESS_RUNNER_ENDED_DIGEST', 'WITNESS_RUNNER_ENDED_EXIT', 'WITNESS_RUNNER_ENDED_REVISION', 'WITNESS_RUNNER_ENDED_SCHEMA', 'WITNESS_RUNNER_NOT_CLOSED', 'WITNESS_RUNNER_NOT_DRAINED', 'WITNESS_RUNNER_RELEASE_BRANCH', 'WITNESS_RUNNER_RELEASE_IDENTITY', 'WITNESS_SESSION', 'WITNESS_SOURCE_CHANGED', 'WITNESS_SOURCE_MANIFEST', 'WITNESS_TERMINAL_FIELDS', 'WITNESS_UNKNOWN_NATIVE_CHILD', 'WITNESS_WAIT_UNCERTAIN'))
  safe=code if type(code) is str and code in allowed else 'PRELEASE_SETUP_UNCONFIRMED'
  value={'version':1,'purpose':'nana_gpu_prelease_setup_ended_v1','preleaseId':req['preleaseId'],'requestHash':self.prelease_request_hash,'preleaseRecordHash':self.prelease_ack_hash,'helperIdentity':req['nativeObservation']['helperIdentity'],'acquisition':acquisition,'noLeaseAcquired':acquisition in ('not_attempted','mkdir_not_acquired'),'leaseIdentity':lease_identity,'code':safe,'recordedAt':c.stamp(),'noSendAuthority':True}
  if self.prelease_end_value is None:self.prelease_end_value=value
  else:
   prior=self.prelease_end_value;c.need(all(value[k]==prior[k] for k in value if k!='recordedAt'),'CLIENT_PRELEASE_END_CHANGED')
  result=self.publish_prelease('GPU-PRELEASE-'+req['preleaseId']+'-SETUP-ENDED.json',self.prelease_end_value);self.prelease_ended=True;return result
 def enroll(self,nativeEnrollment,producer,deadlineTickMs,cancelled):
  c=self.c;g=self.g;c.need(not self.sent and callable(cancelled),'CLIENT_ENROLL_ONCE');self.alive();self.sent=True
  c.need(self.prelease_request is not None and self.prelease_ack_hash is not None and not self.prelease_ended,'CLIENT_PRELEASE_REQUIRED');prior=self.prelease_request['nativeObservation']
  c.need(nativeEnrollment['enrollmentId']==prior['preleaseId'] and producer==self.prelease_request['producer'] and all(nativeEnrollment[k]==prior[k] for k in ('bootId','generationId','workflowHash','helperIdentity','managedOwners','runner','manifestHash')),'CLIENT_PRELEASE_ATTACH_CHANGED')
  c.need(type(producer) is dict and set(producer)=={'enrollmentId','workerCreation','enrollmentDigest'},'CLIENT_PRODUCER_SCHEMA')
  # Capture immutable values before any wait or caller cancellation callback.
  import json
  e=json.loads(c.CANON(nativeEnrollment));producer=json.loads(c.CANON(producer));wid=e['enrollmentId'];c.need(g.uid(wid),'CLIENT_WITNESS_ID')
  c.need(e['helperIdentity']['pid']==os.getpid() and e['helperIdentity']['creation']==self.actors['helper']['creation'],'CLIENT_CAPTURE_HELPER')
  tick=g.setup('GetTickCount64',[],__import__('ctypes').c_ulonglong);until=min(int(deadlineTickMs),int(tick())+20000);c.need(until>int(tick()) and not cancelled(),'CLIENT_DEADLINE')
  request={'version':1,'purpose':'nana_gpu_execution_witness_request_v1','witnessId':wid,'producer':producer,'nativeEnrollment':e,'requestedAt':c.stamp()};raw=c.CANON(request);c.need(len(raw)<=16384,'CLIENT_REQUEST_SIZE');g.trusted()
  dest=g.ROOT/('GPU-EXECUTION-'+wid+'-REQUEST.json');temp=g.ROOT/('GPU-EXECUTION-REQUEST-TEMP-'+str(uuid.uuid4())+'.json')
  with open(temp,'xb') as f:f.write(raw);f.flush();os.fsync(f.fileno())
  c.need(self.view.raw(temp)==raw,'CLIENT_REQUEST_READBACK');c.need(g.move(str(temp),str(dest),8),'CLIENT_REQUEST_PUBLISH');c.need(self.view.raw(dest)==raw,'CLIENT_REQUEST_PUBLISHED_READBACK')
  leaf='GPU-EXECUTION-'+wid+'-ENROLLED.json'
  while int(tick())<until:
   c.need(not cancelled(),'CLIENT_CANCELLED');self.alive()
   if (g.ROOT/leaf).exists():
    r,ack=self.view.read(leaf);result=self.verify(r,ack,request,c.SHA(raw));c.need(int(tick())<until and not cancelled(),'CLIENT_ACK_LATE');return result
   if (g.ROOT/('GPU-EXECUTION-'+wid+'-REJECTED.json')).exists():raise RuntimeError('CLIENT_ENROLLMENT_REJECTED')
   time.sleep(min(.05,max(0,(until-int(tick()))/1000)))
  raise RuntimeError('CLIENT_ENROLLMENT_TIMEOUT')
 def close(self):
  for a in self.actors.values():self.g.close(a['handle'])
  self.actors.clear()
  if self.launcher is not None:self.g.close(self.launcher['handle']);self.launcher=None
