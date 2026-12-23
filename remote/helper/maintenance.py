# <build:header>
import sys,json,subprocess,os,time,uuid,pathlib,shutil,signal,urllib.request,urllib.error,urllib.parse,tarfile,re,http.client,threading,ssl,socket,shlex,hashlib,stat,tempfile,sqlite3,io,ipaddress,posixpath,errno
from .common import (
    LAUNCH_HEADER_PATTERN, NOFOLLOW, VERSION, drop_flag_mark, emit, inspect, private_staging_base, run, sync_maintenance_flag)
from .paths import (
    lexical, maintenance_directory_problem, maintenance_link_escape, warn, within)
from .net import (
    ProbePolicyError, fetch, health, policy_fallback, probe_url, public_probe, skip_refused_probes)
from .heal import (
    heal_lock)
from .move import (
    DOMAIN, nginx_reload, process_running)
# </build:header>
class MaintenanceOptional(ValueError):pass
MAINTENANCE_NOT_SET_UP='The maintenance page is not set up for this app, so visitors may see an error for the few seconds its containers are stopped.'
MAINTENANCE_OWNER=b'manual'
MAINTENANCE_PAGE_LIMIT=512*1024
MAINTENANCE_FLAG_LIMIT=64*1024
MAINTENANCE_ADOPT_AGE=120
MAINTENANCE_SYNC_APPS=100
class MaintenanceProblem(ValueError):
    def __init__(self,message,code):super().__init__(message);self.code=code
def maintenance_holder(directory):return read_maintenance_flag(directory)[0]
def read_maintenance_flag(directory):
    flag=pathlib.Path(directory)/'enabled'
    if os.path.islink(flag):return 'job',b''
    try:fd=os.open(flag,os.O_RDONLY|NOFOLLOW|getattr(os,'O_NONBLOCK',0))
    except FileNotFoundError:return None,b''
    except OSError as error:return 'job' if error.errno==errno.ELOOP else 'unknown',b''
    try:
        content=os.read(fd,MAINTENANCE_FLAG_LIMIT+1) if stat.S_ISREG(os.fstat(fd).st_mode) else b''
        return 'manual' if content==MAINTENANCE_OWNER or content.startswith(MAINTENANCE_OWNER+b'\n{') and len(content)<=MAINTENANCE_FLAG_LIMIT else 'job',content
    except OSError:return 'unknown',b''
    finally:os.close(fd)
def write_maintenance_flag(cfg,directory,content):
    flag=directory/'enabled';temporary=directory/('enabled.tmp-'+str(uuid.uuid4()));mode=0o644 if cfg['maintenance'].get('readableFlag') else 0o600
    if flag.is_symlink():raise ValueError('Maintenance flag cannot be a symbolic link')
    if flag.exists() and not flag.is_file():raise ValueError('Maintenance flag must be a regular file')
    fd=os.open(temporary,os.O_WRONLY|os.O_CREAT|os.O_EXCL|NOFOLLOW,mode)
    try:
        with os.fdopen(fd,'wb') as output:
            if hasattr(os,'fchmod'):os.fchmod(fd,mode)
            output.write(content);output.flush();os.fsync(fd)
        os.replace(temporary,flag)
    finally:temporary.unlink(missing_ok=True)
def running_containers(cfg):
    found={}
    for name in cfg['containers']:
        try:
            container=inspect([name])[0]
            found[name]=container['Name'].lstrip('/') if container['State']['Running'] else None
        except Exception:pass
    return b'\n'+json.dumps(found).encode() if any(found.values()) else b''
def finished_once(name):
    try:container=inspect([name])[0];state=container['State'];return state['Status']=='exited' and state['ExitCode']==0 and container['HostConfig']['RestartPolicy']['Name'] not in ('always','unless-stopped')
    except Exception:return False
def required_containers(cfg):
    try:
        saved=json.loads(read_maintenance_flag(cfg['maintenance']['directory'])[1][len(MAINTENANCE_OWNER):])
        names=[saved.get(name,name) for name in cfg['containers'] if (saved[name] is not None if name in saved else not finished_once(name))]
        if any(saved.values()) and names and all(isinstance(name,str) for name in names):return names
    except Exception:pass
    return cfg['containers']
def stopped_containers(cfg):
    def running(name):
        try:return inspect([name])[0]['State']['Running']
        except Exception:return False
    return [name for name in required_containers(cfg) if not running(name)]
def write_maintenance_owner(directory,owner=MAINTENANCE_OWNER,since=None):
    flag=pathlib.Path(directory)/'enabled'
    fd=os.open(flag,os.O_WRONLY|NOFOLLOW|getattr(os,'O_NONBLOCK',0))
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):raise ValueError('Maintenance flag must be a regular file')
        os.ftruncate(fd,0);os.write(fd,owner)
    finally:os.close(fd)
    if since is not None:os.utime(flag,ns=(since,since))
def hold_seconds(request):
    value=request.get('holdSeconds')
    return value if type(value) is int and value>=0 else 0
def adopt_maintenance(cfg,minimum_age=0):
    try:
        directory=pathlib.Path(cfg['maintenance']['directory']);flag=directory/'enabled'
        if not directory.is_absolute() or '..' in directory.parts or maintenance_link_escape(directory):return
        info=os.lstat(flag)
        if stat.S_ISREG(info.st_mode) and info.st_size==0 and time.time()-info.st_mtime>=minimum_age:write_maintenance_owner(directory,since=info.st_mtime_ns)
    except Exception:pass
def owner_health(cfg):
    try:return health(required_containers(cfg),probe_url(cfg,'health'),cfg.get('domains',()),fallback=True)
    except Exception:return False
def maintenance(cfg,enabled,owner=False,anyway=False):
    m=cfg.get('maintenance',{})
    if not m.get('required'):return
    directory=pathlib.Path(m['directory'])
    if not directory.is_absolute() or '..' in directory.parts:raise ValueError('Invalid maintenance directory')
    if not (directory/'ready').is_file() and (enabled or not owner):
        if enabled:warn(MAINTENANCE_NOT_SET_UP)
        return
    problem=maintenance_directory_problem(cfg,directory)
    if enabled and maintenance_link_escape(directory):raise ValueError(problem+'. The maintenance directory links into a system folder.')
    if problem:warn(problem+'; kept because the maintenance proxy is already integrated there')
    def enable_flag():
        flag=directory/'enabled'
        if flag.is_symlink():raise ValueError('Maintenance flag cannot be a symbolic link')
        try:fd=os.open(flag,os.O_WRONLY|os.O_CREAT|NOFOLLOW|getattr(os,'O_NONBLOCK',0),0o600)
        except OSError:raise ValueError('Maintenance flag must be a regular file')
        try:
            if not stat.S_ISREG(os.fstat(fd).st_mode):raise ValueError('Maintenance flag must be a regular file')
            if m.get('readableFlag'):
                if hasattr(os,'fchmod'):os.fchmod(fd,0o644)
                else:os.chmod(flag,0o644)
        finally:os.close(fd)
    if enabled:
        was_enabled=(directory/'enabled').exists();holder=maintenance_holder(directory)
        drop_flag_mark(directory)
        if owner and holder!='manual':write_maintenance_flag(cfg,directory,MAINTENANCE_OWNER+(b'' if was_enabled else running_containers(cfg)))
        else:enable_flag()
        try:
            if 'public' not in cfg.get('_skippedProbes',()):
                if not m.get('publicUrl'):raise ValueError('Public maintenance probe URL required')
                status,body=public_probe(m,cfg.get('domains',()))
                if status!=503 or b'dbm-maintenance-v1' not in body:raise MaintenanceProblem('Maintenance probe is not the deployed HTTP 503 page','public_check')
            if owner and maintenance_health_hidden(cfg):raise MaintenanceProblem('The health address shows the maintenance page','health_behind_page')
            sync_maintenance_flag(directory)
        except Exception:
            if not was_enabled:
                (directory/'enabled').unlink(missing_ok=True)
                sync_maintenance_flag(directory)
            elif owner and holder!='manual':write_maintenance_owner(directory,b'')
            raise
    else:
        if not anyway and not (owner_health(cfg) if owner else health(cfg.get('_runningContainers',cfg['containers']),probe_url(cfg,'health'),cfg.get('domains',()),fallback=True)):raise MaintenanceProblem('Health probe failed; maintenance retained','unhealthy')
        holder=maintenance_holder(directory)
        if not owner and holder in ('manual','unknown'):
            if holder=='unknown':warn('DockNest could not read who turned the maintenance page on, so the page stays on.')
            return
        aside=directory/('enabled.tmp-'+str(uuid.uuid4()))
        try:os.replace(directory/'enabled',aside)
        except FileNotFoundError:pass
        try:
            if probe_url(cfg,'public') and not anyway:
                try:
                    try:status,body=public_probe(m,cfg.get('domains',()))
                    except ProbePolicyError:policy_fallback('public');status,body=200,b''
                    if status!=200 or b'dbm-maintenance-v1' in body:raise ValueError('Public access did not recover')
                    sync_maintenance_flag(directory)
                except Exception:
                    if os.path.lexists(aside):os.replace(aside,directory/'enabled')
                    else:enable_flag()
                    sync_maintenance_flag(directory)
                    raise MaintenanceProblem('Public probe failed; maintenance retained','public_check')
            else:sync_maintenance_flag(directory)
        finally:aside.unlink(missing_ok=True)
def maintenance_health_hidden(cfg):
    url=probe_url(cfg,'health')
    if not url:return False
    try:return b'dbm-maintenance-v1' in fetch(url,5,cfg.get('domains',()))[1]
    except Exception:return False
def maintenance_page_hash(directory):
    try:
        fd=os.open(pathlib.Path(directory)/'maintenance.html',os.O_RDONLY|NOFOLLOW|getattr(os,'O_NONBLOCK',0)|getattr(os,'O_BINARY',0))
        with os.fdopen(fd,'rb') as page:
            if not stat.S_ISREG(os.fstat(page.fileno()).st_mode):return None
            content=page.read(MAINTENANCE_PAGE_LIMIT+1)
    except OSError:return None
    return hashlib.sha256(content).hexdigest() if len(content)<=MAINTENANCE_PAGE_LIMIT else None
def maintenance_state(directory):
    directory=pathlib.Path(directory);flag=directory/'enabled'
    try:since=flag.stat().st_mtime
    except FileNotFoundError:since=None
    on=since is not None
    return {'ready':(directory/'ready').is_file(),'on':on,'holder':maintenance_holder(directory) if on else None,'onForSeconds':max(0,int(time.time()-since)) if on else None,'pageSha256':maintenance_page_hash(directory)}
def maintenance_code(error):
    if isinstance(error,MaintenanceProblem):return error.code
    if isinstance(error,ProbePolicyError):return 'probe_policy'
    if isinstance(error,OSError) and error.errno in (errno.ENOSPC,errno.EDQUOT):return 'disk_full'
    if isinstance(error,(OSError,http.client.HTTPException)):return 'public_check'
    return 'other'
def maintenance_wait_lock(site,seconds=30):
    deadline=time.monotonic()+seconds
    while True:
        try:lock=heal_lock(site)
        except OSError as error:
            if error.errno in (errno.EACCES,errno.EPERM,errno.EROFS):return True
            raise
        if lock is not None or time.monotonic()>=deadline:return lock
        time.sleep(1)
def switch_maintenance(req):
    cfg=req['config'];m=cfg.setdefault('maintenance',{});m['required']=True
    directory=pathlib.Path(m.get('directory',''));enabled=req['enabled'] is True;due=req.get('dueSeconds')
    if not directory.is_absolute() or '..' in directory.parts:raise ValueError('Invalid maintenance directory')
    lock=maintenance_wait_lock(req.get('siteKey'))
    if lock is None:emit(result={**maintenance_state(directory),'code':'busy'});return
    try:code=switch_maintenance_code(cfg,directory,enabled,req,due);stopped=stopped_containers(cfg) if code=='unhealthy' else []
    finally:
        if lock is not True:lock.close()
    emit(result={**maintenance_state(directory),'code':code,**({'stopped':stopped} if stopped else {})})
def switch_maintenance_code(cfg,directory,enabled,req,due):
    try:
        refused=skip_refused_probes(cfg)
        if enabled:
            if not (directory/'ready').is_file():return 'not_set_up'
            if 'public' in refused:return 'probe_policy'
            if req.get('page') is not None:
                try:write_maintenance_page(cfg,maintenance_page_content(req['page'],req.get('pageSha256')))
                except Exception as error:return 'disk_full' if maintenance_code(error)=='disk_full' else 'publish_failed'
            maintenance(cfg,True,owner=True)
            return None
        if not os.path.lexists(directory/'enabled'):return None
        if due is None and req.get('openAnyway') is True:
            maintenance(cfg,False,owner=True,anyway=True)
            return None
        if due is not None:
            state=maintenance_state(directory)
            if state['holder']!='manual':return 'not_manual'
            if req.get('ignoreAge') is not True and state['onForSeconds']<due:return 'not_due'
            until=time.monotonic()+60
            while time.monotonic()<until and not owner_health(cfg):time.sleep(2)
        maintenance(cfg,False,owner=True)
        return None
    except Exception as error:return maintenance_code(error)
def maintenance_page_content(value,expected):
    content=__import__('base64').b64decode(value)
    if hashlib.sha256(content).hexdigest()!=expected:raise MaintenanceProblem('The page did not arrive complete','page_mismatch')
    return content
def sync_maintenance(req):
    apps=req.get('apps');pages=req.get('pages') or {}
    if not isinstance(apps,list) or not 1<=len(apps)<=MAINTENANCE_SYNC_APPS or not isinstance(pages,dict):raise ValueError('Invalid maintenance check')
    result=[]
    for app in apps:
        entry={'id':str(app.get('id')),'published':False,'code':None}
        lock=None
        try:
            lock=maintenance_wait_lock(app.get('id'),0)
            if lock is None:entry['code']='busy'
            else:sync_maintenance_app(app,pages,entry)
        except Exception as error:entry['code']='disk_full' if maintenance_code(error)=='disk_full' else error.code if isinstance(error,MaintenanceProblem) else 'other'
        finally:
            if lock not in (None,True):lock.close()
        result.append(entry)
    emit(result={'apps':result})
def sync_maintenance_app(app,pages,entry):
    cfg=app['config'];directory=pathlib.Path(cfg['maintenance']['directory'])
    if not directory.is_absolute() or '..' in directory.parts or maintenance_link_escape(directory):raise MaintenanceProblem('Unsafe maintenance directory','bad_directory')
    if app.get('ownerHold') is True:adopt_maintenance(cfg,max(MAINTENANCE_ADOPT_AGE,hold_seconds(app)))
    entry.update(maintenance_state(directory))
    if entry['holder']=='unknown':raise MaintenanceProblem('Unreadable maintenance flag','unreadable')
    if app.get('page') is None:return
    if not entry['ready']:raise MaintenanceProblem('The maintenance page is not set up','not_set_up')
    if entry['pageSha256']!=app['page']:
        write_maintenance_page(cfg,maintenance_page_content(pages[app['page']],app['page']));entry['pageSha256']=maintenance_page_hash(directory)
        if entry['pageSha256']!=app['page']:raise MaintenanceProblem('The page did not arrive complete','page_mismatch')
        entry['published']=True
def deploy_maintenance(req):
    p=write_maintenance_page(req['config'],__import__('base64').b64decode(req['html']))
    emit(result={'distributed':True,'helperVersion':VERSION,'ready':False,'proxyIntegrationRequired':True,'directory':str(p)})
def write_maintenance_page(cfg,content):
    m=cfg.get('maintenance',{})
    p=pathlib.Path(m.get('directory',''))
    if not p.is_absolute() or '..' in p.parts:raise ValueError('Absolute maintenance directory required')
    if p.exists() and not p.is_dir():raise ValueError('Maintenance directory is not a directory')
    problem=maintenance_directory_problem(cfg,p)
    if problem:
        if maintenance_link_escape(p) or not (p/'maintenance.html').is_file():raise ValueError(problem+'. Choose a directory under the staging root or a web root.')
        warn(problem+'; kept because a maintenance page is already deployed there')
    staging=cfg.get('stagingRoot')
    if staging and within(lexical(p),lexical(staging)) and os.name=='posix' and os.geteuid()==0:private_staging_base(staging,traverse=True)
    p.mkdir(parents=True,exist_ok=True,mode=0o755)
    if len(content)>MAINTENANCE_PAGE_LIMIT:raise ValueError('Maintenance asset exceeds size limit')
    temp=p/('maintenance.html.tmp-'+str(uuid.uuid4()))
    fd=os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|NOFOLLOW,0o644)
    try:
        with os.fdopen(fd,'wb') as f:
            f.write(content)
            if hasattr(os,'fchmod'):os.fchmod(f.fileno(),0o644)
        os.replace(temp,p/'maintenance.html')
    finally:temp.unlink(missing_ok=True)
    return p

MAINTENANCE_SNIPPETS=pathlib.Path('/etc/nginx/docknest')
NGINX_SITE_FOLDERS=('/etc/nginx/sites-enabled','/etc/nginx/conf.d','/etc/nginx/http.d')
def nginx_server_blocks(text):
    blocks=[];stack=[];i=0;n=len(text);words=[];word_start=None
    def flush_word(end):
        nonlocal word_start
        if word_start is not None:words.append(text[word_start:end]);word_start=None
    while i<n:
        ch=text[i]
        if ch=='#' and word_start is None:
            while i<n and text[i]!='\n':i+=1
            continue
        if ch in '"\'':
            quote=ch;start=i;i+=1
            while i<n and text[i]!=quote:i+=2 if text[i]=='\\' else 1
            if word_start is None:word_start=start
            i+=1;continue
        if ch.isspace():flush_word(i);i+=1;continue
        if ch in '{};':
            flush_word(i)
            if ch=='{':stack.append({'name':words[0] if words else '','start':i+1,'names':set(),'insert':None,'returns':False})
            elif ch==';' and words and stack and stack[-1]['name']=='server':
                frame=stack[-1]
                if words[0]=='server_name':
                    frame['names'].update(w.strip('"\'').lower() for w in words[1:])
                    if frame['insert'] is None:frame['insert']=i+1
                if words[0]=='return':frame['returns']=True
            elif ch=='}' and stack:
                frame=stack.pop()
                if frame['name']=='server':blocks.append({'names':frame['names'],'insert':frame['insert'],'returns':frame['returns'],'body':text[frame['start']:i]})
            words=[];i+=1;continue
        if word_start is None:word_start=i
        i+=1
    return blocks
def maintenance_snippet(site,directory):
    suffix=site.replace('-','')[:12]
    return ('# Managed by DockNest: maintenance page for site %s. DockNest switches it on only during a backup.\n'
        'set $dn_maint_%s 0;\nif (-f %s/enabled) { set $dn_maint_%s 1; }\n'
        'if ($uri = /__docknest_maintenance.html) { set $dn_maint_%s 0; }\n'
        'if ($uri ~ ^/\\.well-known/acme-challenge/) { set $dn_maint_%s 0; }\nif ($dn_maint_%s) { return 503; }\n'
        'error_page 503 /__docknest_maintenance.html;\n'
        'location = /__docknest_maintenance.html { internal; alias %s/maintenance.html; default_type text/html; add_header Retry-After 30 always; add_header Cache-Control no-store always; }\n')%(site,suffix,directory,suffix,suffix,suffix,suffix,directory)
def maintenance_nginx_edits(domains,include_line,folders=NGINX_SITE_FOLDERS,root='/etc/nginx'):
    wanted={d.lower() for d in domains};edits={};found=False
    for folder in folders:
        directory=pathlib.Path(folder)
        if not directory.is_dir():continue
        for entry in sorted(directory.iterdir()):
            if entry.name.startswith('.'):continue
            real=pathlib.Path(os.path.realpath(entry))
            if not real.is_file() or not real.is_relative_to(os.path.realpath(root)) or real.stat().st_size>1024*1024:continue
            text=edits.get(str(real)) or real.read_text()
            if entry.name.startswith('docknest-') and not LAUNCH_HEADER_PATTERN.match(text):continue
            blocks=[b for b in nginx_server_blocks(text) if b['names']&wanted]
            if not blocks:continue
            found=True
            for block in sorted((b for b in blocks if not b['returns'] and b['insert']),key=lambda b:b['insert'],reverse=True):
                if include_line in block['body'] or 'docknest/maintenance' in block['body']:continue
                text=text[:block['insert']]+'\n    '+include_line+text[block['insert']:]
            if text!=real.read_text():edits[str(real)]=text
    if not found:raise ValueError('The app\'s domains were not found in this server\'s nginx configuration.')
    return edits
def settled_probe(m,domains,accepted,seconds=8):
    deadline=time.monotonic()+seconds
    while True:
        status,body=public_probe(m,domains)
        if accepted(status,body) or time.monotonic()>=deadline:return status,body
        time.sleep(0.5)
def setup_maintenance(req):
    cfg=req['config'];m=cfg.get('maintenance',{});site=str(req['siteId']);uuid.UUID(site)
    if os.geteuid()!=0:raise ValueError('Setting up the maintenance page requires root on the server')
    directory=pathlib.Path(m.get('directory',''))
    if not directory.is_absolute() or '..' in directory.parts or re.search(r'[\s;{}"\'$\\]',str(directory)):raise ValueError('Unsupported maintenance directory')
    if (directory/'ready').is_file():emit(result={'configured':True,'alreadySetUp':True});return
    if maintenance_holder(directory) in ('manual','unknown'):raise ValueError('Turn maintenance off first, then set up the maintenance page.')
    if not (directory/'maintenance.html').is_file():raise ValueError('Deploy the maintenance page before setting it up')
    domains=[d for d in cfg.get('domains',[]) if isinstance(d,str) and DOMAIN.fullmatch(d)]
    if not domains:raise ValueError('Add the app\'s domain in Edit configuration first')
    if not m.get('publicUrl'):raise ValueError('Public maintenance probe URL required')
    if not shutil.which('nginx') or not process_running('nginx'):raise ValueError('nginx is not running on this server. Set up the maintenance page by hand under Advanced options.')
    try:run(['nginx','-t'],timeout=60)
    except Exception:raise ValueError('nginx reports a configuration error already, so DockNest did not change it. Fix nginx first.')
    snippet=MAINTENANCE_SNIPPETS/(site+'.conf');include_line='include %s;'%snippet
    edits=maintenance_nginx_edits(domains,include_line)
    originals={path:pathlib.Path(path).read_text() for path in edits}
    snippet_existed=snippet.exists();flag=directory/'enabled'
    def write(path,text):
        target=pathlib.Path(path);info=target.stat() if target.exists() else None
        temporary=target.with_name('.'+target.name+'.docknest-tmp');temporary.write_text(text)
        if info:os.chmod(temporary,stat.S_IMODE(info.st_mode));os.chown(temporary,info.st_uid,info.st_gid)
        else:os.chmod(temporary,0o644)
        os.replace(temporary,target)
    try:
        MAINTENANCE_SNIPPETS.mkdir(mode=0o755,exist_ok=True)
        write(snippet,maintenance_snippet(site,directory))
        for path,text in edits.items():write(path,text)
        try:nginx_reload()
        except Exception:raise ValueError('nginx rejected the maintenance page settings, so DockNest put the configuration back.')
        flag.touch(mode=0o644)
        status,body=settled_probe(m,domains,lambda code,page:code==503 and b'dbm-maintenance-v1' in page)
        if status!=503 or b'dbm-maintenance-v1' not in body:raise ValueError('Visitors did not get the maintenance page during the test (HTTP %d), so DockNest put the configuration back. A CDN or another proxy in front of nginx can cause this.'%status)
        flag.unlink()
        status,body=settled_probe(m,domains,lambda code,page:code==200 and b'dbm-maintenance-v1' not in page)
        if status!=200 or b'dbm-maintenance-v1' in body:raise ValueError('The app did not come back normally after the test (HTTP %d), so DockNest put the configuration back.'%status)
    except BaseException:
        flag.unlink(missing_ok=True)
        for path,text in originals.items():
            try:write(path,text)
            except Exception:pass
        if not snippet_existed:snippet.unlink(missing_ok=True)
        try:nginx_reload()
        except Exception:pass
        raise
    (directory/'ready').touch(mode=0o644)
    emit(result={'configured':True,'files':sorted(edits),'snippet':str(snippet)})
