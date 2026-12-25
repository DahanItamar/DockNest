# <build:header>
import sys,json,subprocess,os,time,uuid,pathlib,shutil,signal,urllib.request,urllib.error,urllib.parse,tarfile,re,http.client,threading,ssl,socket,shlex,hashlib,stat,tempfile,sqlite3,io,ipaddress,posixpath,errno
from .common import (
    HOST_FOLDERS, SAFE_NAME, docker, emit, inspect)
from .runtime import (
    current_runtime, host_id_map)
from .paths import (
    LOCAL_FILESYSTEMS, ON_DEMAND_DISK, PROTECTED_CONTENT, lexical, mount_exclusions, mount_table, mounted_on_demand, protected_lexical, visible_mount,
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
CAPTURE_SECONDS=30
SQLITE_ENDINGS=('.db','.db3','.sqlite','.sqlite3')
SQLITE_DEPTH=2
SQLITE_ENTRIES=4000
SQLITE_SECONDS=2
FRESH_STAT='if stat -f / >/dev/null 2>&1; then stat -f -- "$2" >/dev/null 2>&1 || exit 1; elif [ -n "$3" ] && [ -d "$2" ]; then set -- "$1" "$2/."; fi; if stat --cached=never -c %F / >/dev/null 2>&1; then exec stat -L --cached=never -c "$1" -- "$2"; else exec stat -L -c "$1" -- "$2"; fi'
FOLDER_MODES={'folder':0o3777,'file':0o777}
class Undecided(dict):pass
def use_host_folders(req):
    global HOST_FOLDERS
    given=req.get('hostFolders');HOST_FOLDERS={}
    if not isinstance(given,dict) or not isinstance(given.get('folders'),list):return
    table=mount_table(str(given.get('mountinfo') or ''));found={}
    for item in given['folders']:
        source=item.get('source') if isinstance(item,dict) else None
        if not isinstance(source,str) or not source.startswith('/'):continue
        real=item.get('real') if isinstance(item.get('real'),str) and item['real'].startswith('/') else lexical(source)
        found[lexical(source)]={'real':lexical(real),'probe':{'type':'timeout'} if item.get('silent') else read_probe(str(item.get('stat') or '')),
            'mounts':[{'id':'host:'+form,'device':'','root':'/','path':form,'filesystem':kind,'readOnly':False} for form in dict.fromkeys([lexical(source),lexical(real)]) for kind in [filesystem_kind(form,table)] if kind]}
    HOST_FOLDERS=found
def host_mounts():
    return [mount for item in HOST_FOLDERS.values() for mount in item['mounts']]
def network_filesystem(kind):
    return kind in NETWORK_FILESYSTEMS or kind.startswith('fuse.') and kind not in LOCAL_FUSE
def filesystem_kind(path,table):
    mount=visible_mount(path,table);kind=mount['filesystem'] if mount else None
    return 'autofs' if mount and kind not in LOCAL_FILESYSTEMS and any(m['filesystem']=='autofs' and within(path,m['path']) for m in table) else kind
def follow_links(value,table):
    if lexical(value) in HOST_FOLDERS:return HOST_FOLDERS[lexical(value)]['real']
    pending=[part for part in lexical(value).split('/') if part];done='';hops=0
    while pending:
        part=pending.pop(0)
        if part in ('','.'):continue
        if part=='..':done=posixpath.dirname(done).rstrip('/');continue
        current=done+'/'+part
        if (visible_mount(current,table) or {'filesystem':'overlay'})['filesystem'] not in LINK_FILESYSTEMS:return posixpath.normpath('/'.join([current,*pending]))
        try:target=os.readlink(current)
        except (OSError,ValueError):done=current;continue
        hops+=1
        if hops>40:return lexical(value)
        if target.startswith('/'):done=''
        pending=target.replace(os.sep,'/').split('/')+pending
    return done or '/'
def folder_forms(source,table):
    return list(dict.fromkeys([lexical(source),follow_links(source,table)]))
def uncopied_kind(source,table):
    for form in folder_forms(source,table):
        mount=visible_mount(form,table)
        if mount and mount['filesystem'] not in LOCAL_FILESYSTEMS:return filesystem_kind(form,table)
    return None
def folder_kind(source,table):
    return uncopied_kind(source,table) or filesystem_kind(follow_links(source,table),table)
def demand_disk(source,table):
    return lexical(source) not in HOST_FOLDERS and any(mount and mount['filesystem'] in LOCAL_FILESYSTEMS and mounted_on_demand(mount,table) for form in folder_forms(source,table) for mount in [visible_mount(form,table)])
def refused_kind(source,table):
    return uncopied_kind(source,table) or (folder_kind(source,table) if demand_disk(source,table) else None)
def sleeping_folders(sources,table):
    if not any(m['filesystem']=='autofs' for m in table):return []
    return [source for source in dict.fromkeys(sources) if lexical(source) not in HOST_FOLDERS and any((visible_mount(form,table) or {}).get('filesystem')=='autofs' for form in folder_forms(source,table))]
def wake_folders(containers,seconds=PROBE_SECONDS):
    try:table=mount_table()
    except ValueError:return
    asleep=sleeping_folders([m['Source'] for c in containers for m in c.get('Mounts') or [] if isinstance(m.get('Source'),str) and m['Source'].startswith('/')],table)
    if asleep and seconds:probe_folders(asleep,seconds,True)
def whole_folders(cfg):
    return {item['source']:item for item in cfg.get('mountExclusions') or [] if isinstance(item,dict) and isinstance(item.get('source'),str) and item.get('path')==item['source'] and item.get('mode') in MOUNT_MODES}
def quiet_folders(cfg):
    chosen=whole_folders(cfg)
    if not chosen:return []
    table=mount_table()
    return list(dict.fromkeys(form for source in chosen for form in folder_forms(source,table)))
def network_mounts():
    try:table=mount_table();return [m['path'] for m in table if network_filesystem(m['filesystem']) and visible_mount(m['path'],table) is m]
    except ValueError:return []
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
    if any(folders_overlap(forms,folder_forms(m['Source'],table)) for c in containers if c['Id'] in databases for m in c.get('Mounts') or [] if m.get('Source')):return 'Used by a database, required'
    included=[m['Source'] for c in containers for m in c.get('Mounts') or [] if m.get('Source') and m['Source']!=source and m['Source'] not in exclusions]
    twin=next((other for other in included if set(forms)&set(folder_forms(other,table))),None)
    if twin:return 'Same folder as %s, which is included'%twin
    linked=next((other for other in included for form in forms[1:] if within(form,lexical(other)) and not named_folder(form,source,other,cfg)),None)
    return 'Link to %s inside the folder %s, which is included'%(forms[1],linked) if linked else None
def named_folder(form,source,parent,cfg):
    return any(within(form,item['path']) for item in cfg.get('mountExclusions') or [] if isinstance(item,dict) and isinstance(item.get('path'),str) and item['path']!=source and item.get('source') in (parent,item['path']))
def included_inside(source,containers,table,exclusions):
    forms=folder_forms(source,table)
    return sorted({m['Source'] for c in containers for m in c.get('Mounts') or [] if m.get('Source') and m['Source']!=source and m['Source'] not in exclusions and any(within(inner,form) for inner in folder_forms(m['Source'],table) for form in forms)})
def temporary_lock(source,containers,table,exclusions):
    inside=included_inside(source,containers,table,exclusions)
    return 'It holds %s, which is included, so it cannot start empty. Choose External storage for it, or leave out the folder inside too'%', '.join(inside) if inside else None
def choice_lock(item,cfg,containers,table,databases,exclusions):
    return folder_lock(item['source'],cfg,containers,table,databases,exclusions) or (temporary_lock(item['source'],containers,table,exclusions) if item['mode']=='temporary' else None)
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
        reason=choice_lock(item,cfg,containers,table,databases,sources)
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
        if any(folders_overlap(folder_forms(item['source'],table),folder_forms(m['Source'],table)) for c in containers if c['Id'] in databases for m in c['Mounts']):raise ValueError(refused_folder(item['source'],'Used by a database, required'))
def undecided_message(source,kind,reason=None,demand=False):
    if demand:return '%s%s'%(ON_DEMAND_DISK%source,'.' if reason else ', or open the app settings, go to Folders and choose External storage or Temporary data.')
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
            reason=choice_lock(item,cfg,containers,table,databases,chosen);problem=refused_folder(source,reason) if reason else None
        if problem:pending.append({'source':source,'state':'changed','message':problem})
    for c in containers:
        for m in c.get('Mounts') or []:
            source=m.get('Source')
            if not source or source in chosen or any(item['source']==source for item in pending):continue
            kind=refused_kind(source,table)
            if kind is None or volume_has_options(m):continue
            pending.append({'source':source,'state':'undecided','network':network_filesystem(kind),'message':undecided_message(source,kind,folder_lock(source,cfg,containers,table,databases,chosen),demand_disk(source,table))})
    if not pending:return cfg,[]
    waiting={item['source'] for item in pending};used={m.get('Source') for c in containers for m in c.get('Mounts') or []};declared=cfg.get('mountExclusions') or []
    settled=[item for item in declared if item.get('source') not in waiting]+[Undecided(source=source,path=source,mode='external',reason='Waiting for a choice') for source in sorted(waiting&used)]
    return {**cfg,'mountExclusions':settled,'mountExclusionsConfirmed':bool(cfg.get('mountExclusionsConfirmed')) or not declared},pending
def folder_checks(cfg,pending):
    result=[]
    for name,items in (('Network folders',[i for i in pending if i['state']=='undecided' and i['network']]),('Folders that need a choice',[i for i in pending if i['state']=='undecided' and not i['network']]),('Folders left out of backups',[i for i in pending if i['state']=='changed'])):
        if items:result.append({'name':name,'ok':False,'message':' '.join(i['message'] for i in items),'folders':[i['source'] for i in items]})
    if any(i['state']=='changed' for i in pending):return result
    _,problems=left_out_storage(cfg)
    if problems:result.append({'name':'Folders left out of backups','ok':False,'message':' '.join(problems),'folders':list(whole_folders(cfg))});return result
    waiting={i['source'] for i in pending};chosen={mode:[source for source,item in whole_folders(cfg).items() if item['mode']==mode and source not in waiting] for mode in MOUNT_MODES}
    if any(chosen.values()):result.append({'name':'Folders left out of backups','ok':True,'required':False,'message':' '.join('%s: %s.'%(MODE_WORDS[mode],', '.join(sources)) for mode,sources in chosen.items() if sources),'folders':[source for sources in chosen.values() for source in sources]})
    return result
def suggested_choice(source,kind,uncopied):
    if kind in MEMORY_FILESYSTEMS:return 'temporary'
    if uncopied or network_filesystem(kind or ''):return 'external'
    path=lexical(source)
    if any(within(path,root) for root in ('/tmp','/var/tmp')) or posixpath.basename(path).lower() in TEMPORARY_NAMES:return 'temporary'
    return 'include'
def sqlite_header(path):
    try:
        fd=os.open(path,os.O_RDONLY|getattr(os,'O_NOFOLLOW',0)|getattr(os,'O_NONBLOCK',0)|getattr(os,'O_BINARY',0))
        try:return stat.S_ISREG(os.fstat(fd).st_mode) and os.read(fd,16)==b'SQLite format 3\x00'
        finally:os.close(fd)
    except OSError:return False
def sqlite_budget():
    return {'entries':SQLITE_ENTRIES,'until':time.monotonic()+SQLITE_SECONDS}
def sqlite_inside(source,table,budget):
    if uncopied_kind(source,table):return None
    top=lexical(source) if lexical(source) in HOST_FOLDERS else follow_links(source,table);mounted={m['path'] for m in table};waiting=[(top,0)]
    if top.lower().endswith(SQLITE_ENDINGS) and sqlite_header(top):return top
    while waiting:
        folder,depth=waiting.pop(0)
        try:
            with os.scandir(folder) as entries:
                for entry in entries:
                    budget['entries']-=1;place=folder.rstrip('/')+'/'+entry.name
                    if budget['entries']<0 or time.monotonic()>budget['until']:return None
                    if entry.is_symlink() or place in mounted:continue
                    if entry.is_dir(follow_symlinks=False):
                        if depth<SQLITE_DEPTH:waiting.append((place,depth+1))
                    elif entry.name.lower().endswith(SQLITE_ENDINGS) and sqlite_header(place):return place
        except OSError:continue
    return None
def sqlite_files(sources,table):
    total=sqlite_budget();found={}
    for index,source in enumerate(sources):
        share=len(sources)-index;now=time.monotonic();entries=total['entries']//share;budget={'entries':entries,'until':now+(total['until']-now)/share}
        found[source]=sqlite_inside(source,table,budget);total['entries']-=entries-max(0,budget['entries'])
    return {source:filename for source,filename in found.items() if filename}
def sqlite_check(folders):
    found=[item['source'] for item in folders or [] if item['choice'] in MOUNT_MODES and item.get('sqliteFile')]
    return [{'name':'SQLite databases in left-out folders','ok':False,'required':False,'message':'Backups do not hold the SQLite database in %s, because the folder is left out. If the app needs it, choose Include for that folder.'%', '.join(found)}] if found else []
def mount_choices(cfg,containers,databases=None,left_out_only=False):
    if cfg.get('kind')=='static':return []
    containers,_=split_runtime_sockets(containers);table=mount_table();chosen=whole_folders(cfg);result={};looked={True:[],False:[]}
    databases=database_containers(cfg,containers)|set(databases or ())
    for c in containers:
        for m in c.get('Mounts') or []:
            source=m.get('Source')
            if not isinstance(source,str) or not source.startswith('/') or source in result:continue
            kind=folder_kind(source,table);uncopied=refused_kind(source,table);item=chosen.get(source)
            options=volume_has_options(m)
            reason='This kind of mount cannot be left out' if m.get('Type') not in ('bind','volume') else 'Docker volume with driver options, not supported' if options else folder_lock(source,cfg,containers,table,databases,chosen)
            changed=confirmation_problem(item,containers,table) if item else None
            suggestion='include' if reason and not uncopied else None if reason else suggested_choice(source,kind,uncopied)
            result[source]={'source':source,'type':m.get('Type'),**({'name':m.get('Name')} if m.get('Type')=='volume' else {}),
                'destinations':[{'container':o.get('Name','').lstrip('/'),'destination':n.get('Destination'),'readOnly':not n.get('RW',True)} for o in containers for n in o.get('Mounts') or [] if n.get('Source')==source],
                'filesystem':kind,'network':network_filesystem(uncopied or kind or ''),
                'choice':item['mode'] if item else None if uncopied or options else 'include','suggestedChoice':suggestion,
                'canInclude':not uncopied and not options,'canExclude':reason is None,'reason':reason,
                'foldersInside':included_inside(source,containers,table,()),
                'excludedInside':sorted(i['path'] for i in cfg.get('mountExclusions') or [] if i.get('source')==source and i.get('path')!=source),
                'changed':changed,'confirm':folder_confirmation(source,containers,table)}
            if not reason and not uncopied_kind(source,table):looked[item is not None].append(source)
    for sources in (looked[True],[] if left_out_only else looked[False]):
        for source,filename in sqlite_files(sources,table).items():result[source]['sqliteFile']=filename
    return list(result.values())
def list_folders(req):
    names=req.get('containers')
    if not isinstance(names,list) or not 1<=len(names)<=30 or not all(isinstance(name,str) and SAFE_NAME.fullmatch(name) for name in names):raise ValueError('Name 1 to 30 containers.')
    try:containers=inspect(list(dict.fromkeys(names)))
    except subprocess.CalledProcessError:raise ValueError('A container was not found on this server. Scan again.')
    wake_folders(split_runtime_sockets(containers)[0]);cfg=dict(req.get('config') or {});managers=stack_managers(manager_containers()) if any(project_folders(c) for c in containers) else []
    for c in containers:
        found=configuration_paths(c,managers)
        for key in ('composeFiles','configFiles'):cfg[key]=list(dict.fromkeys([*(cfg.get(key) or []),*(found.get(key) or [])]))
    emit(result={'folders':mount_choices(cfg,containers)})
def read_probe(text):
    match=re.fullmatch(r'([a-z -]+)\|(\d+)\|(\d+)\|([0-7]{1,5})',text)
    if not match:return None
    kind={'directory':'folder','regular file':'file','regular empty file':'file'}.get(match[1],'other')
    return {'type':kind,'uid':int(match[2]),'gid':int(match[3]),'mode':int(match[4],8)&FOLDER_MODES.get(kind,0o777)}
def probe_folders(paths,seconds=PROBE_SECONDS,wake=False):
    found={};started={}
    for path in dict.fromkeys(str(path) for path in paths):
        if lexical(path) in HOST_FOLDERS:found[path]=HOST_FOLDERS[lexical(path)]['probe'];continue
        try:started[path]=subprocess.Popen(['sh','-c',FRESH_STAT,'probe','%F|%u|%g|%a',path,'wake' if wake else ''],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,env={**os.environ,'LC_ALL':'C'},start_new_session=True)
        except OSError:found[path]=None
    until=time.monotonic()+seconds
    for path,process in started.items():
        try:found[path]=read_probe(process.communicate(timeout=max(0.1,until-time.monotonic()))[0].decode(errors='replace').strip())
        except subprocess.TimeoutExpired:
            try:os.killpg(process.pid,getattr(signal,'SIGKILL',signal.SIGTERM))
            except ProcessLookupError:pass
            found[path]={'type':'timeout'}
    return found
def probe_folder(path,seconds=PROBE_SECONDS):
    return probe_folders([path],seconds)[str(path)]
def storage_problem(item,found,table):
    source=item['source'];kind=(found or {}).get('type')
    if kind=='timeout':return 'The storage at %s does not answer, so the app could not start again after a backup. Check its connection, then try again.'%source
    if found is None and (item['mode']=='external' or network_filesystem(folder_kind(source,table) or '')):return 'The folder %s cannot be opened on this server, so the app could not start again after a backup. Check that its storage is connected, then try again.'%source
    if kind=='other' and item['mode']=='temporary':return '%s is not a folder or a file, so it cannot be Temporary data. Choose External storage for it.'%source
    return None
def left_out_storage(cfg,seconds=PROBE_SECONDS):
    chosen=whole_folders(cfg)
    if not chosen:return {},[]
    table=mount_table();asleep=sleeping_folders(chosen,table);until=time.monotonic()+seconds;woken=probe_folders(asleep,seconds,True) if asleep else {}
    if asleep:table=mount_table();asleep=sleeping_folders(asleep,table)
    awake=[source for source in chosen if source not in asleep];found={**({source:woken[source] for source in asleep}),**(probe_folders(awake,max(1,round(until-time.monotonic())) if woken else seconds) if awake else {})}
    return found,[problem for source,item in chosen.items() for problem in [storage_problem(item,found[source],table)] if problem]
def answering_storage(cfg,seconds=PROBE_SECONDS):
    found,problems=left_out_storage(cfg,seconds)
    if problems:raise ValueError(' '.join(problems))
    return found
def default_folder(source,containers):
    users={str((c.get('Config') or {}).get('User') or '0') for c in containers if any(m.get('Source')==source for m in c.get('Mounts') or [])}
    match=re.fullmatch(r'(\d{1,9})(?::(\d{1,9}))?',next(iter(users),'0')) if len(users)<=1 else None
    if match:return {'type':'folder','uid':int(match[1]),'gid':int(match[2] or 0),'mode':0o755}
    return {'type':'folder','uid':0,'gid':0,'mode':0o755 if users=={'root'} else 0o1777}
def engine_id(value,host,kind):
    entries=[tuple(int(part) for part in entry.split(':')) for entry in (host.get('IDMappings') or {}).get(kind.capitalize()+'Map') or [] if re.fullmatch(r'\d+:\d+:\d+',str(entry))]
    kept=str(host.get('UsernsMode') or '').startswith('keep-id') or any(outside==0 and inside for inside,outside,_ in entries)
    if kept and (not value or not entries):return 0
    return next((outside+value-inside for inside,outside,size in entries if inside<=value<inside+size),0) if entries else value
def mapped_owner(folder,recorded,source,containers):
    if not current_runtime().rootless:return folder
    ids=host_id_map(current_runtime());owner={};host=next((c.get('HostConfig') or {} for c in containers if any(m.get('Source')==source for m in c.get('Mounts') or [])),{})
    for kind in ('uid','gid'):
        start,count=ids['sub'+kind];value=folder[kind] if recorded else start+engine_id(folder[kind],host,kind)-1
        owner[kind]=value if start<=value<start+count else ids[kind]
    return {**folder,**owner}
def exclusion_records(cfg,containers=None,probes=None):
    chosen=whole_folders(cfg)
    if not chosen:return cfg.get('mountExclusions',[])
    records=[]
    for item in cfg['mountExclusions']:
        if item.get('source') not in chosen or item['path']!=item['source']:records.append(item);continue
        record={**item,'requiredForRestore':item['mode']=='external'}
        if containers is not None:
            mount=next(m for c in containers for m in c['Mounts'] if m['Source']==item['source']);record['mountType']=mount['Type']
            if mount['Type']=='volume':record['name']=mount['Name']
            found=(probe_folders(chosen) if probes is None else probes).get(item['source'])
            if found and found['type'] not in FOLDER_MODES:found=None
            if item['mode']=='temporary':record['folder']=mapped_owner(found or default_folder(item['source'],containers),bool(found),item['source'],containers)
            elif found:record['folder']={'type':found['type']}
        records.append(record)
    return records
def manifest_folders(manifest):
    records=manifest.get('excludedPaths') or ((manifest.get('backupPlan') or {}).get('coverage') or {}).get('excludedPaths') or []
    if not isinstance(records,list):return {}
    return whole_folders({'mountExclusions':records})
def needed_outside(manifest):
    folders=manifest_folders(manifest);records=manifest.get('excludedPaths') or []
    return [source for source,item in folders.items() if item['mode']=='external']+[item['path'] for item in records if isinstance(item,dict) and item.get('requiredForRestore') and item.get('path') not in folders]
def folder_record(item):
    folder=item.get('folder') if isinstance(item.get('folder'),dict) else {}
    values=[folder.get(key,default) for key,default in (('uid',0),('gid',0),('mode',0o755))]
    if folder.get('type','folder') not in ('folder','file') or any(isinstance(v,bool) or not isinstance(v,int) or not 0<=v<2**32 for v in values):raise ValueError('The backup lists a left-out folder DockNest cannot read')
    kind=folder.get('type','folder')
    return kind,values[0],values[1],values[2]&FOLDER_MODES[kind]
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
def parents_first(containers,folders):
    return sorted(((i,j,m) for i,c in enumerate(containers) for j,m in enumerate(c['Mounts']) if m['Source'] in folders),key=lambda found:len(pathlib.PurePosixPath(lexical(found[2]['Source'])).parts))
def place_left_out(manifest,sources,root):
    folders=manifest_folders(manifest);nested=[]
    if not folders:return nested
    kept=dict(sources)
    for i,j,m in parents_first(manifest['containers'],folders):
        item=folders[m['Source']];key=(m['Type'],m['Source'])
        if key in sources:continue
        holder=nearest_copy(m['Source'],kept);relative=posixpath.relpath(lexical(m['Source']),lexical(holder[0][1])) if holder else None
        if item['mode']=='external':
            if holder and folder_record(item)[0]=='folder':folder_inside(holder[1],relative)
            continue
        if holder:
            parent=posixpath.dirname(relative);place=(folder_inside(holder[1],parent) if parent else pathlib.Path(holder[1]))/posixpath.basename(relative)
            if not plain_folder(place.parent):raise ValueError('A left-out folder of this backup is inside a folder that is a link or a file now')
            if os.path.lexists(place):raise ValueError('The backup holds data at the temporary folder %s'%m['Source'])
            sources[key]=make_empty(place,item);nested.append(sources[key])
        else:
            directory=pathlib.Path(root)/('temporary-%d-%d'%(i,j));directory.mkdir(mode=0o700)
            sources[key]=make_empty(directory/(pathlib.PurePosixPath(m['Source']).name or 'root'),item)
        kept[key]=sources[key]
    return nested
def refuse_unattachable(manifest,plans):
    folders=manifest_folders(manifest)
    for c in manifest.get('containers') or []:
        attached={place['destination']:plan for plan in plans if plan['capturedPath'] in folders for place in plan['destinations'] if place['container']==c['Id']}
        used=[*(m['Destination'] for m in c['Mounts']),*((c.get('HostConfig') or {}).get('Tmpfs') or {})];every=set(used)|set(attached)
        for destination in sorted(every):
            above=[other for other in every if other!=destination and within(destination,other)];holder=max(above,key=len) if above else None
            if holder not in attached:continue
            source=attached[holder]['source'];place=posixpath.join(source,posixpath.relpath(destination,holder));found=probe_folder(place)
            if found and found['type']=='timeout':raise ValueError('The external storage at %s does not answer. Check its connection, then make the restore plan again.'%source)
            if found is None:raise ValueError('The external storage at %s has no %s. The app mounts another folder there, and DockNest attaches the storage read-only, so it cannot make it. Create it on the storage, then make the restore plan again.'%(source,posixpath.relpath(destination,holder)))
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
