# <build:header>
import sys,json,subprocess,os,time,uuid,pathlib,shutil,signal,urllib.request,urllib.error,urllib.parse,tarfile,re,http.client,threading,ssl,socket,shlex,hashlib,stat,tempfile,sqlite3,io,ipaddress,posixpath,errno
from .common import (
    emit, run)
from .folders import (
    host_mounts, whole_exclusions)
# </build:header>
LOCAL_FILESYSTEMS={'ext2','ext3','ext4','xfs','btrfs','zfs','overlay'}
PROTECTED_FILES={'/etc/shadow','/etc/shadow-','/etc/gshadow','/etc/gshadow-'}
PROTECTED_TREES=('/root/.ssh','/proc','/sys','/dev')
PROTECTED_CONTENT=tuple(PROTECTED_FILES)+PROTECTED_TREES+('/etc/ssh','/etc/sudoers','/etc/sudoers.d')
PROTECTED_NAMES=('.ssh','.gnupg')
SITE_PATH=re.compile(r'/[a-zA-Z0-9_./-]+')
def lexical(value):
    path=posixpath.normpath(str(value).replace(os.sep,'/'))
    return '/'+path.lstrip('/') if path.startswith('/') else path
def within(path,root):
    root=root.rstrip('/') or '/'
    return path==root or root=='/' or path.startswith(root+'/')
def resolved(value):
    path=lexical(value)
    return [path,lexical(os.path.realpath(path))] if path.startswith('/') else [path]
def protected_lexical(path):
    return path in PROTECTED_FILES or path.startswith('/etc/sudoers') or bool(re.fullmatch(r'/etc/ssh/[^/]*_key',path)) or any(within(path,root) for root in PROTECTED_TREES) or any(part in PROTECTED_NAMES for part in pathlib.PurePosixPath(path).parts)
def protected_path(value):
    return any(protected_lexical(path) for path in resolved(value))
def protected_content(value):
    return any(any(within(item,path) for item in PROTECTED_CONTENT) for path in resolved(value) if os.path.isdir(path))
def refuse_protected_sources(cfg):
    for value in ([cfg['documentRoot']] if cfg.get('kind')=='static' and cfg.get('documentRoot') else [])+cfg.get('composeFiles',[])+cfg.get('configFiles',[]):
        if protected_path(value) or protected_content(value):raise ValueError('Protected system path refused: %s. Password databases, sudoers, SSH and GPG keys, /proc, /sys and /dev are never captured.'%value)
def protected_mount(source):
    return bool(source) and (protected_path(source) or protected_content(source))
def protected_mounts(containers):
    return [{'container':c.get('Name','').lstrip('/'),'source':m['Source'],'destination':m.get('Destination','')} for c in containers for m in c.get('Mounts') or [] if m.get('Type')=='bind' and protected_mount(m.get('Source'))]
def protected_mount_warning(items):
    return 'Not copied: %s. These mounts hold passwords, sudo rules or SSH or GPG keys, which DockNest never copies; recover them separately before using a restored copy.'%'; '.join('%s (mounted into %s)'%(item['source'],item['container'] or 'a container') for item in items)
RUNTIME_SOCKETS=('/var/run/docker.sock','/run/docker.sock','/run/podman/podman.sock','/var/run/podman/podman.sock')
RUNTIME_USER_SOCKET=re.compile(r'/run/user/[0-9]+/(?:docker|podman)\.sock')
RUNTIME_SOCKET_NOT_ATTACHED='Docker socket not attached in the isolated copy'
RUNTIME_SOCKET_NOT_IN_TEST='Docker socket not attached in the test copy'
def runtime_socket_path(source):
    return isinstance(source,str) and (source in RUNTIME_SOCKETS or bool(RUNTIME_USER_SOCKET.fullmatch(source)))
def socket_present(source):
    try:return stat.S_ISSOCK(os.lstat(source).st_mode)
    except (OSError,ValueError,TypeError):return False
def runtime_socket(m):
    return isinstance(m,dict) and m.get('Type')=='bind' and runtime_socket_path(m.get('Source')) and socket_present(m['Source'])
def known_socket_mount(m):
    return isinstance(m,dict) and m.get('Type')=='bind' and runtime_socket_path(m.get('Source'))
def split_runtime_sockets(containers):
    kept=[];found=[]
    for c in containers:
        mounts=[]
        for m in c.get('Mounts') or []:
            if runtime_socket(m):found.append({'container':c.get('Name','').lstrip('/'),'source':m['Source'],'destination':m.get('Destination',''),'readOnly':not m.get('RW',True)})
            else:mounts.append(m)
        kept.append({**c,'Mounts':mounts})
    return kept,found
def runtime_sockets(containers):
    return split_runtime_sockets(containers)[1]
def with_runtime_sockets(c,dependencies):
    name=c.get('Name','').lstrip('/')
    return {**c,'Mounts':list(c.get('Mounts') or [])+[{'Type':'bind','Source':item['source'],'Destination':item['destination'],'RW':not item['readOnly']} for item in dependencies if item['container']==name]}
def manifest_runtime_sockets(manifest):
    items=manifest.get('runtimeDependencies') or []
    names={c.get('Name','').lstrip('/') for c in manifest.get('containers') or [] if isinstance(c,dict)}
    if not isinstance(items,list):raise ValueError('The backup lists runtime dependencies DockNest cannot read')
    for item in items:
        if not isinstance(item,dict) or item.get('container') not in names or not runtime_socket_path(item.get('source')) or not isinstance(item.get('destination'),str) or not SITE_PATH.fullmatch(item['destination']) or '..' in item['destination'].split('/') or not isinstance(item.get('readOnly'),bool):raise ValueError('The backup lists runtime dependencies DockNest cannot read')
    return items
def runtime_dependency_warning(items):
    return 'Not copied: %s. This is the container engine socket, which DockNest never copies. An isolated restore copy runs without it; a move or a restore by hand mounts the target server\'s own socket.'%'; '.join('%s (mounted into %s)'%(item['source'],item['container'] or 'a container') for item in items)
READINESS_SCAN_ENTRIES=200000
def protected_subpaths(source,excluded=(),limit=None):
    found=[];seen=0
    if not source or not os.path.isdir(source) or os.path.islink(source):return found,True
    for current,dirs,files in os.walk(source,followlinks=False):
        seen+=len(dirs)+len(files)
        if limit is not None and seen>limit:return found,False
        dirs.sort()
        for name in sorted(dirs+files):
            path=lexical(os.path.join(current,name))
            if name in PROTECTED_NAMES and not excluded_path(path,excluded):found.append(path)
        dirs[:]=[name for name in dirs if name not in PROTECTED_NAMES and not excluded_path(lexical(os.path.join(current,name)),excluded)]
    return found,True
def guarded_mount(m):
    return m.get('Type')=='bind' and not protected_mount(m.get('Source'))
def protected_paths(containers,exclusions=None,limit=None):
    result=[];seen=set();unscanned=[]
    for c in containers:
        for m in c.get('Mounts') or []:
            source=m.get('Source')
            if source in seen or not guarded_mount(m):continue
            seen.add(source)
            found,complete=protected_subpaths(source,(exclusions or {}).get(source,[]),limit)
            if not complete:unscanned.append(source)
            result+=[{'container':c.get('Name','').lstrip('/'),'source':source,'path':path} for path in found]
    return result,unscanned
def protected_site_paths(root):
    return [{'source':str(root),'path':path} for path in protected_subpaths(str(root))[0]]
def protected_path_warning(items,unscanned=()):
    more=' and %d more'%(len(items)-20) if len(items)>20 else ''
    text='Not copied: %s%s. These folders hold SSH or GPG keys, which DockNest never copies; recover them separately before using a restored copy.'%('; '.join('%s (mounted into %s)'%(item['path'],item['container']) if item.get('container') else item['path'] for item in items[:20]),more) if items else ''
    if unscanned:text+=(' ' if text else '')+'Not fully scanned: %s. Backups leave out every .ssh and .gnupg folder in them anyway.'%'; '.join(unscanned[:20])
    return text
MAINTENANCE_ROOTS=('/var/lib/docknest','/var/www','/srv','/usr/share/nginx')
SYSTEM_TREES=('/etc','/root','/boot','/proc','/sys','/dev','/bin','/sbin','/lib','/lib32','/lib64','/usr/bin','/usr/sbin','/usr/lib','/usr/local/bin','/usr/local/sbin','/var/spool','/var/log','/run')
def maintenance_link_escape(directory):
    path=lexical(directory);real=lexical(os.path.realpath(path))
    return real!=path and real.startswith('/') and (protected_lexical(real) or any(within(real,root) for root in SYSTEM_TREES))
def system_path(value):
    return any(protected_lexical(path) or any(within(path,root) for root in SYSTEM_TREES) for path in resolved(value))
def maintenance_directory_problem(cfg,directory):
    path=lexical(directory)
    if system_path(path):return 'Maintenance directory %s is inside a system folder'%path
    roots=list(MAINTENANCE_ROOTS)+[cfg.get('stagingRoot') or '']+[posixpath.dirname(value) for value in cfg.get('composeFiles',[])]+([cfg['documentRoot']] if cfg.get('documentRoot') else [])
    if any(root and lexical(root)!='/' and within(path,lexical(root)) for root in roots):return None
    return "Maintenance directory %s is outside the app's staging root, project folders and web roots (/var/www, /srv, /usr/share/nginx)"%path
def warn(message):emit(warning=message)
def mount_lines(text=None,source='/proc/self/mountinfo'):
    if text is None:text=os.fsdecode(pathlib.Path(source).read_bytes())
    return [line.split(' ') for line in text.split('\n') if line]
def mount_name(value):return re.sub(r'\\([0-7]{3})',lambda m:chr(int(m[1],8)),value)
def mount_table(text=None):
    outside=host_mounts() if text is None else []
    try:lines=mount_lines(text)
    except OSError:raise ValueError('Cannot inspect Linux mount tables; capture is blocked')
    result=[]
    for fields in lines:
        try:
            divider=fields.index('-')
            if divider<6 or len(fields)<divider+4:raise ValueError()
            result.append({'id':fields[0],'parent':fields[1],'device':fields[2],'root':mount_name(fields[3]),'path':mount_name(fields[4]),'filesystem':fields[divider+1],'readOnly':'ro' in fields[5].split(',')})
        except (ValueError,IndexError):raise ValueError('Malformed Linux mount table; capture is blocked')
    if not result:raise ValueError('Empty Linux mount table; capture is blocked')
    return result+outside
def mounts_at(path,table):
    return sorted({m['path'] for m in table for form in resolved(path) if within(m['path'],form)})
def mounts_inside(path,table):
    return [mount for mount in mounts_at(path,table) if mount not in resolved(path)]
def local_only(path,table):
    covering=[m for m in reversed(table) if within(path,m['path'])];above=[m for m in covering if m['path']!='/'] or covering
    if not above or any(m['filesystem'] not in LOCAL_FILESYSTEMS for m in above):return False
    mount=visible_mount(path,table) or max(covering,key=lambda m:len(m['path']));inner=posixpath.normpath(posixpath.join(mount['root'],posixpath.relpath(path,mount['path'])))
    return not any(m is not mount and m['device']==mount['device'] and within(m['root'],inner) for m in table)
def volume_folder(record):
    value=record.get('Mountpoint');path=lexical(value) if isinstance(value,str) and value else ''
    if not path.startswith('/') and not os.path.isabs(path):raise ValueError('The volume has no folder on this server')
    return posixpath.dirname(path) if posixpath.basename(path)=='_data' else path

def visible_mount(path,table):
    covering=[m for m in table if within(path,m['path']) and (path.startswith('/') or m['path']!='/')];deepest=max((len(m['path']) for m in covering),default=0)
    last=next((m for m in reversed(covering) if len(m['path'])==deepest),None);known={m.get('id') for m in covering}
    bases=[m for m in covering if m.get('parent')==m.get('id') or m.get('parent') not in known]
    if len(bases)!=1 or any(m.get('parent') is None for m in covering):return last
    current=bases[0]
    for _ in covering:
        above=[m for m in covering if m is not current and m['parent']==current['id']]
        if not above:return current
        nearest=min(len(m['path']) for m in above);current=next(m for m in reversed(above) if len(m['path'])==nearest)
    return last
ON_DEMAND_DISK='%s is on a disk that mounts on demand. It can disconnect while a backup runs and the app is stopped, so DockNest does not copy it. Mount the disk permanently'
def mounted_on_demand(mount,table):
    return any(m['filesystem']=='autofs' and m['path']==mount['path'] for m in table)
def classify_source(source,table=None,excluded=()):
    table=mount_table() if table is None else table
    value=os.path.abspath(source)
    if os.path.realpath(value)!=value:raise ValueError('Source path contains a symbolic link; reviewed mapping required')
    mount=visible_mount(value,table)
    if not mount:raise ValueError('Source filesystem could not be classified')
    if mount['filesystem'] not in LOCAL_FILESYSTEMS:raise ValueError('Unsupported source filesystem: '+mount['filesystem']+'. NFS/CIFS/FUSE and unknown filesystems require an adapter.')
    if mounted_on_demand(mount,table):raise ValueError(ON_DEMAND_DISK%value+'.')
    if any(m['path']!=value and m['path'].startswith(value.rstrip('/')+'/') and not excluded_path(m['path'],excluded) for m in table):raise ValueError('Source contains a nested mount; reviewed capture adapter required')
    metadata=os.stat(value,follow_symlinks=False)
    result={'filesystem':mount['filesystem'],'mountId':mount['id'],'device':metadata.st_dev,'inode':metadata.st_ino,'path':value}
    if excluded:result['excludedPaths']=sorted(excluded)
    return result

def excluded_path(path,excluded):
    return any(path==entry or path.startswith(entry+'/') for entry in excluded)

def mount_exclusions(cfg,containers):
    declarations=cfg.get('mountExclusions',[])
    if declarations and not cfg.get('mountExclusionsConfirmed'):raise ValueError('Confirm excluded data is outside this backup and must be recovered separately')
    sources={m['Source'] for c in containers for m in c['Mounts']};result={}
    for item in declarations:
        source=item.get('source','');path=item.get('path','')
        if path==source and item.get('mode') in ('external','temporary'):continue
        if item.get('mode') is not None:raise ValueError('External storage and Temporary data are choices for a whole folder, not for a path inside one')
        if source not in sources or not re.fullmatch(r'/[a-zA-Z0-9_./-]+',path) or '..' in pathlib.PurePosixPath(path).parts or str(pathlib.PurePosixPath(path))!=path or not path.startswith(source.rstrip('/')+'/'):
            raise ValueError('Mount exclusions require a current selected source and an exact child path')
        if not isinstance(item.get('reason'),str) or not item['reason'].strip():raise ValueError('Every mount exclusion needs a recovery reason')
        if 'requiredForRestore' in item and not isinstance(item['requiredForRestore'],bool):raise ValueError('External restore requirement must be a boolean')
        if os.path.realpath(path)!=path:raise ValueError('Excluded paths cannot contain symbolic links')
        if path in result.get(source,[]):raise ValueError('Duplicate mount exclusion')
        result.setdefault(source,[]).append(path)
    for filename in cfg.get('composeFiles',[])+cfg.get('configFiles',[]):
        if any(excluded_path(filename,paths) for paths in result.values()):raise ValueError('Required configuration cannot be excluded')
    return {source:sorted(paths) for source,paths in whole_exclusions(cfg,containers,result).items()}

def scoped_classify(source,table,exclusions):
    paths=exclusions.get(source,[])
    return classify_source(source,table,paths) if paths else classify_source(source,table)

def exclude_options(source,excluded=(),guard=False):
    options=['--no-wildcards','--anchored',*('--exclude='+source.name+'/'+os.path.relpath(path,source) for path in excluded)] if excluded else []
    if guard:options+=['--no-wildcards','--no-anchored',*('--exclude='+name for name in PROTECTED_NAMES)]
    return options

def source_archive(source,target,excluded=(),snapshot=None,guard=False,folder_only=False):
    if snapshot is not None:
        command=source_archive_command(source,excluded,snapshot,guard);command[command.index('-cpf')+1]=str(target)
        run(command);return
    source=pathlib.Path(source)
    options=exclude_options(source,excluded,guard)
    if folder_only:options=['--no-recursion']
    run(['tar','--xattrs','--acls','--numeric-owner',*options,'-cpf',str(target),'-C',str(source.parent),'--',source.name])

def source_archive_command(source,excluded=(),snapshot=None,guard=False,folder_only=False):
    source=pathlib.Path(source)
    options=['--no-recursion'] if folder_only else exclude_options(source,excluded,guard)
    if snapshot is not None:options=['--listed-incremental='+str(snapshot),*options]
    return ['tar','--format=posix','--pax-option=delete=atime,delete=ctime,exthdr.name=%d/PaxHeaders/%f','--xattrs','--acls','--numeric-owner',*options,'-cpf','-','-C',str(source.parent),'--',source.name]
