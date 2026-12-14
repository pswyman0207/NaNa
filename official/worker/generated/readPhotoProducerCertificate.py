"""Read-only exact enrolled NANA producer exit certificate. No process operations."""
import ctypes,hashlib,importlib.util,json,re,sys,uuid,os
from ctypes import wintypes as w
from pathlib import Path
from datetime import datetime,timezone
ROOT=Path(r'C:/Users/USER-REDACTED')
PROFILE=r'C:/Users/USER-REDACTED'
ACL_SHA='d31ee347fa3bcfe6ca4ac0c485d63e5b70e5f463a8a0497a1975fc4d23d0ddee'
ROOT_SD_SHA='7cb927eda7877b20204deef1602bb28225476a673dc5626fb6b6dfcbd81d4579'
def check(v):
 if not v:raise ValueError('PRODUCER_CERTIFICATE_UNVERIFIED')
def canonical(v):return json.dumps(v,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode('utf-8')
def main():
 check(len(sys.argv)==1)
 raw=sys.stdin.buffer.read(4097);check(len(raw)<=4096);b=json.loads(raw)
 check(type(b) is dict and set(b)=={'enrollmentId','workerCreation','enrollmentDigest','workerInstance','serviceAccountRef'})
 for n in ('enrollmentId','workerInstance'):check(type(b[n]) is str and str(uuid.UUID(b[n]))==b[n])
 check(type(b['workerCreation']) is str and re.fullmatch(r'\d{17,18}',b['workerCreation']))
 check(type(b['enrollmentDigest']) is str and re.fullmatch(r'[a-f0-9]{64}',b['enrollmentDigest']))
 check(type(b['serviceAccountRef']) is str and re.fullmatch(r'wwebjs:[a-f0-9]{64}',b['serviceAccountRef']))
 p=Path(__file__).with_name('photoReceiptAcl.py');st=p.lstat();check(p.is_file() and not p.is_symlink() and st.st_nlink==1 and not st.st_file_attributes&0x400 and hashlib.sha256(p.read_bytes()).hexdigest()==ACL_SHA)
 spec=importlib.util.spec_from_file_location('certificate_acl',p);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);check(m.main())
 k=ctypes.WinDLL(r'C:\Windows\System32\kernel32.dll',use_last_error=True);a=ctypes.WinDLL(r'C:\Windows\System32\advapi32.dll',use_last_error=True)
 def setup(d,n,args,res):f=getattr(d,n);f.argtypes=args;f.restype=res;return f
 create=setup(k,'CreateFileW',[w.LPCWSTR,w.DWORD,w.DWORD,w.LPVOID,w.DWORD,w.DWORD,w.HANDLE],w.HANDLE)
 close=setup(k,'CloseHandle',[w.HANDLE],w.BOOL);free=setup(k,'LocalFree',[w.HLOCAL],w.HLOCAL)
 read=setup(k,'ReadFile',[w.HANDLE,w.LPVOID,w.DWORD,ctypes.POINTER(w.DWORD),w.LPVOID],w.BOOL)
 getfile=setup(a,'GetFileSecurityW',[w.LPCWSTR,w.DWORD,w.LPVOID,w.DWORD,ctypes.POINTER(w.DWORD)],w.BOOL)
 getsec=setup(a,'GetSecurityInfo',[w.HANDLE,ctypes.c_int,w.DWORD,w.LPVOID,w.LPVOID,w.LPVOID,w.LPVOID,ctypes.POINTER(w.LPVOID)],w.DWORD)
 convert=setup(a,'ConvertSecurityDescriptorToStringSecurityDescriptorW',[w.LPVOID,w.DWORD,w.DWORD,ctypes.POINTER(w.LPWSTR),ctypes.POINTER(w.ULONG)],w.BOOL)
 class INFO(ctypes.Structure):_fields_=[('attributes',w.DWORD),('created',w.FILETIME),('accessed',w.FILETIME),('written',w.FILETIME),('volume',w.DWORD),('sizeHigh',w.DWORD),('sizeLow',w.DWORD),('links',w.DWORD),('indexHigh',w.DWORD),('indexLow',w.DWORD)]
 infofn=setup(k,'GetFileInformationByHandle',[w.HANDLE,ctypes.POINTER(INFO)],w.BOOL)
 def sdtext(sd):
  out=w.LPWSTR();n=w.ULONG();check(convert(sd,1,7,ctypes.byref(out),ctypes.byref(n)))
  try:return out.value
  finally:free(out)
 n=w.DWORD();getfile(str(ROOT),7,None,0,ctypes.byref(n));check(0<n.value<=65536);buf=ctypes.create_string_buffer(n.value);check(getfile(str(ROOT),7,buf,len(buf),ctypes.byref(n)));root=sdtext(buf);check(hashlib.sha256(root.encode('ascii')).hexdigest()==ROOT_SD_SHA)
 filename=ROOT/('WA-PRODUCER-EXIT-'+b['enrollmentId']+'.json')
 h=create('\\\\?\\'+str(filename),0x80000000|0x20000,1,None,3,0x00200000,None)
 if not h or h==w.HANDLE(-1).value:
  if ctypes.get_last_error()==2:return {'found':False}
  check(False)
 try:
  i=INFO();check(infofn(h,ctypes.byref(i)) and not i.attributes&(0x400|0x10) and i.links==1 and i.sizeHigh==0 and 0<i.sizeLow<=4096)
  sd=w.LPVOID();check(getsec(h,1,7,None,None,None,None,ctypes.byref(sd))==0)
  try:leaf=sdtext(sd)
  finally:free(sd)
  check(leaf.split('D:',1)[0]==root.split('D:',1)[0]);roots=[x.split(';') for x in re.findall(r'\(([^()]*)\)',root)];aces=[x.split(';') for x in re.findall(r'\(([^()]*)\)',leaf)]
  check(aces and all(len(x)==6 and 'ID' in x[1] and any(x[0]==r[0] and x[2:]==r[2:] for r in roots) for x in aces))
  buf=ctypes.create_string_buffer(i.sizeLow);n=w.DWORD();check(read(h,buf,len(buf),ctypes.byref(n),None) and n.value==i.sizeLow);raw=buf.raw
  c=json.loads(raw);check(canonical(c)==raw)
  ef={'version','enrollmentId','workerPid','workerCreation','workerInstance','supervisorPid','serviceAccountRef','profile'}
  check(type(c) is dict and set(c)==ef|{'purpose','enrollmentDigest','activeProcesses','workerExitConfirmed','noSendAuthority','endedAt'})
  check(type(c['version']) is int and c['version']==1 and c['purpose']=='website_wa_producer_job_exit_v1' and type(c['activeProcesses']) is int and c['activeProcesses']==0 and c['workerExitConfirmed'] is True and c['noSendAuthority'] is True)
  check(all(c[n]==b[n] for n in b) and type(c['profile']) is str and os.path.normcase(os.path.abspath(c['profile']))==os.path.normcase(PROFILE) and all(type(c[n]) is int and 0<c[n]<=0xffffffff for n in ('workerPid','supervisorPid')))
  check(hashlib.sha256(canonical({n:c[n] for n in ef})).hexdigest()==b['enrollmentDigest'])
  ended=datetime.fromisoformat(c['endedAt'].replace('Z','+00:00'));check(ended.tzinfo is not None and ended.utcoffset().total_seconds()==0 and ended<=datetime.now(timezone.utc))
  digest=hashlib.sha256(raw).hexdigest()
  return {'found':True,'verified':True,'payload':{**b,'certificateDigest':digest,'activeProcesses':0,'workerExitConfirmed':True},'observedAt':c['endedAt']}
 finally:close(h)
if __name__=='__main__':
 try:print(canonical(main()).decode('utf-8'))
 except BaseException:print('{"verified":false,"code":"PRODUCER_CERTIFICATE_UNVERIFIED"}');sys.exit(2)
