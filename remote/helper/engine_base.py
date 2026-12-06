# <build:header>
import sys,json,subprocess,os,time,uuid,pathlib,shutil,signal,urllib.request,urllib.error,urllib.parse,tarfile,re,http.client,threading,ssl,socket,shlex,hashlib,stat,tempfile,sqlite3,io,ipaddress,posixpath,errno
from .common import (
    NOFOLLOW, diagnostic, run)
from .databases import (
    database_query)
# </build:header>
CHECK_FIELDS=('table','key','collection')

def writable_mounts_covering(path,c):
    path=str(path)
    return [m for m in c['Mounts'] if m.get('RW') and (path==m['Destination'] or path.startswith(m['Destination'].rstrip('/')+'/'))]

def in_writable_mount(path,c):
    return bool(writable_mounts_covering(path,c))

def writable_mount_source(path,c):
    mounts=writable_mounts_covering(path,c)
    if not mounts:return None
    mount=max(mounts,key=lambda m:len(m['Destination']))
    return pathlib.Path(mount['Source'])/pathlib.PurePosixPath(path).relative_to(mount['Destination'])

def require_readable_logs(c,driver_none,timed_out,unreadable):
    if c.get('HostConfig',{}).get('LogConfig',{}).get('Type')=='none':raise ValueError(driver_none)
    try:
        logging=subprocess.run(['docker','logs','--tail','0',c['Id']],stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=5)
    except subprocess.TimeoutExpired:raise ValueError(timed_out)
    if logging.returncode:raise ValueError(unreadable)

def stop_window_gap(cid,stopped_at,gap,timed_out,unreadable):
    for attempt in range(6):
        try:output=subprocess.run(['docker','logs','--tail','10000','--since',str(stopped_at),cid],stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=5)
        except subprocess.TimeoutExpired:raise ValueError(timed_out)
        if output.returncode:raise ValueError(unreadable)
        missing=gap((output.stdout+output.stderr).decode(errors='replace'))
        if missing is None or attempt==5:return missing
        time.sleep(1)

class DatabaseEngine:
    check_field='table'

    @property
    def servers(self):
        return (self.binary,)

    def detect(self,cid):
        try:output=run(['docker','exec',cid,self.binary,'--version'],timeout=10).decode(errors='replace')
        except (subprocess.CalledProcessError,subprocess.TimeoutExpired):return None
        match=re.search(self.version_pattern,output)
        return match[1] if match else None

    def detectable(self,image,declared):
        return True

    def check_version(self,version):
        pass

    def check_shape(self,check):
        return bool(check.get(self.check_field)) and not any(check.get(name) for name in CHECK_FIELDS if name!=self.check_field)

    def prepare_stop(self,service):
        pass

    def after_start(self,cid,service):
        pass

    dump_format=None
    dump_config=()
    init_marker=None

def time_left(deadline):
    left=deadline-time.monotonic()
    if left<=0:raise subprocess.TimeoutExpired('online dump',0)
    return left

def dump_command(args,timeout,stdin=None,stdout=None):
    started=time.monotonic();label=pathlib.Path(args[0]).name+(' '+str(args[1]) if len(args)>1 and args[0]=='docker' else '')
    diagnostic(command=label,phase='start')
    source=open(stdin,'rb') if stdin is not None else subprocess.DEVNULL
    target=os.open(stdout,os.O_WRONLY|os.O_CREAT|os.O_EXCL|NOFOLLOW,0o600) if stdout is not None else None
    try:
        result=subprocess.run(args,stdin=source,stdout=target if target is not None else subprocess.DEVNULL,stderr=subprocess.PIPE,timeout=timeout)
    except subprocess.TimeoutExpired:
        diagnostic(command=label,phase='finish',elapsedMs=round((time.monotonic()-started)*1000),outcome='timeout',timeoutSeconds=timeout)
        raise
    finally:
        if stdin is not None:source.close()
        if target is not None:os.close(target)
    diagnostic(command=label,phase='finish',elapsedMs=round((time.monotonic()-started)*1000),outcome='ok' if result.returncode==0 else 'exit',exitCode=result.returncode)
    return result.returncode,result.stderr.decode(errors='replace')

class SqlEngine(DatabaseEngine):

    def ready(self,cid,service):
        return database_query(cid,service,'SELECT 1;')=='1'

    def data_check(self,cid,service,check):
        table=check['table']
        if not re.fullmatch(r'[a-zA-Z_][a-zA-Z0-9_]{0,62}',table):raise ValueError('Data check table must be a simple identifier')
        output=database_query(cid,service,self.count_query(service,table))
        values=[line.strip() for line in output.splitlines() if re.fullmatch(r'\d+',line.strip())]
        if len(values)!=1:raise ValueError('Native data check did not return one count')
        return {'name':check['name'],'table':table,'sha256':hashlib.sha256(values[0].encode()).hexdigest(),'method':'read-only table row count'}
