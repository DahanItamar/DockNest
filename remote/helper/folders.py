# <build:header>
import sys,json,subprocess,os,time,uuid,pathlib,shutil,signal,urllib.request,urllib.error,urllib.parse,tarfile,re,http.client,threading,ssl,socket,shlex,hashlib,stat,tempfile,sqlite3,io,ipaddress,posixpath,errno
from .common import (
    SAFE_NAME, docker, emit, inspect)
from .paths import (
    LOCAL_FILESYSTEMS, PROTECTED_CONTENT, lexical, mount_exclusions, mount_table, protected_lexical,
    split_runtime_sockets, within)
from .backup import (
    image_looks_like_database)
from .discovery import (
    configuration_paths, manager_containers, project_folders, stack_managers)
# </build:header>
MOUNT_MODES=('external','temporary')
MODE_WORDS={'external':'External storage','temporary':'Temporary data'}
NETWORK_FILESYSTEMS={'nfs','nfs4','cifs','smb3','smbfs','ceph','glusterfs','9p','afs','lustre','beegfs','gfs2','ocfs2','autofs'}
LOCAL_FUSE={'fuse.mergerfs','fuse.ntfs-3g','fuse.unionfs','fuse.exfat','fuse.gvfsd-fuse','fuse.lxcfs'}
MEMORY_FILESYSTEMS={'tmpfs','ramfs'}
LINK_FILESYSTEMS=LOCAL_FILESYSTEMS|MEMORY_FILESYSTEMS|{'rootfs','squashfs','f2fs','jfs','bcachefs','vfat','exfat','ntfs3'}
TEMPORARY_NAMES={'cache','caches','.cache','tmp','temp','.tmp','transcode','transcodes','transcoding'}
PROBE_SECONDS=5
class Undecided(dict):pass
def network_filesystem(kind):
    return kind in NETWORK_FILESYSTEMS or kind.startswith('fuse.') and kind not in LOCAL_FUSE
def nearest_mounts(path,table):
    covering=[m for m in table if within(path,m['path'])]
    longest=max((len(m['path']) for m in covering),default=0)
    return covering,[m for m in covering if len(m['path'])==longest]
def filesystem_kind(path,table):
    covering,nearest=nearest_mounts(path,table)
    if not nearest:return None
    kinds=[m['filesystem'] for m in nearest];kind=next((k for k in reversed(kinds) if k not in LOCAL_FILESYSTEMS),kinds[-1])
    return 'autofs' if kind not in LOCAL_FILESYSTEMS and any(m['filesystem']=='autofs' for m in covering) else kind
def follow_links(value,table):
    pending=[part for part in lexical(value).split('/') if part];done='';hops=0
    while pending:
        part=pending.pop(0)
        if part in ('','.'):continue
        if part=='..':done=posixpath.dirname(done).rstrip('/');continue
        current=done+'/'+part
        if any(m['filesystem'] not in LINK_FILESYSTEMS for m in nearest_mounts(current,table)[1]):return posixpath.normpath('/'.join([current,*pending]))
        try:target=os.readlink(current)
        except (OSError,ValueError):done=current;continue
        hops+=1
        if hops>40:raise ValueError('The folder %s goes through too many links'%value)
        if target.startswith('/'):done=''
        pending=target.replace(os.sep,'/').split('/')+pending
    return done or '/'
def folder_forms(source,table):
    return list(dict.fromkeys([lexical(source),follow_links(source,table)]))
def uncopied_kind(source,table):
    for form in folder_forms(source,table):
        nearest=nearest_mounts(form,table)[1]
        if nearest and nearest[0]['filesystem'] not in LOCAL_FILESYSTEMS:return filesystem_kind(form,table)
    return None
def folder_kind(source,table):
    return uncopied_kind(source,table) or filesystem_kind(follow_links(source,table),table)
def whole_folders(cfg):
    return {item['source']:item for item in cfg.get('mountExclusions') or [] if isinstance(item,dict) and isinstance(item.get('source'),str) and item.get('path')==item['source'] and item.get('mode') in MOUNT_MODES}
def quiet_folders(cfg):
    chosen=whole_folders(cfg)
    if not chosen:return []
    table=mount_table()
    return list(dict.fromkeys(form for source in chosen for form in folder_forms(source,table)))
def left_out(source,exclusions):
    return source in (exclusions or {}).get(source,())
def any_left_out(exclusions):
    return any(source in paths for source,paths in (exclusions or {}).items())
def copied(containers,exclusions):
    if not any_left_out(exclusions):return containers
    return [{**c,'Mounts':[m for m in c.get('Mounts') or [] if not left_out(m.get('Source'),exclusions)]} for c in containers]
def folder_destinations(source,containers):
    return sorted(({'container':c.get('Name','').lstrip('/'),'destination':m.get('Destination')} for c in containers for m in c.get('Mounts') or [] if m.get('Source')==source),key=lambda item:(item['container'],str(item['destination'])))
def folder_confirmation(source,containers,table):
    return {'filesystem':folder_kind(source,table),'destinations':folder_destinations(source,containers)}
def confirmation_problem(item,containers,table):
    source=item['source'];places=folder_destinations(source,containers);again='Open the app settings, check Folders and choose again.'
    if not places:return 'The app no longer uses the folder %s. %s'%(source,again)
    saved=item.get('confirmed')
    if not isinstance(saved,dict) or not isinstance(saved.get('filesystem'),str) or not isinstance(saved.get('destinations'),list):return 'The choice for the folder %s is not confirmed. %s'%(source,again)
    kind=folder_kind(source,table)
    if saved['filesystem']!=kind:return 'The folder %s changed after you chose %s for it: its storage was %s and is now %s. Check that the storage is connected. %s'%(source,MODE_WORDS[item['mode']],saved['filesystem'],kind,again)
    known=[(place.get('container'),place.get('destination')) for place in saved['destinations'] if isinstance(place,dict)]
    if sorted(known,key=str)!=sorted(((place['container'],place['destination']) for place in places),key=str):return 'The folder %s changed after you chose %s for it: it is now used at another place in the app. %s'%(source,MODE_WORDS[item['mode']],again)
    return None
def database_containers(cfg,containers):
    declared={item.get('container'):item.get('engine') for item in cfg.get('services') or [] if isinstance(item,dict)}
    return {c['Id'] for c in containers if any(declared.get(ref) not in (None,'auto','generic') for ref in (c['Id'],c.get('Name','').lstrip('/'))) or image_looks_like_database((c.get('Config') or {}).get('Image'))}
def folders_overlap(first,second):
    return any(within(a,b) or within(b,a) for a in first for b in second)
def sqlite_folder(filename,c):
    mounts=[m for m in c.get('Mounts') or [] if isinstance(m.get('Destination'),str) and within(filename,m['Destination'])]
    if not mounts:return None,None
    mount=max(mounts,key=lambda m:len(m['Destination']))
    return mount,posixpath.normpath(posixpath.join(lexical(mount['Source']),posixpath.relpath(filename,mount['Destination'])))
def holds_sqlite(source,forms,cfg,containers):
    declared={ref:item for item in cfg.get('services') or [] if isinstance(item,dict) for ref in [item.get('container')]}
    for c in containers:
        service=declared.get(c['Id']) or declared.get(c.get('Name','').lstrip('/')) or {}
        for filename in service.get('sqliteFiles') or []:
            mount,path=sqlite_folder(filename,c)
            if mount and any(within(path,form) and (mount['Source']==source or not within(lexical(mount['Source']),form)) for form in forms):return True
    return False
def folder_lock(source,cfg,containers,table,databases,exclusions=()):
    forms=folder_forms(source,table)
    if any(form.startswith(('/proc','/sys','/dev','/run')) or form.endswith('docker.sock') for form in forms):return 'System folder, cannot be left out'
    if any(protected_lexical(form) or any(within(item,form) for item in PROTECTED_CONTENT) for form in forms):return 'Holds passwords, system files or keys, cannot be left out here'
    if re.search(r'[\x00-\x1f\x7f]',source):return 'The folder name has characters DockNest cannot save'
    if any(within(path,form) for filename in list(cfg.get('composeFiles') or [])+list(cfg.get('configFiles') or []) for path in folder_forms(filename,table) for form in forms):return 'Compose or configuration files, required'
    if holds_sqlite(source,forms,cfg,containers):return 'SQLite database, required'
    if any(folders_overlap(forms,folder_forms(m['Source'],table)) for c in containers if c['Id'] in databases for m in c.get('Mounts') or [] if m.get('Source')):return 'Database data, required'
    twin=next((m['Source'] for c in containers for m in c.get('Mounts') or [] if m.get('Source') and m['Source']!=source and m['Source'] not in exclusions and set(forms)&set(folder_forms(m['Source'],table))),None)
    return 'Same folder as %s, which is included'%twin if twin else None
def refused_folder(source,reason):
    return 'The folder %s cannot be left out of backups: %s.'%(source,reason)
def whole_exclusions(cfg,containers,result):
    chosen=[item for item in cfg.get('mountExclusions') or [] if item.get('path')==item.get('source')]
    if not chosen:return result
    table=mount_table();databases=database_containers(cfg,containers);sources={item['source'] for item in chosen}
    for item in chosen:
        source=item['source']
        if isinstance(item,Undecided):result[source]=[source];continue
        if source in result:raise ValueError('The folder %s has more than one choice. Open the app settings, check Folders and choose again.'%source)
        if item.get('requiredForRestore') not in (None,item['mode']=='external'):raise ValueError('External storage must be attached again on a restore, and temporary data starts empty')
        problem=confirmation_problem(item,containers,table)
        if problem:raise ValueError(problem)
        reason=folder_lock(source,cfg,containers,table,databases,sources)
        if reason:raise ValueError(refused_folder(source,reason))
        result[source]=[source]
    for parent in {m['Source'] for c in containers for m in c.get('Mounts') or [] if m.get('Source')}-sources:
        for source in sorted(sources):
            for form in folder_forms(source,table):
                if form!=parent and within(form,parent) and not any(within(form,path) for path in result.get(parent,[])):result.setdefault(parent,[]).append(form)
    return result
def refuse_database_folders(cfg,containers,services):
    chosen=[item for item in cfg.get('mountExclusions') or [] if item.get('path')==item.get('source') and not isinstance(item,Undecided)]
    databases={s['container'] for s in services if s['engine']!='generic'}
    if not chosen or not databases:return
    table=mount_table()
    for item in chosen:
        if any(folders_overlap(folder_forms(item['source'],table),folder_forms(m['Source'],table)) for c in containers if c['Id'] in databases for m in c['Mounts']):raise ValueError(refused_folder(item['source'],'Database data, required'))
def undecided_message(source,kind,reason=None):
    start='Network folder %s (%s)'%(source,kind) if network_filesystem(kind) else 'The folder %s (%s)'%(source,kind)
    if reason:return '%s cannot be copied from there and cannot be left out: %s. Move it to a local disk of this server.'%(start,reason)
    return '%s needs a choice, because DockNest does not copy it. Open the app settings, go to Folders and choose what backups do with it: External storage or Temporary data.'%start
def volume_has_options(m):
    if m.get('Type')!='volume':return False
    volume=json.loads(docker('volume','inspect',m['Name']))[0]
    return volume.get('Driver')!='local' or bool(volume.get('Options'))
def settle_folders(cfg,containers):
    table=mount_table();chosen=whole_folders(cfg);databases=database_containers(cfg,containers);pending=[]
    for source,item in chosen.items():
        problem=confirmation_problem(item,containers,table)
        if not problem:
            reason=folder_lock(source,cfg,containers,table,databases,chosen);problem=refused_folder(source,reason) if reason else None
        if problem:pending.append({'source':source,'state':'changed','message':problem})
    for c in containers:
        for m in c.get('Mounts') or []:
            source=m.get('Source')
            if not source or source in chosen or any(item['source']==source for item in pending):continue
            kind=uncopied_kind(source,table)
            if kind is None or volume_has_options(m):continue
            pending.append({'source':source,'state':'undecided','network':network_filesystem(kind),'message':undecided_message(source,kind,folder_lock(source,cfg,containers,table,databases,chosen))})
    if not pending:return cfg,[]
    waiting={item['source'] for item in pending};used={m.get('Source') for c in containers for m in c.get('Mounts') or []};declared=cfg.get('mountExclusions') or []
    settled=[item for item in declared if item.get('source') not in waiting]+[Undecided(source=source,path=source,mode='external',reason='Waiting for a choice') for source in sorted(waiting&used)]
    return {**cfg,'mountExclusions':settled,'mountExclusionsConfirmed':bool(cfg.get('mountExclusionsConfirmed')) or not declared},pending
def folder_checks(cfg,pending):
    result=[]
    for name,items in (('Network folders',[i for i in pending if i['state']=='undecided' and i['network']]),('Folders that need a choice',[i for i in pending if i['state']=='undecided' and not i['network']]),('Folders left out of backups',[i for i in pending if i['state']=='changed'])):
        if items:result.append({'name':name,'ok':False,'message':' '.join(i['message'] for i in items),'folders':[i['source'] for i in items]})
    if any(i['state']=='changed' for i in pending):return result
    waiting={i['source'] for i in pending};chosen={mode:[source for source,item in whole_folders(cfg).items() if item['mode']==mode and source not in waiting] for mode in MOUNT_MODES}
    if any(chosen.values()):result.append({'name':'Folders left out of backups','ok':True,'required':False,'message':' '.join('%s: %s.'%(MODE_WORDS[mode],', '.join(sources)) for mode,sources in chosen.items() if sources),'folders':[source for sources in chosen.values() for source in sources]})
    return result
def suggested_choice(source,kind,uncopied):
    if kind in MEMORY_FILESYSTEMS:return 'temporary'
    if uncopied or network_filesystem(kind or ''):return 'external'
    path=lexical(source)
    if any(within(path,root) for root in ('/tmp','/var/tmp')) or posixpath.basename(path).lower() in TEMPORARY_NAMES:return 'temporary'
    return 'include'
def mount_choices(cfg,containers,databases=None):
    if cfg.get('kind')=='static':return []
    containers,_=split_runtime_sockets(containers);table=mount_table();chosen=whole_folders(cfg);result={}
    databases=database_containers(cfg,containers)|set(databases or ())
    for c in containers:
        for m in c.get('Mounts') or []:
            source=m.get('Source')
            if not isinstance(source,str) or not source.startswith('/') or source in result:continue
            kind=folder_kind(source,table);uncopied=uncopied_kind(source,table);item=chosen.get(source)
            options=volume_has_options(m)
            reason='This kind of mount cannot be left out' if m.get('Type') not in ('bind','volume') else 'Docker volume with driver options, not supported' if options else folder_lock(source,cfg,containers,table,databases,chosen)
            changed=confirmation_problem(item,containers,table) if item else None
            suggestion='include' if reason and not uncopied else None if reason else suggested_choice(source,kind,uncopied)
            result[source]={'source':source,'type':m.get('Type'),**({'name':m.get('Name')} if m.get('Type')=='volume' else {}),
                'destinations':[{'container':o.get('Name','').lstrip('/'),'destination':n.get('Destination'),'readOnly':not n.get('RW',True)} for o in containers for n in o.get('Mounts') or [] if n.get('Source')==source],
                'filesystem':kind,'network':network_filesystem(uncopied or kind or ''),
                'choice':item['mode'] if item else None if uncopied or options else 'include','suggestedChoice':suggestion,
                'canInclude':not uncopied and not options,'canExclude':reason is None,'reason':reason,
                'excludedInside':sorted(i['path'] for i in cfg.get('mountExclusions') or [] if i.get('source')==source and i.get('path')!=source),
                'changed':changed,'confirm':folder_confirmation(source,containers,table)}
    return list(result.values())
def list_folders(req):
    names=req.get('containers')
    if not isinstance(names,list) or not 1<=len(names)<=30 or not all(isinstance(name,str) and SAFE_NAME.fullmatch(name) for name in names):raise ValueError('Name 1 to 30 containers.')
    try:containers=inspect(list(dict.fromkeys(names)))
    except subprocess.CalledProcessError:raise ValueError('A container was not found on this server. Scan again.')
    cfg=dict(req.get('config') or {});managers=stack_managers(manager_containers()) if any(project_folders(c) for c in containers) else []
    for c in containers:
        found=configuration_paths(c,managers)
        for key in ('composeFiles','configFiles'):cfg[key]=list(dict.fromkeys([*(cfg.get(key) or []),*(found.get(key) or [])]))
    emit(result={'folders':mount_choices(cfg,containers)})
def probe_folder(path,seconds=PROBE_SECONDS):
    try:process=subprocess.Popen(['stat','-c','%F|%u|%g|%a','--',str(path)],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,env={**os.environ,'LC_ALL':'C'})
    except OSError:return None
    try:text=process.communicate(timeout=seconds)[0].decode(errors='replace').strip()
    except subprocess.TimeoutExpired:
        process.kill();return {'type':'timeout'}
    match=re.fullmatch(r'(directory|regular file|regular empty file)\|(\d+)\|(\d+)\|([0-7]{1,5})',text)
    return {'type':'folder' if match[1]=='directory' else 'file','uid':int(match[2]),'gid':int(match[3]),'mode':int(match[4],8)&0o1777} if match else None
def default_folder(source,containers):
    users={str((c.get('Config') or {}).get('User') or '0') for c in containers if any(m.get('Source')==source for m in c.get('Mounts') or [])}
    match=re.fullmatch(r'(\d{1,9})(?::(\d{1,9}))?',next(iter(users),'0')) if len(users)<=1 else None
    if match:return {'type':'folder','uid':int(match[1]),'gid':int(match[2] or 0),'mode':0o755}
    return {'type':'folder','uid':0,'gid':0,'mode':0o755 if users=={'root'} else 0o1777}
def exclusion_records(cfg,containers=None):
    chosen=whole_folders(cfg)
    if not chosen:return cfg.get('mountExclusions',[])
    records=[]
    for item in cfg['mountExclusions']:
        if item.get('source') not in chosen or item['path']!=item['source']:records.append(item);continue
        record={**item,'requiredForRestore':item['mode']=='external'}
        if containers is not None:
            mount=next(m for c in containers for m in c['Mounts'] if m['Source']==item['source']);record['mountType']=mount['Type']
            if mount['Type']=='volume':record['name']=mount['Name']
            found=probe_folder(item['source'])
            if found and found['type']=='timeout':found=None
            if item['mode']=='temporary':record['folder']=found or default_folder(item['source'],containers)
            elif found:record['folder']={'type':found['type']}
        records.append(record)
    return records
def manifest_folders(manifest):
    records=manifest.get('excludedPaths') or ((manifest.get('backupPlan') or {}).get('coverage') or {}).get('excludedPaths') or []
    if not isinstance(records,list):return {}
    return whole_folders({'mountExclusions':records})
def folder_record(item):
    folder=item.get('folder') if isinstance(item.get('folder'),dict) else {}
    values=[folder.get(key,default) for key,default in (('uid',0),('gid',0),('mode',0o755))]
    if folder.get('type','folder') not in ('folder','file') or any(isinstance(v,bool) or not isinstance(v,int) or not 0<=v<2**32 for v in values):raise ValueError('The backup lists a left-out folder DockNest cannot read')
    return folder.get('type','folder'),values[0],values[1],values[2]&0o1777
def plain_folder(path):
    try:return stat.S_ISDIR(os.lstat(path).st_mode)
    except FileNotFoundError:return None
def folder_inside(root,relative):
    current=pathlib.Path(root)
    for part in pathlib.PurePosixPath(relative).parts:
        if part in ('','.','..','/'):raise ValueError('The backup lists a left-out folder DockNest cannot read')
        found=plain_folder(current)
        if not found:raise ValueError('A left-out folder of this backup is inside a folder that is a link or a file now')
        current=current/part
        if plain_folder(current) is None:current.mkdir(mode=0o755)
    if not plain_folder(current):raise ValueError('A left-out folder of this backup is inside a folder that is a link or a file now')
    return current
def make_empty(path,item):
    kind,uid,gid,mode=folder_record(item);path=pathlib.Path(path)
    if kind=='file':os.close(os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600))
    else:path.mkdir(mode=0o700)
    if hasattr(os,'chown'):os.chown(path,uid,gid)
    os.chmod(path,mode);return path
def nearest_copy(source,sources):
    held=[(key,path) for key,path in sources.items() if key[1]!=source and within(lexical(source),lexical(key[1]))]
    return max(held,key=lambda item:len(item[0][1])) if held else None
def place_left_out(manifest,sources,root):
    folders=manifest_folders(manifest);nested=[]
    if not folders:return nested
    kept=dict(sources)
    for i,c in enumerate(manifest['containers']):
        for j,m in enumerate(c['Mounts']):
            item=folders.get(m['Source']);key=(m['Type'],m['Source'])
            if item is None or key in sources:continue
            holder=nearest_copy(m['Source'],kept);relative=posixpath.relpath(lexical(m['Source']),lexical(holder[0][1])) if holder else None
            if item['mode']=='external':
                if holder and folder_record(item)[0]=='folder':folder_inside(holder[1],relative)
                continue
            if holder:
                parent=posixpath.dirname(relative);place=(folder_inside(holder[1],parent) if parent else pathlib.Path(holder[1]))/posixpath.basename(relative)
                if not plain_folder(place.parent):raise ValueError('A left-out folder of this backup is inside a folder that is a link or a file now')
                if os.path.lexists(place):raise ValueError('The backup holds data at the temporary folder %s'%m['Source'])
                sources[key]=make_empty(place,item);nested.append(sources[key]);continue
            directory=pathlib.Path(root)/('temporary-%d-%d'%(i,j));directory.mkdir(mode=0o700)
            sources[key]=make_empty(directory/(pathlib.PurePosixPath(m['Source']).name or 'root'),item)
    return nested
def external_missing(items):
    return 'External storage is not connected: %s. This backup does not hold it. Mount it read-only on the restore server under /var/lib/docker-backup-manager/external-restore, then add it to the restore plan.'%', '.join(items)
def folder_empty(path):
    with os.scandir(path) as items:return next(items,None) is None
def folder_places(source,manifest):
    places=[];folders=manifest_folders(manifest)
    for c in manifest.get('containers') or []:
        direct=[m['Destination'] for m in c['Mounts'] if m['Source']==source];own={m['Destination'] for m in c['Mounts']}
        inside=[posixpath.normpath(posixpath.join(m['Destination'],posixpath.relpath(lexical(source),lexical(m['Source'])))) for m in c['Mounts'] if m['Source'] not in folders and within(lexical(source),lexical(m['Source']))]
        places+=[{'container':c['Id'],'destination':d} for d in dict.fromkeys([*direct,*(d for d in inside if d not in own)])]
    return places
