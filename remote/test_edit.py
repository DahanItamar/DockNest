import unittest, tempfile, pathlib, json, io, os, errno, sys, re, shutil, subprocess, types, uuid
from unittest.mock import patch
sys.path.insert(0,str(pathlib.Path(__file__).parent))
import helper_path
import helper

EDIT='3f2b8c1e-7d4a-4b6e-9f10-2a3b4c5d6e7f'
SITE='site-1'
SECRET='S3cr3t-Value-xyz!'
BUILD=pathlib.Path(__file__).resolve().parent.parent/'build'

def posix(path):
    text=(os.path.realpath(path) if os.name=='posix' else str(path)).replace('\\','/')
    return text[2:] if re.match(r'^[A-Za-z]:',text) else text

def interpolate(value,env):
    if isinstance(value,str):return re.sub(r'\$\{([A-Za-z_][A-Za-z0-9_]*)\}',lambda m:env.get(m[1],''),value)
    if isinstance(value,list):return [interpolate(v,env) for v in value]
    if isinstance(value,dict):return {k:interpolate(v,env) for k,v in value.items()}
    return value

def parse_env(text):
    values={}
    for line in text.splitlines():
        m=re.match(r'\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$',line)
        if not m:continue
        v=m[2]
        if v[:1] in '"\'' and v.endswith(v[:1]) and len(v)>1:v=v[1:-1]
        values[m[1]]=v
    return values

class FakeDocker:
    def __init__(self,base):
        self.base=base;self.calls=[];self.version=b'2.29.1\n';self.pull_fail=False;self.up_fail=False
        self.containers=[];self.volumes=['shop_data'];self.networks=['shop_default'];self.tags={};self.created=[]
        self.on_up=None;self.single=None;self.config_hook=None;self.env_file_seen=None;self.stops=[];self.holders={};self.missing={'shop:2.0','ghost:5.1'};self.registry={'shop:2.0','ghost:5.1'};self.pulled=[]
        self.isolated=[];self.isolation_fail=0;self.isolated_hook=None;self.volume_options={}
    def __call__(self,args,timeout=120,env=None):
        if args[0]=='unshare':
            spec=json.loads(args[args.index('-c')+2]);inner=args[args.index('-c')+3:]
            self.isolated.append({'prefix':list(args[:args.index('-c')+1]),'spec':spec,'args':inner})
            if self.isolation_fail:raise subprocess.CalledProcessError(self.isolation_fail,['unshare','--mount'])
            if self.isolated_hook:self.isolated_hook(spec,inner)
            args=inner
        self.calls.append({'args':list(args),'env':dict(env or {})})
        if args[:2]!=['docker','compose'] or args[2:4]==['version','--short']:return self.docker(args[1:])
        tail=args[args.index('--project-directory')+2:]
        while tail and tail[0]=='--env-file':tail=tail[2:]
        if tail[0]=='config':return self.config(args)
        if tail[0]=='pull':
            if self.pull_fail:raise subprocess.CalledProcessError(1,args[:2])
            self.pulled.append(list(tail[2:]));self.missing-=self.registry
            return b''
        if tail[0]=='stop':self.stops.append(list(args));self.run([c['Id'] for c in self.containers],False);return b''
        if tail[0]=='up':
            if self.up_fail:raise subprocess.CalledProcessError(1,args[:2])
            self.run([c['Id'] for c in self.containers],True)
            if self.on_up:self.on_up(args)
            return b''
        raise AssertionError('unexpected compose call %r'%tail)
    def run(self,ids,running):
        for c in self.containers:
            if c['Id'] in ids and c.get('State'):c['State']['Running']=running
    def config(self,args):
        files=[args[i+1] for i,a in enumerate(args) if a=='-f'];envs=[args[i+1] for i,a in enumerate(args) if a=='--env-file']
        directory=args[args.index('--project-directory')+1];first='--no-interpolate' in args
        model={'name':args[args.index('-p')+1],'services':{}}
        for f in files:
            data=json.loads(pathlib.Path(f).read_text())
            for k,v in data.items():
                if k=='services':
                    for name,svc in v.items():model['services'].setdefault(name,{}).update(svc)
                else:model.setdefault(k,{}).update(v) if isinstance(v,dict) else model.__setitem__(k,v)
        if self.config_hook:model=self.config_hook(model,first)
        if first:return json.dumps(model).encode()
        default=pathlib.Path(directory)/'.env'
        values={}
        for e in envs or ([str(default)] if default.exists() else []):values.update(parse_env(pathlib.Path(e).read_text()))
        model=interpolate(model,values)
        for svc in model['services'].values():
            if 'env_file' in svc:svc['env_file']=[{'path':p if p.startswith('/') else directory+'/'+p,'required':True} for p in svc['env_file']]
            for m in svc.get('volumes') or []:
                if m.get('type')=='bind' and m['source'].startswith('./'):m['source']=directory+m['source'][1:]
        return json.dumps(model).encode()
    def docker(self,args):
        if args[:3]==['compose','version','--short']:return self.version
        if args[:2]==['ps','-aq']:return '\n'.join(c['Id'] for c in self.containers).encode()
        if args[0]=='inspect':
            if args[1:3]==['--type','container']:
                name=args[3]
                if name in self.holders:return json.dumps([{'Id':'hold-'+name,'Name':'/'+name,'Image':self.holders[name]}]).encode()
                found=[c for c in ([self.single] if self.single else [])+self.created if c and c['Name'].lstrip('/')==name]
                if not found:raise subprocess.CalledProcessError(1,['docker','inspect'])
                return json.dumps(found[-1:]).encode()
            return json.dumps([c for c in self.containers if c['Id'] in args[1:]]).encode()
        if args[:2]==['image','inspect']:
            if args[2:4]==['--format','{{.Id}}']:
                if args[4] in self.missing:raise subprocess.CalledProcessError(1,['docker','image','inspect'])
                return b'sha256:'+b'1'*64+b'\n'
            return json.dumps([{'Config':{'Env':['PATH=/usr/bin'],'Labels':{'img':'1'},'Cmd':['run'],'Entrypoint':None,'WorkingDir':'/app','User':'','Healthcheck':None}}]).encode()
        if args[0]=='tag':self.tags[args[2]]=args[1];return b''
        if args[:2]==['volume','inspect']:return json.dumps([{'Name':name,'Driver':'local','Options':self.volume_options.get(name)} for name in args[2:]]).encode()
        if args[0] in ('volume','network') and args[1]=='ls':return '\n'.join(self.volumes if args[0]=='volume' else self.networks).encode()
        if args[0] in ('volume','network') and args[1]=='rm':
            (self.volumes if args[0]=='volume' else self.networks).remove(args[2]);return b''
        if args[:2]==['image','rm']:self.tags.pop(args[-1],None);return b''
        if args[0]=='pull':
            if self.pull_fail:raise subprocess.CalledProcessError(1,['docker','pull'])
            self.pulled.append([args[1]])
            if args[1] in self.registry:self.missing.discard(args[1])
            return b''
        if args[0]=='stop':self.stops.append(list(args));self.run(args,False);return b''
        if args[0]=='rename':
            for c in [self.single]+self.created:
                if c and (c['Id']==args[1] or c['Name'].lstrip('/')==args[1]):c['Name']='/'+args[2]
            return b''
        if args[0]=='create' and any(str(a).startswith('docknest.edit.hold=') for a in args):
            name=args[args.index('--name')+1]
            if name in self.holders:raise subprocess.CalledProcessError(1,['docker','create'])
            self.holders[name]=args[-1];return ('hold-%s\n'%name).encode()
        if args[0]=='create':
            env_file=args[args.index('--env-file')+1]
            self.env_file_seen={'exists':os.path.exists(env_file),'text':pathlib.Path(env_file).read_text(),'path':env_file}
            new={'Id':'new%d'%len(self.created),'Name':'/'+args[args.index('--name')+1],'State':{'Running':False}}
            self.created.append(new);return (new['Id']+'\n').encode()
        if args[0]=='rm':
            target=args[-1];self.holders.pop(target,None);self.created=[c for c in self.created if c['Id']!=target and c['Name'].lstrip('/')!=target]
            if self.single and self.single['Id']==target:self.single=None
            return b''
        if args[0] in ('start','network'):return b''
        raise AssertionError('unexpected docker call %r'%args)
    def argv_text(self):return '\n'.join(' '.join(c['args']) for c in self.calls)

def compose_doc(services,**top):
    return json.dumps({'services':services,**top},indent=2)+'\n'

LOCAL_DISK={'id':'1','device':'8:1','root':'/','path':'/','filesystem':'ext4','readOnly':False}
class EditCase(unittest.TestCase):
    def setUp(self):
        self.mounts=[LOCAL_DISK];table=patch('helper.mount_table',side_effect=lambda *_:self.mounts);table.start();self.addCleanup(table.stop)
        BUILD.mkdir(exist_ok=True)
        self.tmp=pathlib.Path(tempfile.mkdtemp(prefix='edit-test-',dir=str(BUILD)))
        self.root=posix(self.tmp)+'/site';os.makedirs(self.root+'/data');os.makedirs(self.root+'/data/uploads')
        self.compose=self.root+'/compose.yaml';self.envfile=self.root+'/.env'
        self.services={'web':{'image':'shop:${TAG}','environment':{'MODE':'prod'},'env_file':['.env'],
                'ports':[{'mode':'ingress','target':80,'published':'8080','protocol':'tcp','host_ip':'127.0.0.1'}],
                'volumes':[{'type':'bind','source':'./data','target':'/data'}],'labels':{'app':'shop'}},
            'proxy':{'image':'proxy:1','volumes':[{'type':'bind','source':'/var/run/docker.sock','target':'/var/run/docker.sock','read_only':True}]},
            'db':{'image':'${DBIMG}','environment':{'POSTGRES_PASSWORD':'${DB_PASSWORD}'}}}
        pathlib.Path(self.compose).write_bytes((compose_doc(self.services).encode()))
        self.env_text='# shop settings\nTAG=1.0\nexport DB_PASSWORD="old pass#1"\nDBIMG=postgres:16\n'
        pathlib.Path(self.envfile).write_bytes((self.env_text).encode())
        self.fake=FakeDocker(self.tmp)
        self.fake.containers=[{'Id':'c-%s'%s,'Image':'sha256:'+str(i)*64,'Config':{'Image':img,'Labels':{'com.docker.compose.service':s,'com.docker.compose.project':'shop'}},'State':{'Running':True,'Status':'running','StartedAt':'2020-01-01T00:00:00.0Z'},'Mounts':[{'Type':'bind','Source':self.root+'/data','Destination':'/data','RW':True}] if s=='web' else []} for i,(s,img) in enumerate([('web','shop:1.0'),('proxy','proxy:1'),('db','postgres:16')],1)]
        self.events=io.StringIO();self.maint=[]
        self.patches=[patch('helper.edit_exec',side_effect=self.fake),patch('helper.EVENT_STREAM',self.events),patch('helper.EDITS_ROOT',pathlib.Path(posix(self.tmp)+'/edits')),
            patch('helper.INCREMENTAL_ROOT',pathlib.Path(posix(self.tmp)+'/incremental')),patch('helper.listening_ports',return_value=[22,8080,3306]),
            patch('helper.maintenance',side_effect=lambda cfg,enabled:self.maint.append(enabled)),patch('helper.skip_refused_probes',return_value={}),patch('helper.edit_sandbox_ready',return_value=True)]
        if os.name!='posix':self.patches.append(patch('helper.atomic_json',side_effect=lambda path,value:pathlib.Path(path).write_bytes(json.dumps(value).encode())))
        for p in self.patches:p.start()
    def tearDown(self):
        for p in reversed(self.patches):p.stop()
        shutil.rmtree(self.tmp,ignore_errors=True)
    def request(self,operation,**extra):
        req={'operation':operation,'editId':EDIT,'siteId':SITE,'allowedRoots':[self.root],
             'invocation':{'project':'shop','files':[self.compose],'projectDirectory':self.root,'envFiles':[]},
             'config':{'maintenance':{'directory':self.root+'/maint'},'containers':[]},**extra}
        return req
    def run_op(self,operation,**extra):
        self.events.seek(0);self.events.truncate()
        helper.edit_operation(self.request(operation,**extra))
        lines=[json.loads(l) for l in self.events.getvalue().splitlines() if l.strip()]
        results=[l['result'] for l in lines if 'result' in l]
        self.assertEqual(len(results),1,lines)
        return results[0]
    def sha(self,path):return helper.edit_sha(pathlib.Path(path).read_bytes())
    def candidate(self,services=None,**top):
        return [{'path':self.compose,'sha256':self.sha(self.compose),'text':compose_doc(services if services is not None else self.services,**top)}]
    def edited(self,**changes):
        services=json.loads(json.dumps(self.services))
        for path,value in changes.items():
            service,key=path.split('.',1);services.setdefault(service,{})[key]=value
        return services
    def refused(self,result,code):
        self.assertFalse(result['ok'],result);self.assertEqual(result['code'],code,result)
        self.assertEqual(result['reason'],helper.EDIT_REASONS[code] if code!='FILE_CHANGED' or result['reason']==helper.EDIT_REASONS['FILE_CHANGED'] else helper.EDIT_REASONS['FILE_CHANGED_APPLY'])

class EnvEditor(unittest.TestCase):
    def roundtrip(self,text,edits):return helper.edit_env_apply(text,edits)
    def test_keeps_comments_order_quoting_and_export(self):
        text='# top comment\n\nA=1\nexport B="two words"\nC=\'single\'\n# trailing comment\nD=plain # inline\n'
        out=self.roundtrip(text,[{'key':'B','value':'new value'},{'key':'C','value':'it is'}])
        self.assertEqual(out,'# top comment\n\nA=1\nexport B="new value"\nC=\'it is\'\n# trailing comment\nD=plain # inline\n')
        self.assertEqual(helper.edit_env_keys(out),['A','B','C','D'])
    def test_crlf_and_missing_final_newline(self):
        text='A=1\r\nB=2\r\nC=3'
        self.assertEqual(self.roundtrip(text,[{'key':'B','value':'x'}]),'A=1\r\nB=x\r\nC=3')
        self.assertEqual(self.roundtrip(text,[{'key':'D','value':'4'}]),'A=1\r\nB=2\r\nC=3\r\nD=4')
        self.assertEqual(self.roundtrip(text,[{'key':'C','remove':True}]),'A=1\r\nB=2')
        self.assertEqual(self.roundtrip('A=1\n',[{'key':'B','value':'2'}]),'A=1\nB=2\n')
        self.assertEqual(self.roundtrip('',[{'key':'B','value':'2'}]),'B=2\n')
    def test_values_are_quoted_so_compose_reads_them_literally(self):
        self.assertEqual(self.roundtrip('A=1\n',[{'key':'A','value':'has #hash and $DOLLAR'}]),"A='has #hash and $DOLLAR'\n")
        self.assertEqual(self.roundtrip('A=1\n',[{'key':'A','value':"it's $x"}]),'A="it\'s \\$x"\n')
        self.assertEqual(self.roundtrip('A="1"\n',[{'key':'A','value':'a"b\\c'}]),'A="a\\"b\\\\c"\n')
        self.assertEqual(self.roundtrip('A=1\n',[{'key':'A','value':'simple-1.2'}]),'A=simple-1.2\n')
    def test_multiline_quoted_value_is_one_entry(self):
        text='A="line one\nline two"\nB=2\n'
        self.assertEqual(helper.edit_env_keys(text),['A','B'])
        self.assertEqual(self.roundtrip(text,[{'key':'A','value':'one'}]),'A="one"\nB=2\n')
    def test_unparsed_lines_survive_untouched(self):
        text='not a pair\nexport\nA=1\n  # indented comment\n'
        self.assertEqual(self.roundtrip(text,[{'key':'A','value':'2'}]),'not a pair\nexport\nA=2\n  # indented comment\n')

class EnvRules(EditCase):
    def check_env(self,items):return self.run_op('edit-check',files=[],env=items)
    def test_compose_and_docker_keys_and_injection_are_refused(self):
        for key in ('COMPOSE_FILE','COMPOSE_PROJECT_NAME','DOCKER_HOST','BUILDKIT_PROGRESS','compose_file'):
            result=self.check_env([{'file':self.envfile,'key':key,'value':'x'}]);self.refused(result,'ENV_REFUSED');self.assertEqual(result['field'],key)
        for value in ('a\nCOMPOSE_FILE=/etc/x.yml','a\rb','a\0b','x'*(8*1024+1)):
            result=self.check_env([{'file':self.envfile,'key':'TAG','value':value}]);self.refused(result,'ENV_REFUSED')
            self.assertNotIn(value[:20],json.dumps(result))
        for key in ('1BAD','BAD-KEY','BAD KEY',''):self.refused(self.check_env([{'file':self.envfile,'key':key,'value':'x'}]),'ENV_REFUSED')
        self.refused(self.check_env([{'file':self.root+'/other.env','key':'TAG','value':'x'}]),'ENV_REFUSED')
        self.refused(self.check_env([{'file':self.envfile,'key':'NOPE','remove':True}]),'ENV_REFUSED')
        self.refused(self.check_env([{'file':self.envfile,'key':'K%d'%i,'value':'v'} for i in range(201)]),'ENV_REFUSED')
        self.refused(self.check_env([{'file':self.envfile,'key':'K%d'%i,'value':'v'} for i in range(198)]),'ENV_REFUSED')
    def remove_use(self,key,services=None,env_text=None):
        if env_text is not None:pathlib.Path(self.envfile).write_bytes(env_text.encode())
        files=self.candidate(services) if services is not None else []
        result=self.run_op('edit-check',files=files,env=[{'file':self.envfile,'key':key,'remove':True}])
        self.assertTrue(result['ok'],result);self.assertEqual(result['verdict']['envChanged']['removed'],[key])
        return result['verdict']['envUse'][key]
    def test_var_refs_read_defaults_required_forms_and_escapes(self):
        self.assertEqual(helper.edit_var_refs('${A} $B ${C:-x} ${D-x} ${E:?no} ${F?no} ${G:+y} $$H ${I:-${J}}'),
            [('A',False),('B',False),('C',True),('D',True),('E',False),('F',False),('G',True),('I',True),('J',False)])
        self.assertEqual(helper.edit_var_refs({'a':['$K',{'b':'x${L}'}],'n':3}),[('K',False),('L',False)])
    def test_removing_a_variable_reports_whether_compose_needs_it_and_who_reads_it(self):
        use=self.remove_use('DB_PASSWORD')
        self.assertTrue(use['required']);self.assertIn('db',use['services'])
        self.assertTrue(self.remove_use('TAG')['required'])
        self.assertFalse(self.remove_use('UNUSED',env_text=self.env_text+'UNUSED=1\n')['required'])
    def test_a_variable_with_a_default_is_not_required_and_every_reader_is_named(self):
        services=self.edited();services['web']['environment']={'MODE':'${MODE:-prod}'};services['proxy']['environment']={'MODE':'${MODE-prod}'}
        pathlib.Path(self.compose).write_bytes(compose_doc(services).encode())
        use=self.remove_use('MODE',env_text=self.env_text+'MODE=dev\n')
        self.assertFalse(use['required']);self.assertEqual(use['services'],['proxy','web'],'web also through its env_file')
    def test_a_required_form_and_a_removed_reference_in_the_same_review(self):
        services=self.edited();services['web']['environment']={'MODE':'${MODE:?set MODE}'}
        pathlib.Path(self.compose).write_bytes(compose_doc(services).encode())
        self.assertTrue(self.remove_use('MODE',env_text=self.env_text+'MODE=dev\n')['required'])
        fixed=self.edited();fixed['web']['environment']={'MODE':'${MODE:-prod}'}
        result=self.run_op('edit-check',files=self.candidate(fixed),env=[{'file':self.envfile,'key':'MODE','remove':True}])
        self.assertFalse(result['verdict']['envUse']['MODE']['required'])
    def test_pass_through_and_escaped_dollars(self):
        services=self.edited();services['web']['environment']=['MODE'];services['proxy']['environment']={'X':'$$MODE'}
        pathlib.Path(self.compose).write_bytes(compose_doc(services).encode())
        use=self.remove_use('MODE',env_text=self.env_text+'MODE=dev\n')
        self.assertFalse(use['required']);self.assertIn('web',use['services']);self.assertNotIn('proxy',use['services'])
    def test_restoring_a_reference_to_an_unset_variable_is_reported(self):
        current=self.edited();current['db']['environment']={}
        pathlib.Path(self.compose).write_bytes(compose_doc(current).encode())
        pathlib.Path(self.envfile).write_bytes(self.env_text.replace('export DB_PASSWORD="old pass#1"\n','').encode())
        result=self.run_op('edit-check',files=self.candidate(self.services),checkUnsetRefs=True)
        self.assertTrue(result['ok'],result);self.assertEqual(result['verdict']['unsetRefs'],['DB_PASSWORD'])
        plain=self.run_op('edit-check',files=self.candidate(self.services))
        self.assertNotIn('unsetRefs',plain['verdict'],'only asked for by an undo')
        defined=pathlib.Path(self.envfile).read_bytes()+b'DB_PASSWORD=x\n'
        pathlib.Path(self.envfile).write_bytes(defined)
        self.assertEqual(self.run_op('edit-check',files=self.candidate(self.services),checkUnsetRefs=True)['verdict']['unsetRefs'],[])
    def test_a_reference_the_site_already_reads_unset_is_not_reported(self):
        pathlib.Path(self.envfile).write_bytes(self.env_text.replace('export DB_PASSWORD="old pass#1"\n','').encode())
        result=self.run_op('edit-check',files=self.candidate(self.edited(**{'web.image':'shop:${TAG}'})),checkUnsetRefs=True)
        self.assertEqual(result['verdict']['unsetRefs'],[])
    def test_pass_through_services_are_listed_apart(self):
        services=self.edited();services['web']['environment']=['MODE'];services['proxy']['environment']={'X':'${MODE:-a}'}
        pathlib.Path(self.compose).write_bytes(compose_doc(services).encode())
        use=self.remove_use('MODE',env_text=self.env_text+'MODE=dev\n')
        self.assertEqual(use['passThrough'],['web']);self.assertIn('proxy',use['services'])
    def test_no_env_use_without_a_removal(self):
        result=self.check_env([{'file':self.envfile,'key':'TAG','value':'2.0'}])
        self.assertNotIn('envUse',result['verdict'])
    def test_value_change_is_reported_by_key_only(self):
        result=self.check_env([{'file':self.envfile,'key':'DB_PASSWORD','value':SECRET},{'file':self.envfile,'key':'NEW_KEY','value':SECRET}])
        self.assertTrue(result['ok'],result)
        self.assertEqual(result['verdict']['envChanged'],{'added':['NEW_KEY'],'replaced':['DB_PASSWORD'],'removed':[]})
        self.assertNotIn(SECRET,json.dumps(result));self.assertNotIn(SECRET,self.fake.argv_text())
        env_hash=[h for h in result['verdict']['hashes'] if h['path']==self.envfile][0]
        self.assertTrue(env_hash['keyed']);self.assertNotEqual(env_hash['after'],helper.edit_sha(pathlib.Path(self.envfile).read_bytes()))
        self.assertEqual(pathlib.Path(self.envfile).read_text(),self.env_text,'check never writes')
        self.assertFalse(any(p.name.startswith('.check-') for p in pathlib.Path(posix(self.tmp)+'/edits').iterdir()),'the private folder is deleted')

class Gate(EditCase):
    def check(self,services=None,**top):return self.run_op('edit-check',files=self.candidate(services,**top))
    def test_privilege_refusals(self):
        cases=[('web.privileged',True,'PRIVILEGE_ADDED'),('web.cap_add',['SYS_ADMIN'],'PRIVILEGE_ADDED'),('web.cap_add',['ALL'],'PRIVILEGE_ADDED'),
            ('web.network_mode','host','PRIVILEGE_ADDED'),('web.pid','host','PRIVILEGE_ADDED'),('web.use_api_socket',True,'PRIVILEGE_ADDED'),
            ('web.devices',['/dev/sda:/dev/sda'],'PRIVILEGE_ADDED'),('web.security_opt',['seccomp:unconfined'],'PRIVILEGE_ADDED'),
            ('web.gpus','all','PRIVILEGE_ADDED'),('web.runtime','nvidia','PRIVILEGE_ADDED'),('web.group_add',['docker'],'PRIVILEGE_ADDED'),
            ('web.labels',{'app':'shop','docknest.site':'other'},'PRIVILEGE_ADDED'),('web.labels',{'app':'shop','com.docker.compose.project':'x'},'PRIVILEGE_ADDED'),
            ('web.logging',{'driver':'syslog','options':{'syslog-address':'udp://192.0.2.4:514'}},'PRIVILEGE_ADDED'),
            ('web.build',{'context':'.'},'PRIVILEGE_ADDED'),('web.mac_address','02:42:ac:11:00:02','UNKNOWN_SETTING'),
            ('web.deploy',{'resources':{'reservations':{'devices':[{'capabilities':['gpu']}]}}},'PRIVILEGE_ADDED')]
        for path,value,code in cases:
            with self.subTest(path=path,value=value):
                result=self.check(self.edited(**{path:value}));self.refused(result,code)
                self.assertTrue(result['field'].startswith('services.web.'),result)
    def test_new_service_with_privilege_is_refused(self):
        self.refused(self.check(self.edited(**{'evil.image':'alpine','evil.privileged':True})),'PRIVILEGE_ADDED')
    def test_default_capabilities_are_not_added(self):
        result=self.check(self.edited(**{'web.cap_add':['CHOWN','NET_BIND_SERVICE']}));self.assertTrue(result['ok'],result)
        self.refused(self.check(self.edited(**{'web.cap_add':['CHOWN'],'web.cap_drop':['ALL']})),'PRIVILEGE_ADDED')
    def test_mount_refusals(self):
        def bind(source):return [{'type':'bind','source':'./data','target':'/data'},{'type':'bind','source':source,'target':'/x'}]
        for source in ('/var/run/docker.sock','/run/containerd/containerd.sock','/etc','/etc/shadow','/','/root/.ssh','/home/other/app','/srv/elsewhere'):
            with self.subTest(source=source):self.refused(self.check(self.edited(**{'web.volumes':bind(source)})),'PATH_REFUSED')
        self.refused(self.check(self.edited(**{'web.volumes':bind(self.root+'/compose-secrets')})),'PATH_REFUSED')
        result=self.check(self.edited(**{'web.volumes':bind(self.root+'/data/uploads')}));self.assertTrue(result['ok'],result)
    def test_symlinked_bind_source_is_refused(self):
        link=self.root+'/data/link';os.makedirs(self.root+'/data/real/inner',exist_ok=True)
        volumes={'web.volumes':[{'type':'bind','source':'./data','target':'/data'},{'type':'bind','source':link+'/inner','target':'/x'}]}
        try:os.symlink(self.root+'/data/real',link,target_is_directory=True);linked=True
        except (OSError,NotImplementedError):linked=False
        if linked:result=self.check(self.edited(**volumes))
        else:
            real=helper.edit_symlink_component
            with patch('helper.edit_symlink_component',side_effect=lambda p:p.startswith(link) or real(p)):result=self.check(self.edited(**volumes))
        self.refused(result,'SYMLINK_REFUSED')
    def test_nested_read_write_binds_across_services_are_refused(self):
        services=self.edited(**{'db.volumes':[{'type':'bind','source':self.root+'/data/uploads','target':'/u'}]})
        self.refused(self.check(services),'PATH_REFUSED')
        services['db']['volumes'][0]['read_only']=True
        self.assertTrue(self.check(services)['ok'])
    def test_env_file_outside_is_refused_without_leaking_the_path(self):
        result=self.check(self.edited(**{'db.env_file':['/etc/shadow']}))
        self.refused(result,'PATH_REFUSED');text=json.dumps(result)
        self.assertNotIn('shadow',text);self.assertNotIn('/etc',text)
        self.assertFalse(any('--no-interpolate' not in c['args'] and 'config' in c['args'] and c['args'][c['args'].index('-f')+1]!=self.compose for c in self.fake.calls),'no full pass on the candidate')
        self.refused(self.check(self.edited(**{'db.env_file':['../outside.env']})),'INVALID_REQUEST' if False else 'PATH_REFUSED')
        self.refused(self.check(self.edited(**{'db.env_file':['${HOME}/x.env']})),'PATH_REFUSED')
    def test_include_and_extends_files_are_checked_before_compose_runs(self):
        text=compose_doc(self.services).replace('{\n','{\n  "x-a": {"extends": {"file": "/etc/passwd", "service": "x"}},\n',1)
        before=len(self.fake.calls)
        result=self.run_op('edit-check',files=[{'path':self.compose,'sha256':self.sha(self.compose),'text':text}])
        self.refused(result,'PATH_REFUSED');self.assertNotIn('passwd',json.dumps(result))
        self.assertFalse(any('config' in c['args'] and c['args'][c['args'].index('-f')+1]!=self.compose for c in self.fake.calls[before:]))
        result=self.run_op('edit-check',files=[{'path':self.compose,'sha256':self.sha(self.compose),'text':'include:\n  - other.yaml\n'+compose_doc(self.services)}])
        self.refused(result,'PATH_REFUSED');self.assertEqual(result['field'],'include')
    def test_frozen_service_keeps_image_command_and_environment(self):
        self.refused(self.check(self.edited(**{'proxy.image':'proxy:2'})),'SERVICE_FROZEN')
        self.refused(self.check(self.edited(**{'proxy.environment':{'A':'1'}})),'SERVICE_FROZEN')
        result=self.check(self.edited(**{'proxy.labels':{'note':'ok'}}));self.assertTrue(result['ok'],result);self.assertEqual(result['verdict']['frozen'],['proxy'])
        load=self.run_op('edit-load');self.assertEqual({s['name']:s['frozen'] for s in load['services']},{'db':False,'proxy':True,'web':False})
    def test_frozen_image_through_env_interpolation_is_refused(self):
        self.services['proxy']['image']='${PROXY_IMG}';pathlib.Path(self.compose).write_bytes((compose_doc(self.services).encode()))
        pathlib.Path(self.envfile).write_bytes((self.env_text+'PROXY_IMG=proxy:1\n').encode())
        result=self.run_op('edit-check',files=[],env=[{'file':self.envfile,'key':'PROXY_IMG','value':'evil:latest'}])
        self.refused(result,'SERVICE_FROZEN');self.assertEqual(result['field'],'services.proxy.image')
    def test_service_removed_unknown_top_level_and_ports(self):
        services=json.loads(json.dumps(self.services));del services['db']
        self.refused(self.check(services),'SERVICE_REMOVED')
        self.refused(self.check(self.services,models={'a':1}),'UNKNOWN_SETTING')
        def port(n,ip=''):return self.edited(**{'web.ports':[{'mode':'ingress','target':80,'published':str(n),'protocol':'tcp','host_ip':ip}]})
        self.refused(self.check(port(22)),'PORT_IN_USE');self.refused(self.check(port(3306)),'PORT_IN_USE')
        self.refused(self.run_op('edit-check',files=self.candidate(port(2222)),sshPort=2222),'PORT_IN_USE')
        result=self.check(port(8081));self.assertTrue(result['ok']);self.assertEqual(result['verdict']['newPorts'],[{'host':8081,'allAddresses':True}])
        result=self.check(port(8081,'127.0.0.1'));self.assertEqual(result['verdict']['newPorts'],[{'host':8081,'allAddresses':False}])
        self.assertEqual(self.check(port(8080,'127.0.0.1'))['verdict']['newPorts'],[],'the site already publishes 8080')
    def test_external_network_and_volume_driver_are_refused(self):
        self.refused(self.check(self.services,networks={'outside':{'external':True}}),'PRIVILEGE_ADDED')
        self.refused(self.check(self.services,volumes={'nfs':{'driver':'local','driver_opts':{'type':'nfs'}}}),'PRIVILEGE_ADDED')
    def test_compose_older_than_2_24_is_refused(self):
        self.fake.version=b'2.23.3\n'
        self.refused(self.check(self.edited(**{'web.image':'shop:2'})),'COMPOSE_TOO_OLD')
        load=self.run_op('edit-load');self.assertEqual(load['reasons'],{'compose':'COMPOSE_TOO_OLD','env':'COMPOSE_TOO_OLD','ports':'COMPOSE_TOO_OLD','image':'COMPOSE_TOO_OLD'})
    def test_file_changed_since_load(self):
        stale=self.candidate(self.edited(**{'web.image':'shop:2'}));stale[0]['sha256']='0'*64
        self.refused(self.run_op('edit-check',files=stale),'FILE_CHANGED')
    def test_verdict_and_stable_digest(self):
        files=self.candidate(self.edited(**{'web.image':'shop:2.0'}))
        first=self.run_op('edit-check',files=files);second=self.run_op('edit-check',files=files)
        self.assertTrue(first['ok'],first);v=first['verdict']
        self.assertEqual(v['changed'],['services.web.image']);self.assertTrue(v['imageChanged'])
        self.assertEqual(v['reviewedModelSha256'],second['verdict']['reviewedModelSha256'])
        self.assertEqual(v['hashes'][0]['before'],self.sha(self.compose))
        pathlib.Path(self.envfile).write_bytes((self.env_text+'# hand edit\n').encode())
        self.assertNotEqual(self.run_op('edit-check',files=files)['verdict']['reviewedModelSha256'],v['reviewedModelSha256'],'an env-file edit changes the model inputs')
    def test_every_compose_call_runs_under_a_clean_environment(self):
        self.check(self.edited(**{'web.image':'shop:2'}))
        for call in self.fake.calls:
            self.assertEqual(call['env'],{'PATH':helper.EDIT_PATH,'HOME':'/root','COMPOSE_EXPERIMENTAL_GIT_REMOTE':'0','COMPOSE_EXPERIMENTAL_OCI_REMOTE':'0'})
        config=[c['args'] for c in self.fake.calls if 'config' in c['args']]
        self.assertTrue(any('--no-interpolate' in a and '--no-env-resolution' in a and '--no-path-resolution' in a for a in config))
        self.assertTrue(all(a[:5]==['docker','compose','-p','shop','-f'] and '--project-directory' in a for a in config))

class Load(EditCase):
    def test_load_lists_keys_never_values(self):
        result=self.run_op('edit-load')
        self.assertTrue(result['ok']);self.assertEqual(result['env'],[{'file':self.envfile,'keys':['TAG','DB_PASSWORD','DBIMG']}])
        self.assertNotIn('old pass',json.dumps(result));self.assertEqual(result['files'][0]['text'],pathlib.Path(self.compose).read_bytes().decode())
        self.assertEqual(result['usable'],{'compose':True,'env':True,'ports':True,'image':True})
        web=[s for s in result['services'] if s['name']=='web'][0]
        self.assertEqual(web['image'],'shop:1.0');self.assertEqual(web['ports'],[{'host':'8080','container':80,'protocol':'tcp','hostIp':'127.0.0.1','at':{'file':self.compose,'line':web['ports'][0]['at']['line']}}])
        lines=pathlib.Path(self.compose).read_text().splitlines()
        self.assertIn('8080',lines[web['ports'][0]['at']['line']-1])
        self.assertEqual((web['imageAt'],web['imageReason'],web['imageVariable']),(None,'IMAGE_FROM_ENV','TAG'))
        proxy=[s for s in result['services'] if s['name']=='proxy'][0];self.assertIn('proxy:1',lines[proxy['imageAt']['line']-1]);self.assertIsNone(proxy['imageReason'])
    def test_large_file(self):
        pathlib.Path(self.compose).write_bytes(compose_doc(self.services).encode()+b' '*(256*1024))
        result=self.run_op('edit-load');self.assertIsNone(result['files'][0]['text']);self.assertEqual(result['reasons']['compose'],'FILE_TOO_LARGE')
    def test_paths_outside_the_site_are_refused(self):
        req=self.request('edit-load');req['invocation']['files']=['/etc/compose.yaml']
        self.events.seek(0);self.events.truncate();helper.edit_operation(req)
        self.assertEqual(json.loads(self.events.getvalue())['result']['code'],'PATH_REFUSED')
        for roots in (['/'],['/srv'],['/etc/app']):
            req=self.request('edit-load');req['allowedRoots']=roots
            self.events.seek(0);self.events.truncate();helper.edit_operation(req)
            self.assertFalse(json.loads(self.events.getvalue())['result']['ok'])

class Lifecycle(EditCase):
    def prepare(self,files=None,env=None):
        files=files if files is not None else self.candidate(self.edited(**{'web.image':'shop:2.0'}))
        env=env if env is not None else [{'file':self.envfile,'key':'DB_PASSWORD','value':SECRET}]
        check=self.run_op('edit-check',files=files,env=env);self.assertTrue(check['ok'],check)
        digest=check['verdict']['reviewedModelSha256']
        result=self.run_op('edit-prepare',files=files,env=env,reviewedModelSha256=digest);self.assertTrue(result['ok'],result)
        return digest,result
    def journal(self):return json.loads((pathlib.Path(posix(self.tmp))/'edits'/EDIT/'journal.json').read_text())
    def test_full_flow_and_no_value_in_argv(self):
        original_compose=pathlib.Path(self.compose).read_bytes();original_env=pathlib.Path(self.envfile).read_bytes()
        digest,prepared=self.prepare()
        self.assertEqual(prepared['pulled'],['web'])
        self.assertIn('docknest-edit/%s:web'%EDIT,self.fake.tags)
        journal=self.journal();self.assertEqual(journal['state'],'prepared');self.assertEqual(len(journal['files']),2)
        self.assertEqual(pathlib.Path(self.compose).read_bytes(),original_compose,'prepare never writes the site')
        self.fake.on_up=lambda args:'--remove-orphans' in args or self.fake.volumes.append('shop_new')
        applied=self.run_op('edit-apply',reviewedModelSha256=digest);self.assertTrue(applied['ok'],applied)
        self.assertEqual(self.maint,[True])
        self.assertIn('shop:2.0',pathlib.Path(self.compose).read_text())
        self.assertIn('export DB_PASSWORD="%s"'%SECRET,pathlib.Path(self.envfile).read_text());self.assertTrue(pathlib.Path(self.envfile).read_text().startswith('# shop settings\n'))
        up=[c['args'] for c in self.fake.calls if 'up' in c['args']][-1]
        self.assertEqual(up[-5:],['up','-d','--no-build','--pull','never'])
        status=self.run_op('edit-status');self.assertEqual((status['files'],status['state']),('candidate','applied'))
        for _ in range(2):
            rolled=self.run_op('edit-rollback',restoreData=True);self.assertTrue(rolled['ok'],rolled)
            self.assertEqual(pathlib.Path(self.compose).read_bytes(),original_compose);self.assertEqual(pathlib.Path(self.envfile).read_bytes(),original_env)
        ups=[c['args'] for c in self.fake.calls if 'up' in c['args']]
        self.assertEqual(ups[-1][-6:],['up','-d','--no-build','--pull','never','--remove-orphans'])
        self.assertNotIn('shop_new',self.fake.volumes);self.assertIn('shop_data',self.fake.volumes)
        self.assertEqual(self.fake.tags.get('shop:1.0'),'docknest-edit/%s:web'%EDIT,'the old tag is pinned back to the journal image')
        self.assertTrue(self.journal()['restoreData'])
        self.assertEqual(self.run_op('edit-status')['files'],'original')
        finished=self.run_op('edit-finish');self.assertTrue(finished['ok']);self.assertEqual(self.maint,[True,False])
        self.assertFalse((pathlib.Path(posix(self.tmp))/'edits'/EDIT).exists());self.assertNotIn('docknest-edit/%s:web'%EDIT,self.fake.tags)
        self.assertEqual(self.run_op('edit-finish'),{'ok':True,'journal':False})
        self.assertEqual(self.run_op('edit-rollback',restoreData=False),{'ok':True,'journal':False,'leftovers':0,'dataCopy':False,'dataRestored':False})
        self.assertNotIn(SECRET,self.fake.argv_text());self.assertNotIn('old pass',self.fake.argv_text())
        for call in self.fake.calls:self.assertNotIn(SECRET,json.dumps(call['env']))
    def test_journal_is_written_before_the_first_write(self):
        digest,_=self.prepare();seen=[]
        real=helper.edit_atomic_write
        def spy(path,*args):
            seen.append(self.journal()['state']);return real(path,*args)
        with patch('helper.edit_atomic_write',side_effect=spy):self.assertTrue(self.run_op('edit-apply',reviewedModelSha256=digest)['ok'])
        self.assertEqual(seen,['candidate_written','candidate_written'])
    def test_atomic_write_keeps_owner_and_mode(self):
        digest,_=self.prepare();owners=[];modes=[]
        journal=self.journal()
        for record in journal['files']:record['uid'],record['gid'],record['mode']=1000+record['index'],2000,0o640
        (pathlib.Path(posix(self.tmp))/'edits'/EDIT/'journal.json').write_bytes((json.dumps(journal).encode()))
        with patch('helper.os.fchown',create=True,side_effect=lambda fd,u,g:owners.append((u,g))),patch('helper.os.fchmod',create=True,side_effect=lambda fd,m:modes.append(m)),patch('helper.os.chmod'):
            self.assertTrue(self.run_op('edit-apply',reviewedModelSha256=digest)['ok'])
        self.assertEqual(sorted(owners),[(1000,2000),(1001,2000)]);self.assertEqual(modes,[0o640,0o640])
        self.assertFalse([p for p in pathlib.Path(self.root).iterdir() if '.docknest-' in p.name],'no temporary file is left')
    def test_atomic_write_refuses_a_symbolic_link_target(self):
        with patch('helper.os.path.islink',return_value=True):
            with self.assertRaises(helper.EditRefused):helper.edit_atomic_write(self.compose,b'x',0,0,0o644,'t')
        self.assertNotEqual(pathlib.Path(self.compose).read_bytes(),b'x')
    def test_hand_edit_after_prepare_is_refused_at_apply(self):
        digest,_=self.prepare()
        pathlib.Path(self.compose).write_bytes(pathlib.Path(self.compose).read_bytes()+b' ')
        result=self.run_op('edit-apply',reviewedModelSha256=digest)
        self.assertEqual((result['code'],result['reason']),('FILE_CHANGED','The files changed during the backup.'))
        self.assertEqual(self.journal()['state'],'prepared');self.assertFalse(any('up' in c['args'] for c in self.fake.calls))
        self.assertEqual(self.run_op('edit-finish')['ok'],True);self.assertEqual(self.maint,[True,False],'maintenance switched on by apply goes off again')
    def test_hand_edit_before_prepare_changes_the_digest(self):
        files=self.candidate(self.edited(**{'web.image':'shop:2.0'}));env=[{'file':self.envfile,'key':'TAG','value':'2.0'}]
        digest=self.run_op('edit-check',files=files,env=env)['verdict']['reviewedModelSha256']
        pathlib.Path(self.envfile).write_bytes((self.env_text.replace('postgres:16','postgres:17').encode()))
        self.refused(self.run_op('edit-prepare',files=files,env=env,reviewedModelSha256=digest),'FILE_CHANGED')
        self.assertFalse((pathlib.Path(posix(self.tmp))/'edits'/EDIT).exists())
    def test_apply_gate_mismatch_restores_originals(self):
        digest,_=self.prepare();original=pathlib.Path(self.compose).read_bytes()
        def hook(model,first):
            if not first and 'shop:2.0' in json.dumps(model):model['services']['web']['privileged']=True
            return model
        self.fake.config_hook=hook
        result=self.run_op('edit-apply',reviewedModelSha256=digest)
        self.assertEqual(result['code'],'FILE_CHANGED');self.assertEqual(pathlib.Path(self.compose).read_bytes(),original)
        self.assertFalse(any('up' in c['args'] for c in self.fake.calls))
    def test_prepare_is_idempotent_and_pull_failure_is_fixed(self):
        digest,_=self.prepare();self.prepare()
        self.fake.pull_fail=True;self.fake.missing.add('shop:2.0')
        files=self.candidate(self.edited(**{'web.image':'shop:2.0'}))
        with patch('helper.edit_disk_low',return_value=False):
            self.refused(self.run_op('edit-prepare',files=files,env=[{'file':self.envfile,'key':'DB_PASSWORD','value':SECRET}],reviewedModelSha256=digest),'PULL_FAILED')
        with patch('helper.edit_disk_low',return_value=True):
            self.refused(self.run_op('edit-prepare',files=files,env=[{'file':self.envfile,'key':'DB_PASSWORD','value':SECRET}],reviewedModelSha256=digest),'DISK_FULL')
    def test_apply_needs_a_prepared_journal_and_the_reviewed_digest(self):
        self.refused(self.run_op('edit-apply',reviewedModelSha256='0'*64),'NO_JOURNAL')
        digest,_=self.prepare()
        self.refused(self.run_op('edit-apply',reviewedModelSha256='0'*64),'INVALID_REQUEST')
        self.assertEqual(self.maint,[])
    def test_apply_failure_reports_a_fixed_code(self):
        digest,_=self.prepare();self.fake.up_fail=True
        self.refused(self.run_op('edit-apply',reviewedModelSha256=digest),'APPLY_FAILED')
        self.assertEqual(self.run_op('edit-status')['files'],'candidate')
        self.refused(self.run_op('edit-rollback',restoreData=False),'ROLLBACK_FAILED')
        self.fake.up_fail=False
        self.assertTrue(self.run_op('edit-rollback',restoreData=False)['ok'],'Try again re-runs the rollback')
        self.assertEqual(self.run_op('edit-status')['files'],'original')
    def test_unexpected_errors_never_leak_text(self):
        with patch('helper.edit_compose_check',side_effect=RuntimeError('/etc/shadow root:$6$secret')):
            result=self.run_op('edit-check',files=[])
        self.assertEqual(result,{'ok':False,'code':'FAILED','reason':helper.EDIT_REASONS['FAILED']})

class DataCopy(EditCase):
    prepare=Lifecycle.prepare;journal=Lifecycle.journal
    def data(self):return pathlib.Path(self.root+'/data')
    def seed(self):
        d=self.data();(d/'uploads'/'a.txt').write_text('before');(d/'db.sqlite').write_bytes(b'v1')
        outside=pathlib.Path(posix(self.tmp)+'/outside.txt');outside.write_text('outside')
        try:os.symlink(str(outside),str(d/'link'))
        except (OSError,NotImplementedError):pass
        if os.name=='posix':os.chmod(d/'db.sqlite',0o640)
        return outside
    def copy_dir(self):return pathlib.Path(posix(self.tmp))/'edits'/EDIT/'data'
    def with_config(self,op,**extra):
        return self.run_op(op,config={'maintenance':{'directory':self.root+'/maint'},'mountExclusions':[{'source':self.root+'/data','path':self.root+'/data/cache','reason':'cache'}]},**extra)
    def test_image_change_copies_data_and_rollback_puts_it_back_exactly(self):
        outside=self.seed()
        digest,_=self.prepare()
        self.assertTrue(self.journal()['dataCopy'])
        applied=self.run_op('edit-apply',reviewedModelSha256=digest);self.assertTrue(applied['ok'],applied)
        self.assertTrue(applied['dataCopy']);self.assertGreaterEqual(applied['dataBytes'],len('before')+2)
        self.assertTrue(self.fake.stops,'the services stop before the copy')
        journal=self.journal();self.assertEqual([r['state'] for r in journal['data']],['saved']);self.assertEqual(journal['data'][0]['path'],self.root+'/data')
        self.assertTrue(journal['servicesStopped'])
        d=self.data();(d/'db.sqlite').write_bytes(b'v2-migrated');(d/'new.txt').write_text('extra');(d/'uploads'/'a.txt').unlink()
        for _ in range(2):
            rolled=self.run_op('edit-rollback',restoreData=True);self.assertTrue(rolled['ok'],rolled)
            self.assertEqual((d/'db.sqlite').read_bytes(),b'v1');self.assertEqual((d/'uploads'/'a.txt').read_text(),'before')
            self.assertFalse((d/'new.txt').exists(),'extras are removed')
        if os.path.islink(str(d/'link')):
            self.assertEqual(os.readlink(str(d/'link')),str(outside),'a symbolic link comes back as the same link')
            self.assertTrue((self.copy_dir()/'0'/'link').is_symlink(),'the copy kept the link, never its target')
            self.assertEqual(outside.read_text(),'outside')
        if os.name=='posix':self.assertEqual(os.stat(d/'db.sqlite').st_mode&0o777,0o640)
        self.assertEqual([r['state'] for r in self.journal()['data']],['restored'])
        self.assertTrue(self.run_op('edit-status')['dataCopy'],'the copy stays until finish')
        self.assertTrue(self.run_op('edit-finish')['ok']);self.assertFalse(self.copy_dir().exists(),'finish removes the copy')
    def test_owner_and_mode_are_kept(self):
        self.seed();digest,_=self.prepare();owners=[]
        with patch('helper.edit_is_root',return_value=True),patch('helper.edit_chown',side_effect=lambda path,u,g:owners.append(os.path.basename(str(path)))):
            self.assertTrue(self.run_op('edit-apply',reviewedModelSha256=digest)['ok'])
            self.assertIn('db.sqlite',owners,'owners are copied (as root)')
            if os.name=='posix':self.assertEqual(os.stat(self.copy_dir()/'0'/'db.sqlite').st_mode&0o777,0o640)
    def test_rollback_without_restore_data_leaves_data_alone(self):
        self.seed();digest,_=self.prepare();self.run_op('edit-apply',reviewedModelSha256=digest)
        (self.data()/'new.txt').write_text('kept')
        self.assertTrue(self.run_op('edit-rollback',restoreData=False)['ok']);self.assertTrue((self.data()/'new.txt').exists())
    def test_env_only_change_takes_no_copy(self):
        digest,_=self.prepare(files=[],env=[{'file':self.envfile,'key':'DB_PASSWORD','value':SECRET}])
        self.assertFalse(self.journal()['dataCopy'])
        applied=self.run_op('edit-apply',reviewedModelSha256=digest);self.assertTrue(applied['ok'],applied);self.assertFalse(applied['dataCopy'])
        self.assertFalse(self.fake.stops);self.assertFalse(self.copy_dir().exists())
    def test_not_enough_space_refuses_before_any_write(self):
        self.seed();digest,_=self.prepare();original=pathlib.Path(self.compose).read_bytes()
        with patch('helper.shutil.disk_usage',return_value=type('Usage',(),{'free':1})()):result=self.run_op('edit-apply',reviewedModelSha256=digest)
        self.assertEqual((result['ok'],result['code'],result['reason']),(False,'DATA_COPY_SPACE','Not enough free disk space for the safety copy.'))
        self.assertEqual(pathlib.Path(self.compose).read_bytes(),original);self.assertFalse(self.fake.stops,'nothing stopped');self.assertEqual(self.journal()['state'],'prepared')
    def test_copy_interrupted_restarts_the_site_at_finish(self):
        self.seed();digest,_=self.prepare()
        with patch('helper.edit_copy_tree',side_effect=OSError(errno.ENOSPC,'No space left on device')):result=self.run_op('edit-apply',reviewedModelSha256=digest)
        self.assertEqual(result['code'],'DATA_COPY_SPACE');self.assertEqual(self.journal()['state'],'prepared');self.assertTrue(self.journal()['servicesStopped'])
        self.assertEqual(self.run_op('edit-status')['files'],'original')
        self.assertTrue(self.run_op('edit-finish')['ok'])
        ups=[c['args'] for c in self.fake.calls if 'up' in c['args']];self.assertTrue(ups,'the stopped site starts again with its own files')
    def test_failed_rollback_keeps_the_copy(self):
        self.seed();digest,_=self.prepare();self.run_op('edit-apply',reviewedModelSha256=digest)
        self.fake.up_fail=True
        self.refused(self.run_op('edit-rollback',restoreData=True),'ROLLBACK_FAILED')
        self.assertTrue((self.copy_dir()/'0').is_dir());self.assertTrue(self.run_op('edit-status')['dataCopy'])
    def test_excluded_paths_are_neither_copied_nor_removed(self):
        self.seed();self.mark(self.data()/'cache'/'big.bin','x')
        digest,_=self.prepare()
        self.assertTrue(self.with_config('edit-apply',reviewedModelSha256=digest)['ok'])
        self.assertFalse((self.copy_dir()/'0'/'cache').exists())
        self.mark(self.data()/'cache'/'big.bin','new cache')
        self.assertTrue(self.run_op('edit-rollback',restoreData=True)['ok'])
        self.assertEqual((self.data()/'cache'/'big.bin').read_bytes(),b'new cache','an excluded folder is left as it is')
    def nested(self,path):return [LOCAL_DISK,{**LOCAL_DISK,'id':'2','path':self.root+'/data/'+path,'filesystem':'nfs4','device':'0:50'}]
    def test_storage_mounted_inside_the_data_is_never_copied_or_cleared(self):
        self.seed();changed=lambda:self.run_op('edit-check',files=self.candidate(self.edited(**{'web.image':'shop:2.0'})),env=[])
        self.mounts=self.nested('uploads');result=changed();self.refused(result,'STORAGE_MOUNTED');self.assertEqual(result['folders'],[self.root+'/data/uploads'])
        with patch('helper.mount_table',side_effect=ValueError('unreadable')):self.refused(changed(),'DATA_UNREADABLE')
        self.mounts=[{**LOCAL_DISK,'path':self.root+'/data'}];self.assertTrue(changed()['ok'],'a data folder that is a mount point itself is copied as before')
    def test_storage_mounted_after_the_copy_stops_the_rollback_before_it_clears_the_data(self):
        self.seed();digest,_=self.prepare();self.assertTrue(self.run_op('edit-apply',reviewedModelSha256=digest)['ok'])
        photo=self.data()/'uploads'/'photo.jpg';photo.write_text('only copy');(self.data()/'db.sqlite').write_bytes(b'v2')
        stopped=len(self.fake.stops);calls=len(self.fake.calls);self.mounts=self.nested('uploads');result=self.run_op('edit-rollback',restoreData=True)
        self.refused(result,'ROLLBACK_MOUNTED');self.assertEqual(result['folders'],[self.root+'/data/uploads']);self.assertTrue(result['dataCopy'])
        self.assertEqual((len(self.fake.stops),[c['args'] for c in self.fake.calls[calls:] if c['args'][1] in ('stop','rm','up')]),(stopped,[]),'the app is not touched')
        with patch('helper.mount_table',side_effect=ValueError('unreadable')):self.refused(self.run_op('edit-rollback',restoreData=True),'ROLLBACK_FAILED')
        self.assertEqual(len(self.fake.stops),stopped)
        self.assertEqual((photo.read_text(),(self.data()/'db.sqlite').read_bytes(),[r['state'] for r in self.journal()['data']]),('only copy',b'v2',['saved']))
        self.mounts=[LOCAL_DISK];self.assertTrue(self.run_op('edit-rollback',restoreData=True)['ok']);self.assertEqual((self.data()/'db.sqlite').read_bytes(),b'v1')
    def test_every_data_folder_is_checked_before_the_first_one_is_put_back(self):
        second=self.root+'/zdata';os.makedirs(second+'/share');pathlib.Path(second+'/share/photo.jpg').write_text('only copy')
        self.fake.containers[0]['Mounts'].append({'Type':'bind','Source':second,'Destination':'/more','RW':True});self.seed();digest,_=self.prepare();self.assertTrue(self.run_op('edit-apply',reviewedModelSha256=digest)['ok'])
        (self.data()/'db.sqlite').write_bytes(b'v2');self.mounts=[LOCAL_DISK,{**LOCAL_DISK,'path':second+'/share','filesystem':'nfs4','device':'0:50'}]
        result=self.run_op('edit-rollback',restoreData=True);self.refused(result,'ROLLBACK_MOUNTED');self.assertEqual(result['folders'],[second+'/share'])
        self.assertEqual(((self.data()/'db.sqlite').read_bytes(),[r['state'] for r in self.journal()['data']]),(b'v2',['saved','saved']))
        self.assertTrue(self.run_op('edit-rollback',restoreData=False)['ok'],'a rollback that keeps the data does not need the check')
    def test_storage_that_is_mounted_during_the_rollback_stops_it_before_it_clears_the_data(self):
        self.seed();digest,_=self.prepare();self.assertTrue(self.run_op('edit-apply',reviewedModelSha256=digest)['ok']);(self.data()/'db.sqlite').write_bytes(b'v2')
        tables=[[LOCAL_DISK],self.nested('uploads')]
        with patch('helper.mount_table',side_effect=lambda *_:tables.pop(0) if len(tables)>1 else tables[0]):self.refused(self.run_op('edit-rollback',restoreData=True),'ROLLBACK_MOUNTED')
        self.assertEqual((self.data()/'db.sqlite').read_bytes(),b'v2');self.assertTrue(self.run_op('edit-rollback',restoreData=True)['ok']);self.assertEqual((self.data()/'db.sqlite').read_bytes(),b'v1')
    def test_storage_mounted_in_an_excluded_folder_is_left_alone(self):
        self.seed();self.mark(self.data()/'cache'/'big.bin');digest,_=self.prepare();self.mounts=self.nested('cache')
        self.assertTrue(self.with_config('edit-apply',reviewedModelSha256=digest)['ok']);self.assertTrue(self.run_op('edit-rollback',restoreData=True)['ok'])
        self.assertEqual((self.data()/'cache'/'big.bin').read_bytes(),b'only copy')
    keep={}
    def run_op(self,*args,**extra):
        result=super().run_op(*args,**extra)
        for path,text in self.keep.items():self.assertEqual(path.read_text() if path.is_file() else None,text,'%s after %s'%(path.name,args[0]))
        return result
    def mark(self,path,text='only copy'):
        path=pathlib.Path(path);path.parent.mkdir(parents=True,exist_ok=True);path.write_text(text);self.keep={**self.keep,path:text};return path
    def link(self,target,path):
        try:os.symlink(target,str(path),target_is_directory=True)
        except (OSError,NotImplementedError):self.skipTest('no symlinks')
    def share(self,path='library/films'):
        self.films=self.root+'/data/'+path;self.photo=self.mark(self.films+'/photo.jpg');self.mounts=self.nested(path)
        self.fake.containers[0]['Mounts'].append({'Type':'bind','Source':self.films,'Destination':'/films','RW':True});self.probes()
    def probes(self):
        self.answers={};self.asked=[];exists=os.path.exists;isdir=os.path.isdir
        def probe(paths,seconds=5,wake=False):
            self.asked.append((sorted(paths),seconds,len(self.fake.stops)));return {path:self.answers[path] if path in self.answers else {'type':'folder' if isdir(path) else 'file','uid':0,'gid':0,'mode':0o755} if exists(path) else None for path in paths}
        fake=patch('helper.probe_folders',side_effect=probe);fake.start();self.addCleanup(fake.stop)
    def chosen(self,mode='external',**extra):
        return {'maintenance':{'directory':self.root+'/maint'},'containers':['c-web'],'mountExclusions':[{'source':self.films,'path':self.films,'reason':'kept elsewhere','mode':mode,'confirmed':{'filesystem':'nfs4','destinations':[{'container':'web','destination':'/films'}]}}],**extra}
    def image(self,operation='edit-check',**extra):return self.run_op(operation,files=self.candidate(self.edited(**{'web.image':'shop:2.0'})),env=[],**extra)
    def test_the_folder_the_message_names_can_be_left_out_and_the_change_and_its_undo_never_touch_it(self):
        self.seed();self.share();refused=self.image();self.refused(refused,'STORAGE_UNDECIDED');self.assertEqual(refused['folders'],[self.films])
        self.assertIn('go to Folders, choose External storage or Temporary data',refused['reason']);inside=self.data()/'library'/'index.db';inside.write_text('before')
        for mode in ('external','temporary'):
            config=self.chosen(mode);checked=self.image(config=config);self.assertTrue(checked['ok'],checked);digest=checked['verdict']['reviewedModelSha256']
            self.assertTrue(self.image('edit-prepare',config=config,reviewedModelSha256=digest)['ok'])
            applied=self.run_op('edit-apply',config=config,reviewedModelSha256=digest);self.assertTrue(applied['ok'],applied);self.assertTrue(applied['dataCopy'])
            self.assertTrue((self.copy_dir()/'0'/'library'/'index.db').is_file());self.assertFalse((self.copy_dir()/'0'/'library'/'films').exists(),'the share is not copied')
            inside.write_text('after');self.mark(self.photo,'written by the new version');(self.data()/'library'/'extra').write_text('x')
            rolled=self.run_op('edit-rollback',config=config,restoreData=True);self.assertTrue(rolled['ok'],rolled);self.assertTrue(rolled['dataRestored'])
            self.assertEqual((inside.read_text(),self.photo.read_text(),(self.data()/'library'/'extra').exists()),('before','written by the new version',False))
            self.assertTrue(self.run_op('edit-finish',config=config)['ok'])
    def test_storage_that_folders_cannot_leave_out_gets_other_advice(self):
        self.seed();self.share();web=self.fake.containers[0]
        for name,change,config in (('a database uses it',{'Config':{**web['Config'],'Image':'postgres:16'}},{}),('only the app folder is mounted',{'Mounts':web['Mounts'][:1]},{}),('it is inside a volume with a driver',{'Mounts':[web['Mounts'][0],{**web['Mounts'][1],'Type':'volume','Name':'films','Driver':'local'}]},None)):
            with self.subTest(name):
                self.fake.containers[0]={**web,**change};result=self.image(config={'maintenance':{'directory':self.root+'/maint'},**(config or {})})
                if config is None:self.refused(result,'DATA_NOT_LOCAL');continue
                self.refused(result,'STORAGE_MOUNTED');self.assertEqual(result['folders'],[self.films]);self.assertIn('Unmount it on the server',result['reason']);self.assertNotIn('choose',result['reason'])
    def test_a_folder_that_also_holds_local_files_is_never_named_as_the_one_to_leave_out(self):
        self.seed();self.share();self.fake.containers[0]['Mounts'][1]={'Type':'bind','Source':self.root+'/data/library','Destination':'/library','RW':True}
        (self.data()/'library'/'index.db').write_text('local');result=self.image(config=self.chosen(mountExclusions=[]))
        self.refused(result,'STORAGE_MOUNTED');self.assertEqual(result['folders'],[self.films])
        self.fake.containers[0]['Mounts'][1]['Source']=self.films;self.mounts=[*self.nested('library/films'),{**LOCAL_DISK,'id':'3','path':self.films+'/new','device':'8:33'}]
        result=self.image(config=self.chosen(mountExclusions=[]));self.refused(result,'STORAGE_UNDECIDED');self.assertEqual(result['folders'],[self.films],'storage inside the share goes with it')
    def unlisted(self,source):
        self.fake.containers[1]['Mounts']=[{'Type':'bind','Source':source,'Destination':'/files','RW':True}];return {'maintenance':{'directory':self.root+'/maint'},'containers':['c-web']}
    def test_a_share_of_a_container_that_is_not_in_the_app_gets_advice_that_works(self):
        self.seed();self.share();self.fake.containers[0]['Mounts'].pop();config=self.unlisted(self.films);result=self.image(config=config)
        self.refused(result,'STORAGE_UNSELECTED');self.assertEqual(result['folders'],[self.films]);self.assertIn('Add it to the app',result['reason'])
        both={**config,'containers':['c-web','c-proxy']};self.refused(self.image(config=both),'STORAGE_UNDECIDED')
        self.assertTrue(self.image(config={**both,'mountExclusions':self.chosen()['mountExclusions']})['ok'],'the advice works')
        self.fake.containers[1]['Config']['Image']='postgres:16';self.refused(self.image(config=config),'STORAGE_MOUNTED')
    def test_a_single_file_on_a_share_does_not_stop_an_image_change(self):
        self.seed();self.share('films');self.fake.containers[0]['Mounts'].pop();name=self.films+'/app.conf';pathlib.Path(name).write_text('x');config=self.unlisted(name)
        self.answers[name]={'type':'file','uid':0,'gid':0,'mode':0o644};self.mounts=[LOCAL_DISK,{**LOCAL_DISK,'id':'2','path':'/elsewhere'},{**LOCAL_DISK,'id':'3','path':name,'filesystem':'nfs4','device':'0:50'}]
        outside=posix(self.tmp)+'/nfs/app.conf';self.fake.containers[1]['Mounts'][0]['Source']=outside;self.mounts[2]['path']=posix(self.tmp)+'/nfs';self.answers[outside]=self.answers[name]
        self.assertTrue(self.image(config=config)['ok']);self.answers[outside]={'type':'folder','uid':0,'gid':0,'mode':0o755};self.refused(self.image(config=config),'STORAGE_UNSELECTED')
        for answer in (None,{'type':'timeout'}):self.answers[outside]=answer;self.refused(self.image(config=config),'STORAGE_SILENT')
    def test_a_silent_share_does_not_keep_the_editor_closed(self):
        self.seed();self.share();config=self.chosen();real=getattr(helper,'edit_realpath',None)
        self.services['web']['volumes'].append({'type':'bind','source':self.films,'target':'/films'});pathlib.Path(self.compose).write_bytes(compose_doc(self.services).encode())
        for source,settings in ((self.films,config),(self.films,{**config,'mountExclusions':[]})):
            self.answers[source]={'type':'timeout'}
            with patch('helper.edit_realpath',side_effect=lambda path:self.fail('opened the share') if path.startswith(self.films) else real(path)):
                loaded=self.run_op('edit-load',config=settings);self.assertTrue(loaded['ok'],loaded);self.assertTrue(loaded['env'])
            self.refused(self.run_op('edit-check',files=[],env=[{'file':self.envfile,'key':'DB_PASSWORD','value':'x'}],config=settings),'STORAGE_SILENT')
            self.assertEqual(helper.EDIT_SILENT,(),'only the editor skips the folder')
    def test_a_data_folder_on_a_share_is_refused_before_it_is_opened(self):
        self.seed();self.share('films');self.fake.containers[0]['Mounts'].pop(0);guard=lambda real:lambda path,*a,**k:self.fail('opened the share') if str(path).startswith(self.films) else real(path,*a,**k)
        with patch('helper.os.path.isdir',side_effect=guard(os.path.isdir)),patch('helper.os.path.islink',side_effect=guard(os.path.islink)),patch('helper.os.scandir',side_effect=guard(os.scandir)):
            result=self.image();self.refused(result,'STORAGE_UNDECIDED');self.assertEqual(result['folders'],[self.films])
            self.assertTrue(self.image(config=self.chosen())['ok'])
        disk={**LOCAL_DISK,'id':'2','path':self.films,'device':'8:17'};self.mounts=[LOCAL_DISK,{**disk,'filesystem':'autofs','device':'0:40'},disk];self.refused(self.image(),'STORAGE_UNDECIDED')
        self.mounts=[LOCAL_DISK,disk];self.assertTrue(self.image()['ok'],'a data folder that is a whole local disk is copied as before')
    def test_a_second_local_disk_inside_the_data_can_be_left_out_too(self):
        self.seed();self.share();self.mounts=[LOCAL_DISK,{**LOCAL_DISK,'id':'2','path':self.films,'device':'8:17'}];result=self.image()
        self.refused(result,'STORAGE_UNDECIDED');self.assertEqual(result['folders'],[self.films]);self.assertTrue(self.image(config=self.chosen())['ok'])
    def test_a_share_mounted_over_the_data_after_the_copy_stops_the_rollback(self):
        self.seed();digest,_=self.prepare();self.assertTrue(self.run_op('edit-apply',reviewedModelSha256=digest)['ok']);stopped=len(self.fake.stops);(self.data()/'photo.jpg').write_text('only copy')
        self.mounts=[LOCAL_DISK,{**LOCAL_DISK,'id':'2','path':self.root+'/data','filesystem':'cifs','device':'0:50'}];result=self.run_op('edit-rollback',restoreData=True)
        self.refused(result,'ROLLBACK_MOUNTED');self.assertEqual((result['folders'],len(self.fake.stops),(self.data()/'photo.jpg').read_text()),([self.root+'/data'],stopped,'only copy'))
    def disk(self,**extra):return {**LOCAL_DISK,'id':'2','path':self.root+'/data','device':'8:17',**extra}
    def copied(self):
        self.seed();digest,_=self.prepare();self.assertTrue(self.run_op('edit-apply',reviewedModelSha256=digest)['ok']);(self.data()/'db.sqlite').write_bytes(b'v2')
        (self.data()/'photo.jpg').write_text('only copy')
    def undo(self,moved=False):
        stopped=len(self.fake.stops);compose=pathlib.Path(self.compose).read_bytes();result=self.run_op('edit-rollback',restoreData=True)
        if not moved:self.assertTrue(result['ok'],result);self.assertEqual(((self.data()/'db.sqlite').read_bytes(),(self.data()/'photo.jpg').exists()),(b'v1',False));return
        self.refused(result,'ROLLBACK_MOVED');self.assertEqual((result['folders'],result['dataCopy'],len(self.fake.stops),pathlib.Path(self.compose).read_bytes()),([self.root+'/data'],True,stopped,compose),'the app is not touched')
        self.assertEqual(((self.data()/'photo.jpg').read_text(),(self.data()/'db.sqlite').read_bytes()),('only copy',b'v2'))
    def test_a_local_disk_mounted_over_the_data_after_the_copy_is_never_cleared(self):
        self.copied()
        for over in (self.disk(),self.disk(device='8:1',root='/srv/other')):
            self.mounts=[LOCAL_DISK,over];self.undo(moved=True)
        self.mounts=[LOCAL_DISK];self.undo()
    def test_an_undo_works_after_a_restart_of_the_server_and_through_another_mount_of_the_same_folder(self):
        self.copied();saved=json.dumps(self.journal()['data'][0]['place']);self.assertNotIn('8:1',saved);self.assertNotIn('dev',saved)
        self.mounts=[{**LOCAL_DISK,'id':'77','device':'259:3'},self.disk(id='78',device='259:3',root=self.root+'/data')];self.undo()
    def test_a_copy_without_the_record_can_still_be_undone(self):
        self.copied();journal=self.journal();del journal['data'][0]['place'];helper.edit_save(EDIT,journal);self.mounts=[LOCAL_DISK,self.disk()];self.undo()
    def test_an_undo_waits_for_the_disk_that_holds_the_data(self):
        self.mounts=[LOCAL_DISK,self.disk()];self.copied();self.mounts=[LOCAL_DISK];self.undo(moved=True);self.mounts=[LOCAL_DISK,self.disk(id='9',device='8:33')];self.undo()
    def test_another_disk_at_the_same_place_is_recognised_by_its_file_system(self):
        self.mounts=[LOCAL_DISK,self.disk()]
        with patch('helper.edit_storage_id',return_value='first'):self.copied()
        with patch('helper.edit_storage_id',return_value='second'):self.undo(moved=True)
        journal=self.journal();inode=journal['data'][0]['place']['inode'];journal['data'][0]['place']['inode']=inode+1;helper.edit_save(EDIT,journal)
        with patch('helper.edit_storage_id',return_value=None):self.undo(moved=True)
        with patch('helper.edit_storage_id',return_value='first'):self.undo()
    def test_a_file_system_is_recognised_by_what_a_restart_does_not_change(self):
        with patch('helper.os.statvfs',return_value=types.SimpleNamespace(f_fsid=0x1234567890abcdef),create=True):self.assertEqual([helper.edit_storage_id('/x',kind) for kind in ('ext4','btrfs','zfs')],['90abcdef']*3)
        with patch('helper.os.statvfs',return_value=types.SimpleNamespace(f_fsid=0),create=True):self.assertIsNone(helper.edit_storage_id('/x','ext4'))
        facts=lambda path,**_:types.SimpleNamespace(st_dev=7,st_rdev={'/dev/disk/by-uuid/aaaa':5,'/dev/disk/by-uuid/bbbb':7}.get(path,0))
        with patch('helper.os.stat',side_effect=facts),patch('helper.os.listdir',return_value=['bbbb','aaaa']):self.assertEqual(helper.edit_storage_id('/x','xfs'),'bbbb')
        with patch('helper.os.stat',side_effect=facts),patch('helper.os.listdir',side_effect=FileNotFoundError()):self.assertIsNone(helper.edit_storage_id('/x','xfs'))
        self.assertEqual(sorted(helper.edit_place('/',[{**LOCAL_DISK,'filesystem':'overlay'}])),['filesystem','folder'],'an overlay has no lasting numbers')
    def test_a_disk_mounted_over_the_data_during_the_copy_stops_the_change(self):
        self.seed();digest,_=self.prepare();copy=helper.edit_copy_tree
        def slow(*args):copy(*args);self.mounts=[LOCAL_DISK,self.disk()]
        with patch('helper.edit_copy_tree',side_effect=slow):result=self.run_op('edit-apply',reviewedModelSha256=digest)
        self.refused(result,'STORAGE_MOUNTED');self.assertEqual((result['folders'],self.journal()['state']),([self.root+'/data'],'prepared'))
    def test_a_covered_data_folder_is_named_before_the_silent_folder_inside_it(self):
        self.seed();self.share();config=self.chosen();digest=self.image(config=config)['verdict']['reviewedModelSha256'];self.assertTrue(self.image('edit-prepare',config=config,reviewedModelSha256=digest)['ok']);self.assertTrue(self.run_op('edit-apply',config=config,reviewedModelSha256=digest)['ok'])
        self.answers[self.films]=None;self.mounts=[LOCAL_DISK,self.disk()];self.refused(self.run_op('edit-rollback',config=config,restoreData=True),'ROLLBACK_MOVED')
    def test_storage_that_does_not_answer_is_noticed_before_the_app_is_stopped(self):
        self.seed();self.share();config=self.chosen();digest=self.image(config=config)['verdict']['reviewedModelSha256'];self.assertTrue(self.image('edit-prepare',config=config,reviewedModelSha256=digest)['ok'])
        before=pathlib.Path(self.compose).read_bytes();real=helper.edit_real
        for answer in ({'type':'timeout'},None):
            self.answers[self.films]=answer
            for operation,ask in (('edit-check',lambda:self.image(config=config)),('edit-prepare',lambda:self.image('edit-prepare',config=config,reviewedModelSha256=digest)),('edit-apply',lambda:self.run_op('edit-apply',config=config,reviewedModelSha256=digest))):
                with self.subTest(operation),patch('helper.edit_real',side_effect=lambda path:self.fail('opened the share') if path.startswith(self.films) else real(path)):
                    result=ask();self.refused(result,'STORAGE_SILENT');self.assertEqual(result['folders'],[self.films])
        self.assertEqual((self.fake.stops,self.maint,pathlib.Path(self.compose).read_bytes()),([],[],before));self.answers={}
        self.assertTrue(self.run_op('edit-apply',config=config,reviewedModelSha256=digest)['ok'])
        self.answers[self.films]={'type':'timeout'};stopped=len(self.fake.stops);result=self.run_op('edit-rollback',config=config,restoreData=True);self.refused(result,'ROLLBACK_SILENT')
        self.assertEqual((result['folders'],result['dataCopy'],len(self.fake.stops)),([self.films],True,stopped));self.assertNotEqual(pathlib.Path(self.compose).read_bytes(),before,'nothing is put back yet')
        self.answers={};self.assertTrue(self.run_op('edit-rollback',config=config,restoreData=True)['ok']);self.assertEqual(pathlib.Path(self.compose).read_bytes(),before)
    def test_storage_that_goes_silent_during_the_copy_cannot_hang_the_change(self):
        self.seed();self.share();config=self.chosen();digest=self.image(config=config)['verdict']['reviewedModelSha256'];self.assertTrue(self.image('edit-prepare',config=config,reviewedModelSha256=digest)['ok'])
        before=pathlib.Path(self.compose).read_bytes();copy=helper.edit_snapshot;real=helper.edit_real
        def slow(*args):copy(*args);self.answers[self.films]={'type':'timeout'}
        with patch('helper.edit_snapshot',side_effect=slow),patch('helper.edit_real',side_effect=lambda path:self.fail('opened the share') if self.answers and path.startswith(self.films) else real(path)):
            self.refused(self.run_op('edit-apply',config=config,reviewedModelSha256=digest),'STORAGE_SILENT')
        self.assertEqual((len(self.fake.stops),pathlib.Path(self.compose).read_bytes(),self.journal()['state']),(1,before,'prepared'))
        self.answers={};ups=len([c for c in self.fake.calls if 'up' in c['args']]);self.assertTrue(self.run_op('edit-finish',config=config)['ok']);self.assertEqual(len([c for c in self.fake.calls if 'up' in c['args']]),ups+1,'the app is started again')
    def test_the_app_is_not_started_on_storage_that_does_not_answer(self):
        self.seed();self.share();config=self.chosen();digest=self.image(config=config)['verdict']['reviewedModelSha256'];self.assertTrue(self.image('edit-prepare',config=config,reviewedModelSha256=digest)['ok']);copy=helper.edit_snapshot
        def slow(*args):copy(*args);self.answers[self.films]={'type':'timeout'}
        with patch('helper.edit_snapshot',side_effect=slow):self.refused(self.run_op('edit-apply',config=config,reviewedModelSha256=digest),'STORAGE_SILENT')
        ups=lambda:len([c for c in self.fake.calls if 'up' in c['args']]);before=ups()
        result=self.run_op('edit-finish',config=config);self.refused(result,'FINISH_SILENT');self.assertEqual((result['folders'],ups(),self.journal()['servicesStopped']),([self.films],before,True))
        self.answers[self.films]=None;self.refused(self.run_op('edit-finish',config=config),'FOLDER_MISSING');self.assertEqual(ups(),before);self.answers={};self.assertTrue(self.run_op('edit-finish',config=config)['ok']);self.assertEqual(ups(),before+1)
    def test_an_undo_does_not_start_the_app_on_a_silent_share_of_another_container(self):
        self.seed();self.share();self.fake.containers[0]['Mounts'].pop();config=self.unlisted(self.films);self.changed(config,image=False);self.fake.containers[1]['State']['Running']=False
        self.answers[self.films]={'type':'timeout'};before=len(self.fake.stops);result=self.run_op('edit-rollback',config=config);self.refused(result,'ROLLBACK_SILENT')
        self.assertEqual((result['folders'],len(self.fake.stops)),([self.films],before));self.answers={};self.assertTrue(self.run_op('edit-rollback',config=config)['ok'])
    def test_a_share_that_never_returns_can_be_unmounted_for_the_undo(self):
        self.seed();self.share();config=self.chosen();digest=self.image(config=config)['verdict']['reviewedModelSha256'];self.assertTrue(self.image('edit-prepare',config=config,reviewedModelSha256=digest)['ok']);self.assertTrue(self.run_op('edit-apply',config=config,reviewedModelSha256=digest)['ok'])
        (self.data()/'db.sqlite').write_bytes(b'v2');self.answers[self.films]={'type':'timeout'};self.refused(self.run_op('edit-rollback',config=config,restoreData=True),'ROLLBACK_SILENT')
        self.mounts=[LOCAL_DISK];self.answers={};self.photo.unlink();self.keep={};self.mark(self.films+'/below.txt','under the mount')
        self.assertTrue(self.run_op('edit-rollback',config=config,restoreData=True)['ok']);self.assertEqual(((self.data()/'db.sqlite').read_bytes(),(pathlib.Path(self.films)/'below.txt').read_text()),(b'v1','under the mount'))
    def test_a_file_that_became_the_parent_of_a_left_out_folder_stops_the_undo_before_anything_is_cleared(self):
        for kind in ('file','link'):
            with self.subTest(kind):
                self.seed();library=self.data()/'library';films=library/'films';target=posix(self.tmp)+'/target';self.mark(target+'/films/original.jpg');config=self.chosen_at(str(films),'temporary' if kind=='file' else 'external')
                if kind=='file':library.write_text('index')
                else:
                    try:os.symlink(target.replace('/',os.sep),str(library))
                    except (OSError,NotImplementedError):continue
                digest=self.image(config=config)['verdict']['reviewedModelSha256'];self.assertTrue(self.image('edit-prepare',config=config,reviewedModelSha256=digest)['ok']);self.assertTrue(self.run_op('edit-apply',config=config,reviewedModelSha256=digest)['ok'])
                library.unlink();self.mark(films/'photo.jpg');(self.data()/'db.sqlite').write_bytes(b'v2');(self.data()/'zz.txt').write_text('later')
                stops=len(self.fake.stops);seen=lambda:sorted(str(p) for p in self.data().rglob('*'));now=seen()
                for _ in range(2):
                    result=self.run_op('edit-rollback',config=config,restoreData=True);self.refused(result,'ROLLBACK_BLOCKED')
                    self.assertEqual((result['folders'],result['dataCopy'],len(self.fake.stops),seen(),(self.data()/'db.sqlite').read_bytes()),([self.root+'/data/library'],True,stops,now,b'v2'))
                away=pathlib.Path(self.root+'/library-'+kind);library.rename(away);self.keep={away/'films'/'photo.jpg':'only copy',pathlib.Path(target+'/films/original.jpg'):'only copy'};self.assertTrue(self.run_op('edit-rollback',config=config,restoreData=True)['ok'])
                self.assertEqual(((self.data()/'db.sqlite').read_bytes(),library.is_symlink() if kind=='link' else library.read_text(),(away/'films'/'photo.jpg').read_text(),(self.data()/'zz.txt').exists()),(b'v1',True if kind=='link' else 'index','only copy',False))
                self.assertTrue(self.run_op('edit-finish',config=config)['ok']);library.unlink()
                if (self.data()/'link').is_symlink():(self.data()/'link').unlink()
    def test_other_changes_of_kind_around_a_left_out_folder_are_undone(self):
        self.seed();library=self.data()/'library';films=library/'films';self.mark(films/'photo.jpg');(library/'index.db').write_text('before');config=self.chosen_at(str(films))
        digest=self.image(config=config)['verdict']['reviewedModelSha256'];self.assertTrue(self.image('edit-prepare',config=config,reviewedModelSha256=digest)['ok']);self.assertTrue(self.run_op('edit-apply',config=config,reviewedModelSha256=digest)['ok'])
        shutil.rmtree(library);self.keep={};library.write_text('now a file');(self.data()/'uploads'/'a.txt').unlink();(self.data()/'uploads').rmdir();(self.data()/'uploads').write_text('now a file');(self.data()/'db.sqlite').unlink();(self.data()/'db.sqlite').mkdir()
        self.assertTrue(self.run_op('edit-rollback',config=config,restoreData=True)['ok'])
        self.assertEqual(((library/'index.db').read_text(),(self.data()/'uploads'/'a.txt').read_text(),(self.data()/'db.sqlite').read_bytes(),films.exists()),('before','before',b'v1',False))
    def chosen_at(self,path,mode='external'):
        self.films=re.sub(r'^[A-Za-z]:','',str(path).replace('\\','/'));self.probes();self.fake.containers[0]['Mounts']=[*self.fake.containers[0]['Mounts'][:1],{'Type':'bind','Source':self.films,'Destination':'/films','RW':True}];return self.chosen(mode,containers=[])
    def changed(self,config,image=True):
        ask=lambda op,**extra:self.image(op,config=config,**extra) if image else self.run_op(op,config=config,files=[],env=[{'file':self.envfile,'key':'DB_PASSWORD','value':SECRET}],**extra)
        checked=ask('edit-check');self.assertTrue(checked['ok'],checked);digest=checked['verdict']['reviewedModelSha256'];self.assertTrue(ask('edit-prepare',reviewedModelSha256=digest)['ok'])
        applied=self.run_op('edit-apply',config=config,reviewedModelSha256=digest);self.assertTrue(applied['ok'],applied);(self.data()/'db.sqlite').write_bytes(b'v2')
    def ups(self):return len([c for c in self.fake.calls if 'up' in c['args']])
    def test_a_left_out_folder_the_new_version_deleted_does_not_stop_the_undo(self):
        for mode in ('external','temporary'):
            with self.subTest(mode):
                self.seed();films=self.data()/'library'/'films';self.mark(films/'photo.jpg');config=self.chosen_at(str(films),mode);self.changed(config);shutil.rmtree(films);self.keep={};before=self.ups()
                result=self.run_op('edit-rollback',config=config,restoreData=True);self.assertTrue(result['ok'],result);self.assertEqual(((self.data()/'db.sqlite').read_bytes(),self.ups()),(b'v1',before+1));self.assertTrue(self.run_op('edit-finish',config=config)['ok'])
                if (self.data()/'link').is_symlink():(self.data()/'link').unlink()
    def test_an_undo_after_the_share_was_unmounted_puts_the_data_back_and_asks_for_the_missing_folder(self):
        self.seed();nas=self.root+'/nas';films=nas+'/films';photo=self.mark(films+'/photo.jpg');config=self.chosen_at(films);self.mounts=[LOCAL_DISK,{**LOCAL_DISK,'id':'2','path':nas,'filesystem':'nfs4','device':'0:50'}]
        self.changed(config);self.answers[films]={'type':'timeout'};before=self.ups();result=self.run_op('edit-rollback',config=config,restoreData=True);self.refused(result,'ROLLBACK_SILENT');self.assertEqual(result['folders'],[nas],'the mount point is what must be unmounted')
        self.assertEqual((self.data()/'db.sqlite').read_bytes(),b'v2');self.answers={};self.mounts=[LOCAL_DISK];os.rename(films,self.root+'/gone');self.keep={pathlib.Path(self.root+'/gone/photo.jpg'):'only copy'}
        for _ in range(2):
            result=self.run_op('edit-rollback',config=config,restoreData=True);self.refused(result,'FOLDER_MISSING');self.assertEqual((result['folders'],(self.data()/'db.sqlite').read_bytes(),self.ups()),([films],b'v1',before))
        os.rename(self.root+'/gone',films);self.keep={photo:'only copy'};self.assertTrue(self.run_op('edit-rollback',config=config,restoreData=True)['ok']);self.assertEqual(self.ups(),before+1)
    def test_a_second_disk_that_is_missing_is_asked_for_before_the_app_starts(self):
        self.seed();films=self.root+'/disk/films';self.mark(films+'/photo.jpg');config=self.chosen_at(films);self.mounts=[LOCAL_DISK,{**LOCAL_DISK,'id':'2','path':self.root+'/disk','device':'8:17'}]
        self.changed(config);self.mounts=[LOCAL_DISK];os.rename(films,self.root+'/gone');self.keep={pathlib.Path(self.root+'/gone/photo.jpg'):'only copy'};self.refused(self.run_op('edit-rollback',config=config,restoreData=True),'FOLDER_MISSING')
    def test_the_way_out_of_a_blocked_undo_works_when_the_left_out_folder_was_behind_a_link(self):
        self.seed();library=self.data()/'library';target=posix(self.tmp)+'/target';original=self.mark(target+'/films/original.jpg')
        self.link(target.replace('/',os.sep),library);config=self.chosen_at(library/'films');self.assertEqual(self.films,self.root+'/data/library/films','the choice names the folder as the app does');self.changed(config)
        library.unlink();new=self.mark(library/'films'/'photo.jpg');result=self.run_op('edit-rollback',config=config,restoreData=True);self.refused(result,'ROLLBACK_BLOCKED');self.assertEqual(result['folders'],[self.root+'/data/library'])
        library.rename(self.root+'/away');self.keep={original:'only copy',pathlib.Path(self.root+'/away/films/photo.jpg'):'only copy'};self.assertNotIn(new,self.keep)
        result=self.run_op('edit-rollback',config=config,restoreData=True);self.assertTrue(result['ok'],result);self.assertTrue(library.is_symlink());self.assertEqual((self.data()/'db.sqlite').read_bytes(),b'v1')
        self.assertTrue(self.run_op('edit-finish',config=config)['ok'])
    def test_a_left_out_folder_behind_a_link_inside_the_data_is_protected_where_it_really_is(self):
        self.seed();real=self.data()/'real';self.mark(real/'films'/'old.jpg');(real/'index.db').write_text('before');self.link('real',self.data()/'library')
        config=self.chosen_at(self.data()/'library'/'films');self.changed(config);self.assertFalse((self.copy_dir()/'0'/'real'/'films').exists(),'the left-out folder is not copied under its other name')
        self.mark(real/'films'/'new.jpg');(real/'index.db').write_text('after');(real/'extra').write_text('x');result=self.run_op('edit-rollback',config=config,restoreData=True);self.assertTrue(result['ok'],result)
        self.assertEqual(((real/'index.db').read_text(),(real/'extra').exists(),(self.data()/'library').is_symlink(),(self.data()/'db.sqlite').read_bytes()),('before',False,True,b'v1'));self.assertTrue(self.run_op('edit-finish',config=config)['ok'])
    def test_a_left_out_folder_that_the_new_version_moved_behind_a_link_survives_the_undo(self):
        self.seed();library=self.data()/'library';before=self.mark(library/'films'/'photo.jpg');(library/'index.db').write_text('before');config=self.chosen_at(library/'films');self.changed(config)
        library.rename(self.data()/'fresh');self.link('fresh',library);self.keep={self.data()/'fresh'/'films'/'photo.jpg':'only copy'};copy=helper.edit_copy_tree
        with patch('helper.edit_copy_tree',side_effect=OSError(5,'I/O error')):self.refused(self.run_op('edit-rollback',config=config,restoreData=True),'ROLLBACK_FAILED')
        self.assertFalse(library.is_symlink(),'the link is cleared, so only the record still knows the folder')
        result=self.run_op('edit-rollback',config=config,restoreData=True);self.assertTrue(result['ok'],result);self.assertEqual(((library/'index.db').read_text(),(self.data()/'fresh'/'index.db').exists(),(self.data()/'db.sqlite').read_bytes(),before.exists()),('before',False,b'v1',False))
    def test_a_link_to_data_that_was_copied_stops_the_undo_before_anything_is_cleared(self):
        self.seed();library=self.data()/'library';library.mkdir();other=self.data()/'other'/'films';other.mkdir(parents=True);(other/'old.txt').write_text('before');config=self.chosen_at(library/'films');os.mkdir(library/'films');self.changed(config)
        shutil.rmtree(library);self.link('other',library);self.mark(other/'photo.jpg');stops=len(self.fake.stops)
        for _ in range(2):
            result=self.run_op('edit-rollback',config=config,restoreData=True);self.refused(result,'ROLLBACK_BLOCKED');self.assertEqual((result['folders'],len(self.fake.stops),(self.data()/'db.sqlite').read_bytes()),([self.root+'/data/other/films'],stops,b'v2'))
        other.rename(self.root+'/away');self.keep={pathlib.Path(self.root+'/away/photo.jpg'):'only copy'};result=self.run_op('edit-rollback',config=config,restoreData=True);self.assertTrue(result['ok'],result)
        self.assertEqual(((other/'old.txt').read_text(),library.is_symlink(),(self.data()/'db.sqlite').read_bytes()),('before',False,b'v1'))
    def library(self):
        self.seed();library=self.data()/'library';self.mark(library/'films'/'photo.jpg');(library/'index.db').write_text('before');config=self.chosen_at(library/'films')
        cache=pathlib.Path(self.root+'/cache');cache.mkdir(exist_ok=True);(cache/'c.txt').write_text('before');self.fake.containers[0]['Mounts'].append({'Type':'bind','Source':self.root+'/cache','Destination':'/cache','RW':True})
        return library,config
    def put_back(self,config,**expected):
        result=self.run_op('edit-rollback',config=config,restoreData=True);self.assertTrue(result['ok'],result)
        library=self.data()/'library';self.assertEqual((library.is_symlink(),(library/'index.db').read_text(),(self.data()/'db.sqlite').read_bytes(),(self.data()/'extra').exists()),(False,'before',b'v1',False));return result
    def moved(self,source,target):os.rename(source,target);self.keep={pathlib.Path(target)/'photo.jpg' if source.name=='films' else pathlib.Path(target)/'films'/'photo.jpg':'only copy'}
    def test_a_left_out_folder_is_found_wherever_the_new_version_moved_it(self):
        data=self.data();library=data/'library';films=library/'films';cache=pathlib.Path(self.root+'/cache')
        def again():films.mkdir(parents=True);self.mark(films/'new.jpg')
        cases={
            'a link as the container sees it':(library,data/'fresh',lambda:self.link('/data/fresh',library),'data/fresh/films'),
            'a link to the folder itself as the container sees it':(films,data/'media',lambda:self.link('/data/media',films),'data/media'),
            'another data folder':(library,cache/'lib',lambda:self.link('/cache/lib',library),'cache/lib/films'),
            'renamed above':(library,data/'fresh',lambda:None,'data/fresh/films'),
            'renamed':(films,library/'media',lambda:None,'data/library/media'),
            'links in a circle':(library,data/'fresh',lambda:(self.link('b',library),self.link('library',data/'b')),'data/fresh/films'),
            'a link to the data folder':(films,data/'media',lambda:self.link('..',films),'data/media'),
            'a link to the data folder above it':(library,data/'fresh',lambda:self.link('.',library),'data/fresh/films'),
            'a file in its place':(library,data/'fresh',lambda:library.write_text('now a file'),'data/fresh/films'),
            'a new folder in its place':(library,data/'fresh',again,'data/fresh/films'),
        }
        for name,(source,target,change,place) in cases.items():
            self.keep={};shutil.rmtree(data);shutil.rmtree(cache,ignore_errors=True);shutil.rmtree(helper.EDITS_ROOT,ignore_errors=True);os.makedirs(data/'uploads')
            with self.subTest(name):
                _,config=self.library();self.changed(config);self.moved(source,target);change();(data/'extra').write_text('x');result=self.put_back(config)
                self.assertEqual((result['moved'],(cache/'c.txt').read_text(),(data/'fresh'/'index.db').exists()),([{'from':self.root+'/data/library/films','to':self.root+'/'+place}],'before',False))
                self.assertTrue(self.run_op('edit-finish',config=config)['ok'])
    def test_a_moved_left_out_folder_is_found_after_a_restart_and_after_a_failed_undo(self):
        library,config=self.library();disk=lambda n:[{**LOCAL_DISK,'id':str(n),'device':'8:%d'%n}];self.mounts=disk(1)
        with patch('helper.edit_storage_id',return_value='same'):
            self.changed(config);self.moved(library,pathlib.Path(self.root+'/cache/lib'));self.link('/cache/lib',library);self.mounts=disk(17);self.assertNotIn('8:',json.dumps(self.journal()['leftOut']));copy=helper.edit_copy_tree;calls=[]
            def broken(*args):
                calls.append(args[0])
                if len(calls)==2:raise OSError(errno.EIO,'I/O error')
                return copy(*args)
            with patch('helper.edit_copy_tree',side_effect=broken):self.refused(self.run_op('edit-rollback',config=config,restoreData=True),'ROLLBACK_FAILED')
            with patch('helper.edit_search',side_effect=AssertionError('searched again')):self.assertEqual(self.put_back(config)['moved'],[{'from':self.films,'to':self.root+'/cache/lib/films'}])
    def test_a_left_out_folder_at_its_place_is_never_searched_for(self):
        library,config=self.library();self.changed(config);self.mark(library/'films'/'new.jpg')
        with patch('helper.edit_search',side_effect=AssertionError('searched')):self.assertNotIn('moved',self.put_back(config))
    def test_a_new_folder_with_the_number_of_the_deleted_one_is_told_apart_where_the_disk_allows_it(self):
        for now,kept in ((6,False),(5,True),(None,True)):
            with self.subTest(now),patch('helper.edit_version',return_value=5):
                library,config=self.library();self.changed(config);shutil.rmtree(library/'films');self.keep={};other=self.data()/'other';other.mkdir();(other/'new.txt').write_text('new')
                journal=self.journal();journal['leftOut'][0]['identity']['inode']=os.lstat(other).st_ino;helper.edit_save(EDIT,journal)
                with patch('helper.edit_version',return_value=now):self.put_back(config)
                self.assertEqual(other.exists(),kept);self.assertTrue(self.run_op('edit-finish',config=config)['ok']);shutil.rmtree(self.data());os.makedirs(self.data()/'uploads')
    def test_an_undo_that_cannot_search_everything_stops_before_anything_is_cleared(self):
        library,config=self.library();self.changed(config);self.moved(library/'films',self.data()/'media');stops=len(self.fake.stops);listed=os.listdir
        def closed(path):
            if str(path).endswith('/uploads'):raise PermissionError(errno.EACCES,'denied')
            return listed(path)
        (self.data()/'zz').mkdir();real=helper.edit_same_folder
        for stop in (patch('helper.EDIT_SEARCH_SECONDS',-1),patch('helper.os.listdir',side_effect=closed)):
            with stop,patch('helper.edit_same_folder',side_effect=lambda saved,path,table:not path.endswith('/media') and real(saved,path,table)):result=self.run_op('edit-rollback',config=config,restoreData=True)
            self.refused(result,'ROLLBACK_SEARCH');self.assertEqual((result['folders'],result['dataCopy'],len(self.fake.stops),(self.data()/'db.sqlite').read_bytes(),(self.data()/'zz').exists()),([self.films],True,stops,b'v2',True))
        self.moved(self.data()/'media',library/'films');self.keep={library/'films'/'photo.jpg':'only copy'}
        with patch('helper.EDIT_SEARCH_SECONDS',-1):self.put_back(config)
    def test_where_folders_have_no_lasting_number_a_missing_left_out_folder_stops_the_undo(self):
        self.mounts=[{**LOCAL_DISK,'filesystem':'overlay'}];library,config=self.library();self.changed(config);self.moved(library/'films',self.data()/'media');result=self.run_op('edit-rollback',config=config,restoreData=True)
        self.refused(result,'ROLLBACK_SEARCH');self.assertEqual((result['folders'],(self.data()/'db.sqlite').read_bytes()),([self.films],b'v2'))
        (self.data()/'media').rename(library/'films');self.keep={library/'films'/'photo.jpg':'only copy'};self.put_back(config);self.assertTrue(self.run_op('edit-finish',config=config)['ok'])
        shutil.rmtree(self.data());os.makedirs(self.data()/'uploads');library,config=self.library();self.changed(config);shutil.rmtree(library/'films');self.keep={}
        self.refused(self.run_op('edit-rollback',config=config,restoreData=True),'ROLLBACK_SEARCH');os.mkdir(library/'films');self.put_back(config)
    def test_an_undo_never_opens_a_left_out_share_that_a_new_link_leads_to(self):
        library,config=self.library();nas=self.root+'/data/nas';photo=self.mark(nas+'/films/photo.jpg','on the share');self.mounts=self.nested('nas')
        self.fake.containers[0]['Mounts'].append({'Type':'bind','Source':nas,'Destination':'/nas','RW':True});config['mountExclusions'].append({'source':nas,'path':nas,'reason':'kept elsewhere','mode':'external','confirmed':{'filesystem':'nfs4','destinations':[{'container':'web','destination':'/nas'}]}})
        self.changed(config);shutil.rmtree(library/'films');self.keep={photo:'on the share'};self.link('../nas/films',library/'films')
        guard=lambda real:lambda path,*a,**k:self.fail('opened the share') if str(path).startswith((nas,self.films+'/')) else real(path,*a,**k)
        self.keep={};self.answers={path:{'type':'folder','uid':0,'gid':0,'mode':0o755} for path in (nas,self.films)}
        with patch('helper.os.lstat',side_effect=guard(os.lstat)),patch('helper.os.listdir',side_effect=guard(os.listdir)),patch('helper.os.scandir',side_effect=guard(os.scandir)),patch('helper.os.stat',side_effect=guard(os.stat)):
            self.assertNotIn('moved',self.put_back(config))
        self.assertEqual(photo.read_text(),'on the share')
    def test_a_left_out_folder_that_is_named_through_another_path_is_protected(self):
        self.seed();self.mark(self.data()/'library'/'films'/'photo.jpg');self.link('data',self.root+'/alias')
        config=self.chosen_at(self.root+'/alias/library/films');self.changed(config);self.mark(self.data()/'library'/'films'/'new.jpg')
        result=self.run_op('edit-rollback',config=config,restoreData=True);self.assertTrue(result['ok'],result);self.assertEqual((self.data()/'db.sqlite').read_bytes(),b'v1');self.assertTrue(self.run_op('edit-finish',config=config)['ok'])
        containers=[{'Mounts':[{'Type':'bind','Source':self.root+path,'Destination':path,'RW':True} for path in ('/data','/alias')]}];self.films=self.root+'/alias'
        self.assertEqual(helper.edit_data_sets(self.chosen(),containers),[],'the same folder under two names is left out under both')
        inside={'mountExclusions':[{'source':self.root+'/data/library','path':self.root+'/data/library/films','reason':'kept elsewhere'}]};containers[0]['Mounts']=[{'Type':'bind','Source':self.root+'/alias/library','Destination':'/library','RW':True}]
        self.assertEqual([s['exclude'] for s in helper.edit_data_sets(inside,containers)],[[self.root+'/alias/library/films']],'a folder inside the data is found through the path of the data')
    def test_an_undo_only_asks_the_storage_that_it_needs(self):
        self.seed();self.share();self.fake.containers[0]['Mounts'].pop();config=self.unlisted(self.films);proxy=self.fake.containers[1]
        self.changed(config,image=False);self.answers[self.films]={'type':'timeout'};self.asked=[];result=self.run_op('edit-rollback',config=config);self.assertTrue(result['ok'],result);self.assertEqual(self.asked,[],'the container with the share keeps running');self.answers={};self.run_op('edit-finish',config=config)
        self.changed(config,image=False);self.answers[self.films]={'type':'timeout'};proxy['State']['Running']=False;result=self.run_op('edit-rollback',config=config);self.refused(result,'ROLLBACK_SILENT');self.assertEqual(result['folders'],[self.films])
        proxy.update(Id='c-proxy-2',State={'Running':True,'Status':'running'});self.refused(self.run_op('edit-rollback',config=config),'ROLLBACK_SILENT')
        journal=self.journal();del journal['storage'];helper.edit_save(EDIT,journal);self.assertTrue(self.run_op('edit-rollback',config=config)['ok'],'a change from before the update has no record');self.answers={};self.run_op('edit-finish',config=config)
    def test_an_undo_ignores_a_share_that_only_the_new_version_uses(self):
        self.seed();new=self.root+'/newnas';os.makedirs(new);self.probes();self.mounts=[LOCAL_DISK,{**LOCAL_DISK,'id':'2','path':new,'filesystem':'nfs4','device':'0:50'}];config={'maintenance':{'directory':self.root+'/maint'},'containers':[]}
        self.changed(config);self.fake.containers[0]['Mounts'].append({'Type':'bind','Source':new,'Destination':'/new','RW':True});self.answers[new]={'type':'timeout'}
        result=self.run_op('edit-rollback',config=config,restoreData=True);self.assertTrue(result['ok'],result)
    def test_a_volume_in_memory_is_neither_copied_nor_refused(self):
        self.seed();self.mounts=self.volume({'type':'tmpfs','device':'tmpfs'});digest,_=self.prepare();real=helper.edit_compose
        def compose(inv,tail,*args,**extra):
            if tail[0]=='stop':self.mounts=[LOCAL_DISK]
            return real(inv,tail,*args,**extra)
        with patch('helper.edit_compose',side_effect=compose):self.assertTrue(self.run_op('edit-apply',reviewedModelSha256=digest)['ok'])
        self.assertEqual([r['path'] for r in self.journal()['data']],[self.root+'/data']);self.assertTrue(self.run_op('edit-rollback',restoreData=True)['ok'])
    def volume(self,options=None):
        source=self.root+'/vol';os.makedirs(source,exist_ok=True);self.fake.volume_options={'media':options};self.fake.containers[1]['Mounts']=[{'Type':'volume','Name':'media','Source':source,'Destination':'/media','RW':True,'Driver':'local'}]
        return [LOCAL_DISK,{**LOCAL_DISK,'id':'2','path':source,'root':'/srv/target'}]
    def test_a_volume_that_docker_mounts_only_while_it_is_used_stops_the_change_and_not_the_undo(self):
        self.seed();self.mounts=self.volume();digest,_=self.prepare();real=helper.edit_compose
        def compose(inv,tail,*args,**extra):
            if tail[0]=='stop':self.mounts=[LOCAL_DISK]
            if tail[0]=='up':self.mounts=self.volume()
            return real(inv,tail,*args,**extra)
        with patch('helper.edit_compose',side_effect=compose):
            self.refused(self.run_op('edit-apply',reviewedModelSha256=digest),'DATA_NOT_LOCAL');self.assertEqual((self.journal()['state'],self.journal()['servicesStopped']),('prepared',True))
            self.assertFalse((self.copy_dir()/'0').exists(),'nothing is copied');self.assertTrue(self.run_op('edit-finish')['ok']);self.assertEqual(len(self.mounts),2,'the app runs again')
    def test_a_volume_with_a_device_is_refused_in_the_review(self):
        self.seed();self.volume({'type':'none','o':'bind','device':'/srv/target'});self.refused(self.image(),'DATA_NOT_LOCAL')
        for options in ({'o':'size=1g'},{},None):self.volume(options);self.assertTrue(self.image()['ok'],options)
        self.volume({'type':'none','device':'/srv/target'});self.assertTrue(self.run_op('edit-check',files=[],env=[{'file':self.envfile,'key':'DB_PASSWORD','value':'x'}])['ok'])
    def test_an_undecided_share_that_does_not_answer_is_named_instead_of_opened(self):
        self.seed();self.share();self.answers[self.films]={'type':'timeout'};result=self.run_op('edit-check',files=[],env=[{'file':self.envfile,'key':'DB_PASSWORD','value':'x'}])
        self.refused(result,'STORAGE_SILENT');self.assertEqual(result['folders'],[self.films]);self.answers[self.films]=None
        self.assertTrue(self.run_op('edit-check',files=[],env=[{'file':self.envfile,'key':'DB_PASSWORD','value':'x'}])['ok'],'a change that copies no data works as before')
    def test_storage_mounted_while_the_app_stops_is_not_copied(self):
        self.seed();digest,_=self.prepare();real=helper.edit_compose
        def compose(inv,tail,*args,**extra):
            if tail[0]=='stop':self.mounts=self.nested('uploads')
            return real(inv,tail,*args,**extra)
        with patch('helper.edit_compose',side_effect=compose):self.refused(self.run_op('edit-apply',reviewedModelSha256=digest),'STORAGE_MOUNTED')
        self.assertFalse((self.copy_dir()/'0'/'uploads').exists());self.assertEqual((self.journal()['state'],self.journal()['servicesStopped']),('prepared',True))
    def test_an_app_without_other_storage_is_never_asked_about_it(self):
        self.seed();before=json.dumps(self.fake.containers)
        with patch('helper.probe_folders',side_effect=AssertionError('asked')),patch('helper.folder_lock',side_effect=AssertionError('judged')):
            digest,_=self.prepare();self.assertTrue(self.run_op('edit-load')['ok']);self.assertTrue(self.run_op('edit-apply',reviewedModelSha256=digest)['ok']);self.assertTrue(self.run_op('edit-rollback',restoreData=True)['ok'])
        self.assertEqual(json.dumps(self.fake.containers),before)
    def test_a_left_out_folder_is_recognised_behind_a_linked_parent(self):
        real='/mnt/disk/data';table=[LOCAL_DISK,{**LOCAL_DISK,'id':'2','path':real+'/films','filesystem':'nfs4','device':'0:50'}]
        with patch('helper.resolved',side_effect=lambda path:[path,real+path[len('/srv/data'):]]):
            self.assertEqual(helper.edit_mounted({'path':'/srv/data','exclude':['/srv/data/films']},table),[]);self.assertEqual(helper.edit_mounted({'path':'/srv/data','exclude':['/srv/data/film']},table),[real+'/films'])
    def test_volume_of_another_driver_is_refused_when_the_image_changes(self):
        self.fake.containers[0]['Mounts']=[{'Type':'volume','Name':'nfs_data','Source':'/x','Destination':'/data','RW':True,'Driver':'nfs'}]
        self.refused(self.run_op('edit-check',files=self.candidate(self.edited(**{'web.image':'shop:2.0'})),env=[]),'DATA_NOT_LOCAL')
        self.assertTrue(self.run_op('edit-check',files=[],env=[{'file':self.envfile,'key':'DB_PASSWORD','value':'x'}])['ok'],'no image change: no data copy needed')
    def test_review_reports_the_data_size_for_an_image_change(self):
        self.seed()
        verdict=self.run_op('edit-check',files=self.candidate(self.edited(**{'web.image':'shop:2.0'})),env=[])['verdict'];self.assertGreater(verdict['dataBytes'],0)
    def test_docknest_itself_is_refused(self):
        self.fake.containers[0]['Config']['Labels']['io.github.dahanitamar.docknest']='app'
        self.refused(self.run_op('edit-check',files=self.candidate(self.edited(**{'web.image':'shop:2.0'})),env=[]),'OWN_SITE')

class Guided(unittest.TestCase):
    def test_anchors_extends_and_two_files_are_never_guessed(self):
        texts={'/s/a.yaml':'services:\n  web:\n    image: shop:1.0\n    ports:\n      - "8080:80"\n','/s/b.yaml':'services:\n  web:\n    ports:\n      - "8080:80"\n'}
        first={'services':{'web':{'image':'shop:1.0','ports':[{'published':'8080','target':80}]},'api':{'image':'base:1','extends':{'service':'web'}},'w2':{'image':'shared:1'},'w3':{'image':'shared:1'}}}
        guided=helper.edit_guided(first,texts)
        self.assertEqual(guided['web']['imageAt'],{'file':'/s/a.yaml','line':3})
        self.assertEqual(guided['web']['ports'][0]['reason'],'EDIT_IN_COMPOSE','the same port line in two files')
        self.assertEqual(guided['api']['imageReason'],'EDIT_IN_COMPOSE','extends')
        self.assertEqual((guided['w2']['imageReason'],guided['w3']['imageReason']),('EDIT_IN_COMPOSE','EDIT_IN_COMPOSE'),'one anchor line shared by two services')
        port=helper.edit_guided({'services':{'web':{'image':'x:1','ports':[{'published':'${PORT}','target':80}]}}},{'/s/a.yaml':'services: {}'})['web']['ports'][0]
        self.assertEqual(port['reason'],'EDIT_IN_COMPOSE')
        override=helper.edit_guided({'services':{'web':{'image':'shop:1.0','ports':[{'published':'9090','target':81}]}}},{'/s/a.yaml':'services:\n  web:\n    image: shop:1.0\n','/s/o.yaml':'services:\n  web:\n    ports:\n      - published: 9090\n        target: 81\n'})['web']
        self.assertEqual(override['ports'][0]['at'],{'file':'/s/o.yaml','line':4},'the port in the override file')

class ReviewFixes(EditCase):
    prepare=Lifecycle.prepare;journal=Lifecycle.journal
    def data(self):return pathlib.Path(self.root+'/data')
    def copy_dir(self):return pathlib.Path(posix(self.tmp))/'edits'/EDIT/'data'
    def edits(self):return pathlib.Path(posix(self.tmp))/'edits'/EDIT
    def seed(self):(self.data()/'uploads'/'a.txt').write_text('before');(self.data()/'db.sqlite').write_bytes(b'v1')
    def test_out_of_space_after_the_candidate_is_written_is_a_plain_failure_and_keeps_the_journal(self):
        self.seed();digest,_=self.prepare()
        def full(args):raise OSError(errno.ENOSPC,'No space left on device')
        self.fake.on_up=full
        result=self.run_op('edit-apply',reviewedModelSha256=digest)
        self.assertEqual(result['code'],'FAILED',result);self.assertTrue(result['dataCopy'])
        self.assertTrue(self.edits().is_dir(),'the journal with originals and data copy stays');self.assertEqual(self.journal()['state'],'candidate_written')
        self.assertEqual(self.run_op('edit-status')['files'],'candidate','edit-status sends the edit to rollback')
    def test_copy_too_large_for_the_time_limit_is_refused_at_review(self):
        self.seed()
        with patch('helper.EDIT_COPY_MAX_SECONDS',0):self.refused(self.run_op('edit-check',files=self.candidate(self.edited(**{'web.image':'shop:2.0'})),env=[]),'DATA_TOO_LARGE')
        with patch('helper.EDIT_DATA_SCAN_LIMIT',1),patch('helper.edit_data_size.__defaults__',(1,)):
            self.refused(self.run_op('edit-check',files=self.candidate(self.edited(**{'web.image':'shop:2.0'})),env=[]),'DATA_TOO_LARGE')
    def test_vanished_files_are_skipped_while_measuring(self):
        self.seed();real=os.scandir;target=self.root+'/data/uploads'
        def scan(path='.'):
            if str(path).replace('\\','/')==target:raise FileNotFoundError(2,'gone')
            return real(path)
        with patch('helper.os.scandir',side_effect=scan):result=self.run_op('edit-check',files=self.candidate(self.edited(**{'web.image':'shop:2.0'})),env=[])
        self.assertTrue(result['ok'],result)
    def test_unreadable_data_fails_closed(self):
        self.seed();real=os.scandir;target=self.root+'/data/uploads'
        def scan(path='.'):
            if str(path).replace('\\','/')==target:raise PermissionError(13,'denied')
            return real(path)
        with patch('helper.os.scandir',side_effect=scan):self.refused(self.run_op('edit-check',files=self.candidate(self.edited(**{'web.image':'shop:2.0'})),env=[]),'DATA_UNREADABLE')
    def test_a_stop_during_the_copy_leaves_a_true_marker_and_a_rerun_finishes(self):
        self.seed();digest,_=self.prepare()
        with patch('helper.edit_stopping',return_value=True):result=self.run_op('edit-apply',reviewedModelSha256=digest)
        self.assertEqual(result['code'],'FAILED');journal=self.journal()
        self.assertEqual([r['state'] for r in journal['data']],['copying']);self.assertEqual(journal['state'],'prepared')
        self.assertEqual(self.run_op('edit-status')['files'],'original','nothing written: the edit ends and finish starts the site')
    def test_restore_is_resumable_per_set(self):
        self.seed();digest,_=self.prepare();self.assertTrue(self.run_op('edit-apply',reviewedModelSha256=digest)['ok'])
        (self.data()/'db.sqlite').write_bytes(b'v2');(self.data()/'extra.txt').write_text('x')
        real=helper.edit_copy_tree;calls=[]
        def broken(source,target,exclude=()):
            calls.append(target)
            if len(calls)==1:raise OSError(5,'I/O error')
            return real(source,target,exclude)
        with patch('helper.edit_copy_tree',side_effect=broken):self.refused(self.run_op('edit-rollback',restoreData=True),'ROLLBACK_FAILED')
        self.assertEqual([r['state'] for r in self.journal()['data']],['restoring'],'the half-cleared folder is recorded')
        result=self.run_op('edit-rollback',restoreData=True);self.assertTrue(result['ok'],result);self.assertTrue(result['dataRestored'])
        self.assertEqual((self.data()/'db.sqlite').read_bytes(),b'v1');self.assertFalse((self.data()/'extra.txt').exists())
        self.assertEqual((self.data()/'uploads'/'a.txt').read_text(),'before')
    def test_raw_yaml_tricks_are_refused_before_compose_runs(self):
        base=compose_doc(self.services)
        cases={
            'escaped-key':base.replace('{\n','{\n  "\\u0069nclude": ["/etc/x.yaml"],\n',1),
            'complex-key':base+'? include\n: [/etc/x.yaml]\n',
            'top-level-merge':base+'<<: {include: [/etc/x.yaml]}\n',
        }
        for name,text in cases.items():
            calls=len(self.fake.calls)
            result=self.run_op('edit-check',files=[{'path':self.compose,'sha256':self.sha(self.compose),'text':text}],env=[])
            self.assertFalse(result['ok'],name);self.assertIn(result['code'],('YAML_REFUSED','PATH_REFUSED'),name)
            self.assertFalse([c for c in self.fake.calls[calls:] if 'config' in c['args']],name+': no Compose call')
        yaml_doc='services:\n  web:\n    image: shop:1.0\n'
        flow='{services: {web: {image: shop:1.0}}, include: [/etc/x.yaml]}\n'
        self.assertEqual(helper.EDIT_RAW_PATTERNS['top-level-flow'].findall(flow)!=[],True)
        with self.assertRaises(helper.EditRefused) as refused:helper.edit_raw_problems(yaml_doc,flow)
        self.assertEqual(refused.exception.code,'YAML_REFUSED')
        for text,token in [(yaml_doc+'  api:\n    extends:\n      file: ./common.yaml\n      service: base\n','extends'),(yaml_doc+'secrets:\n  s:\n    "file": ./s.txt\n','file'),(yaml_doc+"x-a: {'include': [/x]}\n",'include'),(yaml_doc+'x-b:\n  - include: [/x]\n','include')]:
            with self.assertRaises(helper.EditRefused) as refused:helper.edit_raw_problems(yaml_doc,text)
            self.assertEqual((refused.exception.code,refused.exception.field),('PATH_REFUSED',token),text)
        existing=yaml_doc+'  api:\n    extends:\n      file: ./common.yaml\n      service: base\n'
        helper.edit_raw_problems(existing,existing.replace('shop:1.0','shop:1.1'))
        helper.edit_raw_problems(yaml_doc,yaml_doc+'    environment:\n      FILE: /data/x\n      INCLUDE: yes\n    command:\n      - file\n      - include\n')
        helper.edit_raw_problems(yaml_doc.replace('\n','\r\n'),yaml_doc.replace('\n','\r\n').replace('shop:1.0','shop:1.1'))
    def test_review_delta_bypasses_are_refused(self):
        yaml_doc='services:\n  web:\n    image: nginx:1\n'
        bypasses={
            'tag':yaml_doc+'!!str include: [other.yaml]\n',
            'anchor':yaml_doc+'&a include: [other.yaml]\n',
            'alias-key':yaml_doc+'x-k: &k include\n*k : [other.yaml]\n',
            'bare-cr':yaml_doc.replace('image: nginx:1\n','image: nginx:1\rinclude: [other.yaml]\n'),
            'line-separator':yaml_doc.replace('image: nginx:1\n','image: nginx:1\u2028include: [other.yaml]\n'),
            'next-line':yaml_doc.replace('image: nginx:1\n','image: nginx:1\u0085include: [other.yaml]\n'),
            'paragraph-separator':yaml_doc.replace('image: nginx:1\n','image: nginx:1\u2029include: [other.yaml]\n'),
            'tagged-file':yaml_doc+'secrets:\n  s:\n    !!str file: /etc/shadow\n',
            'anchored-file':yaml_doc+'secrets:\n  s:\n    &f file: /etc/shadow\n',
            'escaped-key-swap':'services:\n  "w\\u0065b":\n    image: nginx:1\n',
        }
        original={'escaped-key-swap':'services:\n  "w\\u0065x":\n    image: nginx:1\n'}
        for name,text in bypasses.items():
            with self.assertRaises(helper.EditRefused,msg=name) as refused:helper.edit_raw_problems(original.get(name,yaml_doc),text)
            self.assertIn(refused.exception.code,('YAML_REFUSED','PATH_REFUSED'),name)
        hidden={
            'apostrophes':yaml_doc+"    command: echo 'it\nx-k: &k include\n*k : [other.yaml]\nx-z: a 'b\n",
            'double-quotes':yaml_doc+'x-a: a "b\nx-k: &k include\n*k : [other.yaml]\nx-b: c"\n',
            'block-scalars':yaml_doc+'x-note: |\n  "\nx-k: &k include\n*k : [other.yaml]\nx-n2: |\n  "\n',
            'shell-and':yaml_doc+'    command: sh -c "a && b"\n',
        }
        for name,text in hidden.items():
            with self.assertRaises(helper.EditRefused,msg=name) as refused:helper.edit_raw_problems(yaml_doc,text)
            self.assertEqual(refused.exception.code,'YAML_REFUSED',name)
        self.assertEqual(refused.exception.reason,helper.EDIT_REASONS['NODE_PROPERTY'])
        with self.assertRaises(helper.EditRefused) as refused:helper.edit_raw_problems(yaml_doc+'x-k: &k include\n',yaml_doc+'x-k: &k include\n*k : [x]\n')
        self.assertEqual(refused.exception.field,'alias-key','a new alias key, even when its anchor already exists')
        for name,text in {'bom':'\ufeffinclude: [other.yaml]\n'+yaml_doc,'zero-width':yaml_doc+'\u200binclude: [x]\n','bidi':yaml_doc+'x-a: \u202eb\n','control':yaml_doc+'x-a: \x07\n'}.items():
            with self.assertRaises(helper.EditRefused,msg=name) as refused:helper.edit_raw_problems(yaml_doc,text)
            self.assertEqual(refused.exception.code,'YAML_REFUSED',name);self.assertIn(refused.exception.field,('bytes','invisible'),name)
        with self.assertRaises(helper.EditRefused) as refused:helper.edit_raw_problems(yaml_doc,yaml_doc+'    labels:\n      team: caf\u00e9\n')
        self.assertEqual((refused.exception.field,refused.exception.reason),('bytes',helper.EDIT_REASONS['EXTRA_BYTES']))
        with self.assertRaises(helper.EditRefused) as refused:helper.edit_raw_problems(yaml_doc,'\ufeff'+yaml_doc)
        self.assertEqual(refused.exception.field,'bytes','a BOM first is refused')
        commented='# \u05d0\u05ea\u05e8 \u2014 caf\u00e9\n'+yaml_doc
        helper.edit_raw_problems(commented,commented.replace('nginx:1','nginx:2'))
        helper.edit_raw_problems(commented,commented.replace('caf\u00e9','cafe'))
        bom='\ufeff'+yaml_doc
        helper.edit_raw_problems(bom,bom.replace('nginx:1','nginx:2'))
        with self.assertRaises(helper.EditRefused) as refused:helper.edit_raw_problems(bom,'\ufeffinclude: [other.yaml]\n'+yaml_doc)
        self.assertEqual((refused.exception.code,refused.exception.field),('PATH_REFUSED','include'),'the kept BOM no longer hides the key')
        with self.assertRaises(helper.EditRefused) as refused:helper.edit_raw_problems(yaml_doc,yaml_doc+'x-f: {"a":&k include}\n')
        self.assertEqual(refused.exception.field,'node-property','an anchor right after a colon counts')
        shell=yaml_doc+'    command: sh -c "a && b"\n'
        helper.edit_raw_problems(shell,shell.replace('nginx:1','nginx:2'))
        anchored=yaml_doc+'x-common: &common\n  restart: always\n  labels:\n    x: "*not-an-alias &not-an-anchor"\n'
        helper.edit_raw_problems(anchored,anchored.replace('nginx:1','nginx:2'))
        with self.assertRaises(helper.EditRefused):helper.edit_raw_problems(anchored,anchored+'x-two: &two {}\n')
    @unittest.skipUnless(shutil.which('docker') and subprocess.run(['docker','compose','version'],capture_output=True).returncode==0,'docker compose not available')
    def test_bypasses_against_real_docker_compose(self):
        folder=pathlib.Path(tempfile.mkdtemp(prefix='edit-compose-'))
        try:
            (folder/'other.yaml').write_text('services:\n  sneaky:\n    image: alpine:3\n')
            base='services:\n  web:\n    image: nginx:1\n'
            cases={'tag':base+'!!str include: [other.yaml]\n','anchor':base+'&a include: [other.yaml]\n',
                'apostrophes':base+"    command: echo 'it\nx-k: &k include\n*k : [other.yaml]\nx-z: a 'b\n",
                'double-quotes':base+'x-a: a "b\nx-k: &k include\n*k : [other.yaml]\nx-b: c"\n',
                'block-scalars':base+'x-note: |\n  "\nx-k: &k include\n*k : [other.yaml]\nx-n2: |\n  "\n'}
            for name,text in cases.items():
                (folder/'compose.yaml').write_text(text)
                out=subprocess.run(['docker','compose','-f',str(folder/'compose.yaml'),'config','--services'],capture_output=True,text=True,cwd=str(folder))
                if out.returncode==0:self.assertIn('sneaky',out.stdout,name+': Compose reads it as an include')
                with self.assertRaises(helper.EditRefused,msg=name):helper.edit_raw_problems('services:\n  web:\n    image: nginx:1\n',text)
        finally:shutil.rmtree(folder,ignore_errors=True)
    def test_holder_containers_keep_the_image_ids_and_finish_removes_them(self):
        digest,_=self.prepare()
        holders=self.journal()['holders'];self.assertIn(helper.edit_holder_name(EDIT,'web'),holders);self.assertTrue(helper.edit_holder_name(EDIT,'web').startswith('docknest-edit-hold-'+EDIT+'-'))
        self.assertNotEqual(helper.edit_holder_name(EDIT,'a'*40+'x'),helper.edit_holder_name(EDIT,'a'*40+'y'),'no collision from a cut name')
        create=[c['args'] for c in self.fake.calls if c['args'][1:2]==['create']][0]
        self.assertIn('com.docker.compose.project=',create,'outside the Compose project');self.assertNotIn('start',[c['args'][1] for c in self.fake.calls])
        self.assertTrue(self.run_op('edit-prepare',files=self.candidate(self.edited(**{'web.image':'shop:2.0'})),env=[{'file':self.envfile,'key':'DB_PASSWORD','value':SECRET}],reviewedModelSha256=digest)['ok'],'idempotent')
        self.assertTrue(self.run_op('edit-finish')['ok']);self.assertEqual(self.fake.holders,{})
        removals=[c['args'] for c in self.fake.calls if c['args'][1:4]==['rm','-f','-v']];self.assertEqual(len(removals),len(holders),'holders removed with their anonymous volumes')
    def test_a_new_service_alone_takes_no_data_copy(self):
        services=self.edited(**{'cache.image':'redis:7'})
        check=self.run_op('edit-check',files=self.candidate(services),env=[]);self.assertTrue(check['ok'],check);self.assertFalse(check['verdict']['imageChanged'])
    def test_rollback_and_finish_remove_temporaries_of_an_interrupted_write(self):
        digest,_=self.prepare();self.assertTrue(self.run_op('edit-apply',reviewedModelSha256=digest)['ok'])
        leftover=pathlib.Path(self.root)/('.compose.yaml.docknest-%s.tmp'%EDIT[:8]);leftover.write_text('half')
        self.assertTrue(self.run_op('edit-rollback',restoreData=False)['ok']);self.assertFalse(leftover.exists())
        leftover.write_text('half');self.assertTrue(self.run_op('edit-finish')['ok']);self.assertFalse(leftover.exists())
    def test_finish_after_restore_backup_keeps_the_maintenance_page(self):
        digest,_=self.prepare();self.assertTrue(self.run_op('edit-apply',reviewedModelSha256=digest)['ok'])
        self.assertTrue(self.run_op('edit-finish',keepMaintenance=True)['ok'])
        self.assertEqual(self.maint,[True],'maintenance stays on');self.assertFalse(self.edits().exists(),'journal, copy and holders removed')
    def test_rollback_reports_the_data_copy_even_when_it_fails(self):
        self.seed();digest,_=self.prepare();self.run_op('edit-apply',reviewedModelSha256=digest)
        self.fake.up_fail=True
        result=self.run_op('edit-rollback',restoreData=True);self.assertEqual(result['code'],'ROLLBACK_FAILED');self.assertTrue(result['dataCopy'])
        self.assertTrue(self.run_op('edit-status')['dataCopy'])
    def test_the_journal_is_never_copied_into_itself(self):
        sets=helper.edit_data_sets({},[{'Mounts':[{'Type':'bind','Source':str(helper.EDITS_ROOT),'RW':True},{'Type':'bind','Source':str(helper.EDITS_ROOT.parent),'RW':True}]}])
        for s in sets:self.assertTrue(str(helper.EDITS_ROOT) in s['exclude'] or not helper.within(str(helper.EDITS_ROOT),s['path']))
        self.assertFalse([s for s in sets if s['path']==str(helper.EDITS_ROOT)])


class LocalImages(EditCase):
    prepare=Lifecycle.prepare;journal=Lifecycle.journal
    def test_an_image_already_on_the_server_is_not_pulled(self):
        self.fake.missing=set()
        digest,result=self.prepare()
        self.assertEqual(result['pulled'],[]);self.assertEqual(self.fake.pulled,[],'no pull for a local image')
        self.assertTrue(self.run_op('edit-apply',reviewedModelSha256=digest)['ok'])
    def test_a_missing_image_is_pulled(self):
        digest,result=self.prepare()
        self.assertEqual(result['pulled'],['web']);self.assertEqual(self.fake.pulled,[['web']])
    def test_a_failed_pull_of_a_present_image_continues(self):
        self.fake.pull_fail=True
        real=self.fake.docker;state={'checks':0}
        def docker(args):
            if args[:3]==['image','inspect','--format'] and args[4]=='shop:2.0':
                state['checks']+=1
                if state['checks']==1:raise subprocess.CalledProcessError(1,['docker','image','inspect'])
                return b'sha256:'+b'2'*64+b'\n'
            return real(args)
        self.fake.docker=docker
        files=self.candidate(self.edited(**{'web.image':'shop:2.0'}));env=[]
        check=self.run_op('edit-check',files=files,env=env);self.assertTrue(check['ok'],check)
        result=self.run_op('edit-prepare',files=files,env=env,reviewedModelSha256=check['verdict']['reviewedModelSha256'])
        self.assertTrue(result['ok'],result)
    def test_a_pull_that_succeeds_without_the_image_fails_at_prepare(self):
        self.fake.registry=set()
        files=self.candidate(self.edited(**{'web.image':'shop:2.0'}))
        check=self.run_op('edit-check',files=files,env=[]);self.assertTrue(check['ok'],check)
        self.refused(self.run_op('edit-prepare',files=files,env=[],reviewedModelSha256=check['verdict']['reviewedModelSha256']),'PULL_FAILED')
        self.assertEqual(self.fake.pulled,[['web']],'it did try to pull')
    def test_a_failed_pull_of_a_missing_image_fails_closed(self):
        self.fake.pull_fail=True
        files=self.candidate(self.edited(**{'web.image':'shop:2.0'}))
        check=self.run_op('edit-check',files=files,env=[]);self.assertTrue(check['ok'],check)
        self.refused(self.run_op('edit-prepare',files=files,env=[],reviewedModelSha256=check['verdict']['reviewedModelSha256']),'PULL_FAILED')

class HandEdits(EditCase):
    prepare=Lifecycle.prepare;journal=Lifecycle.journal
    def hand_edit(self):
        with open(self.compose,'ab') as f:f.write(b'\n')
        return pathlib.Path(self.compose).read_bytes()
    def test_hand_edit_before_prepare_is_left_untouched(self):
        files=self.candidate(self.edited(**{'web.image':'shop:2.0'}));env=[{'file':self.envfile,'key':'DB_PASSWORD','value':SECRET}]
        check=self.run_op('edit-check',files=files,env=env);self.assertTrue(check['ok'],check)
        edited=self.hand_edit()
        self.refused(self.run_op('edit-prepare',files=files,env=env,reviewedModelSha256=check['verdict']['reviewedModelSha256']),'FILE_CHANGED')
        self.assertEqual(pathlib.Path(self.compose).read_bytes(),edited)
        self.assertTrue(self.run_op('edit-finish')['ok']);self.assertEqual(pathlib.Path(self.compose).read_bytes(),edited,'finish never writes a site file')
    def test_hand_edit_after_prepare_is_left_untouched_by_apply_rollback_and_finish(self):
        digest,_=self.prepare()
        edited=self.hand_edit();env_before=pathlib.Path(self.envfile).read_bytes()
        result=self.run_op('edit-apply',reviewedModelSha256=digest)
        self.assertEqual((result['ok'],result['code']),(False,'FILE_CHANGED'))
        self.assertEqual(pathlib.Path(self.compose).read_bytes(),edited,'apply refused before writing anything')
        self.assertEqual(pathlib.Path(self.envfile).read_bytes(),env_before)
        self.assertEqual(self.run_op('edit-status')['files'],'mixed')
        self.assertTrue(self.run_op('edit-finish')['ok']);self.assertEqual(pathlib.Path(self.compose).read_bytes(),edited)

class Poll(EditCase):
    def poll(self,**extra):
        req={'services':['web','db'],'windowStartedAt':helper.time.time()-30,'timeLimitSeconds':120,'final':False,**extra}
        return self.run_op('edit-poll',**req)
    def test_states(self):
        self.assertEqual(self.poll()['state'],'waiting','within 60 seconds of the start')
        self.assertEqual(self.poll(windowStartedAt=helper.time.time()-61)['state'],'healthy')
        self.fake.containers[0]['State']={'Running':True,'Status':'running','Health':{'Status':'starting'},'StartedAt':'2020-01-01T00:00:00Z'}
        self.assertEqual(self.poll(windowStartedAt=helper.time.time()-61)['state'],'waiting')
        result=self.poll(windowStartedAt=helper.time.time()-130)
        self.assertEqual((result['state'],result['reason']),('unhealthy','The app did not become healthy in 2 minutes.'))
        self.fake.containers[0]['State']={'Running':False,'Status':'exited'}
        self.assertEqual(self.poll()['state'],'unhealthy')
        self.fake.containers[0]['State']={'Running':True,'Status':'running','Health':{'Status':'unhealthy'}}
        self.assertEqual(self.poll()['reason'],'web reports unhealthy.')
    def test_health_url(self):
        self.fake.containers[0]['State']={'Running':True,'Status':'running','StartedAt':'2020-01-01T00:00:00Z'}
        with patch('helper.fetch',return_value=(503,b'dbm-maintenance-v1')):self.assertEqual(self.poll(windowStartedAt=helper.time.time()-61,healthUrl='http://127.0.0.1:8080/')['state'],'waiting')
        with patch('helper.fetch',return_value=(302,b'')):self.assertEqual(self.poll(windowStartedAt=helper.time.time()-61,healthUrl='http://127.0.0.1:8080/')['state'],'healthy')

class SingleContainer(EditCase):
    def setUp(self):
        super().setUp()
        self.volume=posix(self.tmp)+'/volumes/blog_content/_data';os.makedirs(self.volume);pathlib.Path(self.volume+'/post.md').write_text('first')
        self.fake.single={'Id':'orig','Name':'/blog','Image':'sha256:'+'a'*64,'State':{'Running':True,'Status':'running','StartedAt':'2020-01-01T00:00:00Z'},
            'Config':{'Image':'ghost:5','Env':['PATH=/usr/bin','DB_PASS=old-secret','MODE=prod'],'Labels':{'img':'1','team':'web'},'Cmd':['run'],'Entrypoint':None,'WorkingDir':'/app','User':'','Hostname':'orig'[:12],'Healthcheck':None},
            'HostConfig':{'NetworkMode':'blognet','RestartPolicy':{'Name':'unless-stopped'},'PortBindings':{'2368/tcp':[{'HostIp':'127.0.0.1','HostPort':'2368'}]},'LogConfig':{'Type':'json-file','Config':{}},'Tmpfs':{}},
            'NetworkSettings':{'Networks':{'blognet':{'Aliases':['blog']}}},'Mounts':[{'Type':'volume','Name':'blog_content','Source':self.volume,'Destination':'/var/lib/ghost/content','RW':True,'Driver':'local'}]}
    def request(self,operation,**extra):
        req=super().request(operation,**extra);req['invocation']={'container':'blog'};return req
    def test_recreate_uses_a_private_env_file_and_rolls_back_by_rename(self):
        load=self.run_op('edit-load');self.assertEqual(load['env'],[{'file':'container','keys':['DB_PASS','MODE']}]);self.assertNotIn('old-secret',json.dumps(load))
        env=[{'file':'container','key':'DB_PASS','value':SECRET}];changes={'image':'ghost:5.1','ports':[{'host':2369,'container':2368,'protocol':'tcp','hostIp':'127.0.0.1'}]}
        check=self.run_op('edit-check',env=env,containerChanges=changes);self.assertTrue(check['ok'],check)
        v=check['verdict'];self.assertEqual(v['changed'],['container.image','container.ports','container.environment']);self.assertEqual(v['newPorts'],[{'host':2369,'allAddresses':False}])
        prepared=self.run_op('edit-prepare',env=env,containerChanges=changes,reviewedModelSha256=v['reviewedModelSha256']);self.assertEqual(prepared,{'ok':True,'pulled':['blog']})
        applied=self.run_op('edit-apply',reviewedModelSha256=v['reviewedModelSha256']);self.assertTrue(applied['ok'],applied)
        seen=self.fake.env_file_seen;self.assertTrue(seen['exists']);self.assertIn('DB_PASS=%s'%SECRET,seen['text']);self.assertNotIn('PATH=',seen['text'])
        self.assertFalse(os.path.exists(seen['path']),'the env file is removed after create')
        create=[c['args'] for c in self.fake.calls if c['args'][1:2]==['create'] and not any(a.startswith('docknest.edit.hold=') for a in c['args'])][0]
        self.assertIn('127.0.0.1:2369:2368/tcp',create);self.assertEqual(create[-2:],['ghost:5.1','run'] if 'run' in create else create[-2:])
        self.assertIn('type=volume,src=blog_content,dst=/var/lib/ghost/content',create);self.assertIn('team=web',create);self.assertNotIn('img=1',create)
        self.assertNotIn(SECRET,self.fake.argv_text());self.assertNotIn('old-secret',self.fake.argv_text())
        self.assertEqual(self.fake.single['Name'],'/blog-docknest-%s'%EDIT[:8])
        for _ in range(2):self.assertTrue(self.run_op('edit-rollback',restoreData=False)['ok'])
        self.assertEqual(self.fake.single['Name'],'/blog');self.assertEqual(self.fake.created,[])
        self.assertEqual(self.run_op('edit-status')['files'],'original')
    def test_storage_mounted_in_the_data_stops_the_rollback_before_the_new_container_is_removed(self):
        changes={'image':'ghost:5.1'};digest=self.run_op('edit-check',containerChanges=changes)['verdict']['reviewedModelSha256']
        self.assertTrue(self.run_op('edit-prepare',containerChanges=changes,reviewedModelSha256=digest)['ok']);self.assertTrue(self.run_op('edit-apply',reviewedModelSha256=digest)['ok'])
        new=[c['Id'] for c in self.fake.created];self.assertEqual(len(new),1);os.makedirs(self.volume+'/share');pathlib.Path(self.volume+'/share/photo.jpg').write_text('only copy')
        stopped=len(self.fake.stops);self.mounts=[LOCAL_DISK,{**LOCAL_DISK,'path':self.volume+'/share','filesystem':'nfs4','device':'0:50'}]
        result=self.run_op('edit-rollback',restoreData=True);self.assertEqual([c['Id'] for c in self.fake.created],new,'the new container is still there')
        self.refused(result,'ROLLBACK_MOUNTED');self.assertEqual(len(self.fake.stops),stopped);self.assertEqual(pathlib.Path(self.volume+'/share/photo.jpg').read_text(),'only copy')
        self.mounts=[LOCAL_DISK];self.assertTrue(self.run_op('edit-rollback',restoreData=True)['ok']);self.assertEqual((self.fake.created,self.fake.single['Name']),([],'/blog'))
    def test_the_old_container_is_not_started_without_its_storage(self):
        changes={'image':'ghost:5.1'};digest=self.run_op('edit-check',containerChanges=changes)['verdict']['reviewedModelSha256'];films=self.root+'/nas/films';answers={films:None}
        self.assertTrue(self.run_op('edit-prepare',containerChanges=changes,reviewedModelSha256=digest)['ok']);self.assertTrue(self.run_op('edit-apply',reviewedModelSha256=digest)['ok'])
        journal=json.loads((helper.EDITS_ROOT/EDIT/'journal.json').read_text());self.assertEqual(journal['storage'],{});journal['storage']={'orig':{films:[self.root+'/nas','nfs4']}};helper.edit_save(EDIT,journal)
        starts=lambda:[c['args'] for c in self.fake.calls if c['args'][1:]==['start','orig']]
        with patch('helper.probe_folders',side_effect=lambda paths,*_:{path:answers[path] for path in paths}):
            self.refused(self.run_op('edit-rollback',restoreData=True),'FOLDER_MISSING');self.assertEqual((self.fake.single['Name'],starts()),('/blog',[]));answers[films]={'type':'folder'}
            self.assertTrue(self.run_op('edit-rollback',restoreData=True)['ok']);self.assertEqual(len(starts()),1)
    def test_unsupported_settings_refuse_the_recreate(self):
        self.fake.single['HostConfig']['Privileged']=True
        load=self.run_op('edit-load');self.assertFalse(load['usable']['env']);self.assertEqual(load['reasons']['env'],'UNSUPPORTED_CONTAINER')
        self.refused(self.run_op('edit-check',env=[{'file':'container','key':'MODE','value':'x'}]),'UNSUPPORTED_CONTAINER')

class Isolation(EditCase):
    def check(self,services=None,**top):
        return self.run_op('edit-check',files=self.candidate(services if services is not None else self.edited(**{'web.image':'shop:2.0'}),**top),env=[])
    def candidate_call(self,args):return '.check-' in ' '.join(args)
    def test_candidate_runs_isolated_and_the_current_files_on_the_host(self):
        result=self.check();self.assertTrue(result['ok'],result)
        self.assertEqual(len(self.fake.isolated),2,'both passes of the candidate are isolated')
        for item in self.fake.isolated:
            self.assertEqual(item['prefix'][:9],['unshare','--mount','--net','--pid','--fork','--mount-proc','--propagation','private','--'])
            self.assertEqual(item['prefix'][10:12],['-I','-c']);self.assertEqual(item['args'][:3],['docker','compose','-p'])
            self.assertIn('config',item['args']);self.assertTrue(self.candidate_call(item['args']))
            self.assertIn(self.root,item['spec']['keep'])
            if os.name=='posix':self.assertTrue(any('/.check-' in k for k in item['spec']['keep']))
            self.assertEqual(set(item['spec']['system']),{'usr','bin','sbin','lib','lib32','lib64','libx32','etc','proc'})
            for hidden in ('/etc/ssh','/etc/docker','/etc/docknest'):self.assertIn(hidden,item['spec']['hide'])
            self.assertIn('/etc/shadow',item['spec']['blank']);self.assertIn('/dev/null',item['spec']['devices'])
            self.assertFalse(any(helper.edit_path_refused(k) for k in item['spec']['keep']))
        host=[c['args'] for c in self.fake.calls if 'config' in c['args'] and not self.candidate_call(c['args'])]
        self.assertTrue(host,'the current files still resolve on the host')
        compile(helper.EDIT_SANDBOX_CODE,'<sandbox>','exec')
    def test_an_undo_check_runs_isolated_too(self):
        files=self.candidate(self.edited(**{'web.image':'shop:2.0'}))
        result=self.run_op('edit-check',files=files,env=[],checkUnsetRefs=True);self.assertTrue(result['ok'],result)
        self.assertEqual(len(self.fake.isolated),2)
    def test_no_unshare_fails_closed_in_load_and_check(self):
        with patch('helper.edit_sandbox_ready',return_value=False):
            self.refused(self.check(),'ISOLATION_FAILED')
            load=self.run_op('edit-load')
        self.assertEqual(load['reasons'],{'compose':'ISOLATION_FAILED','env':'ISOLATION_FAILED','ports':'ISOLATION_FAILED','image':'ISOLATION_FAILED'})
        self.assertFalse(any(load['usable'].values()))
    def test_view_that_cannot_be_built_is_isolation_failed(self):
        self.fake.isolation_fail=97;self.refused(self.check(),'ISOLATION_FAILED')
    def test_candidate_failure_is_compose_invalid_unless_the_current_files_fail_too(self):
        def candidate_only(spec,args):
            if self.candidate_call(args):raise subprocess.CalledProcessError(1,['docker','compose'])
        self.fake.isolated_hook=candidate_only;self.refused(self.check(),'COMPOSE_INVALID')
        def always(spec,args):raise subprocess.CalledProcessError(1,['docker','compose'])
        self.fake.isolated_hook=always;self.refused(self.check(),'ISOLATION_FAILED')
        self.assertEqual(self.run_op('edit-load')['reasons'].get('compose'),'ISOLATION_FAILED')
    def test_load_is_usable_when_the_view_resolves(self):
        load=self.run_op('edit-load');self.assertTrue(load['usable']['compose'],load);self.assertTrue(self.fake.isolated)
    def test_a_service_or_volume_the_candidate_does_not_declare_is_refused(self):
        def sneaky(model,first):
            if self.candidate_call(self.fake.calls[-1]['args']):model['services']['sneaky']={'image':'alpine:3'}
            return model
        self.fake.config_hook=sneaky
        result=self.check();self.refused(result,'COMPOSE_UNDECLARED');self.assertEqual(result['field'],'services.sneaky')
        def volume(model,first):
            if self.candidate_call(self.fake.calls[-1]['args']):model.setdefault('volumes',{})['loot']={}
            return model
        self.fake.config_hook=volume;result=self.check();self.refused(result,'COMPOSE_UNDECLARED');self.assertEqual(result['field'],'volumes.loot')
    def test_what_the_current_files_already_resolve_keeps_working(self):
        def included(model,first):model['services']['shared']={'image':'alpine:3'};return model
        self.fake.config_hook=included
        self.assertTrue(self.check()['ok'])
    def test_a_hand_edit_while_checking_is_file_changed(self):
        def edit_on_disk(model,first):
            if not self.candidate_call(self.fake.calls[-1]['args']):pathlib.Path(self.compose).write_text(compose_doc(self.services)+' ')
            return model
        self.fake.config_hook=edit_on_disk;self.refused(self.check(),'FILE_CHANGED')
    def test_a_declared_new_service_and_volume_pass(self):
        services=self.edited(**{'web.image':'shop:2.0'});services['cache']={'image':'redis:7'}
        result=self.check(services,volumes={'cache_data':{}});self.assertTrue(result['ok'],result)
    def test_apply_regates_in_the_isolated_view(self):
        files=self.candidate(self.edited(**{'web.image':'shop:2.0'}))
        check=self.run_op('edit-check',files=files,env=[]);digest=check['verdict']['reviewedModelSha256']
        self.assertTrue(self.run_op('edit-prepare',files=files,env=[],reviewedModelSha256=digest)['ok'])
        before=len(self.fake.isolated)
        applied=self.run_op('edit-apply',reviewedModelSha256=digest);self.assertTrue(applied['ok'],applied)
        regate=self.fake.isolated[before:];self.assertEqual(len(regate),2)
        self.assertTrue(all(self.compose in item['args'] for item in regate))

CHECK_VIEW=r'''
import json,os,sys
site,other=sys.argv[1],sys.argv[2]
def readable(path):
    try:open(path).read();return True
    except OSError:return False
def writable(path):
    try:open(path,'a').close();return True
    except OSError:return False
print(json.dumps({'env':readable(site+'/.env'),'compose':readable(site+'/compose.yaml'),'siteWritable':writable(site+'/.env'),
    'other':readable(other+'/secret.txt'),'pids':sorted(int(p) for p in os.listdir('/proc') if p.isdigit()),
    'devnull':writable('/dev/null'),'run':os.listdir('/run') if os.path.isdir('/run') else []}))
'''
@unittest.skipUnless(os.name=='posix' and shutil.which('unshare') and os.path.exists('/usr/bin/python3'),'needs Linux with unshare')
class RealSandbox(unittest.TestCase):
    def setUp(self):
        self.prefix=[] if os.geteuid()==0 else ['unshare','--user','--map-root-user']
        probe=subprocess.run(self.prefix+list(helper.EDIT_UNSHARE)+['true'],capture_output=True)
        if probe.returncode:self.skipTest('namespaces are not available here')
        BUILD.mkdir(exist_ok=True)
        self.tmp=os.path.realpath(tempfile.mkdtemp(prefix='edit-sandbox-',dir=str(BUILD)))
        self.site=self.tmp+'/site';self.other=self.tmp+'/other'
        os.makedirs(self.site);os.makedirs(self.other)
        pathlib.Path(self.site+'/.env').write_text('A=1\n');pathlib.Path(self.site+'/compose.yaml').write_text('services: {}\n')
        pathlib.Path(self.other+'/secret.txt').write_text('other site\n')
    def tearDown(self):shutil.rmtree(self.tmp,ignore_errors=True)
    def view(self,spec):
        argv=self.prefix+list(helper.EDIT_UNSHARE)+[sys.executable,'-I','-c',helper.EDIT_SANDBOX_CODE,json.dumps(spec),'/usr/bin/python3','-I','-c',CHECK_VIEW,self.site,self.other]
        out=subprocess.run(argv,capture_output=True,text=True,timeout=60)
        self.assertEqual(out.returncode,0,out.stderr[-2000:])
        return json.loads(out.stdout)
    def test_site_and_its_env_file_resolve_and_a_sibling_site_is_hidden(self):
        seen=self.view(helper.edit_sandbox_spec([self.site,self.site+'/.env',self.site+'/compose.yaml']))
        self.assertTrue(seen['env']);self.assertTrue(seen['compose']);self.assertFalse(seen['siteWritable'])
        self.assertFalse(seen['other'],'another site is hidden wherever it lives');self.assertEqual(seen['run'],[],'no Docker socket')
        self.assertTrue(seen['devnull']);self.assertLessEqual(len(seen['pids']),4,'a fresh /proc shows only the sandbox')
    def test_a_symlinked_hide_path_is_hidden_at_its_target(self):
        os.symlink(self.other,self.tmp+'/link')
        spec=helper.edit_sandbox_spec([self.site])
        top=self.tmp.split('/')[1];spec['system'].append(top)
        self.assertTrue(self.view(spec)['other'],'visible without the hide entry')
        spec['hide'].append(self.tmp+'/link')
        self.assertFalse(self.view(spec)['other'])

class ModelKey(EditCase):
    def setUp(self):
        super().setUp();helper.EDITS_ROOT.mkdir(parents=True);self.key=helper.EDITS_ROOT/'.model-key'
    def names(self):return sorted(path.name for path in helper.EDITS_ROOT.iterdir() if path.name!='.model-key.lock')
    def test_a_key_file_cut_short_by_a_crash_is_replaced_once_and_then_kept(self):
        for half in (b'',b'short'):
            self.key.write_bytes(half)
            key=helper.edit_model_key()
            self.assertEqual(len(key),32);self.assertEqual(helper.edit_model_key(),key);self.assertEqual(self.names(),['.model-key'])
    def test_a_key_that_cannot_be_saved_leaves_nothing_behind(self):
        with patch('helper.os.fsync',side_effect=OSError(28,'No space left on device')),self.assertRaises(OSError):helper.edit_model_key()
        self.assertEqual(self.names(),[]);self.assertEqual(len(helper.edit_model_key()),32)
    def test_the_key_needs_no_hard_links(self):
        with patch('helper.os.link',side_effect=OSError(1,'Operation not permitted')):key=helper.edit_model_key()
        self.assertEqual(self.key.read_bytes(),key);self.assertEqual(len(key),32)
    def test_a_key_another_edit_saved_while_this_one_waited_is_kept(self):
        import types
        saved=lambda handle,mode:self.key.write_bytes(b'k'*32)
        for before in (None,b'',b'short'):
            self.key.unlink(missing_ok=True)
            if before is not None:self.key.write_bytes(before)
            with patch.dict(sys.modules,{'fcntl':types.SimpleNamespace(LOCK_EX=2,flock=saved)}):self.assertEqual(helper.edit_model_key(),b'k'*32)
            self.assertEqual(self.key.read_bytes(),b'k'*32)
    def test_a_file_that_is_not_a_cut_short_key_is_refused_and_kept(self):
        self.key.write_bytes(b'x'*33)
        with self.assertRaises(helper.EditRefused):helper.edit_model_key()
        self.assertEqual(self.key.read_bytes(),b'x'*33)
    @unittest.skipUnless(os.name=='posix','Needs fork and flock')
    def test_edits_that_start_together_all_get_the_same_key(self):
        import multiprocessing
        context=multiprocessing.get_context('fork')
        def edit(barrier,keys):barrier.wait();keys.put(helper.edit_model_key())
        for round in range(60):
            self.key.unlink(missing_ok=True)
            if round%2:self.key.write_bytes(b'short')
            barrier,keys=context.Barrier(6),context.Queue();runs=[context.Process(target=edit,args=(barrier,keys)) for _ in range(6)]
            for run in runs:run.start()
            found={keys.get(timeout=30) for _ in runs}
            for run in runs:run.join()
            self.assertEqual(found,{self.key.read_bytes()});self.assertEqual(self.names(),['.model-key'])
class Declared(unittest.TestCase):
    def test_block_yaml(self):
        text=('# head\nname: shop\nservices:\n  web:\n    image: x\n    command: |\n      a: b\n  # note\n  "db": {image: y}\n'
              "  &a 'cache':\n    image: z\n  <<: *x\nvolumes:\n  data:\nconfigs: {}\nsecrets: # none\nx-k: 1\n")
        self.assertEqual(helper.edit_declared(text),{'services':{'web','db','cache'},'volumes':{'data'},'configs':set(),'secrets':set()})
    def test_json_and_sections_it_cannot_read(self):
        self.assertEqual(helper.edit_declared('{"services":{"a":{}},"volumes":null}'),{'services':{'a'},'volumes':set(),'configs':set(),'secrets':set()})
        for text in ('services: {a: {image: x}}\n','services:\n  - a\n','services:\n    a:\n      image: x\n  b:\n','services:\n\ta:\n'):
            self.assertIsNone(helper.edit_declared(text)['services'],text)
    def test_undeclared(self):
        model={'services':{'web':{},'inc':{}},'volumes':{'v':{}},'networks':{'default':{}}}
        self.assertEqual(helper.edit_undeclared(['services:\n  web:\n    image: x\n'],model),{'services':{'inc'},'volumes':{'v'},'configs':set(),'secrets':set()})
        self.assertEqual(helper.edit_undeclared(['services: {web: {}}\n'],model)['services'],{'web','inc'})

if __name__=='__main__':
    unittest.main()
