# <build:header>
import sys,json,subprocess,os,time,uuid,pathlib,shutil,signal,urllib.request,urllib.error,urllib.parse,tarfile,re,http.client,threading,ssl,socket,shlex,hashlib,stat,tempfile,sqlite3,io,ipaddress,posixpath,errno
from .common import (
    APPARMOR_PROFILE, APPARMOR_PROFILES, NOFOLLOW, SAFE_NAME, VERSION, apparmor_loaded, atomic_json, docker, drop_flag_mark, emit, extra_capabilities, foreign_flag, hardened, hardening,
    hardening_args, inspect, mark_flag, run, target_hardening_problem, verify_hardening)
from .paths import (
    LOCAL_FILESYSTEMS, RUNTIME_SOCKET_NOT_IN_TEST, SYSTEM_TREES, known_socket_mount, lexical, manifest_runtime_sockets, protected_lexical, protected_mount, resolved, visible_mount,
    runtime_socket_path, runtime_sockets, with_runtime_sockets, within,
    local_only, mount_lines, mount_name, mount_table, mounts_at, protected_subpaths, volume_folder)
from .folders import (
    CAPTURE_SECONDS, LINK_FILESYSTEMS, follow_links, folder_inside, folder_kind, included_inside, make_empty, manifest_folders, needed_outside, parents_first, probe_folders, quiet_folders, uncopied_kind, wake_folders, whole_folders)
from .databases import (
    restart_services)
from .dumps import (
    dumped_services)
from .backup import (
    backup_plan, tree_digest)
from .net import (
    PROBE_LIMIT, health, probe_url, skip_refused_probes)
from .maintenance import (
    maintenance, maintenance_holder)
from .discovery import (
    engine_rootless, inspect_each, nginx_roots, nginx_servers, nginx_sites, rootless_users)
from .runtime import (
    current_runtime, engine_architecture, runtime_is_default)
from .runspec import (
    UNREADABLE_MOUNTS, create_args, fit_host, port_argument, port_bindings, run_spec, unbound_exposed, yaml_str)
from .restore import (
    extract_archives, image_archives, mount_archive, mount_bytes, owned_job_root, restore_network_plan,
    unpack_verified)
from .install import (
    install_candidates, os_release, package_manager)
from .restore_test import (
    cpu_count, load_images_keeping_tags)
# </build:header>
MOVES_ROOT=pathlib.Path('/var/lib/docknest/moves')
NGINX_CONF_DIRS=['/etc/nginx/conf.d','/etc/nginx/http.d','/etc/nginx/sites-enabled']
ACME_ROOT=pathlib.Path('/var/lib/docknest/acme')
DOMAIN=re.compile(r'(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,62}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,62}[a-zA-Z0-9])?)+')
PROTECTED_PATHS={'/','/bin','/boot','/dev','/etc','/home','/lib','/lib64','/media','/mnt','/opt','/proc','/root','/run','/sbin','/srv','/sys','/tmp','/usr','/var','/var/lib','/var/lib/docker','/var/lib/docker/volumes','/var/www','/var/lib/docknest','/var/lib/docker-backup-manager'}
MAIL_PORTS='25,465,587'
def move_id(req):
    value=str(req.get('moveId',''));uuid.UUID(value);return value
MOVE_FORBIDDEN=SYSTEM_TREES+('/usr','/var/lib/docker','/var/lib/containerd','/var/lib/docker-backup-manager','/var/lib/docknest','/var/spool','/var/mail','/var/cache')
MOVE_OWN_ROOTS=('/var/lib/docknest/moves','/var/lib/docknest/acme','/var/lib/docknest/maintenance')
MOVE_CLOSED_TOP={'bin','boot','cdrom','dev','efi','etc','gnu','home','lib','lib32','lib64','libx32','lost+found','nix','proc','root','run','sbin','snap','sys','tmp','usr','var'}
MOVE_VAR_LIB_DENIED={'AccountsService','PackageKit','apk','apt','aptitude','authselect','chrony','cloud','cni','containerd','containers','dbus','dhcp','dnf','docker','docker-backup-manager','docknest','dpkg','firewalld','flatpak','fwupd','grub','incus','initramfs-tools','iptables','k3s','kubelet','landscape','libvirt','logrotate','lxc','lxcfs','lxd','machines','misc','NetworkManager','nftables','nix','os-prober','pacman','pam','plymouth','polkit-1','portables','private','rancher','rpm','selinux','shim-signed','snapd','sss','sudo','systemd','tpm','ubuntu-advantage','ucf','udisks2','ufw','update-manager','update-notifier','upower','yum'}
def move_root_allowed(path):
    parts=pathlib.PurePosixPath(path).parts[1:]
    if parts and parts[0]=='var' and len(parts)>1 and parts[1] in ('home','srv','opt','mnt','www'):parts=parts[1:]
    if not parts or any(part.startswith('.') for part in parts[:1]):return False
    if parts[0]=='home':return len(parts)>=3 and not parts[2].startswith('.') and parts[2]!='bin'
    if parts[:2]==('var','lib'):return len(parts)>=3 and not parts[2].startswith('.') and parts[2] not in MOVE_VAR_LIB_DENIED
    return parts[0] not in MOVE_CLOSED_TOP
def move_path(value,own=False):
    text=str(value)
    p=pathlib.PurePosixPath(text)
    if not p.is_absolute() or '..' in p.parts or str(p)!=text or text in PROTECTED_PATHS or len(p.parts)<2:raise ValueError('Unsupported path for a move: '+text)
    for path in resolved(text):
        if not path.startswith('/'):continue
        allowed=own and any(within(path,root) and path!=root for root in MOVE_OWN_ROOTS)
        if protected_lexical(path) or (not allowed and any(within(path,root) for root in MOVE_FORBIDDEN)):raise ValueError('%s is a system or protected location; DockNest never writes there during a move.'%text)
    return pathlib.Path(text)
def move_placeable(path):
    try:move_path(path)
    except ValueError:return False
    return all(move_root_allowed(form) for form in resolved(path) if form.startswith('/'))
def hand_placed(files,kept=()):
    kept=[lexical(path) for path in kept]
    return [f for f in dict.fromkeys(files) if not any(within(lexical(f),path) for path in kept) and not move_placeable(lexical(f))]
def move_state(mid,create=False):
    d=MOVES_ROOT/mid
    if create:MOVES_ROOT.mkdir(parents=True,exist_ok=True,mode=0o700);d.mkdir(exist_ok=True,mode=0o700)
    if d.is_symlink():raise ValueError('Move folder cannot be a symbolic link')
    file=d/'resources.json'
    state=json.loads(file.read_text()) if file.is_file() else {}
    state.setdefault('created',{});state.setdefault('deployed',{})
    for kind in ['paths','volumes','networks','containers','images','staging','firewall','nginx']:state['created'].setdefault(kind,[])
    return d,state
def journal_resource(d,state,kind,value):
    if value not in state['created'][kind]:state['created'][kind].append(value)
    atomic_json(d/'resources.json',state)
def save_state(d,state):atomic_json(d/'resources.json',state)
def tool_version(args):
    try:return run(args,timeout=30).decode().strip().splitlines()[0].strip()[:40] or None
    except Exception:return None
def listening_ports():
    ports=set()
    for name in ['/proc/net/tcp','/proc/net/tcp6']:
        try:lines=pathlib.Path(name).read_text().splitlines()[1:]
        except OSError:continue
        for line in lines:
            parts=line.split()
            if len(parts)>3 and parts[3]=='0A':
                try:ports.add(int(parts[1].rsplit(':',1)[1],16))
                except ValueError:pass
    try:
        for line in docker('ps','--format','{{.Ports}}').decode().splitlines():
            for match in re.finditer(r':(\d+)->',line):ports.add(int(match[1]))
    except Exception:pass
    return sorted(ports)
def host_addresses():
    found=[]
    try:
        for line in run(['ip','-o','addr','show','scope','global'],timeout=10).decode().splitlines():
            fields=line.split()
            if len(fields)<4 or fields[1].startswith(('docker','podman','br-','veth','cni','flannel','virbr','lxcbr','lxdbr')):continue
            match=re.search(r'\binet6? ([0-9a-fA-F.:]+)/',line)
            if match and match[1] not in found:found.append(match[1])
    except Exception:pass
    return found[:20]
def process_running(name):
    try:
        for entry in os.scandir('/proc'):
            if entry.name.isdigit():
                try:
                    if pathlib.Path(entry.path,'comm').read_text().strip()==name:return True
                except OSError:pass
    except OSError:pass
    return False
def nginx_conf_dir():
    try:text=pathlib.Path('/etc/nginx/nginx.conf').read_text(errors='replace')
    except OSError:return None
    for d in NGINX_CONF_DIRS:
        if re.search(r'^\s*include\s+'+re.escape(d)+r'/\*(?:\.conf)?\s*;',text,re.M) and pathlib.Path(d).is_dir():return d
    return None
def nginx_facts():
    if not shutil.which('nginx'):return {'installed':False}
    try:run(['nginx','-t'],timeout=30);ok=True
    except Exception:ok=False
    return {'installed':True,'configOk':ok,'running':process_running('nginx'),'confDir':nginx_conf_dir(),'serverNames':sorted({d.lower() for site in nginx_sites() for d in site['domains']})}
COPIED_DIRECTIVES={'listen','server_name','root','index','location','proxy_pass','proxy_set_header','proxy_http_version','try_files','ssl_certificate','ssl_certificate_key','include','return','error_page','set','if','add_header','default_type','internal','access_log','error_log','ssl_protocols','ssl_ciphers','ssl_prefer_server_ciphers','ssl_session_cache','ssl_session_timeout','ssl_dhparam','http2','proxy_redirect','charset'}
def nginx_domain_facts(domains):
    wanted={d.lower() for d in domains};names=set();ports=[]
    for folder in ['/etc/nginx/sites-enabled','/etc/nginx/conf.d','/etc/nginx/http.d']:
        directory=pathlib.Path(folder)
        if not directory.is_dir():continue
        for file in sorted(directory.iterdir()):
            if not file.is_file() or file.stat().st_size>1024*1024 or file.name.startswith('docknest-'):continue
            try:lexer=shlex.shlex(file.read_text(),posix=True,punctuation_chars='{};');lexer.whitespace_split=True;tokens=list(lexer)
            except (ValueError,OSError):continue
            depth=0;stack=[];words=[];blocks=[]
            for token in tokens:
                if token=='{':stack.append(words[0] if words else '');blocks.append((words[0] if words else '',words[1:]));words=[]
                elif token=='}':stack and stack.pop();words=[]
                elif token==';':
                    if words:blocks.append((words[0],words[1:]))
                    words=[]
                else:words.append(token)
            current=None;servers=[]
            for name,args in blocks:
                if name=='server':current={'names':set(),'directives':set(),'upstreams':[]};servers.append(current);continue
                if current is None:continue
                if name=='server_name':current['names'].update(a.lower() for a in args)
                current['directives'].add(name)
                if name=='proxy_pass' and args:current['upstreams'].append(args[0])
            for server in servers:
                if not server['names']&wanted:continue
                names.update(n for n in server['directives'] if re.fullmatch(r'[a-z_0-9]+',n) and n not in COPIED_DIRECTIVES)
                for upstream in server['upstreams']:
                    match=re.fullmatch(r'https?://(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)(?:/.*)?',upstream)
                    if match:ports.append(int(match[1]))
    return {'directives':sorted(names)[:50],'upstreamPorts':list(dict.fromkeys(ports))}
def is_ip(value):
    try:ipaddress.ip_address(value);return True
    except ValueError:return False
def mask_value(value,token):
    parts=urllib.parse.urlsplit(value) if '://' in value else None
    if parts and parts.hostname:
        try:port=parts.port
        except ValueError:port=None
        return parts.scheme+'://'+parts.hostname+(':%d'%port if port else '')
    match=re.search(re.escape(token)+r'(:\d{1,5})?',value)
    return token+(match[1] or '' if match else '')
def env_token(value,tokens):
    for token in tokens:
        if token and re.search(r'(?<![A-Za-z0-9.-])'+re.escape(token)+r'(?![A-Za-z0-9-])',value):return token
    return None
def env_findings(containers,files,tokens):
    findings=[];seen=set()
    def scan(key,value,where):
        token=env_token(value,tokens)
        if token and (key,where) not in seen and SAFE_NAME.fullmatch(key):
            seen.add((key,where));findings.append({'key':key,'where':where,'kind':'ip' if is_ip(token) else 'host','masked':mask_value(value,token)})
    for c in containers:
        for item in c.get('Config',{}).get('Env') or []:
            key,_,value=item.partition('=');scan(key,value,'container '+c['Name'].lstrip('/'))
    for filename in files:
        p=pathlib.Path(filename)
        if not (p.name=='.env' or p.name.endswith('.env')) or not p.is_file() or p.is_symlink():continue
        try:lines=p.read_text(errors='replace').splitlines()[:5000]
        except OSError:continue
        for line in lines:
            match=re.match(r'\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$',line)
            if match:scan(match[1],match[2].strip().strip('"\''),'file '+str(p))
    return findings[:100]
NETWORK_MODES=('bridge','host','none','private','pasta','slirp4netns')
def engine_network_mode(name):
    return name in NETWORK_MODES or str(name).startswith(('ns:','container:','pasta:','slirp4netns:'))
def source_site_facts(cfg,tokens):
    domains=[d for d in cfg.get('domains',[]) if isinstance(d,str) and DOMAIN.fullmatch(d)]
    nginx=nginx_domain_facts(domains) if domains else {'directives':[],'upstreamPorts':[]}
    m=cfg.get('maintenance',{})
    ready=bool(m.get('directory')) and pathlib.Path(m['directory'],'ready').is_file()
    if cfg.get('kind')=='static':
        root=cfg.get('documentRoot','')
        return {'kind':'static','domains':domains,'documentRoot':root,'bindPaths':[root],'names':{},'ports':[],'networks':[],'running':[],'containerCount':0,'nginxDirectives':nginx['directives'],'web':None,'maintenanceReady':True,'env':[]}
    cs=inspect(cfg.get('containers',[]))
    compose=any((c.get('Config',{}).get('Labels') or {}).get('com.docker.compose.project') for c in cs)
    ports=[b for c in cs for b in port_bindings(c)]
    chosen=whole_folders(cfg);external=[source for source,item in chosen.items() if item['mode']=='external']
    binds=list(dict.fromkeys([source for source in move_bind_sources(cs) if source not in external]+cfg.get('composeFiles',[])+cfg.get('configFiles',[])))
    networks={}
    for c in cs:
        for name in (c.get('NetworkSettings',{}).get('Networks') or {}):
            if engine_network_mode(name) or name in networks:continue
            n=json.loads(docker('network','inspect',name))[0]
            networks[name]={'name':name,'driver':n.get('Driver'),'internal':bool(n.get('Internal')),'ipv6':bool(n.get('EnableIPv6')),'labels':{k:v for k,v in (n.get('Labels') or {}).items() if k.startswith('com.docker.compose.')}}
    web=None
    for port in nginx['upstreamPorts']:
        if any(b['hostPort']==port for b in ports):web=port;break
    if web is None and cfg.get('healthUrl'):
        match=re.fullmatch(r'http://(?:127\.0\.0\.1|localhost):(\d+)(?:/.*)?',cfg['healthUrl'])
        if match and any(b['hostPort']==int(match[1]) for b in ports):web=int(match[1])
    if web is None:web=next((b['hostPort'] for b in ports if b['protocol']=='tcp'),None)
    volumes=[]
    for name in dict.fromkeys(m['Name'] for c in cs for m in c['Mounts'] if m['Type']=='volume'):
        v=json.loads(docker('volume','inspect',name))[0]
        volumes.append({'name':name,'labels':{k:val for k,val in (v.get('Labels') or {}).items() if k.startswith('com.docker.compose.')}})
    project=None
    labels=[(c.get('Config',{}).get('Labels') or {}) for c in cs]
    names={l.get('com.docker.compose.project') for l in labels}
    files=[f.strip() for f in (labels[0].get('com.docker.compose.project.config_files','') if labels else '').split(',') if f.strip()]
    if compose and len(names)==1 and all(l.get('com.docker.compose.service') for l in labels) and files and all(f in cfg.get('composeFiles',[]) for f in files):
        project={'project':labels[0]['com.docker.compose.project'],'workingDir':labels[0].get('com.docker.compose.project.working_dir',''),'files':files,'services':{c['Name'].lstrip('/'):l['com.docker.compose.service'] for c,l in zip(cs,labels)}}
    hand=hand_placed(cfg.get('composeFiles',[])+cfg.get('configFiles',[]),(project['files'] if project else [])+move_bind_sources(cs))
    return {'compose':project,'volumes':volumes,'kind':'compose' if compose else 'container','domains':domains,'containerCount':len(cs),'architecture':engine_architecture(),
        'ports':ports,'bindPaths':[b for b in binds if b not in hand],'handPlaced':hand,'names':{'containers':[c['Name'].lstrip('/') for c in cs],'volumes':list(dict.fromkeys(m['Name'] for c in cs for m in c['Mounts'] if m['Type']=='volume')),'networks':list(networks)},
        'networks':list(networks.values()),'running':[c['Id'] for c in cs if c['State'].get('Running')],'nginxDirectives':nginx['directives'],'web':web,'maintenanceReady':ready if m.get('required',True) else None,
        'env':env_findings(cs,cfg.get('composeFiles',[])+cfg.get('configFiles',[]),tokens),'hardening':{**hardening_facts(cs),'seccomp':compose_seccomp_paths(project['files']) if project else []},
        'runtimeSockets':runtime_sockets(cs),**({'leftOut':left_out_facts(chosen,cs)} if chosen else {}),**run_spec_facts(cs)}
def left_out_facts(chosen,containers):
    wake_folders(containers);table=mount_table()
    return [{'source':source,'mode':item['mode'],**({'filesystem':kind} if item['mode']=='temporary' and kind else {}),**({'holds':inside} if item['mode']=='temporary' and inside else {})} for source,item in chosen.items() for kind in [uncopied_kind(source,table)] for inside in [included_inside(source,containers,table,chosen)]]
def move_bind_sources(cs):
    return [m['Source'] for c in cs for m in c['Mounts'] if m['Type']=='bind' and not known_socket_mount(m)]
def target_socket_problem(source,lstat=None):
    if not runtime_socket_path(source):return 'This app mounts the container engine socket %s, which DockNest cannot recreate on this server, so move this app by hand.'%source
    try:info=(lstat or os.lstat)(source)
    except OSError:info=None
    if info is None or not stat.S_ISSOCK(info.st_mode):return 'This app mounts the container engine socket %s, which this server does not have. Start the container engine on this server, or move this app by hand.'%source
    user=re.fullmatch(r'/run/user/([0-9]+)/(docker|podman)\.sock',source)
    if user:
        runtime=current_runtime()
        if info.st_uid!=int(user[1]) or not runtime.rootless or runtime.uid!=int(user[1]) or runtime.engine!=user[2]:return 'This app mounts the rootless container engine socket %s, which DockNest can recreate only for that user\'s own engine on this server, so move this app by hand.'%source
    return None
def check_target_sockets(dependencies):
    for item in dependencies:
        problem=target_socket_problem(item['source'])
        if problem:raise ValueError(problem)
def run_spec_facts(cs):
    specs=[run_spec(c) for c in cs]
    return {'unsupported':[{'container':s['name'],'settings':settings} for s in specs for settings in [[x for x in s['unsupported'] if x!=UNREADABLE_MOUNTS]] if settings],
        'unreadableMounts':[s['name'] for s in specs if UNREADABLE_MOUNTS in s['unsupported']],
        'cpuLimits':[{'container':s['name'],'cpus':s['cpus'],'cpuset':s['cpusetCpus']} for s in specs if s['cpus'] or s['cpusetCpus']]}
COMPOSE_SECCOMP=re.compile(r'seccomp[:=]\s*(/[A-Za-z0-9._/@+-]{1,4095})(?=["\'\s,\]]|$)')
def compose_seccomp_paths(files):
    paths=[]
    for name in files[:20]:
        try:
            with open(name,'rb') as f:text=f.read(1024*1024).decode('utf8','replace')
        except OSError:continue
        for line in text.splitlines():
            line=re.sub(r'(^|\s)#.*','',line)
            paths+=[m for m in COMPOSE_SECCOMP.findall(line) if '..' not in pathlib.PurePosixPath(m).parts]
    return sorted(set(paths))[:30]
def hardening_facts(cs):
    problems,profiles=[],[]
    for c in cs:
        try:h=hardening(c)
        except ValueError as error:problems.append(str(error));continue
        if h['apparmor'] not in [None,'unconfined'] and h['apparmor'] not in profiles:profiles.append(h['apparmor'])
    host=sorted({str(c.get('AppArmorProfile')) for c in cs if c.get('AppArmorProfile') not in [None,'','unconfined']})
    return {'hardened':any(hardened(c) for c in cs),'problems':problems,'apparmor':profiles,'hostAppArmor':host}
def target_probe(probe):
    paths=[]
    for value in (probe.get('paths') or [])[:200]:
        p=pathlib.Path(str(value))
        if not p.is_absolute() or '..' in p.parts:continue
        if p.exists() or p.is_symlink():paths.append({'path':str(value),'empty':p.is_dir() and not p.is_symlink() and not any(p.iterdir())})
    names=probe.get('names') or {}
    existing={'containers':docker('ps','-a','--format','{{.Names}}').decode().split(),'volumes':docker('volume','ls','-q').decode().split(),'networks':docker('network','ls','--format','{{.Name}}').decode().split()}
    conflicts={kind:sorted(set(names.get(kind) or [])&set(values)) for kind,values in existing.items()}
    project=names.get('composeProject')
    if isinstance(project,str) and re.fullmatch(r'[a-z0-9][a-z0-9_-]{0,63}',project):conflicts['composeProjects']=[project] if docker('ps','-aq','--filter','label=com.docker.compose.project='+project).decode().split() else []
    wanted=[str(p) for p in (probe.get('apparmor') or [])[:30] if isinstance(p,str) and APPARMOR_PROFILE.fullmatch(p)]
    seccomp=[p for p in (probe.get('seccomp') or [])[:30] if isinstance(p,str) and COMPOSE_SECCOMP.fullmatch('seccomp='+p) and '..' not in pathlib.PurePosixPath(p).parts]
    sockets=[value for value in (probe.get('sockets') or [])[:20] if isinstance(value,str)]
    folders=[str(value) for value in (probe.get('paths') or [])[:200]]
    listed=dict(line.split('\t',1) for line in docker('ps','-a','--no-trunc','--format','{{.ID}}\t{{.Names}}').decode().splitlines()) if folders else {}
    records,unreadable=read_containers(listed)
    users=[{'container':listed[c['Id']],'folder':folder} for folder in folders for c in records if any(within(source,real_path(folder)) for source in bind_sources(c))]
    return {'folderUsers':users,'unreadableContainers':unreadable,'maintenanceFlag':foreign_flag(move_path(probe['maintenance'],own=True)) if probe.get('maintenance') else None,'socketProblems':[{'source':value,'problem':problem} for value in sockets for problem in [target_socket_problem(value)] if problem],'existingPaths':paths,'conflicts':conflicts,'apparmorLoaded':[p for p in wanted if apparmor_loaded(p)],'apparmorEnabled':os.path.isfile(APPARMOR_PROFILES),
        'seccompPresent':[p for p in seccomp if os.path.isfile(p) and not os.path.islink(p)]}
OWNERSHIP_SCAN_LIMIT=20000
OWNERSHIP_FINDINGS=20
def mount_details(text=None):
    result=[]
    for fields in mount_lines(text):
        divider=fields.index('-')
        options=set(fields[5].split(','))|set(fields[divider+3].split(','))
        result.append({'id':fields[0],'parent':fields[1],'path':mount_name(fields[4]),'filesystem':fields[divider+1],'options':options})
    if not result:raise ValueError('empty mount table')
    return result
def covering_mount(path,table):
    return visible_mount(path,table)
def nearest_existing(path):
    p=pathlib.Path(path)
    while not (p.exists() or p.is_symlink()):
        if p.parent==p:break
        p=p.parent
    return p
def source_modes(paths,quiet=()):
    try:
        findings=[];scanned=0;unreadable=0;truncated=False;xattr=hasattr(os,'listxattr')
        stack=[str(p) for p in (paths or [])[:50] if isinstance(p,str) and os.path.isabs(p) and '..' not in pathlib.PurePosixPath(p).parts]
        while stack and not truncated:
            current=stack.pop()
            if any(within(lexical(current),folder) for folder in quiet):continue
            try:info=os.lstat(current)
            except OSError:unreadable+=1;continue
            if stat.S_ISLNK(info.st_mode):continue
            scanned+=1
            if scanned>OWNERSHIP_SCAN_LIMIT:truncated=True;break
            kinds=[]
            if info.st_mode&(stat.S_ISUID|stat.S_ISGID):kinds.append('setid')
            if xattr:
                try:names=os.listxattr(current,follow_symlinks=False)
                except OSError as error:
                    if error.errno not in (errno.ENOTSUP,errno.ENODATA):unreadable+=1
                    names=[]
                if any(n.startswith('system.posix_acl') for n in names):kinds.append('acl')
                if any(n.startswith('user.') or n=='security.capability' for n in names):kinds.append('xattr')
            if kinds and len(findings)<OWNERSHIP_FINDINGS:findings.append({'key':'file-mode','kind':'file-mode','path':current,'modes':kinds})
            if stat.S_ISDIR(info.st_mode):
                try:stack.extend(os.path.join(current,name) for name in sorted(os.listdir(current),reverse=True))
                except OSError:unreadable+=1
        return {'checked':True,'scanned':min(scanned,OWNERSHIP_SCAN_LIMIT),'truncated':truncated,'unreadable':unreadable,'xattrChecked':xattr,'findings':findings}
    except Exception:return {'checked':False,'error':'scan'}
def staging_features(directory):
    try:
        made=tempfile.mkdtemp(prefix='.docknest-probe-',dir=str(directory))
        try:
            probe=os.path.join(made,'f');open(probe,'w').close()
            os.chmod(probe,0o4755);setid=bool(os.stat(probe).st_mode&stat.S_ISUID)
            try:os.setxattr(probe,'user.docknest',b'1');xattr=True
            except OSError as error:
                if error.errno not in (errno.ENOTSUP,errno.EPERM):raise
                xattr=False
            return {'setid':setid,'xattr':xattr}
        finally:shutil.rmtree(made,ignore_errors=True)
    except Exception:return None
def squashes_root(directory):
    folder=nearest_existing(directory)
    if not folder.is_dir():folder=folder.parent
    try:made=tempfile.mkdtemp(prefix='.docknest-probe-',dir=str(folder))
    except PermissionError:return True
    except OSError:return None
    try:
        probe=os.path.join(made,'f');open(probe,'w').close()
        try:os.chown(probe,1,1);return False
        except PermissionError:return True
    except PermissionError:return True
    except OSError:return None
    finally:shutil.rmtree(made,ignore_errors=True)
def target_filesystem(paths,staging):
    try:
        table=mount_details();mounts={}
        for value in (paths or [])[:200]:
            if not isinstance(value,str) or not os.path.isabs(value) or '..' in pathlib.PurePosixPath(value).parts:continue
            where=nearest_existing(value);mount=covering_mount(os.path.realpath(where),table)
            if mount is None:return {'error':'mounts'}
            if mount['path'] in mounts:continue
            nfs=mount['filesystem'].startswith('nfs')
            mounts[mount['path']]={'mount':mount['path'],'filesystem':mount['filesystem'],'readOnly':'ro' in mount['options'],'noexec':'noexec' in mount['options'],'nosuid':'nosuid' in mount['options'],'rootSquash':squashes_root(where) if nfs else False,'sample':str(value)}
        features=staging_features(staging)
        return {'mounts':list(mounts.values()),'features':features} if features else {'error':'probe'}
    except Exception:return {'error':'mounts'}
def runtime_facts():
    try:floor=int(pathlib.Path('/proc/sys/net/ipv4/ip_unprivileged_port_start').read_text().strip())
    except (OSError,ValueError):floor=None
    try:users=rootless_users()
    except Exception:users=[]
    linger={}
    for user,_,_ in users:
        try:linger[user]=pathlib.Path('/var/lib/systemd/linger',user).is_file() and not pathlib.Path('/var/lib/systemd/linger',user).is_symlink()
        except OSError:linger[user]=None
    return {'portFloor':floor,'linger':linger}
def ownership_facts(role,req,facts):
    runtime=current_runtime()
    result={'engine':{'mode':engine_rootless() if runtime_is_default(runtime) else ('rootless' if runtime.rootless else 'none')}}
    if role=='source':result['modes']=source_modes((facts.get('site') or {}).get('bindPaths'),quiet_folders(req.get('config') or {}))
    elif req.get('probe'):result['filesystem']=target_filesystem(req['probe'].get('paths'),facts.get('stagingExisting'))
    return result
def move_facts(req):
    cfg=req.get('config') or {}
    staging=pathlib.Path(cfg.get('stagingRoot','/var/lib/docknest'))
    existing=next((p for p in [staging,*staging.parents] if p.exists()),pathlib.Path('/'))
    usage=shutil.disk_usage(existing);ports=listening_ports();nginx=nginx_facts()
    facts={'helperVersion':VERSION,'uid':os.geteuid(),'dockerVersion':tool_version(['docker','version','--format','{{.Server.Version}}']),'composeVersion':tool_version(['docker','compose','version','--short']),
        'freeBytes':usage.free,'totalBytes':usage.total,'stagingWritable':os.access(existing,os.W_OK),'usedPorts':ports,'nginx':nginx,
        'webPortOwner':None if 80 not in ports else ('nginx' if nginx.get('running') else 'other'),
        'certbot':{'installed':bool(shutil.which('certbot')),'account':pathlib.Path('/etc/letsencrypt/accounts').is_dir()},'addresses':host_addresses()}
    facts['architecture']=tool_version(['docker','info','--format','{{.Architecture}}']);facts['cpuCount']=cpu_count()
    facts['firewall']={'mailBlocking':firewall_ready()}
    facts['os']=os_release();facts['packageManager']=package_manager(facts['os']['id'])
    facts['candidates']=install_candidates(facts['packageManager'])
    tokens=[t for t in req.get('hosts',[]) if isinstance(t,str) and re.fullmatch(r'[A-Za-z0-9.:-]{1,253}',t)]+[a for a in facts['addresses'] if not a.startswith(('127.','::1'))]
    if req.get('role')=='source':facts['site']=source_site_facts(cfg,list(dict.fromkeys(tokens)))
    if req.get('probe'):facts['probe']=target_probe(req['probe'])
    facts['stagingExisting']=str(existing)
    facts['ownership']=ownership_facts(req.get('role'),req,facts)
    facts['runtimeFacts']=runtime_facts()
    emit(result=facts)
IMAGE_BASED_LINKS=('home','srv','opt','mnt')
def image_based_form(path):
    parts=pathlib.PurePosixPath(path).parts
    if len(parts)<2 or parts[1] not in IMAGE_BASED_LINKS:return path
    top='/'+parts[1]
    try:
        if not os.path.islink(top) or os.lstat(top).st_uid!=0 or os.readlink(top)!='var/'+parts[1]:return path
        if os.path.islink('/var') or os.path.islink('/var/'+parts[1]):return path
    except OSError:return path
    return '/'.join(('/var',)+parts[1:])
def foreign_app_folder(path,state):
    parts=pathlib.PurePosixPath(path).parts
    if parts[1:3]!=('var','lib') or len(parts)<4:return None
    app='/'.join(parts[:4])[1:]
    records=[record['path'] for record in (state or {}).get('created',{}).get('paths',[])]
    if any(within(app,record) for record in records):return None
    folder=pathlib.Path(app)
    if not folder.is_dir():return None
    return app if any(not any(within(lexical(str(entry)),record) for record in records) for entry in folder.iterdir()) else None
def place_tree(archive,target,d,state,mid,fill=None):
    target=move_path(target)
    forms=resolved(str(target))
    if any(path.startswith('/') and not move_root_allowed(path) for path in forms):raise ValueError('%s is outside the folders a move may create (/opt, /srv, /var/www, /var/lib/<app>, a home folder or another top-level data folder); move this app by hand.'%target)
    if len(forms)==2 and forms[1].startswith('/') and forms[1]!=image_based_form(forms[0]):raise ValueError('%s goes through a symbolic link on this server; DockNest only creates paths without links during a move.'%target)
    app=foreign_app_folder(forms[0],state)
    if app:raise ValueError('%s already exists on this server and belongs to another program; DockNest never writes into it during a move.'%app)
    if target.is_symlink() or (target.exists() and not (target.is_dir() and not any(target.iterdir()))):raise ValueError('%s already exists on this server. DockNest never overwrites existing folders.'%target)
    empty=target.exists()
    missing=[p for p in reversed(target.parents) if not p.exists()]
    journal_resource(d,state,'paths',{'path':str(missing[0] if missing else target),'restoreEmpty':empty and not missing})
    for p in missing:p.mkdir(mode=0o755)
    if empty:target.rmdir()
    temporary=target.parent/('.docknest-move-%s-%s'%(mid[:8],uuid.uuid4().hex[:8]))
    if not missing:journal_resource(d,state,'paths',{'path':str(temporary),'restoreEmpty':False})
    (fill or extract_archives)(archive,temporary)
    entries=list(temporary.iterdir())
    if len(entries)!=1:raise ValueError('Archive must hold exactly one entry')
    os.replace(entries[0],target);temporary.rmdir()
    return target
def empty_filler(item,name):
    def fill(_,temporary):temporary.mkdir(mode=0o700);make_empty(temporary/name,item)
    return fill
def place_volume(archive,name,d,state,mid,mode,labels=None,fill=None):
    if not SAFE_NAME.fullmatch(name):raise ValueError('Unsupported volume name')
    if docker('volume','ls','-q','--filter','name=^'+re.escape(name)+'$').decode().split():raise ValueError('A volume named %s already exists on this server. DockNest never replaces it.'%name)
    journal_resource(d,state,'volumes',name)
    extra=[part for k,v in (labels or {}).items() if k.startswith('com.docker.compose.') and SAFE_NAME.fullmatch(k) and isinstance(v,str) and len(v)<256 for part in ['--label',k+'='+v]]
    docker('volume','create','--label','docknest.move='+mid,'--label','docknest.move.mode='+mode,*extra,name)
    mountpoint=pathlib.Path(json.loads(docker('volume','inspect',name))[0]['Mountpoint'])
    if any(mountpoint.iterdir()):raise ValueError('New volume is not empty')
    temporary=mountpoint.parent/('.docknest-move-'+uuid.uuid4().hex[:8])
    (fill or extract_archives)(archive,temporary)
    entries=list(temporary.iterdir())
    if len(entries)!=1:raise ValueError('Archive must hold exactly one entry')
    mountpoint.rmdir();os.replace(entries[0],mountpoint);temporary.rmdir()
def place_temporary(folders,containers,sources,placed,volume_labels,d,state,mid,mode):
    for _,_,m in parents_first(containers,folders):
        item=folders[m['Source']];key=(m['Type'],m.get('Name') if m['Type']=='volume' else m['Source'])
        if key in sources:continue
        sources[key]=True
        if m['Type']=='volume':place_volume(None,m['Name'],d,state,mid,mode,volume_labels.get(m['Name']),empty_filler(item,'data'));continue
        if m['Type']!='bind':raise ValueError('Unsupported mount type')
        path=lexical(m['Source']);holder=max((p for p in placed if path!=p and within(path,p)),key=len,default=None)
        if holder:
            parent=posixpath.dirname(posixpath.relpath(path,holder));folder=folder_inside(holder,parent) if parent else pathlib.Path(holder)
            make_empty(folder/posixpath.basename(path),item)
        else:placed.append(str(place_tree(None,m['Source'],d,state,mid,empty_filler(item,posixpath.basename(path)))))
def refuse_temporary_move(folders,containers):
    for source,item in folders.items():
        kind=(item.get('confirmed') or {}).get('filesystem');held=[(m['Type'],m['Source']) for c in containers for m in c['Mounts'] if m['Source'] not in folders and within(lexical(m['Source']),lexical(source))]
        if kind not in LOCAL_FILESYSTEMS:raise ValueError('The temporary folder %s is on other storage (%s) on the old server, so a move cannot make it. Move this app by hand.'%(source,kind))
        if held:raise ValueError('The temporary folder %s holds a folder that is included in the backup, so a move cannot start it empty. Move this app by hand.'%source)
def placed_folders(folders,containers):
    table=mount_table();result={}
    for _,_,m in parents_first(containers,folders):
        source=json.loads(docker('volume','inspect',m['Name']))[0]['Mountpoint'] if m['Type']=='volume' else m['Source']
        if uncopied_kind(source,table) is None:result[m['Source']]={'source':m['Source'],'placed':source,'filesystem':folder_kind(source,table)}
    return list(result.values())
def refuse_external_move(sources):
    if sources:raise ValueError('This app keeps data on external storage that a move cannot connect: %s. Move this app by hand.'%', '.join(sources))
def rewrite_value(value,tokens,target):
    token=env_token(value,tokens)
    return re.sub(r'(?<![A-Za-z0-9.-])'+re.escape(token)+r'(?![A-Za-z0-9-])',target,value) if token else value
def placed_by_move(path,placed):
    real=lexical(os.path.realpath(path))
    return any(within(real,lexical(os.path.realpath(p))) for p in placed)
def rewrite_env_file(path,keys,tokens,target):
    p=pathlib.Path(path)
    if not p.is_file() or p.is_symlink():return 0
    lines=p.read_text(errors='replace').split('\n');changed=0
    for i,line in enumerate(lines):
        match=re.match(r'(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)(\s*=\s*)(.*)$',line)
        if match and match[2] in keys:
            new=rewrite_value(match[4],tokens,target)
            if new!=match[4]:lines[i]=match[1]+match[2]+match[3]+new;changed+=1
    if changed:
        info=p.stat();temporary=p.with_name(p.name+'.docknest-tmp')
        temporary.write_text('\n'.join(lines));os.chmod(temporary,info.st_mode&0o7777)
        if hasattr(os,'chown'):os.chown(temporary,info.st_uid,info.st_gid)
        os.replace(temporary,p)
    return changed
def mapped_port(port_map,binding,mode):
    for entry in port_map:
        if int(entry.get('from',-1))==binding['hostPort'] and int(entry.get('containerPort',-1))==binding['containerPort'] and entry.get('protocol','tcp')==binding['protocol']:
            to=int(entry['to'])
            break
    else:to=binding['hostPort']
    if not 1<=to<=65535:raise ValueError('Invalid port in the move plan')
    return port_argument('127.0.0.1' if mode=='test' else binding['hostIp'],to,binding['containerPort'],binding['protocol']),to
def firewall_ready():
    if not shutil.which('iptables'):return False
    try:run(['iptables','-S','DOCKER-USER'],timeout=10);return True
    except Exception:return False
def block_mail(d,state,mid,subnets):
    if not subnets or not firewall_ready():return False
    covered=True
    for subnet in subnets:
        tool='ip6tables' if ':' in subnet else 'iptables'
        try:ipaddress.ip_network(subnet);run([tool,'-S','DOCKER-USER'],timeout=10)
        except Exception:covered=False;continue
        journal_resource(d,state,'firewall',subnet)
        run([tool,'-I','DOCKER-USER','-s',subnet,'-p','tcp','-m','multiport','--dports',MAIL_PORTS,'-m','comment','--comment','docknest-move-'+mid,'-j','REJECT'],timeout=10)
    return covered
def unblock_mail(mid):
    for tool in ['iptables','ip6tables']:
        if not shutil.which(tool):continue
        try:rules=run([tool,'-S','DOCKER-USER'],timeout=10).decode().splitlines()
        except Exception:continue
        for rule in rules:
            if rule.startswith('-A DOCKER-USER') and 'docknest-move-'+mid in rule:
                try:run([tool,'-D',*shlex.split(rule)[1:]],timeout=10)
                except Exception:pass
def network_subnets(names):
    subnets=[]
    for name in names:
        try:subnets+=[c['Subnet'] for c in (json.loads(docker('network','inspect',name))[0].get('IPAM') or {}).get('Config') or [] if c.get('Subnet')]
        except Exception:pass
    return subnets
def nginx_site_conf(mid,n,tls=None):
    domains=[d for d in n.get('domains',[]) if DOMAIN.fullmatch(d)]
    if not domains:raise ValueError('A move with nginx needs at least one valid domain')
    site=str(n['siteId']);uuid.UUID(site);suffix=site.replace('-','')[:12]
    mdir=str(move_path(n['maintenanceDirectory'],own=True));acme=str(ACME_ROOT/site)
    if re.search(r'[\s;{}"\'$]',mdir):raise ValueError('Unsupported maintenance directory')
    if n.get('documentRoot'):
        root=str(move_path(n['documentRoot']))
        if re.search(r'[\s;{}"\'$]',root):raise ValueError('Unsupported document root')
        locations='  root %s;\n  index index.html;\n  location / { try_files $uri $uri/ =404; }\n'%root
        head=''
    else:
        port=int(n['upstreamPort'])
        if not 1<=port<=65535:raise ValueError('Invalid upstream port')
        proxy='proxy_pass http://127.0.0.1:%d; proxy_http_version 1.1; proxy_set_header Host $host; proxy_set_header X-Real-IP $remote_addr; proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; proxy_set_header X-Forwarded-Proto $scheme; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection $http_connection;'%port
        head='map $request_method $dn_safe_%s { default 0; GET 1; HEAD 1; }\nmap "$dn_safe_%s:$dn_maint_%s" $dn_reject_%s { default 0; "0:1" 1; }\n'%(suffix,suffix,suffix,suffix)
        locations=('  root %s;\n  set $dn_maint_%s 0;\n  if (-f %s/enabled) { set $dn_maint_%s 1; }\n  error_page 418 =503 @maintenance_api;\n'
            '  location @maintenance_api { default_type application/json; add_header Retry-After 30 always; add_header Cache-Control no-store always; return 503 \'{"maintenance":true,"error":"Site temporarily under maintenance"}\'; }\n'
            '  error_page 503 /maintenance.html;\n  location = /maintenance.html { internal; add_header Retry-After 30 always; add_header Cache-Control no-store always; }\n'
            '  location / { if ($dn_reject_%s) { return 418; } if ($dn_maint_%s) { return 503; } %s }\n')%(mdir,suffix,mdir,suffix,suffix,suffix,proxy)
    acme_location='  location /.well-known/acme-challenge/ { root %s; }\n'%acme
    servers='server {\n  listen 80;\n  listen [::]:80;\n  server_name %s;\n%s%s}\n'%(' '.join(domains),acme_location,locations)
    if tls:servers+='server {\n  listen 443 ssl;\n  listen [::]:443 ssl;\n  server_name %s;\n  ssl_certificate %s;\n  ssl_certificate_key %s;\n%s}\n'%(' '.join(domains),tls['cert'],tls['key'],locations)
    return '# Managed by DockNest move %s; safe to delete after the move is cleaned up.\n%s%s'%(mid,head,servers)
def nginx_reload():
    run(['nginx','-t'],timeout=60)
    try:run(['nginx','-s','reload'],timeout=60)
    except Exception:run(['systemctl','reload','nginx'],timeout=60)
def write_nginx(d,state,mid,n,tls=None):
    uuid.UUID(str(n.get('siteId','')))
    conf_dir=nginx_conf_dir()
    if not conf_dir:raise ValueError('nginx on this server does not include a conf.d folder DockNest can add its file to.')
    path=pathlib.Path(conf_dir)/('docknest-%s.conf'%n['siteId'])
    if path.exists() and not path.read_text(errors='replace').startswith('# Managed by DockNest move %s;'%mid):raise ValueError('%s already exists and was not written by this move.'%path)
    journal_resource(d,state,'nginx',str(path))
    acme=ACME_ROOT/str(n['siteId'])
    if not acme.exists():journal_resource(d,state,'paths',{'path':str(acme),'restoreEmpty':False});acme.mkdir(parents=True,mode=0o755)
    previous=path.read_text() if path.exists() else None
    temporary=path.with_name('.'+path.name+'.docknest-tmp')
    temporary.write_text(nginx_site_conf(mid,n,tls));os.chmod(temporary,0o644);os.replace(temporary,path)
    try:nginx_reload()
    except Exception:
        if previous is None:path.unlink(missing_ok=True)
        else:path.write_text(previous)
        try:nginx_reload()
        except Exception:pass
        raise ValueError('nginx refused the new site file, so DockNest removed it again. Check nginx on this server.')
    atomic_json(d/'nginx.json',n)
    return str(path)
def loopback_probe(port,host,path='/',timeout=10):
    connection=http.client.HTTPConnection('127.0.0.1',int(port),timeout=timeout)
    try:
        connection.request('GET',path or '/',headers={'Host':host,'User-Agent':'DockNest-helper/%d'%VERSION,'Cache-Control':'no-cache'})
        response=connection.getresponse();return response.status,response.read(PROBE_LIMIT)
    finally:connection.close()
def wait_probe(port,host,path,seconds=60):
    deadline=time.time()+seconds;last=(None,b'')
    while True:
        try:
            last=loopback_probe(port,host,path)
            if last[0] is not None and last[0]<400 and b'dbm-maintenance-v1' not in last[1]:return last
        except Exception:pass
        if time.time()>=deadline:return last
        time.sleep(2)
def clear_left_flag(mdir):
    flag=foreign_flag(mdir)
    if flag:raise ValueError('The maintenance page of this app is turned on at the new server. Delete the file %s there, then move the app again.'%flag)
    (mdir/'enabled').unlink(missing_ok=True);drop_flag_mark(mdir)
def deploy_maintenance_dir(d,state,n):
    mdir=move_path(n['maintenanceDirectory'],own=True)
    if not within(lexical(mdir),'/var/lib/docknest/maintenance') or lexical(mdir)=='/var/lib/docknest/maintenance':raise ValueError('The maintenance folder on the new server must be below /var/lib/docknest/maintenance')
    if not mdir.exists():journal_resource(d,state,'paths',{'path':str(mdir),'restoreEmpty':False})
    mdir.mkdir(parents=True,exist_ok=True,mode=0o755)
    if not n.get('documentRoot'):clear_left_flag(mdir)
    content=__import__('base64').b64decode(n.get('maintenanceHtml') or '')
    if content:
        if len(content)>512*1024:raise ValueError('Maintenance asset exceeds size limit')
        (mdir/'maintenance.html').write_bytes(content);os.chmod(mdir/'maintenance.html',0o644)
    return mdir
def deploy_restore(req):
    mid=move_id(req);mode=req.get('mode')
    if mode not in ['test','live']:raise ValueError('Unsupported deploy mode')
    d,state=move_state(mid,create=True)
    if (d/'finalized').exists():raise ValueError('This move already finished on this server')
    if mode in state['deployed']:emit(result=state['deployed'][mode]);return
    if any(state['created'][kind] for kind in ['paths','volumes','networks','containers','nginx']):raise ValueError('An earlier deploy of this move is incomplete; DockNest undoes it before trying again')
    root=owned_job_root(req);journal_resource(d,state,'staging',str(root))
    try:
        unpacked,manifest,artifacts_verified=unpack_verified(req,root)
        result=deploy_unpacked(req,mid,mode,d,state,unpacked,manifest)
        result['artifactsVerified']=artifacts_verified
    finally:
        if root.exists():shutil.rmtree(root,ignore_errors=True)
    state['deployed'][mode]=result;save_state(d,state)
    emit(result=result)
def place_configuration(manifest,unpacked,hand,placed,d,state,mid):
    configuration=[]
    for filename in manifest.get('configurationFiles',[]):
        if not isinstance(filename,str) or not filename.startswith('/') or '..' in pathlib.PurePosixPath(filename).parts:raise ValueError('Unsupported path for a move: %s'%filename)
        configuration.append(lexical(filename))
    skipped={lexical(f) for f in hand if isinstance(f,str)}
    for i,filename in enumerate(configuration):
        if filename in skipped or any(filename==p or filename.startswith(p.rstrip('/')+'/') for p in placed):continue
        placed.append(str(place_tree(unpacked/('config-%d.tar'%i),filename,d,state,mid)))
    return configuration
def deploy_unpacked(req,mid,mode,d,state,unpacked,manifest):
    port_map=req.get('portMap') or [];rewrite=req.get('envRewrite') or {}
    keys=set(rewrite.get('keys') or []);tokens=[t for t in rewrite.get('from') or [] if isinstance(t,str) and t];target=str(rewrite.get('to') or '')
    if keys and (not tokens or not re.fullmatch(r'[A-Za-z0-9.:-]{1,253}',target)):raise ValueError('Settings rewrite needs the old and new server address')
    placed=[]
    if dumped_services(manifest):raise ValueError('This backup holds an online database dump; a move needs a stopped copy of every database')
    folders=manifest_folders(manifest);refuse_external_move(needed_outside(manifest))
    refuse_temporary_move(folders,manifest.get('containers') or [])
    if manifest.get('kind')=='static':
        if manifest.get('containers'):raise ValueError('Invalid static backup manifest')
        document=place_tree(unpacked/'static-files.tar',manifest['documentRoot'],d,state,mid)
        if tree_digest(document)!=manifest.get('staticFiles'):raise ValueError('Copied static files differ from the captured website')
        result={'mode':mode,'kind':'static','documentRoot':str(document),'containers':[],'ports':[],'mailBlocked':False}
        if mode=='live' and req.get('nginx'):
            n={**req['nginx'],'documentRoot':str(document)}
            deploy_maintenance_dir(d,state,n);result['nginx']=write_nginx(d,state,mid,n)
            status,_=wait_probe(80,n['domains'][0],'/',30)
            if status is None or status>=400:raise ValueError('nginx on this server did not serve the copied website')
        return result
    dependencies=manifest_runtime_sockets(manifest);check_target_sockets(dependencies)
    attached=dependencies if mode=='live' else []
    if manifest['architecture']!=docker('info','--format','{{.Architecture}}').decode().strip():raise ValueError('Architecture mismatch')
    containers=manifest['containers']
    if not 1<=len(containers)<=30:raise ValueError('Deploy requires 1 to 30 containers')
    for c in containers:restore_network_plan([c])
    if len(manifest.get('snapshotImages',[]))!=len(containers):raise ValueError('Missing snapshot images')
    if shutil.disk_usage(unpacked).free<mount_bytes(unpacked)+1024**3:raise ValueError('Insufficient target capacity for extracted data')
    sources={};volume_labels={v.get('name'):v.get('labels') for v in req.get('volumes') or [] if isinstance(v,dict)}
    for i,c in enumerate(containers):
        for j,m in enumerate(c['Mounts']):
            key=(m['Type'],m.get('Name') if m['Type']=='volume' else m['Source'])
            if key in sources or m['Source'] in folders:continue
            if m['Type']=='bind':
                if protected_mount(m['Source']) or any(item.get('source')==m['Source'] for item in manifest.get('protectedMounts') or [] if isinstance(item,dict)):raise ValueError('%s holds passwords, sudo rules or SSH or GPG keys, which DockNest does not copy; move this app by hand.'%m['Source'])
                for kind,existing in sources:
                    if kind!='bind':continue
                    a,b=os.path.normpath(existing),os.path.normpath(m['Source'])
                    if os.path.commonpath([a,b]) in [a,b]:raise ValueError('Overlapping mount paths need a manual move')
                placed.append(str(place_tree(mount_archive(unpacked,i,j),m['Source'],d,state,mid)))
            elif m['Type']=='volume':place_volume(mount_archive(unpacked,i,j),m['Name'],d,state,mid,mode,volume_labels.get(m['Name']))
            else:raise ValueError('Unsupported mount type')
            sources[key]=True
    if folders:place_temporary(folders,containers,sources,placed,volume_labels,d,state,mid,mode)
    configuration=place_configuration(manifest,unpacked,req.get('handPlaced') or [],placed,d,state,mid)
    rewritten=sum(rewrite_env_file(f,keys,tokens,target) for f in configuration if pathlib.Path(f).name.endswith('.env') and placed_by_move(f,placed)) if keys else 0
    for network in req.get('networks') or []:
        name=network.get('name','')
        if not SAFE_NAME.fullmatch(name) or network.get('driver') not in [None,'bridge']:raise ValueError('Only bridge networks can be moved')
        if docker('network','ls','-q','--filter','name=^'+re.escape(name)+'$').decode().split():raise ValueError('A network named %s already exists on this server. DockNest never replaces it.'%name)
        journal_resource(d,state,'networks',name)
        labels=[part for k,v in (network.get('labels') or {}).items() if SAFE_NAME.fullmatch(k) and isinstance(v,str) and len(v)<256 for part in ['--label',k+'='+v]]
        docker('network','create','--driver','bridge',*(['--internal'] if network.get('internal') else []),*(['--ipv6'] if network.get('ipv6') else []),'--label','docknest.move='+mid,*labels,name)
    test_network='dn-test-'+mid[:12]
    if mode=='test':
        journal_resource(d,state,'networks',test_network)
        docker('network','create','--driver','bridge','--label','docknest.move='+mid,test_network)
    for image in manifest['snapshotImages']:journal_resource(d,state,'images',image)
    for archive in image_archives(unpacked):load_images_keeping_tags(archive)
    created=[];ports=[];names=[];adjusted=[]
    try:
        compose=None if dependencies and mode!='live' else req.get('compose')
        check_target_sockets(dependencies)
        if compose:created,names,ports,rewritten=compose_up(compose,mid,mode,d,state,manifest,port_map,keys,tokens,target,rewritten)
        for i,c in enumerate([] if compose else containers):
            name=c['Name'].lstrip('/')
            if not SAFE_NAME.fullmatch(name):raise ValueError('Unsupported container name')
            spec,notes=fit_host(run_spec(with_runtime_sockets(c,attached)),cpu_count())
            if notes:adjusted.append({'container':name,'settings':notes})
            primary=test_network if spec['network']=='bridge' and mode=='test' else spec['network']
            published=[]
            for binding in spec['ports']:
                value,to=mapped_port(port_map,binding,mode);published.append(value);ports.append({'container':name,'from':binding['hostPort'],'to':to,'containerPort':binding['containerPort'],'protocol':binding['protocol']})
            if mode=='test':published+=['127.0.0.1::'+port for port in unbound_exposed(spec)]
            args=['create','--name',name,'--label','docknest.move='+mid,'--label','docknest.move.mode='+mode,*create_args(spec,'no' if mode=='test' else spec['restart'],primary,published,mode!='test'),*hardening_args(c,d)]
            for item in c.get('Config',{}).get('Env') or []:
                key,_,value=item.partition('=')
                if key in keys and tokens:
                    new=rewrite_value(value,tokens,target)
                    if new!=value:args+=['-e',key+'='+new];rewritten+=1
            journal_resource(d,state,'containers',name)
            created.append(docker(*args,manifest['snapshotImages'][i]).decode().strip());names.append(name)
            if primary not in ['bridge','none']:
                for other,aliases in spec['networks'].items():
                    if other!=primary and not (mode=='test' and other in ['bridge','default']):docker('network','connect',*[part for alias in aliases for part in ['--alias',alias]],other,created[-1])
        verify_hardening(containers,created,every=bool(compose))
        mapping={c['Id']:cid for c,cid in zip(containers,created)}
        contracts=manifest.get('backupPlan',{}).get('services',[])
        ordered=manifest.get('backupPlan',{}).get('restartOrder',[c['Id'] for c in containers])
        running=[mapping[o] for o in ordered if next(c for c in containers if c['Id']==o)['State'].get('Running')]
        mail_blocked=False
        if mode=='test':
            used={n for c in inspect(created) for n in (c.get('NetworkSettings',{}).get('Networks') or {})}
            mail_blocked=block_mail(d,state,mid,network_subnets(sorted(used))) and used<=set(state['created']['networks'])
        restart_services(running,[{**s,'container':mapping[s['container']],'dependsOn':[mapping[x] for x in s.get('dependsOn',[])]} for s in contracts if s.get('container') in mapping])
        until=time.time()+120
        while time.time()<until and not health(running):time.sleep(2)
        if not health(running):raise ValueError('The copied containers did not become healthy')
        result={'mode':mode,'kind':'docker','containers':names,'running':[names[created.index(cid)] for cid in running],'ports':ports,'paths':placed,'envRewritten':rewritten,'method':'compose-override' if compose else 'docker-create','mailBlocked':mail_blocked,'adjusted':adjusted,**({'notAttached':RUNTIME_SOCKET_NOT_IN_TEST} if dependencies and mode!='live' else {})}
        if mode=='live' and folders:result['temporaryFolders']=placed_folders(folders,containers)
        if mode=='live' and req.get('nginx'):
            n=req['nginx'];deploy_maintenance_dir(d,state,n)
            result['nginx']=write_nginx(d,state,mid,n)
            status,_=wait_probe(80,n['domains'][0],n.get('path') or '/',60)
            if status is None or status>=400:raise ValueError('nginx on this server did not serve the moved site')
            (move_path(n['maintenanceDirectory'],own=True)/'ready').touch(mode=0o644)
        return result
    except Exception:
        try:
            if created:docker('stop','--time','30',*created)
        except Exception:pass
        raise
def compose_override(compose,mid,mode,manifest,port_map,keys,tokens,target):
    lines=['# Written by DockNest move %s. The app\'s own Compose files are unchanged.'%mid,'services:'];ports=[];rewritten=0
    for i,c in enumerate(manifest['containers']):
        name=c['Name'].lstrip('/');service=compose['services'].get(name)
        if not service or not SAFE_NAME.fullmatch(service):raise ValueError('The Compose service of %s is unknown'%name)
        specs=[]
        for binding in port_bindings(c):
            spec,to=mapped_port(port_map,binding,mode);specs.append(spec)
            ports.append({'container':name,'from':binding['hostPort'],'to':to,'containerPort':binding['containerPort'],'protocol':binding['protocol']})
        lines+=['  %s:'%yaml_str(service),'    image: %s'%yaml_str(manifest['snapshotImages'][i]),'    pull_policy: never','    ports: !override'+('' if specs else ' []')]
        lines+=['      - %s'%yaml_str(spec) for spec in specs]
        if mode=='test':lines.append('    restart: "no"')
        lines+=['    labels:','      docknest.move: %s'%yaml_str(mid),'      docknest.move.mode: %s'%yaml_str(mode)]
        env=[]
        for item in c.get('Config',{}).get('Env') or []:
            key,_,value=item.partition('=')
            if key in keys and tokens:
                new=rewrite_value(value,tokens,target)
                if new!=value:env.append((key,new))
        if env:lines+=['    environment:']+['      %s: %s'%(yaml_str(k),yaml_str(v)) for k,v in env];rewritten+=len(env)
    return '\n'.join(lines)+'\n',ports,rewritten
COMPOSE_TOP_KEYS={'name','services','networks','volumes','secrets','configs'}
COMPOSE_SERVICE_KEYS={'image','build','command','entrypoint','environment','env_file','ports','expose','volumes','networks','depends_on','restart','healthcheck','labels','container_name','hostname','domainname','working_dir','user','stop_signal','stop_grace_period','tmpfs','logging','pull_policy','init','extra_hosts','mem_limit','mem_reservation','memswap_limit','cpus','cpu_shares','cpuset','shm_size','ulimits','read_only','stdin_open','tty','platform','profiles','links','dns','dns_search','deploy','secrets','configs','scale','oom_score_adj','pids_limit','cap_add','cap_drop','security_opt'}
COMPOSE_SERVICE_NETWORK_KEYS={'aliases','priority'}
COMPOSE_NETWORK_KEYS={'name','driver','internal','enable_ipv6','labels','attachable','ipam','external','driver_opts'}
COMPOSE_VOLUME_KEYS={'name','driver','labels','external','driver_opts'}
def compose_network_problem(item):
    if item.get('external'):return 'is external'
    if set(item)-COMPOSE_NETWORK_KEYS:return 'uses %s'%', '.join(sorted(set(item)-COMPOSE_NETWORK_KEYS))
    if (item.get('driver') or 'bridge')!='bridge':return 'uses the %s driver'%item.get('driver')
    if item.get('driver_opts'):return 'sets driver options'
    ipam=item.get('ipam') or {}
    if set(ipam)-{'driver','config','options'} or (ipam.get('driver') or 'default')!='default' or ipam.get('options') or ipam.get('config'):return 'sets fixed subnets or IP address management, which may clash on the new server'
    return None
def compose_volume_problem(item):
    if item.get('external'):return 'is external'
    if set(item)-COMPOSE_VOLUME_KEYS:return 'uses %s'%', '.join(sorted(set(item)-COMPOSE_VOLUME_KEYS))
    if (item.get('driver') or 'local')!='local' or item.get('driver_opts'):return 'uses a volume driver or driver options'
    return None
def compose_hardening_problem(name,service):
    for key in ['cap_add','cap_drop','security_opt']:
        if not isinstance(service.get(key) or [],list):return 'The Compose service %s has a %s setting DockNest cannot read.'%(name,key)
    if extra_capabilities(service.get('cap_add')):return 'The Compose service %s adds capabilities beyond Docker\'s defaults.'%name
    try:h=hardening({'Name':'/'+name,'HostConfig':{'CapDrop':service.get('cap_drop'),'CapAdd':service.get('cap_add'),'SecurityOpt':service.get('security_opt')}})
    except ValueError as error:return str(error)
    return target_hardening_problem(h,name)
COMPOSE_MOUNT_KEYS={'type','source','target','read_only','bind','volume','tmpfs','consistency'}
def check_compose_config(config,services,manifest):
    def refuse(text):raise ValueError(text+' DockNest does not move this app automatically.')
    binds={m['Source'] for c in manifest['containers'] for m in c['Mounts'] if m['Type']=='bind'}
    sockets={}
    for item in manifest_runtime_sockets(manifest):
        for c in manifest['containers']:
            service=((c.get('Config') or {}).get('Labels') or {}).get('com.docker.compose.service')
            if c.get('Name','').lstrip('/')==item['container'] and service:sockets.setdefault(service,set()).add((item['source'],item['destination']))
    volumes={m.get('Name') for c in manifest['containers'] for m in c['Mounts'] if m['Type']=='volume'}
    networks={n for c in manifest['containers'] for n in (c.get('NetworkSettings',{}).get('Networks') or {})}
    unknown=set(config)-COMPOSE_TOP_KEYS
    if unknown:refuse('The Compose files use %s.'%', '.join(sorted(unknown)))
    for kind in ['secrets','configs']:
        for key,item in (config.get(kind) or {}).items():
            if not isinstance(item,dict) or item.get('file') or item.get('external') or set(item)-{'name','environment','content'}:refuse('The Compose %s %s reads a file or an external source.'%(kind[:-1],key))
    declared_networks=config.get('networks') or {}
    used_networks={network for name in services for network in (((config.get('services') or {}).get(name) or {}).get('networks') or {'default':None})}
    for key,item in declared_networks.items():
        problem=compose_network_problem(item or {})
        if problem and key in used_networks:refuse('The Compose network %s %s.'%(key,problem))
    declared=config.get('volumes') or {}
    for key,item in declared.items():
        problem=compose_volume_problem(item or {})
        if problem:refuse('The Compose volume %s %s.'%(key,problem))
    for name in services:
        service=(config.get('services') or {}).get(name)
        if not isinstance(service,dict):raise ValueError('The Compose service %s is missing from the Compose files'%name)
        extra=set(service)-COMPOSE_SERVICE_KEYS
        if extra:refuse('The Compose service %s uses %s.'%(name,', '.join(sorted(extra))))
        problem=compose_hardening_problem(name,service)
        if problem:refuse(problem)
        for network,options in (service.get('networks') or {}).items():
            real=((declared_networks.get(network) or {}).get('name') or network)
            if real not in networks:refuse('The Compose service %s joins the network %s, which the old copy did not use.'%(name,real))
            if set(options or {})-COMPOSE_SERVICE_NETWORK_KEYS:refuse('The Compose service %s sets a fixed address or other network settings.'%name)
        for volume in service.get('volumes') or []:
            kind=volume.get('type');source=volume.get('source')
            if set(volume)-COMPOSE_MOUNT_KEYS:refuse('The Compose service %s uses mount settings DockNest cannot move.'%name)
            if kind=='bind' and (source,volume.get('target')) in sockets.get(name,set()):continue
            if kind=='bind':
                if source not in binds:raise ValueError('The Compose service %s mounts %s, which is not in the backup.'%(name,source))
                move_path(source)
            elif kind=='volume':
                real=(declared.get(source) or {}).get('name',source)
                if real not in volumes:raise ValueError('The Compose service %s uses the volume %s, which is not in the backup.'%(name,real))
            elif kind!='tmpfs':raise ValueError('The Compose service %s uses a %s mount, which DockNest cannot move.'%(name,kind))
def compose_up(compose,mid,mode,d,state,manifest,port_map,keys,tokens,target,rewritten):
    project=str(compose.get('project',''))
    if not re.fullmatch(r'[a-z0-9][a-z0-9_-]{0,63}',project):raise ValueError('Unsupported Compose project name')
    workdir=move_path(compose['workingDir']);files=[str(move_path(f)) for f in compose['files']]
    if not workdir.is_dir() or not all(pathlib.Path(f).is_file() for f in files):raise ValueError('The Compose project files were not copied to this server')
    text,ports,count=compose_override(compose,mid,mode,manifest,port_map,keys,tokens,target)
    override=d/('compose.%s.yaml'%mode)
    fd=os.open(override,os.O_WRONLY|os.O_CREAT|os.O_TRUNC|NOFOLLOW,0o600)
    with os.fdopen(fd,'w') as f:f.write(text)
    names=[c['Name'].lstrip('/') for c in manifest['containers']]
    command=['docker','compose','-p',project,'--project-directory',str(workdir)]+[part for f in files for part in ['-f',f]]+['-f',str(override)]
    others=[cid for cid in docker('ps','-aq','--filter','label=com.docker.compose.project='+project).decode().split()]
    owned=docker('ps','-aq','--filter','label=com.docker.compose.project='+project,'--filter','label=docknest.move='+mid).decode().split()
    if set(others)-set(owned):raise ValueError('A Compose project named %s already exists on this server. DockNest never joins or replaces it.'%project)
    check_compose_config(json.loads(run(command+['config','--format','json'],timeout=120)),[compose['services'][n] for n in names],manifest)
    for name in names:journal_resource(d,state,'containers',name)
    run(command+['up','--no-start','--no-build','--pull','never','--no-deps',*[compose['services'][n] for n in names]],timeout=1800)
    created=[]
    for name in names:
        ids=docker('ps','-aq','--filter','label=docknest.move='+mid,'--filter','label=com.docker.compose.project='+project,'--filter','label=com.docker.compose.service='+compose['services'][name]).decode().split()
        if len(ids)!=1:raise ValueError('Compose did not create %s as expected'%name)
        created.append(ids[0])
    return created,names,ports,rewritten+count
def read_mounts():
    try:return mount_table()
    except ValueError:return None
def copy_volume_folder(name):
    try:answer=docker('volume','inspect',name)
    except subprocess.SubprocessError:answer=b''
    try:return volume_folder(json.loads(answer)[0])
    except (ValueError,LookupError,TypeError,AttributeError):raise ValueError('DockNest could not read where the volume %s of this copy keeps its data on this server, so it does not delete the data of this copy. Check that Docker works there, then try again.'%name)
def refuse_mounted(paths,volumes=()):
    if not (paths or volumes):return
    table=read_mounts()
    if table is None:raise ValueError('DockNest could not read which storage is mounted on this server, so it does not delete the data of this copy. Try again.')
    folders=[*paths,*(copy_volume_folder(name) for name in volumes)]
    found=sorted({mount for folder in folders for mount in mounts_at(folder,table)})
    if found:raise ValueError('Other storage is mounted in the data of this copy (%s), so DockNest does not delete that data. Unmount it on this server, then try again.'%', '.join(found))
def remove_path(record):
    p=move_path(record['path'],own=True);refuse_mounted([record['path']])
    if p.is_symlink() or p.is_file():p.unlink()
    elif p.is_dir():
        if not getattr(shutil.rmtree,'avoids_symlink_attacks',False) and os.name=='posix':raise ValueError('Safe directory removal is unavailable on this host')
        shutil.rmtree(p)
    if record.get('restoreEmpty'):p.mkdir(mode=0o755)
def refuse_removal(req,mid,d,state):
    if (d/'finalized').exists():raise ValueError('This move finished; DockNest never removes a moved app automatically.')
    own,others=copy_containers(req,mid,d,state,test=True,removing=True);again=sorted(c['name'] for c in [*own,*(c for c in others if c['sameFile'])] if not c['labelled'])
    if again:raise ValueError('Container %s was created again outside DockNest, so DockNest does not remove it. Remove it on this server by hand, then try again.'%', '.join(again))
    refuse_users(others,'removes nothing','Stop it and move it off that data')
    unsure=sorted(c['name'] for c in others if c['known'] or c['inFolder'])
    if unsure:raise ValueError('DockNest cannot tell whether container %s on this server uses the data of this copy, so it removes nothing. If it is a copy of this app, remove it there by hand; if not, rename it or move it out of the folder of this app. Then try again.'%', '.join(unsure))
    created=state['created'];owned=docker('volume','ls','-q','--filter','label=docknest.move='+mid).decode().split() if created['volumes'] else []
    refuse_mounted([r['path'] for r in created['paths']],[name for name in created['volumes'] if name in owned])
def deploy_teardown(req):
    mid=move_id(req);d=MOVES_ROOT/mid
    if not d.exists():emit(result={'removed':True,'nothingToDo':True});return
    d,state=move_state(mid)
    refuse_removal(req,mid,d,state)
    unblock_mail(mid)
    ids=docker('ps','-aq','--filter','label=docknest.move='+mid).decode().split()
    if ids:docker('rm','-f',*ids)
    for path in state['created']['nginx']:
        p=pathlib.Path(path)
        if p.is_file() and p.read_text(errors='replace').startswith('# Managed by DockNest move %s;'%mid):
            p.unlink()
            try:nginx_reload()
            except Exception:pass
    for kind,listing in [('networks',['network','ls','-q']),('volumes',['volume','ls','-q'])]:
        owned=set(docker(*listing,'--filter','label=docknest.move='+mid).decode().split())
        for name in reversed(state['created'][kind]):
            if kind=='volumes' and name in owned:refuse_mounted([],[name]);docker('volume','rm',name)
            elif kind=='networks':
                found=docker('network','ls','-q','--filter','name=^'+re.escape(name)+'$','--filter','label=docknest.move='+mid).decode().split()
                if found:docker('network','rm',*found)
    for record in reversed(state['created']['paths']):remove_path(record)
    for image in state['created']['images']:
        try:docker('image','rm',image)
        except Exception:pass
    for root in state['created']['staging']:
        p=pathlib.Path(root)
        if p.exists() and p.parent==pathlib.Path('/var/lib/docker-backup-manager/restore'):shutil.rmtree(p,ignore_errors=True)
    counts={kind:len(values) for kind,values in state['created'].items()}
    shutil.rmtree(d,ignore_errors=True)
    emit(result={'removed':True,'counts':counts})
COPY_FORMAT='\t'.join(['{{.ID}}','{{.Names}}','{{.State}}',*('{{.Label "%s"}}'%label for label in ['docknest.move','docknest.move.mode','com.docker.compose.project','com.docker.compose.project.working_dir','com.docker.compose.project.config_files'])])
def real_path(value):return lexical(os.path.realpath(value))
def bind_sources(container):return [real_path(m['Source']) for m in container.get('Mounts') or [] if m.get('Type')=='bind']
def read_containers(names):
    records,_=inspect_each(list(names));read=[c for c in records if all(m.get('Source') for m in c.get('Mounts') or [] if m.get('Type')=='bind')]
    lost=set(names)-{c['Id'] for c in read}
    return read,sorted(names[cid] for cid in lost&set(docker('ps','-aq','--no-trunc').decode().split())) if lost else []
def data_users(mid,state,names,removing):
    created=state['created'];deployed=state['deployed'].values()
    paths=[r['path'] for r in created['paths']] if removing or not deployed else [p for copy in deployed for p in copy.get('paths') or []]
    volumes=set(created['volumes']) and set(created['volumes'])&set(docker('volume','ls','-q','--filter','label=docknest.move='+mid).decode().split())
    if not names or not (paths or volumes):return set()
    roots=[real_path(p) for p in paths];records,unreadable=read_containers(names)
    if unreadable:raise ValueError('DockNest could not read container %s on this server, so it changed nothing. Check that container there, then try again.'%', '.join(unreadable))
    return {c['Id'] for c in records if any(m.get('Type')=='volume' and m.get('Name') in volumes for m in c.get('Mounts') or []) or any(within(source,root) for source in bind_sources(c) for root in roots)}
def copy_containers(req,mid,d,state,test=False,removing=False):
    names={*state['created']['containers'],*((state['deployed'].get('live') or {}).get('containers') or [])};own=[];others=[]
    compose=req.get('compose') or {};project=compose.get('project') if names and any((d/('compose.%s.yaml'%mode)).is_file() for mode in ['live','test']) else None
    files={real_path(f) for f in compose.get('files') or []};lines=[line.split('\t',7) for line in docker('ps','-a','--no-trunc','--format',COPY_FORMAT).decode().splitlines()]
    users=data_users(mid,state,{line[0]:line[1] for line in lines if line[3]!=mid},removing)
    for cid,listed,status,move,mode,joined,folder,listing in lines:
        known=sorted(names.intersection(listed.split(',')))
        used={real_path(os.path.join(folder,f.strip())) for f in listing.split(',') if f.strip()};foreign=bool(used and files) and not used&files
        same=bool(project) and joined==project;inside=bool(project and folder) and folder==compose.get('workingDir') and not foreign
        found={'id':cid,'name':(known or [listed])[0],'running':status not in ['created','exited','dead'],'labelled':move==mid,'known':bool(known),'inFolder':inside,'sameFile':inside and bool(used&files),'usesData':cid in users}
        if found['labelled']:own+=[found] if test or mode=='live' else []
        elif same and (inside or known and not folder):own.append(found)
        elif same or known or inside or found['usesData']:others.append(found)
    return own,others
def refuse_users(containers,what,advice):
    users=sorted(c['name'] for c in containers if c['usesData'])
    if users:raise ValueError('Container %s on this server uses data of this copy, so DockNest %s. %s, then try again.'%(', '.join(users),what,advice))
def refuse_unknown(containers,step='Stop'):
    if not containers:return
    if step=='Stop':refuse_users(containers,'cannot confirm that the copy is stopped','Stop it')
    advice='If it belongs to this app, stop it there by hand; if not, stop or rename it. Then try again.' if step=='Stop' and all(c['known'] and not c['inFolder'] for c in containers) else step+' it there by hand, then try again.'
    raise ValueError('DockNest cannot confirm that container %s on this server belongs to this app, so it does not touch it. %s'%(', '.join(sorted(c['name'] for c in containers)),advice))
def missing_from_copy(state):
    names=(state['deployed'].get('live') or {}).get('running') or []
    return sorted(set(names)-set(docker('ps','-a','--format','{{.Names}}').decode().replace(',',' ').split())) if names else []
def deploy_status(req):
    mid=move_id(req);d=MOVES_ROOT/mid
    if not d.exists():emit(result={'present':False,'deployed':[],'finalized':False});return
    d,state=move_state(mid)
    if req.get('checkRemoval'):refuse_removal(req,mid,d,state)
    emit(result={'present':any(state['created'][k] for k in ['paths','volumes','networks','containers','nginx']),'deployed':sorted(state['deployed']),'finalized':(d/'finalized').exists(),**({'missing':missing_from_copy(state)} if req.get('checkContainers') else {})})
def move_test(req):
    mid=move_id(req)
    ids=docker('ps','-aq','--filter','label=docknest.move='+mid).decode().split()
    expected=set(req.get('running') or [])
    states=inspect(ids) if ids else []
    running=[c['Id'] for c in states if c['Name'].lstrip('/') in expected]
    if len(running)!=len(expected):raise ValueError('Not every copied container is present on this server')
    healthy=health(running)
    result={'containersHealthy':healthy,'http':None}
    if not healthy:raise ValueError('The copied containers are not healthy')
    http=req.get('http')
    if http:
        if not DOMAIN.fullmatch(str(http.get('host',''))):raise ValueError('Invalid test domain')
        path=str(http.get('path') or '/')
        if not path.startswith('/') or any(ch in path for ch in '\r\n '):raise ValueError('Invalid test path')
        status,body=wait_probe(int(http['port']),http['host'],path,int(req.get('seconds',60)))
        result['http']={'port':int(http['port']),'status':status,'ok':status is not None and status<400 and b'dbm-maintenance-v1' not in body}
        if not result['http']['ok']:raise ValueError('The copy did not answer for %s (HTTP %s).'%(http['host'],status if status is not None else 'no response'))
    emit(result=result)
def restore_policies(retired):
    for c in retired.get('containers',[]):
        policy=c.get('restartPolicy') if c.get('restartPolicy') in ['no','always','unless-stopped','on-failure'] else 'no'
        docker('update','--restart='+policy,c['id'])
def move_resume_source(req):
    d=MOVES_ROOT/move_id(req);cfg=req['config'];running=[c for c in req.get('running') or [] if isinstance(c,str) and SAFE_NAME.fullmatch(c)]
    if cfg.get('kind')=='static':emit(result={'resumed':True,'static':True});return
    cfg.setdefault('maintenance',{})
    skip_refused_probes(cfg)
    plan=backup_plan(cfg)
    records=[p for p in [d/'retired.json',d/'retired.pending'] if p.is_file()]
    if records:
        present=set(docker('ps','-aq','--no-trunc').decode().split())
        restore_policies({'containers':[c for c in json.loads(records[0].read_text()).get('containers',[]) if c['id'] in present]})
    if running:restart_services([cid for cid in plan['restartOrder'] if cid in running],plan['services'])
    cfg['_runningContainers']=running
    until=time.time()+120
    while running and time.time()<until and not health(running,probe_url(cfg,'health'),cfg.get('domains',()),fallback=True):time.sleep(2)
    if running and not health(running,probe_url(cfg,'health'),cfg.get('domains',()),fallback=True):raise ValueError('The old app did not become healthy; its maintenance page stays on.')
    if cfg['maintenance'].get('required') and (pathlib.Path(cfg['maintenance'].get('directory',''))/'enabled').exists():maintenance(cfg,False)
    for p in records:p.unlink()
    emit(result={'resumed':True,'running':len(running)})
def saved_containers(*records):
    return next(({c['id']:c for c in json.loads(p.read_text()).get('containers',[])} for p in records if p.is_file()),{})
def move_retire_source(req):
    mid=move_id(req);cfg=req['config']
    d,_=move_state(mid,create=True);record=d/'retired.json';kept=set(saved_containers(record))
    known={'leftOut':req['leftOut']} if left_out_known(req.get('leftOut')) else {}
    if cfg.get('kind')=='static':
        if record.is_file():emit(result=json.loads(record.read_text()));return
        result={'containers':[],'static':True,**({'documentRoot':cfg['documentRoot']} if cfg.get('documentRoot') else {}),**known}
    else:
        cs=inspect(cfg.get('containers',[]));pending=record.with_suffix('.pending');saved=saved_containers(record,pending)
        if record.is_file() and not any(c['State'].get('Running') for c in cs):emit(result=json.loads(record.read_text()));return
        before={cid:c['restartPolicy'] for cid,c in saved.items()}
        result={'containers':[{'id':c['Id'],'name':c['Name'].lstrip('/'),'restartPolicy':before.get(c['Id']) or (c['HostConfig'].get('RestartPolicy') or {}).get('Name') or 'no'} for c in cs],**dict(zip(('volumes','binds'),old_data(cs))),**known}
        if cfg.get('mountExclusions'):result['mountExclusions']=cfg['mountExclusions']
        atomic_json(pending,result)
        for c in cs:
            if c['State'].get('Running'):docker('stop','--time',str(int(cfg.get('stopTimeout',60))),c['Id'])
            docker('update','--restart=no',c['Id'])
    if not kept & {c['id'] for c in result['containers']}:(d/'removing.json').unlink(missing_ok=True)
    atomic_json(record,result);emit(result=result)
def move_finalize_target(req):
    mid=move_id(req);d,state=move_state(mid)
    if not state['deployed'].get('live') or missing_from_copy(state):raise ValueError('The copy of this move is not on this server')
    atomic_json(d/'finalized',{'at':time.time()});emit(result={'finalized':True})
def move_certificate(req):
    mid=move_id(req);d,state=move_state(mid)
    n=json.loads((d/'nginx.json').read_text()) if (d/'nginx.json').is_file() else None
    if not n:emit(result={'status':'skipped','reason':'no-nginx'});return
    domains=[x for x in n['domains'] if DOMAIN.fullmatch(x)]
    command='certbot --nginx --cert-name docknest-%s %s'%(n['siteId'],' '.join('-d '+x for x in domains))
    if not shutil.which('certbot') or not pathlib.Path('/etc/letsencrypt/accounts').is_dir():emit(result={'status':'needs-owner','reason':'no-certbot' if not shutil.which('certbot') else 'no-account','command':command});return
    try:run(['certbot','certonly','--webroot','-w',str(ACME_ROOT/str(n['siteId'])),'--non-interactive','--keep-until-expiring','--cert-name','docknest-'+str(n['siteId']),*[part for x in domains for part in ['-d',x]]],timeout=300)
    except Exception:emit(result={'status':'needs-owner','reason':'certbot-failed','command':command});return
    live=pathlib.Path('/etc/letsencrypt/live')/('docknest-'+str(n['siteId']))
    write_nginx(d,state,mid,n,{'cert':str(live/'fullchain.pem'),'key':str(live/'privkey.pem')})
    emit(result={'status':'issued','certName':'docknest-'+str(n['siteId'])})
def move_stop_target(req):
    mid=move_id(req);d,state=move_state(mid);test=bool(req.get('withTestCopy'));own,others=copy_containers(req,mid,d,state,test);refuse_unknown([c for c in others if c['running']])
    record=d/'stopped.json';saved=saved_containers(record,d/'stopped.pending')
    n=json.loads((d/'nginx.json').read_text()) if (d/'nginx.json').is_file() else None
    if n:
        flag=move_path(n['maintenanceDirectory'],own=True)/'enabled'
        if flag.is_symlink():raise ValueError('Maintenance flag cannot be a symbolic link')
        if not flag.exists():flag.touch(mode=0o644);mark_flag(flag.parent)
    cs=inspect([c['id'] for c in own]) if own else []
    if record.is_file() and all(c['Id'] in saved and not c['State'].get('Running') for c in cs):emit(result=json.loads(record.read_text()));return
    result={'containers':[saved.get(c['Id']) or {'id':c['Id'],'name':c['Name'].lstrip('/'),'restartPolicy':(c['HostConfig'].get('RestartPolicy') or {}).get('Name') or 'no','running':bool(c['State'].get('Running'))} for c in cs],'maintenance':bool(n)}
    atomic_json(d/'stopped.pending',result)
    for c in cs:
        if c['State'].get('Running'):docker('stop','--time','60',c['Id'])
        docker('update','--restart=no',c['Id'])
    own,others=copy_containers(req,mid,d,state,test);refuse_unknown([c for c in others if c['running']])
    if any(c['running'] for c in own):raise ValueError('The copy still runs on this server although DockNest stopped it. Try again.')
    atomic_json(record,result);emit(result=result)
def move_start_target(req):
    mid=move_id(req);d,state=move_state(mid);live=state['deployed'].get('live')
    if not live:raise ValueError('The copy of this move is not on this server')
    records=[p for p in [d/'stopped.json',d/'stopped.pending'] if p.is_file()]
    wanted=live.get('running') or [];own,others=copy_containers(req,mid,d,state) if records or wanted else ([],[]);found={c['name']:c['id'] for c in own}
    refuse_unknown([c for c in others if c['name'] in wanted],'Rename or remove')
    if any(name not in found for name in wanted):raise ValueError('A container of the copy is missing on this server')
    stopped=[{**c,'id':found[c['name']]} for c in saved_containers(*records).values() if c['name'] in found]
    restore_policies({'containers':stopped});running=[found[name] for name in dict.fromkeys([*wanted,*(c['name'] for c in stopped if c.get('running'))])]
    if running:restart_services(running)
    n=json.loads((d/'nginx.json').read_text()) if (d/'nginx.json').is_file() else None
    if n:
        page=move_path(n['maintenanceDirectory'],own=True);drop_flag_mark(page)
        if maintenance_holder(page) not in ('manual','unknown'):(page/'enabled').unlink(missing_ok=True)
    for p in records:p.unlink()
    emit(result={'started':len(running)})
def move_unretire_source(req):
    mid=move_id(req);cfg=req['config'];d,_=move_state(mid)
    record=d/'retired.json';done=d/'unretired.json'
    if not record.is_file():
        if done.is_file():emit(result=json.loads(done.read_text()));return
        raise ValueError('DockNest has no record of the stopped old copy for this move')
    retired=json.loads(record.read_text());restore_policies(retired)
    running=[c for c in req.get('running') or [] if isinstance(c,str) and SAFE_NAME.fullmatch(c)]
    if cfg.get('kind')!='static' and running:
        cfg.setdefault('maintenance',{});skip_refused_probes(cfg);plan=backup_plan(cfg)
        restart_services([cid for cid in plan['restartOrder'] if cid in running],plan['services'])
        cfg['_runningContainers']=running
        until=time.time()+120
        while time.time()<until and not health(running,probe_url(cfg,'health'),cfg.get('domains',()),fallback=True):time.sleep(2)
        if not health(running,probe_url(cfg,'health'),cfg.get('domains',()),fallback=True):raise ValueError('The old app did not become healthy after starting it again.')
        if cfg['maintenance'].get('required') and (pathlib.Path(cfg['maintenance'].get('directory',''))/'enabled').exists():maintenance(cfg,False)
    result={'started':len(running),'containers':retired.get('containers',[])}
    atomic_json(done,result);record.unlink();emit(result=result)
def left_out_known(value):return isinstance(value,list) and all(isinstance(item,str) and os.path.isabs(item) for item in value)
def old_data(cs):
    return list(dict.fromkeys(m['Name'] for c in cs for m in c['Mounts'] if m['Type']=='volume')),list(dict.fromkeys(m['Source'] for c in cs for m in c['Mounts'] if m['Type']=='bind' and m.get('RW',True) and not known_socket_mount(m)))
def static_folders(cfg,retired,documented):
    if not retired.get('static'):return [],[]
    known=sorted({lexical(value) for value in [retired.get('documentRoot'),*(documented if isinstance(documented,list) else [])] if isinstance(value,str) and value})
    root=cfg.get('documentRoot') if cfg.get('kind')=='static' else None
    return ([root],[]) if root and known==[lexical(root)] else ([],known or [lexical(value) for value in [root] if value])
def left_out_paths(cfg,retired,req):
    lists=[source['leftOut'] for source in (retired,req) if source.get('leftOut') is not None]
    for source in (cfg,retired):
        declared=source.get('mountExclusions') or []
        lists.append([item.get('path') if isinstance(item,dict) else None for item in declared] if isinstance(declared,list) else None)
    known=len(lists)>2 and all(left_out_known(paths) for paths in lists)
    return sorted({form for paths in lists if left_out_known(paths) for value in paths for form in resolved(value)}),known
def foreign_storage(source,tables,left_out):
    forms=resolved(source)
    if any(table is None for table in tables) or any(within(form,path) or within(path,form) for form in forms for path in left_out):return True
    return any(mounts_at(source,table) or not all(local_only(form,table) for form in forms) for table in tables)
def path_missing(path):
    try:os.lstat(path)
    except (FileNotFoundError,NotADirectoryError):return True
    except OSError:pass
    return False
def volume_missing(name):
    return name not in docker('volume','ls','-q','--filter','name=^'+re.escape(name)+'$').decode().split()
def volume_stays(name,before,left_out):
    try:
        found=json.loads(docker('volume','inspect',name))[0];folder=volume_folder(found)
        if (found.get('Driver') or 'local')!='local' or any((found.get('Options') or {}).get(key) for key in ('type','device')):return True
        if not within(real_path(found['Mountpoint']),real_path(folder)):return True
    except (subprocess.SubprocessError,ValueError,LookupError,TypeError,AttributeError):return True
    return foreign_storage(folder,[before,read_mounts()],left_out)
def silent_storage(paths,table):
    asked={};until=time.monotonic()+4*CAPTURE_SECONDS
    while table:
        steps=dict.fromkeys(str(step) for path in paths for form in [pathlib.PurePosixPath(follow_links(path,table))] for step in [*reversed(form.parents),form]);places=[]
        for step in steps:
            mount=visible_mount(step,table)
            if mount is None or mount['filesystem'] in LINK_FILESYSTEMS:continue
            place=mount['path']
            if mount['filesystem']=='autofs' and asked.get(place) and posixpath.dirname(step)==place:place=step
            if place not in asked and place not in places:places.append(place)
        if not places:return []
        left=min(CAPTURE_SECONDS,until-time.monotonic())
        if left<=0:return places
        found=probe_folders(places,left,True);asked.update(found)
        silent=[place for place in places if (found[place] or {}).get('type')=='timeout']
        if silent or not any(m['filesystem']=='autofs' for m in table):return silent
        table=read_mounts()
def volume_mountpoints(names):
    result=[]
    for name in names:
        try:answer=docker('volume','inspect',name)
        except subprocess.SubprocessError:continue
        try:result.append(json.loads(answer)[0]['Mountpoint'])
        except (ValueError,LookupError,TypeError):continue
    return result
def removal_paths(cfg,retired,req,ids,work,strange):
    paths=[*strange,*(req.get('keepPaths') or [])];resumed=bool(work['started'] or any(work['removed'].values()))
    for source in (retired,req):paths+=source['leftOut'] if isinstance(source.get('leftOut'),list) else []
    for source in (cfg,retired):paths+=[item.get('path') for item in source.get('mountExclusions') or [] if isinstance(item,dict)] if isinstance(source.get('mountExclusions'),list) else []
    try:paths+=[root for _,_,children in nginx_servers() for root in nginx_roots(children)]
    except Exception:pass
    if req.get('deleteData') or resumed:paths+=work['binds']
    if req.get('deleteData'):
        paths+=volume_mountpoints(work['volumes'])
        others=[cid for cid in docker('ps','-aq','--no-trunc').decode().split() if cid not in ids] if work['binds'] else []
        paths+=[m.get('Source') for c in (inspect(others) if others else []) for m in c['Mounts']]
    return list(dict.fromkeys(path for path in paths if isinstance(path,str) and path.startswith('/')))
def refuse_silent_storage(paths,table,again):
    silent=silent_storage(paths,table)
    if silent:raise ValueError('The storage at %s does not answer, so DockNest %s. Connect it or unmount it, then try again.'%(', '.join(silent),'did not remove anything more' if again else 'removed nothing'))
def move_remove_old(req):
    mid=move_id(req);cfg=req['config'];d,_=move_state(mid)
    record=d/'retired.json';done=d/'removed.json';progress=d/'removing.json'
    if not record.is_file():
        if done.is_file():emit(result=json.loads(done.read_text()));return
        raise ValueError('DockNest has no record of the stopped old copy for this move')
    retired=json.loads(record.read_text());ids=[c['id'] for c in retired.get('containers',[])]
    existing=[cid for cid in ids if docker('ps','-aq','--no-trunc','--filter','id='+cid).decode().split()]
    cs=inspect(existing) if existing else []
    if any(c['State'].get('Running') for c in cs):raise ValueError('The old copy is running again, so DockNest does not remove it.')
    folders,strange=static_folders(cfg,retired,req.get('documentRoots'))
    volumes,binds=old_data(cs);recorded=isinstance(retired.get('volumes'),list) and isinstance(retired.get('binds'),list)
    if recorded:volumes,binds=[list(dict.fromkeys([*retired[kind],*found])) for kind,found in [('volumes',volumes),('binds',binds)]]
    if progress.is_file():
        work=json.loads(progress.read_text())
        for kind,name,found in [('volumes','volumes',volumes),('binds','paths',binds)]:work[kind]=list(dict.fromkeys([*work[kind],*(value for value in found if value not in work['removed'][name])]))
    else:work={'containers':len(cs),'volumes':volumes,'binds':binds,'removed':{'volumes':[],'paths':[]},'started':[],'dataUnknown':not (recorded or retired.get('static')) and (not ids or len(existing)<len(ids))}
    if retired.get('static'):work['binds']=[value for value in folders if value not in work['removed']['paths']]
    volumes=work['volumes'];binds=work['binds'];before=read_mounts()
    refuse_silent_storage(removal_paths(cfg,retired,req,ids,work,strange),before,progress.is_file() or len(existing)<len(ids))
    left_out,known=left_out_paths(cfg,retired,req)
    def deleting(value):
        if value not in work['started']:work['started'].append(value);atomic_json(progress,work)
    def finished(kind,pending,name,value):
        work[kind]=[item for item in work[kind] if item!=pending];work['started']=[item for item in work['started'] if item!=pending];work['removed'][name].append(value);atomic_json(progress,work)
    keep=[lexical(value) for value in req.get('keepPaths') or [] if isinstance(value,str) and value.startswith('/')]
    try:keep+=[lexical(site['documentRoot']) for site in nginx_sites() if site.get('documentRoot')]
    except Exception:pass
    keep=list(dict.fromkeys(keep+[lexical(os.path.realpath(value)) for value in keep]))
    homes={'/home','/root'}
    try:homes|={lexical(entry.pw_dir) for entry in __import__('pwd').getpwall() if entry.pw_dir.startswith('/')}
    except Exception:pass
    atomic_json(progress,work)
    for c in cs:docker('rm',c['Id'])
    for name in [name for name in volumes if name in work['started'] and volume_missing(name)]:finished('volumes',name,'volumes',name)
    for source in [source for source in binds if source in work['started'] and path_missing(source)]:finished('binds',source,'paths',source)
    volumes=work['volumes'];binds=work['binds'];strange=[path for path in strange if not path_missing(path)];touched=bool(work['started'] or any(work['removed'].values()))
    result={'containers':work['containers'],**work['removed'],'dataKept':not req.get('deleteData') and not touched}
    if not req.get('deleteData'):result['keptVolumes']=[name for name in volumes if not volume_missing(name)]
    if touched and not req.get('deleteData'):result.update(stopped=True,kept=[lexical(source) for source in binds if not path_missing(source)]+strange)
    if req.get('deleteData'):
        others=docker('ps','-aq').decode().split()
        used=[m for c in (inspect(others) if others else []) for m in c['Mounts']]
        for name in volumes:
            shared=any(m['Type']=='volume' and m.get('Name')==name for m in used)
            if not shared and volume_missing(name):continue
            if shared or not known or volume_stays(name,before,left_out):result.setdefault('keptVolumes',[]).append(name);continue
            deleting(name);docker('volume','rm',name);finished('volumes',name,'volumes',name)
        result['kept']=list(strange)
        for source in binds:
            path=lexical(source);real=lexical(os.path.realpath(source))
            shared=any(within(real,lexical(os.path.realpath(m['Source']))) or within(lexical(os.path.realpath(m['Source'])),real) for m in used)
            home=any(candidate==h or (candidate.startswith('/home/') and len(pathlib.PurePosixPath(candidate).parts)<=3) for candidate in [path,real] for h in homes)
            if shared or home or any(within(candidate,k) or within(k,candidate) for candidate in [path,real] for k in keep):result['kept'].append(path);continue
            try:p=move_path(source)
            except ValueError:result['kept'].append(path);continue
            if path_missing(p):continue
            if not known or foreign_storage(source,[before],left_out) or protected_subpaths(path)[0] or foreign_storage(source,[read_mounts()],left_out):result['kept'].append(path);continue
            if not (p.is_symlink() or p.is_file() or p.is_dir()):result['kept'].append(path);continue
            deleting(source)
            if p.is_symlink() or p.is_file():p.unlink()
            else:shutil.rmtree(p)
            finished('binds',source,'paths',str(p))
        if not known and (result['kept'] or result.get('keptVolumes')):result['leftOutUnknown']=True
    if work['started']:result['partlyDeleted']=[lexical(value) for value in work['started']]
    if work['dataUnknown']:result['dataUnknown']=True
    atomic_json(done,result);record.unlink();progress.unlink(missing_ok=True);emit(result=result)
