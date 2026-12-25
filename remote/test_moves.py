import unittest, tempfile, pathlib, json, io, hashlib, os, sys, tarfile, subprocess, re
from unittest.mock import patch
sys.path.insert(0,str(pathlib.Path(__file__).parent))
import helper_path
import helper

GOLDEN=pathlib.Path(__file__).parent/'fixtures'/'restore-golden.json'
JOB='0b5e8d3c-1f2a-4c3d-9e8f-123456789abc'

def fixture_manifest():
    def container(i,name,running,ports=None):
        return {'Id':'c%d'%i,'Name':'/'+name,'State':{'Running':running},'Config':{'Hostname':name,'Image':'img','Env':['DATABASE_URL=postgres://user:secret@10.0.0.5:5432/app','PLAIN=1'],'Labels':{'com.docker.compose.project':'shop'}},
            'HostConfig':{'NetworkMode':'shop_default','RestartPolicy':{'Name':'unless-stopped'},'PortBindings':ports or {},'Tmpfs':{}},
            'NetworkSettings':{'Networks':{'shop_default':{'Aliases':[name]}},'Ports':{}},
            'Mounts':[{'Type':'volume','Name':'shop_data%d'%i,'Source':'/var/lib/docker/volumes/shop_data%d/_data'%i,'Destination':'/data','RW':True},{'Type':'bind','Source':'/srv/shop/config.txt','Destination':'/config.txt','RW':False}]}
    return {'formatVersion':1,'complete':True,'architecture':'x86_64','containers':[container(0,'web',True,{'8080/tcp':[{'HostIp':'127.0.0.1','HostPort':'8080'}]}),container(1,'db',True)],
        'snapshotImages':['sha256:aaa','sha256:bbb'],'backupPlan':{'services':[],'restartOrder':['c1','c0']},'configurationFiles':[],'temporaryMemoryFolders':[]}

class FakeHost:
    def __init__(self,root,manifest,archive_tags=()):
        self.root=pathlib.Path(root);self.manifest=manifest;self.calls=[];self.events=io.StringIO();self.existing=set()
        self.archive_tags=list(archive_tags);self.tags={}
    def docker(self,*args):
        self.calls.append(list(args))
        if args[:2]==('info','--format'):return b'x86_64\n'
        if args[:2]==('version','--format'):return b'29.0.0\n'
        if args[:2]==('network','inspect'):return json.dumps([{'Internal':True,'Options':{'com.docker.network.bridge.gateway_mode_ipv4':'isolated'},'Labels':{}}]).encode()
        if args[:2]==('volume','create'):
            mount=self.root/'volumes'/args[-1]/'_data';mount.mkdir(parents=True);return (args[-1]+'\n').encode()
        if args[:2]==('volume','inspect'):return json.dumps([{'Mountpoint':str(self.root/'volumes'/args[-1]/'_data')}]).encode()
        if args[0]=='create':return (args[args.index('--name')+1]+'-id\n').encode()
        if args[0]=='inspect':return json.dumps([{'Id':a,'State':{'Running':True},'NetworkSettings':{'Networks':{'shop_default':{'IPAddress':'172.18.0.2'}}}} for a in args[1:]]).encode()
        if args[0]=='ps':return b''
        if args[:2]==('image','inspect'):
            if args[-1] in self.tags:return self.tags[args[-1]].encode()
            raise subprocess.CalledProcessError(1,['docker'])
        if args[0]=='load':
            for tag in self.archive_tags:self.tags[tag]='sha256:loaded'
        if args[0]=='tag':self.tags[args[2]]=args[1]
        return b''
    def safe_extract(self,archive,destination):
        destination=pathlib.Path(destination);destination.mkdir(parents=True,exist_ok=True)
        name=pathlib.Path(archive).name
        if name=='payload.tar.gz':
            (destination/'manifest.json').write_text(json.dumps(self.manifest))
            data=json.dumps([{'Config':'x.json','RepoTags':self.archive_tags or None,'Layers':[]}]).encode()
            with tarfile.open(destination/'images.tar','w') as tar:
                info=tarfile.TarInfo('manifest.json');info.size=len(data);tar.addfile(info,io.BytesIO(data))
            return
        if name.startswith('mount-') and name.endswith('-1.tar'):(destination/'config.txt').write_text('DATABASE_URL=postgres://u:p@10.0.0.5/app\n');return
        (destination/'entry').mkdir()
    def patches(self):
        return [patch('helper.docker',side_effect=self.docker),patch('helper.safe_extract',side_effect=self.safe_extract),patch('helper.verify_artifacts',return_value=True),
            patch('helper.health',return_value=True),patch('helper.restart_services',return_value=None),patch('helper.EVENT_STREAM',self.events),patch('helper.time.sleep',return_value=None)]
    def result(self):
        return [json.loads(line) for line in self.events.getvalue().splitlines() if line.strip()]

def normalise(value,root):
    text=json.dumps(value,sort_keys=True).replace(json.dumps(str(root))[1:-1],'<ROOT>')
    return json.loads(text.replace('\\\\','/'))

def run_restore(temporary):
    root=pathlib.Path(temporary)/JOB;root.mkdir()
    payload=root/'payload.tar.gz';payload.write_bytes(b'payload')
    host=FakeHost(temporary,fixture_manifest())
    with patch('helper.owned_job_root',return_value=root),patch('helper.shutil.disk_usage',return_value=type('U',(),{'free':10**15})()):
        patches=host.patches()
        for item in patches:item.start()
        try:helper.restore({'job':JOB,'plaintextChecksum':hashlib.sha256(b'payload').hexdigest()})
        finally:
            for item in patches:item.stop()
    return normalise({'docker':host.calls,'events':host.result()},temporary)

class RestoreGoldenTests(unittest.TestCase):
    def test_isolated_restore_commands_and_result_are_unchanged(self):
        with tempfile.TemporaryDirectory() as temporary:actual=run_restore(temporary)
        if os.environ.get('DOCKNEST_WRITE_GOLDEN')=='1':GOLDEN.write_text(json.dumps(actual,indent=1,sort_keys=True)+'\n')
        self.assertEqual(actual,json.loads(GOLDEN.read_text()))
        creates=[call for call in actual['docker'] if call[0]=='create']
        self.assertTrue(all(call[call.index('--network')+1].startswith('dbm-restore-') for call in creates))
        self.assertTrue(all('-p' not in call for call in creates),'isolated restore never publishes ports')

MOVE='7c9e6679-7425-40de-944b-e07fc1f90ae7';SITE='1b4e28ba-2fa1-11d2-883f-0016d3cca427'

class MoveFactTests(unittest.TestCase):
    def test_masked_values_keep_scheme_host_and_port_only(self):
        self.assertEqual(helper.mask_value('postgres://user:secret@10.0.0.5:5432/app?sslmode=require','10.0.0.5'),'postgres://10.0.0.5:5432')
        self.assertEqual(helper.mask_value('s3cret-10.0.0.5:6379','10.0.0.5'),'10.0.0.5:6379')
        self.assertEqual(helper.mask_value('10.0.0.5','10.0.0.5'),'10.0.0.5')
    def test_env_findings_name_keys_and_never_return_values(self):
        containers=[{'Name':'/web','Config':{'Env':['DATABASE_URL=postgres://u:topsecret@old.example.com:5432/db','OTHER=old.example.community','PASSWORD=hunter2']}}]
        with tempfile.TemporaryDirectory() as temporary:
            env=pathlib.Path(temporary)/'.env';env.write_text('REDIS_URL="redis://:pw@10.0.0.5:6379/0"\nNAME=x\n')
            findings=helper.env_findings(containers,[str(env)],['old.example.com','10.0.0.5'])
        self.assertEqual([(f['key'],f['kind'],f['masked']) for f in findings],[('DATABASE_URL','host','postgres://old.example.com:5432'),('REDIS_URL','ip','redis://10.0.0.5:6379')])
        self.assertNotIn('topsecret',json.dumps(findings));self.assertNotIn('pw@',json.dumps(findings))
    def test_rewrite_replaces_whole_host_tokens_only(self):
        self.assertEqual(helper.rewrite_value('http://10.0.0.5:80/x','10.0.0.50'.split()+['10.0.0.5'],'10.0.0.9'),'http://10.0.0.9:80/x')
        self.assertEqual(helper.rewrite_value('http://10.0.0.50/','x 10.0.0.5'.split(),'10.0.0.9'),'http://10.0.0.50/')
    def test_paths_a_move_may_create_exclude_system_folders(self):
        for bad in ['/','/etc','/var/lib/docker','relative/path','/srv/../etc/x','/proc/1/x','/srv']:
            with self.assertRaises(ValueError,msg=bad):helper.move_path(bad)
        self.assertEqual(str(helper.move_path('/srv/shop/data')).replace('\\','/'),'/srv/shop/data')
    def test_port_mapping_keeps_container_port_and_binds_tests_to_loopback(self):
        binding={'hostIp':'0.0.0.0','hostPort':8080,'containerPort':80,'protocol':'tcp'}
        plan=[{'from':8080,'to':8081,'containerPort':80,'protocol':'tcp'}]
        self.assertEqual(helper.mapped_port(plan,binding,'test'),('127.0.0.1:8081:80/tcp',8081))
        self.assertEqual(helper.mapped_port(plan,binding,'live'),('8081:80/tcp',8081))
        self.assertEqual(helper.mapped_port([],{**binding,'hostIp':'127.0.0.1'},'live'),('127.0.0.1:8080:80/tcp',8080))
    def test_nginx_file_is_owned_and_proxies_to_the_remapped_port(self):
        conf=helper.nginx_site_conf(MOVE,{'siteId':SITE,'domains':['shop.example.com','www.shop.example.com'],'upstreamPort':8081,'maintenanceDirectory':'/var/lib/docknest/maintenance/'+SITE})
        self.assertTrue(conf.startswith('# Managed by DockNest move '+MOVE+';'))
        self.assertIn('server_name shop.example.com www.shop.example.com;',conf);self.assertIn('proxy_pass http://127.0.0.1:8081;',conf)
        self.assertIn('/.well-known/acme-challenge/',conf);self.assertNotIn('443',conf)
        with self.assertRaises(ValueError):helper.nginx_site_conf(MOVE,{'siteId':SITE,'domains':['bad domain;'],'upstreamPort':80,'maintenanceDirectory':'/var/lib/docknest/m/x'})
        with self.assertRaises(ValueError):helper.nginx_site_conf(MOVE,{'siteId':SITE,'domains':['a.example.com'],'upstreamPort':80,'maintenanceDirectory':'/var/lib/docknest/m/x;evil'})
    def test_target_probe_reports_conflicts_and_non_empty_paths(self):
        with tempfile.TemporaryDirectory() as temporary:
            full=pathlib.Path(temporary)/'full';full.mkdir();(full/'x').write_text('1');empty=pathlib.Path(temporary)/'empty';empty.mkdir()
            outputs={'ps':b'web\nother\n','volume':b'shop_data\n','network':b'bridge\nshop_default\n'}
            with patch('helper.docker',side_effect=lambda *a:b'' if '--no-trunc' in a else outputs[a[0]]):
                probe=helper.target_probe({'paths':[str(full),str(empty),str(pathlib.Path(temporary)/'absent')],'names':{'containers':['web','db'],'volumes':['shop_data'],'networks':['shop_net']}})
        self.assertEqual([(pathlib.Path(p['path']).name,p['empty']) for p in probe['existingPaths']],[('full',False),('empty',True)])
        self.assertEqual(probe['conflicts'],{'containers':['web'],'volumes':['shop_data'],'networks':[]})
    def test_teardown_refuses_after_finalize_and_is_a_no_op_without_a_move(self):
        with tempfile.TemporaryDirectory() as temporary,patch('helper.MOVES_ROOT',pathlib.Path(temporary)),patch('helper.EVENT_STREAM',io.StringIO()) as events:
            helper.deploy_teardown({'moveId':MOVE});self.assertIn('nothingToDo',events.getvalue())
            (pathlib.Path(temporary)/MOVE).mkdir();(pathlib.Path(temporary)/MOVE/'finalized').write_text('{}')
            with self.assertRaises(ValueError):helper.deploy_teardown({'moveId':MOVE})
        with self.assertRaises(ValueError):helper.deploy_teardown({'moveId':'../etc'})

@unittest.skipUnless(os.name=='posix','Deploy places files at absolute POSIX paths')
class DeployRestoreTests(unittest.TestCase):
    def deploy(self,temporary,mode='test',manifest=None,archive_tags=(),tags=None):
        base=pathlib.Path(temporary)
        manifest=manifest or fixture_manifest()
        for c in manifest['containers']:
            for m in c['Mounts']:
                if m['Type']=='bind':m['Source']=str(base/'srv'/'shop'/'config.txt')
        root=base/'staging'/JOB;root.mkdir(parents=True);(root/'payload.tar.gz').write_bytes(b'payload')
        host=FakeHost(temporary,manifest,archive_tags);host.tags.update(tags or {});self.host=host
        with patch('helper.owned_job_root',return_value=root),patch('helper.MOVES_ROOT',base/'moves'),patch('helper.shutil.disk_usage',return_value=type('U',(),{'free':10**15})()),patch('helper.shutil.which',return_value=None),patch('helper.move_root_allowed',return_value=True):
            patches=host.patches()
            for item in patches:item.start()
            try:helper.deploy_restore({'moveId':MOVE,'job':JOB,'mode':mode,'plaintextChecksum':hashlib.sha256(b'payload').hexdigest(),'portMap':[{'from':8080,'to':8081,'containerPort':8080,'protocol':'tcp'}],
                'networks':[{'name':'shop_default','driver':'bridge','labels':{'com.docker.compose.project':'shop'}}],'envRewrite':{'keys':['DATABASE_URL'],'from':['10.0.0.5'],'to':'10.0.0.9'}})
            finally:
                for item in patches:item.stop()
        return host,root,base
    def test_test_deploy_publishes_loopback_ports_without_restart_and_journals_first(self):
        with tempfile.TemporaryDirectory() as temporary:
            host,root,base=self.deploy(temporary)
            creates=[c for c in host.calls if c[0]=='create']
            self.assertEqual(len(creates),2)
            web=creates[0]
            self.assertEqual(web[web.index('--restart')+1],'no');self.assertIn('127.0.0.1:8081:8080/tcp',web);self.assertIn('docknest.move='+MOVE,web)
            self.assertEqual(web[web.index('--network')+1],'shop_default');self.assertIn('-e',web)
            self.assertIn('DATABASE_URL=postgres://user:secret@10.0.0.9:5432/app',web)
            self.assertTrue((base/'srv'/'shop'/'config.txt').exists());self.assertFalse(root.exists(),'plaintext staging is removed')
            state=json.loads((base/'moves'/MOVE/'resources.json').read_text())
            self.assertEqual(state['created']['volumes'],['shop_data0','shop_data1']);self.assertEqual(state['created']['networks'],['shop_default','dn-test-'+MOVE[:12]])
            self.assertEqual(state['created']['containers'],['web','db']);self.assertIn('test',state['deployed'])
            self.assertEqual(state['deployed']['test']['ports'][0]['to'],8081)
    def test_deploy_refuses_existing_folders_and_teardown_removes_only_created_paths(self):
        with tempfile.TemporaryDirectory() as temporary:
            base=pathlib.Path(temporary);keep=base/'srv'/'keep.txt';keep.parent.mkdir(parents=True);keep.write_text('owner data')
            host,root,base=self.deploy(temporary)
            calls=[]
            def docker(*args):
                calls.append(list(args))
                if args[:2]==('ps','-aq'):return b'cid1 cid2'
                if args[:2]==('volume','ls'):return b'shop_data0\nshop_data1\n'
                if args[:2]==('network','ls'):return b'netid\n'
                if args[:2]==('volume','inspect'):return host.docker(*args)
                return b''
            def teardown(mounts):
                with patch('helper.MOVES_ROOT',base/'moves'),patch('helper.docker',side_effect=docker),patch('helper.EVENT_STREAM',io.StringIO()),patch('helper.shutil.which',return_value=None),patch('helper.mount_table',return_value=mounts):helper.deploy_teardown({'moveId':MOVE})
            volume=base/'volumes'/'shop_data0'/'_data'
            with self.assertRaisesRegex(ValueError,'Other storage is mounted in the data of this copy'):teardown(LOCAL_DISK+[{**LOCAL_DISK[0],'id':'2','device':'0:50','filesystem':'nfs4','path':str(volume/'media')}])
            self.assertFalse([call for call in calls if 'rm' in call]);self.assertTrue(volume.is_dir() and (base/'srv'/'shop'/'config.txt').is_file() and (base/'moves'/MOVE/'resources.json').is_file())
            teardown(LOCAL_DISK)
            self.assertIn(['rm','-f','cid1','cid2'],calls);self.assertIn(['volume','rm','shop_data0'],calls);self.assertIn(['network','rm','netid'],calls)
            self.assertFalse((base/'srv'/'shop').exists());self.assertEqual(keep.read_text(),'owner data');self.assertFalse((base/'moves'/MOVE).exists())
            __import__('shutil').rmtree(base/'volumes');(base/'srv'/'shop').mkdir();(base/'srv'/'shop'/'config.txt').write_text('existing')
            with self.assertRaises(ValueError) as refused:self.deploy(temporary)
            self.assertIn('never overwrites',str(refused.exception))
    def test_publish_all_reaches_only_loopback_on_a_test_copy(self):
        for mode,expected,flag in [('test','127.0.0.1::9000/tcp',False),('live',None,True)]:
            manifest=fixture_manifest()
            for c in manifest['containers']:c['HostConfig']['PublishAllPorts']=True;c['Config']['ExposedPorts']={'8080/tcp':{},'9000/tcp':{}}
            with tempfile.TemporaryDirectory() as temporary:
                host,_,_=self.deploy(temporary,mode=mode,manifest=manifest)
                web=[c for c in host.calls if c[0]=='create'][0]
                self.assertEqual('--publish-all' in web,flag,mode)
                self.assertEqual([web[i+1] for i,a in enumerate(web) if a=='-p' and web[i+1].endswith('9000/tcp')],[expected] if expected else [],mode)
    def test_a_test_copy_never_joins_the_shared_default_bridge(self):
        manifest=fixture_manifest()
        for c in manifest['containers']:
            c['HostConfig']['NetworkMode']='bridge';c['NetworkSettings']['Networks']={'bridge':{'Aliases':None}}
        with tempfile.TemporaryDirectory() as temporary:
            host,_,_=self.deploy(temporary,manifest=manifest)
            creates=[c for c in host.calls if c[0]=='create']
            self.assertTrue(all(c[c.index('--network')+1]=='dn-test-'+MOVE[:12] for c in creates))
            self.assertFalse(any(c[:2]==['network','connect'] for c in host.calls))
            self.assertIn(['network','create','--driver','bridge','--label','docknest.move='+MOVE,'dn-test-'+MOVE[:12]],host.calls)
    def test_a_forged_network_key_never_reaches_docker_create(self):
        for network in ['host','container:0123456789ab']:
            manifest=fixture_manifest()
            for c in manifest['containers']:c['HostConfig']['NetworkMode']='bridge';c['NetworkSettings']['Networks']={network:{}}
            with tempfile.TemporaryDirectory() as temporary:
                with self.assertRaisesRegex(ValueError,'shared namespace'):self.deploy(temporary,mode='live',manifest=manifest)
                self.assertFalse(any(c[0] in ['create','load'] for c in self.host.calls),network)
    def test_a_dot_dot_configuration_file_never_reaches_the_settings_rewrite(self):
        with tempfile.TemporaryDirectory() as temporary:
            base=pathlib.Path(temporary);other=base/'other'/'.env';other.parent.mkdir();other.write_text('DATABASE_URL=postgres://u:p@10.0.0.5/app')
            manifest=fixture_manifest();manifest['configurationFiles']=[str(base/'srv'/'shop'/'config.txt')+'/../../../other/.env']
            with self.assertRaisesRegex(ValueError,'Unsupported path for a move'):self.deploy(temporary,manifest=manifest)
            self.assertEqual(other.read_text(),'DATABASE_URL=postgres://u:p@10.0.0.5/app')
            self.assertFalse(any(c[0]=='load' for c in self.host.calls))
    def test_settings_are_rewritten_only_in_files_the_move_placed(self):
        with tempfile.TemporaryDirectory() as temporary:
            base=pathlib.Path(temporary);link=base/'srv'/'shop'/'config.txt'
            other=base/'other.env';other.write_text('DATABASE_URL=postgres://u:p@10.0.0.5/app')
            self.assertFalse(helper.placed_by_move(str(other),[str(base/'srv'/'shop')]))
            self.assertTrue(helper.placed_by_move(str(base/'srv'/'shop'/'.env'),[str(base/'srv'/'shop')]))
            link.parent.mkdir(parents=True);link.symlink_to(other)
            self.assertFalse(helper.placed_by_move(str(link),[str(base/'srv'/'shop')]),'a link out of the placed folder is not followed')
    def test_a_tagged_image_archive_is_never_loaded(self):
        with tempfile.TemporaryDirectory() as temporary:
            with self.assertRaisesRegex(ValueError,'save images by ID only'):self.deploy(temporary,archive_tags=['nginx:latest'],tags={'nginx:latest':'sha256:owner'})
            self.assertFalse(any(c[0] in ['load','create'] for c in self.host.calls));self.assertEqual(self.host.tags['nginx:latest'],'sha256:owner')
    def test_a_protected_mount_is_never_written_by_a_move(self):
        with tempfile.TemporaryDirectory() as temporary:
            manifest=fixture_manifest();manifest['protectedMounts']=[{'container':'web','source':str(pathlib.Path(temporary)/'srv'/'shop'/'config.txt'),'destination':'/config.txt'}]
            with self.assertRaisesRegex(ValueError,'does not copy; move this app by hand'):self.deploy(temporary,manifest=manifest)
            self.assertFalse((pathlib.Path(temporary)/'srv'/'shop').exists())
            self.assertFalse(any(c[0] in ['load','create'] for c in self.host.calls))
    def test_configuration_file_spellings_are_normalised_before_the_containment_test(self):
        with tempfile.TemporaryDirectory() as temporary:
            base=pathlib.Path(temporary);manifest=fixture_manifest()
            manifest['configurationFiles']=[str(base/'srv'/'shop'/'config.txt')+'/',str(base/'srv')+'//shop/./config.txt',str(base/'srv')+'//site/./app.env']
            host,_,_=self.deploy(temporary,manifest=manifest)
            self.assertTrue((base/'srv'/'site'/'app.env').exists());self.assertTrue((base/'srv'/'shop'/'config.txt').exists())
            state=json.loads((base/'moves'/MOVE/'resources.json').read_text())
            self.assertIn(str(base/'srv'/'site'/'app.env'),state['deployed']['test']['paths'])
            for bad in ['srv/shop/.env','./srv/x.env',str(base/'srv')+'/a/../b.env']:
                manifest['configurationFiles']=[bad]
                with tempfile.TemporaryDirectory() as again:
                    with self.assertRaisesRegex(ValueError,'Unsupported path for a move',msg=bad):self.deploy(again,manifest=manifest)
    def test_a_destination_through_a_symbolic_link_is_refused(self):
        with tempfile.TemporaryDirectory() as temporary:
            base=pathlib.Path(temporary);(base/'real').mkdir();(base/'link').symlink_to(base/'real')
            d,state=base/'moves',{'created':{'paths':[]}}
            with patch('helper.move_root_allowed',return_value=True),self.assertRaisesRegex(ValueError,'symbolic link'):helper.place_tree(base/'unused.tar',str(base/'link'/'app'),d,state,MOVE)
            self.assertEqual(list((base/'real').iterdir()),[])
    def test_a_finished_deploy_is_not_repeated(self):
        with tempfile.TemporaryDirectory() as temporary:
            self.deploy(temporary)
            host=FakeHost(temporary,fixture_manifest())
            with patch('helper.MOVES_ROOT',pathlib.Path(temporary)/'moves'),patch('helper.docker',side_effect=host.docker),patch('helper.EVENT_STREAM',host.events):
                helper.deploy_restore({'moveId':MOVE,'job':JOB,'mode':'test'})
            self.assertEqual(host.calls,[]);self.assertEqual(host.result()[0]['result']['mode'],'test')

class ComposeOverrideTests(unittest.TestCase):
    def test_override_remaps_host_ports_only_and_never_restarts_the_test_copy(self):
        manifest=fixture_manifest();compose={'project':'shop','workingDir':'/srv/shop','files':['/srv/shop/compose.yaml'],'services':{'web':'web','db':'db'}}
        text,ports,rewritten=helper.compose_override(compose,MOVE,'test',manifest,[{'from':8080,'to':8081,'containerPort':8080,'protocol':'tcp'}],{'DATABASE_URL'},['10.0.0.5'],'10.0.0.9')
        self.assertIn('  "web":\n    image: "sha256:aaa"\n    pull_policy: never\n    ports: !override\n      - "127.0.0.1:8081:8080/tcp"\n    restart: "no"',text)
        self.assertIn('  "db":\n    image: "sha256:bbb"\n    pull_policy: never\n    ports: !override []',text)
        self.assertIn('docknest.move: "%s"'%MOVE,text);self.assertIn('"DATABASE_URL": "postgres://user:secret@10.0.0.9:5432/app"',text)
        self.assertEqual(rewritten,2);self.assertEqual(ports[0]['to'],8081)
        live,_,_=helper.compose_override(compose,MOVE,'live',manifest,[],set(),[],'')
        self.assertNotIn('restart',live);self.assertNotIn('environment',live);self.assertIn('"127.0.0.1:8080:8080/tcp"',live)
    def test_unknown_service_is_refused(self):
        with self.assertRaises(ValueError):helper.compose_override({'services':{}},MOVE,'test',fixture_manifest(),[],set(),[],'')

LOCAL_DISK=[{'id':'1','device':'8:1','root':'/','path':'/','filesystem':'ext4','readOnly':False}]
class FakeDocker:
    def __init__(self,*containers,volumes=()):self.containers=list(containers);self.volumes=volumes;self.calls=[]
    def state(self,name):return next((c['state'],c['policy']) for c in self.containers if c['name']==name)
    def __call__(self,args):
        self.calls.append(list(args));wanted=lambda c:args[-1]==c['id'] or c['id'] in args[1:]
        if args[0]=='ps':
            filters=[args[i+1].removeprefix('label=').split('=',1) for i,part in enumerate(args) if part=='--filter']
            template=args[args.index('--format')+1] if '--format' in args else '{{.ID}}'
            show=lambda c:re.sub(r'{{\.Label "([^"]+)"}}',lambda m:c['labels'].get(m[1],''),template).replace('{{.ID}}',c['id']).replace('{{.Names}}',c['name']).replace('{{.State}}',c['state'])
            return '\n'.join(show(c) for c in self.containers if all(c['labels'].get(k)==v for k,v in filters)).encode()
        if args[:2]==('volume','ls'):return '\n'.join(self.volumes).encode()
        if args[:2]==('volume','inspect'):return json.dumps([{'Mountpoint':'/var/lib/docker/volumes/%s/_data'%args[2]}]).encode()
        if args[0]=='inspect':return json.dumps([{'Id':c['id'],'Mounts':c.get('mounts',[]),'Name':'/'+c['name'],'State':{'Running':c['state']=='running'},'HostConfig':{'RestartPolicy':{'Name':c['policy']}}} for c in self.containers if wanted(c)]).encode()
        for c in self.containers:
            if wanted(c) and args[0]=='stop' and not c.get('stubborn'):c['state']='exited'
            if wanted(c) and args[0]=='start':c['state']='running'
            if wanted(c) and args[0]=='update':c['policy']=args[1].split('=')[1]
        if args[0]=='rm':self.containers=[c for c in self.containers if not wanted(c)]
        return b''
MOVED={'docknest.move':MOVE,'docknest.move.mode':'live'}
PROJECT={'com.docker.compose.project':'shop','com.docker.compose.project.working_dir':'/srv/shop','com.docker.compose.project.config_files':'/srv/shop/compose.yaml'}
BLOG={'com.docker.compose.project':'blog','com.docker.compose.project.working_dir':'/srv/shop','com.docker.compose.project.config_files':'/srv/shop/blog.yml'}
def bind(source):return {'Type':'bind','Source':source,'Destination':'/data','RW':True}
def named(name):return {'Type':'volume','Name':name,'Source':'/var/lib/docker/volumes/%s/_data'%name,'Destination':'/data','RW':True}
def container(cid,name,labels,state='running',policy='always',**extra):return {'id':cid,'name':name,'labels':labels,'state':state,'policy':policy,**extra}

class SwitchBackAndRemovalTests(unittest.TestCase):
    COMPOSE={'project':'shop','workingDir':'/srv/shop','files':['/srv/shop/compose.yaml']}
    def recorded(self,temporary,running=('web',),containers=('web','setup'),compose=True):
        d=pathlib.Path(temporary)/MOVE;d.mkdir()
        (d/'resources.json').write_text(json.dumps({'created':{'containers':list(containers)},'deployed':{'live':{'containers':list(containers),'running':list(running)}}}))
        if compose:(d/'compose.live.yaml').write_text('services: {}')
        return d
    def on(self,docker,op,temporary,**req):
        with patch('helper.restart_services',side_effect=lambda ids,*_:[docker(['start',cid]) for cid in ids]):
            return self.run_op(op,{'moveId':MOVE,'compose':self.COMPOSE,**req},[([],docker)],temporary)[1]
    def test_a_copy_that_was_recreated_or_whose_finished_container_was_pruned_is_not_missing(self):
        for title,containers in [('recreated without the label',[container('n9','web',PROJECT),container('n2','setup',MOVED,'exited')]),('exited container pruned',[container('n1','web',MOVED)])]:
            with self.subTest(title),tempfile.TemporaryDirectory() as temporary:
                d=self.recorded(temporary);docker=FakeDocker(*containers)
                self.assertEqual(self.on(docker,helper.deploy_status,temporary,checkContainers=True)['missing'],[])
                self.assertEqual(self.on(docker,helper.move_finalize_target,temporary),{'finalized':True});self.assertTrue((d/'finalized').exists())
        with tempfile.TemporaryDirectory() as temporary:
            d=self.recorded(temporary);docker=FakeDocker(container('n2','setup',MOVED,'exited'),container('x','web-2',{}))
            self.assertEqual(self.on(docker,helper.deploy_status,temporary,checkContainers=True)['missing'],['web'])
            with self.assertRaisesRegex(ValueError,'not on this server'):self.on(docker,helper.move_finalize_target,temporary)
            self.assertFalse((d/'finalized').exists())
    def test_a_copy_recreated_by_compose_is_stopped_and_started_again(self):
        for test in [False,True]:
            with self.subTest(test),tempfile.TemporaryDirectory() as temporary:
                d=self.recorded(temporary);docker=FakeDocker(container('n9','web',PROJECT,policy='unless-stopped'),container('n8','worker',PROJECT),container('n2','setup',MOVED,'exited','no'),container('x1','blog',{'com.docker.compose.project':'blog','com.docker.compose.project.working_dir':'/srv/blog'}))
                result=self.on(docker,helper.move_stop_target,temporary,withTestCopy=test)
                self.assertEqual([docker.state(name) for name in ['web','worker','setup','blog']],[('exited','no'),('exited','no'),('exited','no'),('running','always')])
                self.assertEqual(sorted(c['name'] for c in result['containers']),['setup','web','worker']);self.assertTrue((d/'stopped.json').exists())
                docker.containers[0]['id']='n10'
                self.assertEqual(self.on(docker,helper.move_start_target,temporary),{'started':2})
                self.assertEqual([docker.state(name) for name in ['web','worker','setup']],[('running','unless-stopped'),('running','always'),('exited','no')]);self.assertFalse((d/'stopped.json').exists())
    def test_a_stop_is_confirmed_only_when_no_container_of_the_app_runs(self):
        cases=[('same name, no project',container('x','web',{}),True),('same name, other project',container('x','web',{'com.docker.compose.project':'blog'}),True),('same project, other folder and name',container('x','api',{**PROJECT,'com.docker.compose.project.working_dir':'/srv/other'}),True),('no Compose copy was made here',container('x','web',PROJECT),False)]
        for title,stranger,compose in cases:
            with self.subTest(title),tempfile.TemporaryDirectory() as temporary:
                base=pathlib.Path(temporary);d=self.recorded(temporary,compose=compose);page=base/'page';page.mkdir();(d/'nginx.json').write_text(json.dumps({'maintenanceDirectory':str(page)}))
                docker=FakeDocker(stranger,container('n5','db',MOVED))
                with patch('helper.move_path',side_effect=lambda p,own=False:pathlib.Path(p)),self.assertRaisesRegex(ValueError,r'cannot confirm that container \w+ on this server belongs to this app, so it does not touch it\. (Stop it there by hand|If it belongs to this app, stop it there by hand)'):self.on(docker,helper.move_stop_target,temporary)
                self.assertFalse([c for c in docker.calls if c[0] in ['stop','update','rm','start']]);self.assertFalse((d/'stopped.json').exists());self.assertFalse((page/'enabled').exists())
                docker.containers[0]['state']='exited'
                with patch('helper.move_path',side_effect=lambda p,own=False:pathlib.Path(p)):self.on(docker,helper.move_stop_target,temporary)
                self.assertEqual(docker.state(stranger['name']),('exited','always'),'a stranger is never changed');self.assertEqual(docker.state('db'),('exited','no'))
        with tempfile.TemporaryDirectory() as temporary:
            d=self.recorded(temporary)
            with self.assertRaisesRegex(ValueError,'still runs'):self.on(FakeDocker(container('n9','web',PROJECT,stubborn=True)),helper.move_stop_target,temporary)
            self.assertFalse((d/'stopped.json').exists())
            self.assertEqual(self.on(FakeDocker(),helper.move_stop_target,temporary)['containers'],[],'nothing of the app is left, so nothing runs')
    def test_a_container_recreated_after_a_recorded_stop_is_stopped_too(self):
        with tempfile.TemporaryDirectory() as temporary:
            self.recorded(temporary);docker=FakeDocker(container('n1','web',MOVED));self.on(docker,helper.move_stop_target,temporary)
            docker.containers=[container('n9','web',PROJECT)];self.on(docker,helper.move_stop_target,temporary);self.assertEqual(docker.state('web'),('exited','no'))
    def test_a_stranger_with_the_name_of_the_copy_is_never_started(self):
        with tempfile.TemporaryDirectory() as temporary:
            self.recorded(temporary);docker=FakeDocker(container('x','web',{},'exited'))
            with self.assertRaisesRegex(ValueError,'Rename or remove it there by hand'):self.on(docker,helper.move_start_target,temporary)
            self.assertEqual(docker.state('web'),('exited','always'))
    def test_the_removal_of_a_copy_stops_before_it_deletes_anything_when_it_was_created_again(self):
        with tempfile.TemporaryDirectory() as temporary:
            d=self.recorded(temporary);docker=FakeDocker(container('n9','web',PROJECT),container('n2','setup',MOVED))
            with patch('helper.unblock_mail') as unblock:
                with self.assertRaisesRegex(ValueError,'Container web was created again outside DockNest'):self.on(docker,helper.deploy_teardown,temporary)
                unblock.assert_not_called();self.assertEqual(len(docker.containers),2);self.assertTrue(d.exists())
                docker.containers=[container('x','blog',{**PROJECT,'com.docker.compose.project':'blog','com.docker.compose.project.working_dir':'/srv/blog'}),container('y','api',{**PROJECT,'com.docker.compose.project.working_dir':'/srv/other'}),container('n2','setup',MOVED)]
                self.assertTrue(self.on(docker,helper.deploy_teardown,temporary)['removed'])
            self.assertEqual([c['id'] for c in docker.containers],['x','y'],'other apps stay')
    def keeps(self,temporary,created=(),placed=(),volumes=()):
        d=self.recorded(temporary);state=json.loads((d/'resources.json').read_text())
        state['created'].update({'paths':[{'path':path,'restoreEmpty':False} for path in created],'volumes':list(volumes)});state['deployed']['live']['paths']=list(placed)
        (d/'resources.json').write_text(json.dumps(state));return d
    def test_another_app_in_the_same_compose_folder_never_blocks_a_move(self):
        blog=lambda:container('b1','blog-web-1',BLOG,mounts=[bind('/srv/shop/blog-data')])
        with tempfile.TemporaryDirectory() as temporary,patch('helper.os.path.realpath',side_effect=lambda p:str(p)):
            self.keeps(temporary,['/srv/shop/data'],['/srv/shop/data']);docker=FakeDocker(blog(),container('n1','web',MOVED))
            self.assertEqual([c['name'] for c in self.on(docker,helper.move_stop_target,temporary)['containers']],['web']);self.assertEqual((docker.state('blog-web-1'),docker.state('web')),(('running','always'),('exited','no')))
        with tempfile.TemporaryDirectory() as temporary,patch('helper.os.path.realpath',side_effect=lambda p:str(p)),patch('helper.unblock_mail'),patch('helper.remove_path') as removed:
            self.keeps(temporary,['/srv/shop/data']);docker=FakeDocker(blog(),container('n1','web',MOVED))
            self.assertTrue(self.on(docker,helper.deploy_teardown,temporary)['removed']);removed.assert_called_once();self.assertEqual([c['name'] for c in docker.containers],['blog-web-1'])
    def test_the_compose_file_of_the_app_decides_in_its_folder(self):
        cases=[('the same file under a new project',{**BLOG,'com.docker.compose.project.config_files':'/srv/shop/extra.yml,/srv/shop/./compose.yaml'},'was created again outside DockNest'),
            ('no file label',{key:value for key,value in BLOG.items() if not key.endswith('config_files')},'removes nothing')]
        for title,labels,text in cases:
            with self.subTest(title),tempfile.TemporaryDirectory() as temporary:
                self.recorded(temporary);docker=FakeDocker(container('b1','blog-web-1',labels))
                for op,wanted in [(helper.move_stop_target,'cannot confirm that container blog-web-1'),(helper.deploy_teardown,text)]:
                    with self.assertRaisesRegex(ValueError,wanted):self.on(docker,op,temporary)
                self.assertEqual(docker.state('blog-web-1'),('running','always'))
    def test_a_container_that_uses_the_data_of_the_copy_is_named_whatever_it_is_called(self):
        elsewhere={**BLOG,'com.docker.compose.project.working_dir':'/srv/blog'};text='Container copy2 on this server uses data of this copy'
        for title,mount in [('folder',bind('/srv/shop/data')),('below it',bind('/srv/shop/data/db')),('named volume',named('shop_data'))]:
            with self.subTest(title),tempfile.TemporaryDirectory() as temporary,patch('helper.os.path.realpath',side_effect=lambda p:str(p)),patch('helper.remove_path') as removed:
                self.keeps(temporary,['/srv/shop'],['/srv/shop/data'],['shop_data']);docker=FakeDocker(container('x','copy2',elsewhere,mounts=[mount]),container('n1','web',MOVED),volumes=['shop_data'])
                for op in [helper.move_stop_target,helper.deploy_teardown]:
                    with self.assertRaisesRegex(ValueError,text) as caught:self.on(docker,op,temporary)
                    self.assertNotIn('emove it',str(caught.exception).replace('does not remove it',''))
                docker.containers[0]['state']='exited'
                with self.assertRaisesRegex(ValueError,text):self.on(docker,helper.deploy_teardown,temporary)
                removed.assert_not_called();self.on(docker,helper.move_stop_target,temporary);self.assertEqual(docker.state('web'),('exited','no'))
        for title,mount in [('a shared volume that stays',named('media')),('a folder above it',bind('/srv')),('another folder',bind('/srv/shop-old'))]:
            with self.subTest(title),tempfile.TemporaryDirectory() as temporary,patch('helper.os.path.realpath',side_effect=lambda p:str(p)),patch('helper.remove_path'),patch('helper.unblock_mail'):
                self.keeps(temporary,['/srv/shop'],['/srv/shop/data'],['shop_data']);docker=FakeDocker(container('x','copy2',elsewhere,mounts=[mount]),container('n1','web',MOVED,mounts=[named('shop_data'),named('media')]),volumes=['shop_data'])
                self.on(docker,helper.move_stop_target,temporary);self.assertTrue(self.on(docker,helper.deploy_teardown,temporary)['removed'])
        with tempfile.TemporaryDirectory() as temporary,patch('helper.os.path.realpath',side_effect=lambda p:str(p)):
            self.keeps(temporary,['/srv'],['/srv/shop/data']);docker=FakeDocker(container('x','copy2',elsewhere,mounts=[bind('/srv/blog')]),container('n1','web',MOVED))
            with self.assertRaisesRegex(ValueError,text):self.on(docker,helper.deploy_teardown,temporary)
            self.on(docker,helper.move_stop_target,temporary);self.assertEqual(docker.state('copy2'),('running','always'),'an app in a folder that the move created is no copy')
    def test_a_container_that_ends_during_the_check_does_not_matter_and_an_unreadable_one_does(self):
        for gone in [True,False]:
            with self.subTest(gone),tempfile.TemporaryDirectory() as temporary,patch('helper.os.path.realpath',side_effect=lambda p:str(p)):
                self.keeps(temporary,['/srv/shop'],['/srv/shop']);docker=FakeDocker(container('x','cron',{}),container('n1','web',MOVED));answer=docker.__call__
                def inspecting(args):
                    if args[0]=='inspect' and 'x' in args:
                        if gone:docker.containers=[c for c in docker.containers if c['id']!='x']
                        raise subprocess.CalledProcessError(1,'docker')
                    return answer(args)
                def attempt():return self.run_op(helper.move_stop_target,{'moveId':MOVE,'compose':self.COMPOSE},[([],inspecting)],temporary)
                if gone:attempt();self.assertEqual(docker.state('web'),('exited','no'))
                else:
                    with self.assertRaisesRegex(ValueError,'could not read container cron on this server'):attempt()
                    self.assertEqual(docker.state('web'),('running','always'))
    def test_a_folder_mount_without_a_source_is_refused_with_the_name_of_its_container(self):
        for source in [{},{'Source':None},{'Source':''}]:
            with self.subTest(source),tempfile.TemporaryDirectory() as temporary,patch('helper.os.path.realpath',side_effect=lambda p:str(p)),patch('helper.remove_path') as removed:
                self.keeps(temporary,['/srv/shop'],['/srv/shop']);docker=FakeDocker(container('x','odd',{},mounts=[{'Type':'bind','Destination':'/data',**source}]),container('n1','web',MOVED))
                for op in [helper.move_stop_target,helper.deploy_teardown]:
                    with self.assertRaisesRegex(ValueError,'could not read container odd on this server'):self.on(docker,op,temporary)
                removed.assert_not_called();self.assertEqual(docker.state('web'),('running','always'))
    def test_switch_back_only_asks_to_stop_a_container_that_uses_the_data(self):
        with tempfile.TemporaryDirectory() as temporary,patch('helper.os.path.realpath',side_effect=lambda p:str(p)):
            self.keeps(temporary,['/srv/shop'],['/srv/shop']);docker=FakeDocker(container('x','files',{},mounts=[bind('/srv/shop')]),container('n1','web',MOVED))
            with self.assertRaises(ValueError) as caught:self.on(docker,helper.move_stop_target,temporary)
            self.assertEqual(str(caught.exception),'Container files on this server uses data of this copy, so DockNest cannot confirm that the copy is stopped. Stop it, then try again.')
    def test_the_check_before_the_final_copy_finds_everything_the_removal_refuses_and_changes_nothing(self):
        broken=container('x','odd',{},mounts=[{'Type':'bind','Destination':'/data'}])
        cases=[('uses the folder',container('x','files',{},'exited',mounts=[bind('/srv/shop')])),('created again',container('x','web',PROJECT)),('unsure',container('x','web',{})),('unreadable',broken)]
        for title,other in cases:
            with self.subTest(title),tempfile.TemporaryDirectory() as temporary,patch('helper.os.path.realpath',side_effect=lambda p:str(p)):
                self.keeps(temporary,['/srv/shop'],['/srv/shop']);docker=FakeDocker(other,container('n1','setup',MOVED));told=[]
                for op,extra in [(helper.deploy_teardown,{}),(helper.deploy_status,{'checkRemoval':True})]:
                    with self.assertRaises(ValueError) as caught:self.on(docker,op,temporary,**extra)
                    told.append(str(caught.exception))
                self.assertEqual(told[0],told[1]);self.assertIn(other['name'],told[1]);self.assertEqual({c[0] for c in docker.calls},{'ps','inspect'})
        with tempfile.TemporaryDirectory() as temporary,patch('helper.os.path.realpath',side_effect=lambda p:str(p)):
            d=self.keeps(temporary,['/srv/shop'],['/srv/shop']);docker=FakeDocker(container('x','files',{},mounts=[bind('/srv/blog')]),container('n1','web',MOVED))
            self.assertTrue(self.on(docker,helper.deploy_status,temporary,checkRemoval=True)['present'])
            (d/'finalized').write_text('{}')
            with self.assertRaisesRegex(ValueError,'This move finished'):self.on(docker,helper.deploy_status,temporary,checkRemoval=True)
    def test_the_target_probe_names_containers_that_use_the_folders_and_those_it_cannot_read(self):
        docker=FakeDocker(container('a','files',{},'exited',mounts=[bind('/srv/shop')]),container('b','sync',{},mounts=[bind('/srv/shop/data')]),container('c','blog',{},mounts=[bind('/srv'),named('shop_data')]),container('e','odd',{},mounts=[{'Type':'bind','Destination':'/data'}]))
        with patch('helper.os.path.realpath',side_effect=lambda p:str(p)),patch('helper.docker',side_effect=lambda *args:docker(args)):
            probe=helper.target_probe({'paths':['/srv/shop'],'names':{}})
            self.assertEqual(probe['folderUsers'],[{'container':'files','folder':'/srv/shop'},{'container':'sync','folder':'/srv/shop'}]);self.assertEqual(probe['unreadableContainers'],['odd'])
            docker.calls.clear();self.assertEqual(helper.target_probe({'paths':[],'names':{}})['folderUsers'],[]);self.assertNotIn('inspect',[c[0] for c in docker.calls])
    def refuses_removal(self,docker,temporary,text):
        base=pathlib.Path(temporary);d=self.recorded(temporary,compose=bool(self.COMPOSE));data=base/'data';data.mkdir();(data/'shop.db').write_text('newest')
        state=json.loads((d/'resources.json').read_text());state['created']['paths']=[{'path':str(data),'restoreEmpty':False}];(d/'resources.json').write_text(json.dumps(state))
        with patch('helper.move_path',side_effect=lambda p,own=False:pathlib.Path(p)),patch('helper.unblock_mail'),self.assertRaisesRegex(ValueError,text):self.on(docker,helper.deploy_teardown,temporary)
        self.assertEqual((data/'shop.db').read_text(),'newest');self.assertFalse([c for c in docker.calls if c[0] not in ['ps','inspect']])
    def test_the_data_of_a_copy_recreated_without_compose_is_never_removed(self):
        for state in ['running','exited']:
            with self.subTest(state),tempfile.TemporaryDirectory() as temporary,patch.object(self,'COMPOSE',None):
                self.refuses_removal(FakeDocker(container('n9','web',{},state)),temporary,'container web .* removes nothing. If it is a copy of this app, remove it there by hand; if not, rename it')
    def test_an_app_of_a_project_with_the_same_name_in_another_folder_is_never_stopped(self):
        elsewhere={**PROJECT,'com.docker.compose.project.working_dir':'/srv/other'}
        with tempfile.TemporaryDirectory() as temporary:
            self.recorded(temporary);docker=FakeDocker(container('x','web',elsewhere))
            with self.assertRaisesRegex(ValueError,'If it belongs to this app, stop it there by hand; if not, stop or rename it'):self.on(docker,helper.move_stop_target,temporary)
            self.assertEqual(docker.state('web'),('running','always'))
        with tempfile.TemporaryDirectory() as temporary:
            self.recorded(temporary);docker=FakeDocker(container('n9','web',{'com.docker.compose.project':'shop'}))
            self.on(docker,helper.move_stop_target,temporary);self.assertEqual(docker.state('web'),('exited','no'),'without a folder label the project and the name decide')
    def test_a_copy_recreated_from_its_folder_under_another_project_is_neither_missed_nor_removed(self):
        renamed={**PROJECT,'com.docker.compose.project':'shop2'}
        with tempfile.TemporaryDirectory() as temporary:
            d=self.recorded(temporary);docker=FakeDocker(container('n9','shop2-web-1',renamed),container('n2','web',MOVED))
            with self.assertRaisesRegex(ValueError,'container shop2-web-1 .* Stop it there by hand'):self.on(docker,helper.move_stop_target,temporary)
            self.assertEqual((docker.state('shop2-web-1'),docker.state('web')),(('running','always'),('running','always')));self.assertFalse((d/'stopped.json').exists())
        with tempfile.TemporaryDirectory() as temporary:self.refuses_removal(FakeDocker(container('n9','shop2-web-1',renamed)),temporary,'Container shop2-web-1 was created again outside DockNest')
    def test_a_flag_that_an_earlier_switch_back_left_is_cleared_and_any_other_one_stays(self):
        paths=lambda p,own=False:pathlib.Path(p);deploy=lambda page:helper.deploy_maintenance_dir(None,{'created':{'paths':[]}},{'maintenanceDirectory':str(page)})
        def held(flag):flag.write_text('manual')
        def again(flag):flag.unlink();flag.write_text('');os.utime(flag,ns=(1,1))
        for title,change,cleared in [('left by the move',None,True),('held by a person',held,False),('turned on again',again,False)]:
            with self.subTest(title),tempfile.TemporaryDirectory() as temporary,patch('helper.move_path',side_effect=paths),patch('helper.within',return_value=True):
                page=pathlib.Path(temporary)/'page';page.mkdir();d=self.recorded(temporary);(d/'nginx.json').write_text(json.dumps({'maintenanceDirectory':str(page)}))
                docker=FakeDocker(container('n1','web',MOVED));self.on(docker,helper.move_stop_target,temporary);docker.containers[0]['state']='running';self.on(docker,helper.move_stop_target,temporary);self.assertTrue((page/'enabled').exists())
                if change:change(page/'enabled')
                with patch('helper.docker',return_value=b''):self.assertEqual(helper.target_probe({'maintenance':str(page)})['maintenanceFlag'],None if cleared else str(page/'enabled'))
                if cleared:deploy(page)
                else:
                    with self.assertRaisesRegex(ValueError,'maintenance page of this app is turned on'):deploy(page)
                self.assertEqual((page/'enabled').exists(),not cleared)
        with tempfile.TemporaryDirectory() as temporary,patch('helper.move_path',side_effect=paths),patch('helper.within',return_value=True):
            page=pathlib.Path(temporary)/'page';page.mkdir();(page/'enabled').touch();d=self.recorded(temporary);(d/'nginx.json').write_text(json.dumps({'maintenanceDirectory':str(page)}))
            docker=FakeDocker(container('n1','web',MOVED));self.on(docker,helper.move_stop_target,temporary)
            with self.assertRaisesRegex(ValueError,'is turned on'):deploy(page)
            helper.deploy_maintenance_dir(None,{'created':{'paths':[]}},{'maintenanceDirectory':str(page),'documentRoot':'/srv/site'});self.assertTrue((page/'enabled').exists(),'nginx of a static site never reads the flag')
            self.on(docker,helper.move_start_target,temporary);self.assertEqual(list(page.iterdir()),[],'a copy that starts again leaves no flag')
            deploy(page)
    def test_a_persons_page_on_the_new_server_is_kept_and_only_a_flag_a_move_left_is_cleared(self):
        paths=lambda p,own=False:pathlib.Path(p);deploy=lambda page:helper.deploy_maintenance_dir(None,{'created':{'paths':[]}},{'maintenanceDirectory':str(page)})
        found=lambda page:helper.target_probe({'maintenance':str(page)})['maintenanceFlag']
        def turn_on(page,owner=True):
            cfg={'containers':['web'],'stagingRoot':str(page.parent),'maintenance':{'required':True,'directory':str(page),'publicUrl':'https://shop.example.invalid/','healthUrl':''}}
            with patch('helper.public_probe',return_value=(503,b'dbm-maintenance-v1')),patch('helper.sync_maintenance_flag'),patch('helper.warn'),patch('helper.inspect',return_value=[{'Name':'/web','State':{'Running':True}}]):helper.maintenance(cfg,True,owner=owner)
        for title,moved,then,content in [('a person first',False,turn_on,b'manual\n{"web": "web"}'),('a person over the flag of a move',True,turn_on,b'manual'),('a backup over the flag of a move',True,lambda page:turn_on(page,False),b''),('left by Switch back',True,None,None)]:
            with self.subTest(title),tempfile.TemporaryDirectory() as temporary,patch('helper.move_path',side_effect=paths),patch('helper.within',return_value=True),patch('helper.docker',return_value=b''):
                page=pathlib.Path(temporary)/'page';page.mkdir();(page/'ready').touch();flag=page/'enabled';d=self.recorded(temporary);(d/'nginx.json').write_text(json.dumps({'maintenanceDirectory':str(page)}))
                if moved:self.on(FakeDocker(container('n1','web',MOVED)),helper.move_stop_target,temporary);self.assertTrue((page/'enabled.move').exists());self.assertIsNone(found(page))
                if then is None:
                    deploy(page);self.assertEqual([item.name for item in page.iterdir()],['ready']);continue
                then(page);self.assertFalse((page/'enabled.move').exists());self.assertEqual((flag.read_bytes(),found(page)),(content,str(flag)))
                with self.assertRaisesRegex(ValueError,'maintenance page of this app is turned on'):deploy(page)
                self.assertEqual(flag.read_bytes(),content)
                helper.mark_flag(page);self.assertEqual(found(page),str(flag) if content else None,'a flag with an owner is never the one a move left')
                self.on(FakeDocker(container('n1','web',MOVED,'exited')),helper.move_start_target,temporary);self.assertEqual(flag.exists(),bool(content));self.assertFalse((page/'enabled.move').exists())
    def run_op(self,op,req,docker_outputs,temporary):
        calls=[];events=io.StringIO()
        def docker(*args):
            calls.append(list(args))
            for prefix,value in docker_outputs:
                if list(args[:len(prefix)])==prefix:return value(args) if callable(value) else value
            return b''
        with patch('helper.MOVES_ROOT',pathlib.Path(temporary)),patch('helper.docker',side_effect=docker),patch('helper.EVENT_STREAM',events),patch('helper.mount_table',return_value=LOCAL_DISK),patch('helper.atomic_json',side_effect=lambda p,v:pathlib.Path(p).write_text(json.dumps(v))):
            op(req)
        return calls,json.loads(events.getvalue().splitlines()[-1])['result']
    def test_stop_target_keeps_the_copy_and_records_policies_once(self):
        with tempfile.TemporaryDirectory() as temporary:
            self.recorded(temporary);docker=FakeDocker(container('n1','web',MOVED))
            result=self.on(docker,helper.move_stop_target,temporary)
            self.assertEqual(result['containers'][0]['restartPolicy'],'always');self.assertEqual(docker.state('web'),('exited','no'))
            self.assertFalse(any(call[0]=='rm' for call in docker.calls),'switch back never deletes the new copy')
            docker.calls.clear();repeated=self.on(docker,helper.move_stop_target,temporary)
            self.assertFalse(any(call[0] in ['stop','update'] for call in docker.calls));self.assertEqual(repeated,result)
    def test_a_copy_that_runs_again_after_a_recorded_stop_is_stopped_again_with_its_first_policies(self):
        for op,config,name in [(helper.move_stop_target,{},'stopped.json'),(helper.move_stop_target,{},'stopped.pending'),(helper.move_retire_source,{'containers':['n1']},'retired.json')]:
            with self.subTest(name),tempfile.TemporaryDirectory() as temporary:
                d=self.recorded(temporary);docker=FakeDocker(container('n1','web',MOVED,policy='no'))
                (d/name).write_text(json.dumps({'containers':[{'id':'n1','name':'web','restartPolicy':'always','running':True}]}))
                result=self.on(docker,op,temporary,config=config)
                self.assertEqual(docker.state('web'),('exited','no'));self.assertEqual(result['containers'][0]['restartPolicy'],'always')
    def test_stop_target_stops_the_test_copy_only_when_it_is_asked_to(self):
        for asked in [False,True]:
            with self.subTest(asked),tempfile.TemporaryDirectory() as temporary:
                self.recorded(temporary);docker=FakeDocker(container('t1','web',{**PROJECT,**MOVED,'docknest.move.mode':'test'}),container('x1','blog',{'docknest.move':'0'*8,'docknest.move.mode':'live'}))
                self.on(docker,helper.move_stop_target,temporary,withTestCopy=asked)
                self.assertEqual((docker.state('web')[0],docker.state('blog')[0]),('exited' if asked else 'running','running'))
    def test_a_move_is_finalized_only_while_its_live_copy_is_recorded(self):
        with tempfile.TemporaryDirectory() as temporary:
            d=pathlib.Path(temporary)/MOVE
            with self.assertRaises(ValueError):self.run_op(helper.move_finalize_target,{'moveId':MOVE},[],temporary)
            self.assertFalse(d.exists())
            d.mkdir();(d/'resources.json').write_text(json.dumps({'deployed':{'test':{}}}))
            with self.assertRaises(ValueError):self.run_op(helper.move_finalize_target,{'moveId':MOVE},[],temporary)
            self.assertFalse((d/'finalized').exists())
            (d/'resources.json').write_text(json.dumps({'deployed':{'live':{'containers':['db','web'],'running':['db','web']}}}))
            with self.assertRaisesRegex(ValueError,'not on this server'):self.run_op(helper.move_finalize_target,{'moveId':MOVE},[(['ps'],b'web')],temporary)
            self.assertFalse((d/'finalized').exists())
            with self.assertRaises(OSError):self.run_op(helper.move_finalize_target,{'moveId':MOVE},[(['ps'],self.no_answer)],temporary)
            self.assertFalse((d/'finalized').exists())
            _,result=self.run_op(helper.move_finalize_target,{'moveId':MOVE},[(['ps'],b'db\nweb')],temporary)
            self.assertEqual(result,{'finalized':True});self.assertTrue((d/'finalized').exists())
            (d/'resources.json').write_text(json.dumps({'deployed':{'live':{'kind':'static'}}}))
            calls,result=self.run_op(helper.move_finalize_target,{'moveId':MOVE},[],temporary);self.assertEqual((calls,result),([],{'finalized':True}))
    @staticmethod
    def no_answer(args):raise OSError('docker did not answer')
    def test_deploy_status_names_the_recorded_containers_that_are_gone_only_when_it_is_asked_to(self):
        with tempfile.TemporaryDirectory() as temporary:
            d=pathlib.Path(temporary)/MOVE;d.mkdir();(d/'resources.json').write_text(json.dumps({'deployed':{'live':{'containers':['web','db','setup'],'running':['web','db']}}}))
            calls,result=self.run_op(helper.deploy_status,{'moveId':MOVE},[],temporary);self.assertEqual(calls,[]);self.assertNotIn('missing',result)
            for present,missing in [(b'web\ndb',[]),(b'web',['db']),(b'',['db','web'])]:
                calls,result=self.run_op(helper.deploy_status,{'moveId':MOVE,'checkContainers':True},[(['ps'],present)],temporary)
                self.assertEqual((result['deployed'],result['missing']),(['live'],missing))
            with self.assertRaises(OSError):self.run_op(helper.deploy_status,{'moveId':MOVE,'checkContainers':True},[(['ps'],self.no_answer)],temporary)
    def test_start_target_starts_the_stopped_copy_with_its_policies_and_turns_the_maintenance_page_off(self):
        with tempfile.TemporaryDirectory() as temporary:
            base=pathlib.Path(temporary);page=base/'page';page.mkdir();(page/'enabled').touch()
            with self.assertRaises(ValueError):self.on(FakeDocker(),helper.move_start_target,temporary)
            d=self.recorded(temporary,('db','web'),('web','db','once'))
            for containers in [[],[container('n1','web',MOVED)]]:
                with self.assertRaisesRegex(ValueError,'missing'):self.on(FakeDocker(*containers),helper.move_start_target,temporary)
            docker=FakeDocker(container('n1','web',MOVED,'exited','always'),container('n2','db',MOVED,'exited','no'))
            self.assertEqual(self.on(docker,helper.move_start_target,temporary),{'started':2},'a copy without a stop record is started too')
            self.assertEqual([call for call in docker.calls if call[0] in ['start','update']],[['start','n2'],['start','n1']])
            (d/'nginx.json').write_text(json.dumps({'maintenanceDirectory':str(page)}))
            stopped=[{'id':'n1','name':'web','restartPolicy':'always','running':True},{'id':'n2','name':'db','restartPolicy':'unless-stopped','running':False},{'id':'n3','name':'once','restartPolicy':'no','running':False}]
            (d/'stopped.json').write_text(json.dumps({'containers':stopped}))
            docker=FakeDocker(*(container('n%d'%i,name,MOVED,'exited','no') for i,name in enumerate(['web','db','once'],1)))
            with patch('helper.move_path',side_effect=lambda p,own=False:pathlib.Path(p)):
                gone=FakeDocker(docker.containers[0])
                with self.assertRaises(ValueError):self.on(gone,helper.move_start_target,temporary)
                self.assertFalse([call for call in gone.calls if call[0]=='start']);self.assertTrue((page/'enabled').exists())
                self.assertEqual(self.on(docker,helper.move_start_target,temporary),{'started':2})
            self.assertEqual([docker.state(name) for name in ['web','db','once']],[('running','always'),('running','unless-stopped'),('exited','no')])
            self.assertFalse((page/'enabled').exists());self.assertFalse((d/'stopped.json').exists())
    def test_resume_source_restores_the_restart_policies_of_a_half_finished_retire(self):
        for name in ['retired.json','retired.pending']:
            with self.subTest(name),tempfile.TemporaryDirectory() as temporary:
                d=pathlib.Path(temporary)/MOVE;d.mkdir()
                (d/name).write_text(json.dumps({'containers':[{'id':'o1','name':'web','restartPolicy':'unless-stopped'},{'id':'o2','name':'db','restartPolicy':'--privileged'},{'id':'gone','name':'old','restartPolicy':'always'}]}))
                with patch('helper.backup_plan',return_value={'restartOrder':[],'services':[]}):
                    calls,result=self.run_op(helper.move_resume_source,{'moveId':MOVE,'config':{'containers':['web','db']},'running':[]},[(['ps'],b'o1\no2')],temporary)
                self.assertEqual([c for c in calls if c[0]=='update'],[['update','--restart=unless-stopped','o1'],['update','--restart=no','o2']]);self.assertTrue(result['resumed'])
                self.assertFalse((d/name).exists(),'a later retire records the policies again')
    def test_a_repeated_retire_keeps_the_first_recorded_policies(self):
        with tempfile.TemporaryDirectory() as temporary:
            d=pathlib.Path(temporary)/MOVE;d.mkdir()
            (d/'retired.pending').write_text(json.dumps({'containers':[{'id':'o1','name':'web','restartPolicy':'always'}]}))
            now=[{'Id':'o1','Name':'/web','State':{'Running':False},'HostConfig':{'RestartPolicy':{'Name':'no'}}}]
            _,result=self.run_op(helper.move_retire_source,{'moveId':MOVE,'config':{'containers':['web']}},[(['inspect'],json.dumps(now).encode())],temporary)
            self.assertEqual(result['containers'][0]['restartPolicy'],'always')
    def test_resume_source_changes_no_policy_when_nothing_was_retired(self):
        with tempfile.TemporaryDirectory() as temporary,patch('helper.backup_plan',return_value={'restartOrder':[],'services':[]}):
            calls,_=self.run_op(helper.move_resume_source,{'moveId':MOVE,'config':{'containers':['web']},'running':[]},[],temporary)
            self.assertEqual(calls,[])
    def test_stopping_the_copy_does_not_wait_for_a_server_cleanup(self):
        def busy(*_):raise ValueError('A server cleanup is running on this server. Try again when it finishes.')
        with patch('helper.cleanup_shared',side_effect=busy),patch('helper.move_lock',return_value=object()),patch('helper.request_runtime',return_value=None),patch('helper.refuse_foreign_runtime'),patch('helper.move_stop_target') as stop,patch('helper.deploy_teardown') as teardown:
            helper.main({'operation':'move-stop-target','moveId':MOVE});stop.assert_called_once()
            with self.assertRaises(ValueError):helper.main({'operation':'deploy-teardown','moveId':MOVE})
            teardown.assert_not_called()
    def test_remove_old_copy_keeps_data_unless_asked_and_refuses_a_running_copy(self):
        with tempfile.TemporaryDirectory() as temporary:
            d=pathlib.Path(temporary)/MOVE;d.mkdir()
            (d/'retired.json').write_text(json.dumps({'containers':[{'id':'o1','name':'web','restartPolicy':'always'}]}))
            old=[{'Id':'o1','State':{'Running':True},'Mounts':[{'Type':'volume','Name':'shop_data','Source':'/var/lib/docker/volumes/shop_data/_data'}]}]
            with self.assertRaises(ValueError):self.run_op(helper.move_remove_old,{'moveId':MOVE,'config':{}},[(['ps','-aq','--no-trunc'],b'o1'),(['inspect'],json.dumps(old).encode())],temporary)
            old[0]['State']['Running']=False
            calls,result=self.run_op(helper.move_remove_old,{'moveId':MOVE,'config':{}},[(['ps','-aq','--no-trunc'],b'o1'),(['inspect'],json.dumps(old).encode())],temporary)
            self.assertIn(['rm','o1'],calls);self.assertFalse(any(call[:2]==['volume','rm'] for call in calls));self.assertTrue(result['dataKept'])
            self.assertTrue((d/'removed.json').is_file());self.assertFalse((d/'retired.json').exists())
    def test_remove_old_copy_deletes_unshared_volumes_only_when_asked(self):
        with tempfile.TemporaryDirectory() as temporary:
            d=pathlib.Path(temporary)/MOVE;d.mkdir()
            (d/'retired.json').write_text(json.dumps({'containers':[{'id':'o1','name':'web','restartPolicy':'always'}]}))
            old=[{'Id':'o1','State':{'Running':False},'Mounts':[{'Type':'volume','Name':'shop_data','Source':'/x'},{'Type':'volume','Name':'shared','Source':'/y'}]}]
            other=[{'Id':'z','Mounts':[{'Type':'volume','Name':'shared','Source':'/y'}]}]
            outputs=[(['ps','-aq','--no-trunc'],b'o1'),(['ps','-aq'],b'z'),(['inspect','o1'],json.dumps(old).encode()),(['inspect','z'],json.dumps(other).encode()),(['volume','ls'],b'shop_data'),(['volume','inspect'],json.dumps([{'Mountpoint':'/var/lib/docker/volumes/shop_data/_data'}]).encode())]
            calls,result=self.run_op(helper.move_remove_old,{'moveId':MOVE,'config':{},'deleteData':True,'leftOut':[]},outputs,temporary)
            self.assertEqual((result['volumes'],result['keptVolumes']),(['shop_data'],['shared']));self.assertNotIn(['volume','rm','shared'],calls)
    @unittest.skipUnless(os.name=='posix','Removes real folders')
    def test_remove_old_copy_deletes_only_read_write_data_not_used_elsewhere(self):
        with tempfile.TemporaryDirectory() as temporary:
            base=pathlib.Path(temporary);d=base/'moves'/MOVE;d.mkdir(parents=True)
            data=base/'srv'/'data';ro=base/'srv'/'certs';other=base/'srv'/'other-site';sysdir=pathlib.Path('/etc')
            for folder in [data,ro,other]:folder.mkdir(parents=True)
            (d/'retired.json').write_text(json.dumps({'containers':[{'id':'o1','name':'web','restartPolicy':'always'}]}))
            mounts=[{'Type':'bind','Source':str(data),'RW':True},{'Type':'bind','Source':str(ro),'RW':False},{'Type':'bind','Source':str(other),'RW':True},{'Type':'bind','Source':'/etc/letsencrypt','RW':True}]
            old=[{'Id':'o1','State':{'Running':False},'Mounts':mounts}]
            outputs=[(['ps','-aq','--no-trunc'],b'o1'),(['ps','-aq'],b''),(['inspect','o1'],json.dumps(old).encode())]
            with patch('helper.nginx_sites',return_value=[]):
                _,result=self.run_op(helper.move_remove_old,{'moveId':MOVE,'config':{},'deleteData':True,'leftOut':[],'keepPaths':[str(other)]},outputs,str(base/'moves'))
            self.assertFalse(data.exists());self.assertTrue(ro.exists(),'read-only mounts are not this site\'s data');self.assertTrue(other.exists(),'declared by another site')
            self.assertTrue(sysdir.exists());self.assertIn('/etc/letsencrypt',result['kept']);self.assertEqual(result['paths'],[str(data)])
    @unittest.skipUnless(os.name=='posix','Uses real symbolic links')
    def test_remove_old_copy_compares_real_paths_and_never_removes_a_home_folder(self):
        with tempfile.TemporaryDirectory() as temporary:
            base=pathlib.Path(temporary);d=base/'moves'/MOVE;d.mkdir(parents=True)
            shared=base/'srv'/'shared';shared.mkdir(parents=True);link=base/'srv'/'alias';link.symlink_to(shared)
            (d/'retired.json').write_text(json.dumps({'containers':[{'id':'o1','name':'web','restartPolicy':'always'}]}))
            mounts=[{'Type':'bind','Source':str(link),'RW':True},{'Type':'bind','Source':'/home/alice','RW':True}]
            old=[{'Id':'o1','State':{'Running':False},'Mounts':mounts}]
            outputs=[(['ps','-aq','--no-trunc'],b'o1'),(['ps','-aq'],b''),(['inspect','o1'],json.dumps(old).encode())]
            with patch('helper.nginx_sites',return_value=[]):
                _,result=self.run_op(helper.move_remove_old,{'moveId':MOVE,'config':{},'deleteData':True,'leftOut':[],'keepPaths':[str(shared)]},outputs,str(base/'moves'))
            self.assertTrue(shared.exists(),'a path another site uses is kept even when reached through a symlink')
            self.assertIn('/home/alice',result['kept']);self.assertEqual(result['paths'],[])

class CertificateTests(unittest.TestCase):
    def test_without_certbot_the_owner_gets_one_exact_command(self):
        with tempfile.TemporaryDirectory() as temporary:
            d=pathlib.Path(temporary)/MOVE;d.mkdir();(d/'nginx.json').write_text(json.dumps({'siteId':SITE,'domains':['shop.example.com','www.shop.example.com']}))
            events=io.StringIO()
            with patch('helper.MOVES_ROOT',pathlib.Path(temporary)),patch('helper.shutil.which',return_value=None),patch('helper.EVENT_STREAM',events),patch('helper.run') as command:
                helper.move_certificate({'moveId':MOVE})
            result=json.loads(events.getvalue())['result']
            self.assertEqual(result['status'],'needs-owner');command.assert_not_called()
            self.assertEqual(result['command'],'certbot --nginx --cert-name docknest-%s -d shop.example.com -d www.shop.example.com'%SITE)

class MoveSafetyTests(unittest.TestCase):
    def test_moves_never_write_into_system_docker_or_protected_locations(self):
        for bad in ['/etc/cron.d/backdoor','/etc/sudoers.d/x','/root/.ssh/authorized_keys','/home/u/.ssh/authorized_keys','/etc/nginx/sites-enabled/x','/usr/local/bin/x','/var/lib/docker/volumes/x','/boot/x','/lib64/x','/var/lib/docknest/moves/x','/etc/shadow']:
            with self.assertRaises(ValueError,msg=bad):helper.move_path(bad)
        self.assertEqual(str(helper.move_path('/var/lib/docknest/moves/x',own=True)).replace('\\','/'),'/var/lib/docknest/moves/x')
        with self.assertRaises(ValueError):helper.move_path('/var/lib/docknest/moves',own=True)
        with self.assertRaises(ValueError):helper.move_path('/etc/x',own=True)
        for good in ['/srv/shop/data','/data','/opt/app/config.yaml','/var/www/site']:helper.move_path(good)
    def test_a_backup_names_new_paths_only_below_application_roots(self):
        for good in ['/srv/shop/data','/data','/opt/app/config.yaml','/var/www/site','/mnt/disk1/app','/media/usb/app','/home/alice/stacks/app','/home/alice/stacks/app/.env','/home/alice/bin2/x','/var/home/alice/app','/var/srv/app','/var/opt/app','/docker/app/data','/var/lib/myapp','/var/lib/gitea/data','/var/lib/grafana/grafana.db']:
            self.assertTrue(helper.move_root_allowed(good),good)
        for bad in ['/var/lib/cloud/scripts/per-boot/x.sh','/var/lib/sudo/ts/alice','/var/lib/dpkg/info/x.postinst','/var/lib/systemd/x','/var/lib/polkit-1/x','/var/lib/NetworkManager/x','/var/lib/private/x','/var/lib/.hidden/x','/home/alice/.bash_profile','/home/alice/.config/autostart/x.desktop','/home/alice/.local/bin/x','/home/alice/bin/x','/home/alice','/var/home/alice/.profile','/var/tmp/x','/tmp/x','/var/backups/x','/snap/bin/x','/efi/EFI/x','/nix/store/x','/gnu/store/x','/cdrom/x','/.hidden/x','/usr/local/lib/x','/etc/x','/']:
            self.assertFalse(helper.move_root_allowed(bad),bad)
            if bad!='/':
                with self.assertRaises(ValueError,msg=bad):helper.place_tree(pathlib.Path('unused.tar'),bad,None,None,MOVE)
        for name in ['cloud','docker','containerd','dpkg','apt','systemd','polkit-1','sudo','snapd','ucf','pam','NetworkManager','dhcp','lxcfs','private']:
            self.assertFalse(helper.move_root_allowed('/var/lib/%s/x'%name),name)
        with self.assertRaisesRegex(ValueError,'outside the folders a move may create'):helper.place_tree(pathlib.Path('unused.tar'),'/var/lib/cloud/scripts/per-boot/x.sh',None,None,MOVE)
        with self.assertRaises(ValueError):helper.place_tree(pathlib.Path('unused.tar'),'/var/lib/docker/volumes/x/_data',None,None,MOVE)
    def test_only_configuration_files_the_preview_named_are_left_out_and_every_other_one_refuses_as_before(self):
        files=['/srv/shop/.env','/etc/cron.d/shop','/var/lib/cloud/x.sh','/srv/shop/compose.yaml','/etc/shop/compose.yaml','/etc/nginx/shop/site.conf','/etc/cron.d/shop']
        self.assertEqual(helper.hand_placed(files,['/etc/shop/compose.yaml','/etc/nginx/shop']),['/etc/cron.d/shop','/var/lib/cloud/x.sh'])
        written=[]
        def place(archive,target,*_):written.append((pathlib.PurePath(archive).name,target));return pathlib.PurePosixPath(target)
        manifest={'configurationFiles':['/srv/shop/.env','//etc/cron.d/shop','/srv/shop/data/inside.conf','/opt/app/app.conf']}
        with patch('helper.place_tree',side_effect=place):
            configuration=helper.place_configuration(manifest,pathlib.Path('unpacked'),['/etc/cron.d/shop'],['/srv/shop/data'],None,None,MOVE)
        self.assertEqual(written,[('config-0.tar','/srv/shop/.env'),('config-3.tar','/opt/app/app.conf')])
        self.assertEqual(configuration,['/srv/shop/.env','/etc/cron.d/shop','/srv/shop/data/inside.conf','/opt/app/app.conf'])
        unpacked=pathlib.Path('unpacked')
        for name in ['/etc/cron.d/shop','/etc/shop/compose.yaml']:
            with self.assertRaisesRegex(ValueError,'system or protected location',msg=name):
                helper.place_configuration({'configurationFiles':[name]},unpacked,[],[],None,None,MOVE)
        with patch('helper.resolved',return_value=['/srv/shop/linked.conf','/etc/shop/linked.conf']):
            with self.assertRaisesRegex(ValueError,'system or protected location'):
                helper.place_configuration({'configurationFiles':['/srv/shop/linked.conf']},unpacked,['/etc/cron.d/shop'],[],None,None,MOVE)
    def test_the_restore_guide_lists_each_configuration_file_to_put_back_by_hand(self):
        text=helper.hand_steps_guide([(1,'/etc/cron.d/shop'),(3,'/etc/systemd/system/shop.timer')])
        self.assertIn('# Put back by hand',text)
        self.assertIn('- copy shop (config-1.tar) from the backup to /etc/cron.d/shop\n',text)
        self.assertIn('- copy shop.timer (config-3.tar) from the backup to /etc/systemd/system/shop.timer\n',text)
    def test_an_existing_var_lib_folder_of_another_program_is_never_written(self):
        real_is_dir,real_iterdir=pathlib.Path.is_dir,pathlib.Path.iterdir
        held={'/var/lib/gitea'}
        def is_dir(self):return self.as_posix() in held or real_is_dir(self)
        def iterdir(self):return iter([self/'data']) if self.as_posix() in held else real_iterdir(self)
        with patch.object(pathlib.Path,'is_dir',is_dir),patch.object(pathlib.Path,'iterdir',iterdir):
            self.assertEqual(helper.foreign_app_folder('/var/lib/gitea/repositories',{'created':{'paths':[]}}),'/var/lib/gitea')
            with self.assertRaisesRegex(ValueError,'belongs to another program'):helper.place_tree(pathlib.Path('unused.tar'),'/var/lib/gitea/repositories',None,{'created':{'paths':[]}},MOVE)
            self.assertIsNone(helper.foreign_app_folder('/var/lib/gitea/repositories',{'created':{'paths':[{'path':'/var/lib/gitea','restoreEmpty':False}]}}))
            self.assertIsNone(helper.foreign_app_folder('/var/lib/myapp/data',{'created':{'paths':[]}}))
            self.assertIsNone(helper.foreign_app_folder('/var/lib/gitea/conf',{'created':{'paths':[{'path':'/var/lib/gitea/data','restoreEmpty':False}]}}))
            self.assertEqual(helper.foreign_app_folder('/var/lib/gitea/conf',{'created':{'paths':[{'path':'/var/lib/gitea/other','restoreEmpty':False}]}}),'/var/lib/gitea')
            self.assertIsNone(helper.foreign_app_folder('/srv/shop/data',{'created':{'paths':[]}}))
    def test_image_based_systems_keep_their_root_level_var_links_and_nothing_else(self):
        import types
        links={'/home':'var/home','/srv':'var/srv'};owners={'/home':0,'/srv':1000}
        def patched(var_links=()):
            return [patch('helper.os.path.islink',side_effect=lambda p:p in links or p in var_links),patch('helper.os.lstat',side_effect=lambda p:types.SimpleNamespace(st_uid=owners.get(p,0))),patch('helper.os.readlink',side_effect=lambda p:links[p])]
        def run(var_links=(),call=None):
            items=patched(var_links)
            for item in items:item.start()
            try:return call()
            finally:
                for item in items:item.stop()
        self.assertEqual(run(call=lambda:helper.image_based_form('/home/alice/app')),'/var/home/alice/app')
        self.assertEqual(run(call=lambda:helper.image_based_form('/srv/app')),'/srv/app','a link not owned by root is not rewritten')
        self.assertEqual(run(('/var',),lambda:helper.image_based_form('/home/alice/app')),'/home/alice/app','/var itself is a link')
        self.assertEqual(run(('/var/home',),lambda:helper.image_based_form('/home/alice/app')),'/home/alice/app','/var/home is a link')
        self.assertEqual(run(call=lambda:helper.image_based_form('/data/app')),'/data/app')
        links['/opt']='/var/opt'
        self.assertEqual(run(call=lambda:helper.image_based_form('/opt/app')),'/opt/app','only the relative var/<x> target is accepted')
        real={'/home/alice/app':'/var/home/alice/app','/home/alice/link/app':'/var/home/alice/real/app'}
        def place(target):
            with patch('helper.os.path.realpath',side_effect=lambda p:real.get(p.replace(chr(92),'/'),p)):return run(call=lambda:helper.place_tree(pathlib.Path('unused.tar'),target,None,{'created':{'paths':[]}},MOVE))
        with self.assertRaisesRegex(ValueError,'symbolic link'):place('/home/alice/link/app')
    def test_only_an_image_archive_saved_by_id_is_loaded(self):
        def archive(path,manifest=None,index=None):
            with tarfile.open(path,'w') as tar:
                for name,value in [('manifest.json',manifest),('index.json',index)]:
                    if value is None:continue
                    data=json.dumps(value).encode();info=tarfile.TarInfo(name);info.size=len(data);tar.addfile(info,io.BytesIO(data))
            return path
        with tempfile.TemporaryDirectory() as temporary:
            base=pathlib.Path(temporary)
            byid=archive(base/'id.tar',[{'Config':'x.json','RepoTags':None,'Layers':[]}],{'schemaVersion':2,'manifests':[{'digest':'sha256:a','annotations':{}}]})
            host=FakeHost(temporary,{})
            with patch('helper.docker',side_effect=host.docker):helper.load_images_keeping_tags(byid)
            self.assertEqual(host.calls,[['load','-i',str(byid)]])
            for bad in [archive(base/'tag.tar',[{'Config':'x.json','RepoTags':['nginx:latest'],'Layers':[]}]),
                        archive(base/'oci.tar',None,{'manifests':[{'annotations':{'io.containerd.image.name':'docker.io/library/nginx:latest'}}]}),
                        archive(base/'ref.tar',None,{'manifests':[{'annotations':{'org.opencontainers.image.ref.name':'latest'}}]}),
                        archive(base/'raw.tar',[{'Config':'x.json','RepoTags':['not a valid tag'],'Layers':[]}]),
                        archive(base/'repos.tar',[{'Config':'x.json','RepoTags':None,'Layers':[]}])]:
                if bad.name=='repos.tar':
                    with tarfile.open(bad,'a') as tar:
                        data=json.dumps({'nginx':{'latest':'abc'}}).encode();info=tarfile.TarInfo('repositories');info.size=len(data);tar.addfile(info,io.BytesIO(data))
                host=FakeHost(temporary,{})
                with patch('helper.docker',side_effect=host.docker),self.assertRaisesRegex(ValueError,'save images by ID only',msg=bad.name):helper.load_images_keeping_tags(bad)
                self.assertEqual(host.calls,[],bad.name)
            broken=base/'broken.tar';broken.write_bytes(b'not a tar')
            host=FakeHost(temporary,{})
            with patch('helper.docker',side_effect=host.docker),self.assertRaisesRegex(ValueError,'cannot be read'):helper.load_images_keeping_tags(broken)
            self.assertEqual(host.calls,[])
    def test_compose_files_may_only_describe_what_the_backup_holds(self):
        manifest=fixture_manifest()
        ok={'services':{'web':{'volumes':[{'type':'volume','source':'data0'},{'type':'bind','source':'/srv/shop/config.txt'},{'type':'tmpfs','target':'/tmp'}]}},'volumes':{'data0':{'name':'shop_data0'}}}
        helper.check_compose_config(ok,['web'],manifest)
        for bad in [{'privileged':True},{'network_mode':'host'},{'pid':'host'},{'cap_add':['SYS_ADMIN']},{'devices':['/dev/sda']},{'volumes':[{'type':'bind','source':'/etc'}]},{'volumes':[{'type':'volume','source':'other'}]},{'volumes':[{'type':'npipe','source':'x'}]}]:
            with self.assertRaises(ValueError,msg=json.dumps(bad)):helper.check_compose_config({'services':{'web':bad},'volumes':{}},['web'],manifest)
        with self.assertRaises(ValueError):helper.check_compose_config({'services':{}},['web'],manifest)
    def test_a_typical_project_with_the_implicit_default_network_passes(self):
        config={'name':'shop','services':{'web':{'image':'sha256:aaa','pull_policy':'never','restart':'no','command':None,'entrypoint':None,'labels':{'docknest.move':MOVE},
            'networks':{'default':None},'ports':[{'mode':'ingress','host_ip':'127.0.0.1','target':8080,'published':'8081','protocol':'tcp'}],
            'volumes':[{'type':'volume','source':'data0','target':'/data','volume':{}},{'type':'bind','source':'/srv/shop/config.txt','target':'/config.txt','read_only':True,'bind':{'create_host_path':True}}]}},
            'networks':{'default':{'name':'shop_default','ipam':{},'external':False}},'volumes':{'data0':{'name':'shop_data0','external':False}}}
        helper.check_compose_config(config,['web'],fixture_manifest())
        named={**config,'networks':{'default':{'name':'shop_default','driver':'bridge','labels':{'tier':'web'},'internal':False,'attachable':False,'enable_ipv6':False,'ipam':{'driver':'default'}}}}
        helper.check_compose_config(named,['web'],fixture_manifest())
        for bad in [{'external':True},{'driver':'overlay'},{'driver_opts':{'com.docker.network.bridge.name':'br0'}},{'ipam':{'config':[{'subnet':'172.30.0.0/16'}]}}]:
            with self.assertRaises(ValueError,msg=json.dumps(bad)):helper.check_compose_config({**config,'networks':{'default':{'name':'shop_default',**bad}}},['web'],fixture_manifest())
        helper.check_compose_config({**config,'networks':{**config['networks'],'other':{'name':'x','external':True}}},['web'],fixture_manifest())
    def test_compose_settings_outside_the_allow_list_are_refused(self):
        manifest=fixture_manifest()
        base=lambda **service:{'services':{'web':{'image':'x',**service}},'networks':{'default':{'name':'shop_default'}},'volumes':{}}
        helper.check_compose_config(base(networks={'default':{'aliases':['web']}}),['web'],manifest)
        helper.check_compose_config(base(security_opt=['seccomp:unconfined']),['web'],manifest)
        cases=[base(security_opt=['mask=/proc']),base(cap_add=['NET_ADMIN']),base(sysctls={'net.ipv4.ip_forward':'1'}),base(volumes_from=['db']),base(uts='host'),base(cgroup='host'),base(cgroup_parent='/x'),
            base(networks={'outside':None}),base(networks={'default':{'ipv4_address':'172.30.0.9'}}),
            {**base(),'secrets':{'key':{'file':'/root/key'}}},{**base(),'configs':{'c':{'file':'./c'}}},
            {**base(),'volumes':{'data0':{'name':'shop_data0','driver_opts':{'type':'nfs'}}}},{**base(),'networks':{'default':{'name':'shop_default','external':True}}},
            {**base(),'include':[{'path':'x.yaml'}]}]
        for config in cases:
            with self.assertRaises(ValueError,msg=json.dumps(config)):helper.check_compose_config(config,['web'],manifest)
    def test_the_maintenance_folder_on_the_new_server_is_always_dockNest_own(self):
        with tempfile.TemporaryDirectory() as temporary:
            state={'created':{'paths':[]},'deployed':{}}
            for bad in ['/var/www/shop','/srv/site','/var/lib/docknest/maintenance']:
                with self.assertRaises(ValueError,msg=bad):helper.deploy_maintenance_dir(pathlib.Path(temporary),state,{'maintenanceDirectory':bad})
    def test_mail_is_blocked_by_subnet_for_ipv4_and_ipv6(self):
        calls=[]
        with tempfile.TemporaryDirectory() as temporary:
            d=pathlib.Path(temporary);state={'created':{'firewall':[]},'deployed':{}}
            with patch('helper.firewall_ready',return_value=True),patch('helper.run',side_effect=lambda args,timeout=0:calls.append(args) or b''),patch('helper.atomic_json'):
                self.assertTrue(helper.block_mail(d,state,MOVE,['172.30.0.0/16','fd00:1::/64']))
        inserts=[call for call in calls if '-I' in call]
        self.assertEqual([call[0] for call in inserts],['iptables','ip6tables'])
        self.assertTrue(all(call[call.index('--dports')+1]=='25,465,587' and 'docknest-move-'+MOVE in call for call in inserts))
        self.assertEqual(state['created']['firewall'],['172.30.0.0/16','fd00:1::/64'])
        with patch('helper.firewall_ready',return_value=False):self.assertFalse(helper.block_mail(None,None,MOVE,['172.30.0.0/16']))

class StoppedStepTests(unittest.TestCase):
    def test_a_stopped_step_keeps_its_lock_until_docker_has_settled(self):
        snapshots=iter([['a restarting'],['a restarting'],['a running','b created'],['a running','b created']]);taken=[]
        def snapshot():value=next(snapshots);taken.append(value);return value
        class Exit(Exception):pass
        def exit_(code):raise Exit(code)
        with patch('helper.docker_snapshot',side_effect=snapshot),patch('helper.os.killpg',create=True),patch('helper.os.getpgrp',create=True,return_value=1),patch('helper.signal.signal'),patch('helper.time.sleep'),patch('helper.os._exit',side_effect=exit_):
            with self.assertRaises(Exit):helper.stop_after_stdin(read=lambda:'')
        self.assertEqual(len(taken),4,'waits while a container restarts and until two snapshots agree')
        self.assertTrue(helper.STOPPING);helper.STOPPING=False
        with self.assertRaises(ValueError):
            helper.STOPPING=True
            try:helper.run(['true'])
            finally:helper.STOPPING=False

class KeepStoppedTests(unittest.TestCase):
    def test_capture_documents_keep_stopped_only_after_a_complete_capture(self):
        source=pathlib.Path(helper.__file__).read_text()
        self.assertIn("keep_stopped=bool(req.get('keepStopped')) and captured is not None",source)

@unittest.skipUnless(os.name=='posix','Reads Linux mount tables, setuid bits and extended attributes')
class OwnershipProbeTests(unittest.TestCase):
    def test_source_modes_name_setid_acl_and_xattr_paths_and_skip_links(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=pathlib.Path(temporary);(root/'plain').write_text('x');tool=root/'tool';tool.write_text('x');os.chmod(tool,0o4755)
            os.symlink(str(tool),str(root/'link'))
            result=helper.source_modes([temporary])
        self.assertTrue(result['checked']);self.assertFalse(result['truncated'])
        paths={pathlib.Path(f['path']).name:f['modes'] for f in result['findings']}
        self.assertEqual(paths.get('tool'),['setid']);self.assertNotIn('plain',paths);self.assertNotIn('link',paths)
        self.assertTrue(all(set(f)=={'key','kind','path','modes'} for f in result['findings']),'paths and mode names only')
    def test_source_modes_are_capped_and_say_so(self):
        with tempfile.TemporaryDirectory() as temporary:
            for i in range(6):(pathlib.Path(temporary)/('f%d'%i)).write_text('x')
            with patch('helper.OWNERSHIP_SCAN_LIMIT',3):result=helper.source_modes([temporary])
        self.assertTrue(result['truncated']);self.assertEqual(result['scanned'],3)
    def test_source_modes_fail_to_unchecked_not_to_clean(self):
        with patch('helper.os.lstat',side_effect=RuntimeError('boom')):result=helper.source_modes(['/srv/x'])
        self.assertEqual(result,{'checked':False,'error':'scan'})
        self.assertEqual(helper.source_modes(['relative','/a/../b'])['findings'],[],'unsafe paths are skipped')
    def test_mount_details_read_options_and_filesystem(self):
        text='36 35 98:0 / /srv/data rw,nosuid,noexec,relatime shared:1 - ext4 /dev/sda1 rw,errors=remount-ro\n40 35 0:30 / /mnt/share ro,relatime - nfs4 host:/x ro,vers=4.2\n'
        table=helper.mount_details(text)
        self.assertEqual([(m['path'],m['filesystem']) for m in table],[('/srv/data','ext4'),('/mnt/share','nfs4')])
        self.assertIn('nosuid',table[0]['options']);self.assertIn('noexec',table[0]['options']);self.assertIn('ro',table[1]['options'])
        self.assertEqual(helper.covering_mount('/srv/data/app',table)['path'],'/srv/data');self.assertIsNone(helper.covering_mount('/other',table))
        self.assertEqual([m['path'] for m in helper.mount_details('36 35 98:0 /a\u3000b /srv/c\xa0d\re rw - ext4 /dev/sda1 rw\n')],['/srv/c\xa0d\re'])
        with self.assertRaises(ValueError):helper.mount_details('')
    def test_target_filesystem_reports_mount_flags_and_cleans_its_probe(self):
        text='36 35 98:0 / /srv rw,nosuid,noexec - ext4 /dev/sda1 rw\n'
        with tempfile.TemporaryDirectory() as temporary:
            staging=pathlib.Path(temporary)
            with patch('helper.mount_details',return_value=helper.mount_details(text)),patch('helper.nearest_existing',side_effect=pathlib.Path),patch('helper.os.path.realpath',side_effect=lambda v:str(v)):result=helper.target_filesystem(['/srv/shop/data'],str(staging))
            self.assertEqual(list(staging.iterdir()),[],'the probe folder is removed')
        self.assertEqual(len(result['mounts']),1);mount=result['mounts'][0]
        self.assertEqual((mount['mount'],mount['noexec'],mount['nosuid'],mount['readOnly'],mount['rootSquash']),('/srv',True,True,False,False))
        self.assertIn('setid',result['features']);self.assertIn('xattr',result['features'])
    def test_target_filesystem_marks_nfs_root_squash(self):
        text='40 35 0:30 / /mnt/share rw - nfs4 host:/x rw\n'
        with tempfile.TemporaryDirectory() as temporary:
            with patch('helper.mount_details',return_value=helper.mount_details(text)),patch('helper.nearest_existing',side_effect=pathlib.Path),patch('helper.os.path.realpath',side_effect=lambda v:str(v)),patch('helper.squashes_root',return_value=True):
                result=helper.target_filesystem(['/mnt/share/app'],temporary)
        self.assertTrue(result['mounts'][0]['rootSquash'])
    def test_target_filesystem_errors_instead_of_passing(self):
        with patch('helper.mount_details',side_effect=OSError('no mountinfo')):self.assertEqual(helper.target_filesystem(['/srv/a'],'/tmp'),{'error':'mounts'})
        with tempfile.TemporaryDirectory() as temporary:
            with patch('helper.mount_details',return_value=helper.mount_details('36 35 98:0 / / rw - ext4 /dev/sda1 rw\n')),patch('helper.staging_features',return_value=None):
                self.assertEqual(helper.target_filesystem(['/srv/a'],temporary),{'error':'probe'})
    def test_squash_probe_is_false_for_a_normal_folder_and_never_leaves_files(self):
        with tempfile.TemporaryDirectory() as temporary:
            with patch('helper.os.chown'):self.assertFalse(helper.squashes_root(temporary+'/new/path'))
            with patch('helper.os.chown',side_effect=PermissionError()):self.assertTrue(helper.squashes_root(temporary))
            self.assertEqual(list(pathlib.Path(temporary).iterdir()),[])
    def test_ownership_facts_split_by_role(self):
        with patch('helper.engine_rootless',return_value='userns'),patch('helper.source_modes',return_value={'checked':True}) as modes,patch('helper.target_filesystem',return_value={'mounts':[]}) as fs:
            source=helper.ownership_facts('source',{},{'site':{'bindPaths':['/srv/a']}})
            target=helper.ownership_facts('target',{'probe':{'paths':['/srv/a']}},{'stagingExisting':'/var/lib'})
            neither=helper.ownership_facts('target',{},{})
        self.assertEqual(source,{'engine':{'mode':'userns'},'modes':{'checked':True}});modes.assert_called_once_with(['/srv/a'],[])
        self.assertEqual(target,{'engine':{'mode':'userns'},'filesystem':{'mounts':[]}});fs.assert_called_once_with(['/srv/a'],'/var/lib')
        self.assertEqual(neither,{'engine':{'mode':'userns'}})
    def test_folders_left_out_of_backups_are_named_to_the_owner_scan(self):
        table=helper.mount_table('36 35 98:0 / / rw - ext4 /dev/sda1 rw\n40 36 0:30 / /srv/a/films rw - nfs4 storage:/films rw\n')
        config={'mountExclusions':[{'source':source,'path':path,**({'mode':mode} if mode else {})} for source,path,mode in (('/srv/a/films','/srv/a/films','external'),('/srv/a/cache','/srv/a/cache','temporary'),('/srv/a','/srv/a/logs',None))]}
        with patch('helper.engine_rootless',return_value='none'),patch('helper.mount_table',return_value=table),patch('helper.source_modes',return_value={'checked':True}) as modes:
            helper.ownership_facts('source',{'config':config},{'site':{'bindPaths':['/srv/a']}})
        modes.assert_called_once_with(['/srv/a'],['/srv/a/films','/srv/a/cache'])

SOCKET={'container':'web','source':'/var/run/docker.sock','destination':'/var/run/docker.sock','readOnly':False}
def socket_manifest(dependencies=None):
    manifest=fixture_manifest();manifest['runtimeDependencies']=[SOCKET] if dependencies is None else dependencies
    for c in manifest['containers']:c['Config']['Labels']['com.docker.compose.service']=c['Name'].lstrip('/')
    return manifest
def socket_stat(mode=0o140660,uid=0):return os.stat_result((mode,0,0,1,uid,0,0,0,0,0))
REAL_SOCKET_PROBLEM=getattr(helper,'target_socket_problem',None)
def no_socket(path,*_):raise FileNotFoundError(path)
COMPOSE={'project':'shop','workingDir':'/srv/shop','files':['/srv/shop/compose.yaml'],'services':{'web':'web','db':'db'}}

@unittest.skipUnless(os.name=='posix','Deploy places files at absolute POSIX paths')
class RuntimeSocketMoveTests(unittest.TestCase):
    def deploy(self,temporary,mode='test',manifest=None,extra=None):
        base=pathlib.Path(temporary);manifest=manifest or socket_manifest()
        for c in manifest['containers']:
            for m in c['Mounts']:
                if m['Type']=='bind':m['Source']=str(base/'srv'/'shop'/'config.txt')
        root=base/'staging'/JOB;root.mkdir(parents=True);(root/'payload.tar.gz').write_bytes(b'payload')
        host=FakeHost(temporary,manifest);self.host=host;self.compose_runs=[]
        def compose_up(*args,**_):self.compose_runs.append(args);raise AssertionError('docker compose must not run')
        with patch('helper.owned_job_root',return_value=root),patch('helper.MOVES_ROOT',base/'moves'),patch('helper.shutil.disk_usage',return_value=type('U',(),{'free':10**15})()),patch('helper.shutil.which',return_value=None),patch('helper.move_root_allowed',return_value=True),patch('helper.compose_up',side_effect=compose_up):
            patches=host.patches()
            for item in patches:item.start()
            try:helper.deploy_restore({'moveId':MOVE,'job':JOB,'mode':mode,'plaintextChecksum':hashlib.sha256(b'payload').hexdigest(),'portMap':[{'from':8080,'to':8081,'containerPort':8080,'protocol':'tcp'}],
                'networks':[{'name':'shop_default','driver':'bridge','labels':{'com.docker.compose.project':'shop'}}],**(extra or {})})
            finally:
                for item in patches:item.stop()
        state=json.loads((base/'moves'/MOVE/'resources.json').read_text())
        return {c[c.index('--name')+1]:c for c in host.calls if c[0]=='create'},state

    def test_a_live_move_mounts_the_target_servers_own_socket_and_never_places_an_archive_there(self):
        with tempfile.TemporaryDirectory() as temporary,patch('helper.target_socket_problem',return_value=None) as checked:
            creates,state=self.deploy(temporary,mode='live')
            self.assertIn('type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock',creates['web'])
            self.assertFalse(any('docker.sock' in part for part in creates['db']))
            self.assertGreaterEqual(checked.call_count,2,'checked before placing anything and again right before the containers are created')
            self.assertFalse(any('docker.sock' in path for path in state['created']['paths']))
            self.assertNotIn('notAttached',state['deployed']['live'])

    def test_a_test_copy_never_gets_the_socket_and_says_so(self):
        with tempfile.TemporaryDirectory() as temporary,patch('helper.target_socket_problem',return_value=None):
            creates,state=self.deploy(temporary,mode='test')
            self.assertFalse(any('docker.sock' in part for call in creates.values() for part in call))
            self.assertEqual(state['deployed']['test']['notAttached'],'Docker socket not attached in the test copy')

    def test_a_compose_test_copy_of_a_socket_app_is_created_without_the_compose_files(self):
        with tempfile.TemporaryDirectory() as temporary,patch('helper.target_socket_problem',return_value=None):
            creates,state=self.deploy(temporary,mode='test',extra={'compose':COMPOSE})
            self.assertEqual(self.compose_runs,[])
            self.assertEqual(sorted(creates),['db','web'])
            self.assertFalse(any('docker.sock' in part for call in creates.values() for part in call))
            self.assertEqual(state['deployed']['test']['method'],'docker-create')

    def test_a_move_to_a_server_without_the_socket_is_refused_before_anything_is_placed(self):
        with tempfile.TemporaryDirectory() as temporary,patch('helper.target_socket_problem',side_effect=lambda source:REAL_SOCKET_PROBLEM(source,lstat=no_socket)):
            with self.assertRaisesRegex(ValueError,'/var/run/docker.sock, which this server does not have. Start the container engine on this server'):self.deploy(temporary,mode='live')
            self.assertFalse((pathlib.Path(temporary)/'srv'/'shop').exists())
            self.assertFalse(any(c[0] in ['load','create','volume'] for c in self.host.calls))

    def test_a_socket_that_disappears_during_the_move_stops_it_before_the_containers_are_created(self):
        answers=iter([None,'gone'])
        with tempfile.TemporaryDirectory() as temporary,patch('helper.target_socket_problem',side_effect=lambda source:next(answers)):
            with self.assertRaisesRegex(ValueError,'gone'):self.deploy(temporary,mode='live')
            self.assertFalse(any(c[0]=='create' for c in self.host.calls))

    def test_a_forged_runtime_dependency_is_refused(self):
        for forged in [{**SOCKET,'source':'/etc'},{**SOCKET,'source':'/srv/docker.sock'},{**SOCKET,'container':'other'},{**SOCKET,'destination':'relative'},{**SOCKET,'readOnly':'no'},'x']:
            with tempfile.TemporaryDirectory() as temporary,patch('helper.target_socket_problem',return_value=None):
                with self.assertRaisesRegex(ValueError,'runtime dependencies',msg=json.dumps(forged)):self.deploy(temporary,mode='live',manifest=socket_manifest([forged]))
                self.assertFalse(any(c[0] in ['load','create'] for c in self.host.calls))

class RuntimeSocketMoveUnitTests(unittest.TestCase):
    def test_compose_may_mount_the_recorded_socket_only_on_the_recorded_service(self):
        web={'volumes':[{'type':'volume','source':'data0'},{'type':'bind','source':'/var/run/docker.sock','target':'/var/run/docker.sock'}]}
        helper.check_compose_config({'services':{'web':web},'volumes':{'data0':{'name':'shop_data0'}}},['web'],socket_manifest())
        with self.assertRaisesRegex(ValueError,'not in the backup'):helper.check_compose_config({'services':{'web':web},'volumes':{'data0':{'name':'shop_data0'}}},['web'],fixture_manifest())
        db={'volumes':[{'type':'volume','source':'data1'},{'type':'bind','source':'/var/run/docker.sock','target':'/var/run/docker.sock'}]}
        with self.assertRaisesRegex(ValueError,'not in the backup'):helper.check_compose_config({'services':{'db':db},'volumes':{'data1':{'name':'shop_data1'}}},['db'],socket_manifest())
        elsewhere={'volumes':[{'type':'bind','source':'/var/run/docker.sock','target':'/elsewhere.sock'}]}
        with self.assertRaisesRegex(ValueError,'not in the backup'):helper.check_compose_config({'services':{'web':elsewhere}},['web'],socket_manifest())
        other={'volumes':[{'type':'bind','source':'/run/containerd/containerd.sock','target':'/x'}]}
        with self.assertRaisesRegex(ValueError,'not in the backup'):helper.check_compose_config({'services':{'web':other}},['web'],socket_manifest())

    def test_known_socket_paths_are_never_offered_as_folders_even_when_they_are_not_sockets_now(self):
        mounts=[{'Type':'bind','Source':'/srv/web/data','Destination':'/data','RW':True}]+[{'Type':'bind','Source':source,'Destination':'/s','RW':True} for source in ['/var/run/docker.sock','/run/docker.sock','/run/user/1000/podman.sock']]
        container={'Id':'c0','Name':'/web','Mounts':mounts}
        with patch('helper.socket_present',return_value=False):self.assertEqual(helper.move_bind_sources([container]),['/srv/web/data'])

    @unittest.skipUnless(os.name=='posix','Removes real folders at POSIX paths')
    def test_removing_the_old_copy_never_considers_a_known_socket_path(self):
        with tempfile.TemporaryDirectory() as temporary:
            base=pathlib.Path(temporary);d=base/'moves'/MOVE;d.mkdir(parents=True);data=base/'srv'/'data';data.mkdir(parents=True)
            (d/'retired.json').write_text(json.dumps({'containers':[{'id':'o1','name':'web','restartPolicy':'always'}]}))
            old=[{'Id':'o1','State':{'Running':False},'Mounts':[{'Type':'bind','Source':str(data),'RW':True},{'Type':'bind','Source':'/var/run/docker.sock','RW':True}]}]
            outputs=[(['ps','-aq','--no-trunc'],b'o1'),(['ps','-aq'],b''),(['inspect','o1'],json.dumps(old).encode())]
            with patch('helper.nginx_sites',return_value=[]),patch('helper.socket_present',return_value=False):
                _,result=SwitchBackAndRemovalTests.run_op(self,helper.move_remove_old,{'moveId':MOVE,'config':{},'deleteData':True,'leftOut':[]},outputs,str(base/'moves'))
            self.assertEqual(result['paths'],[str(data)]);self.assertNotIn('/var/run/docker.sock',result['kept'])

    def test_the_target_socket_must_be_a_socket_and_a_rootless_one_must_belong_to_that_users_own_engine(self):
        rootful=helper.Runtime();rootless=helper.Runtime('docker',True,'deploy',1000,'/home/deploy');podman=helper.Runtime('podman',True,'deploy',1000,'/home/deploy')
        def check(source,runtime,info=None,missing=False):
            def lstat(path):
                if missing:raise FileNotFoundError(path)
                return info
            with patch('helper.current_runtime',return_value=runtime):return REAL_SOCKET_PROBLEM(source,lstat=lstat)
        self.assertIsNone(check('/var/run/docker.sock',rootful,socket_stat()))
        self.assertIsNone(check('/run/user/1000/docker.sock',rootless,socket_stat(uid=1000)))
        self.assertIsNone(check('/run/user/1000/podman.sock',podman,socket_stat(uid=1000)))
        self.assertRegex(check('/var/run/docker.sock',rootful,missing=True),'^This app mounts the container engine socket /var/run/docker.sock, which this server does not have. Start the container engine on this server, or move this app by hand.$')
        self.assertRegex(check('/run/podman/podman.sock',rootful,socket_stat(0o100644)),'socket /run/podman/podman.sock, which this server does not have')
        for source,runtime,info in [('/run/user/1000/docker.sock',rootful,socket_stat(uid=1000)),('/run/user/1000/docker.sock',rootless,socket_stat(uid=0)),('/run/user/1000/docker.sock',podman,socket_stat(uid=1000)),('/run/user/1001/docker.sock',rootless,socket_stat(uid=1001))]:
            self.assertRegex(check(source,runtime,info),'move this app by hand',msg=source)
        self.assertRegex(check('/etc/passwd',rootful,socket_stat()),'move this app by hand')

    def test_the_target_probe_reports_each_socket_problem_before_the_move_starts(self):
        answers={'/var/run/docker.sock':None,'/run/user/1000/docker.sock':'This app mounts the rootless container engine socket ... Move this app by hand.'}
        with patch('helper.docker',return_value=b''),patch('helper.target_socket_problem',side_effect=lambda source:answers[source]):
            probe=helper.target_probe({'paths':[],'names':{},'sockets':['/var/run/docker.sock','/run/user/1000/docker.sock']})
        self.assertEqual(probe['socketProblems'],[{'source':'/run/user/1000/docker.sock','problem':answers['/run/user/1000/docker.sock']}])
        with patch('helper.docker',return_value=b''):
            self.assertEqual(helper.target_probe({'paths':[],'names':{},'sockets':['/etc/passwd']})['socketProblems'][0]['source'],'/etc/passwd')
            self.assertEqual(helper.target_probe({'paths':[],'names':{}})['socketProblems'],[])

    def test_source_facts_list_the_socket_mounts(self):
        container={'Id':'c0','Name':'/web','Mounts':[{'Type':'bind','Source':'/srv/web/data','Destination':'/data','RW':True},{'Type':'bind','Source':'/var/run/docker.sock','Destination':'/var/run/docker.sock','RW':False}]}
        with patch('helper.socket_present',side_effect=lambda path:path=='/var/run/docker.sock'):
            self.assertEqual(helper.runtime_sockets([container]),[{'container':'web','source':'/var/run/docker.sock','destination':'/var/run/docker.sock','readOnly':True}])

class RuntimeSocketRestoreTests(unittest.TestCase):
    def restore(self,manifest):
        with tempfile.TemporaryDirectory() as temporary:
            root=pathlib.Path(temporary)/JOB;root.mkdir()
            (root/'payload.tar.gz').write_bytes(b'payload')
            host=FakeHost(temporary,manifest)
            with patch('helper.owned_job_root',return_value=root),patch('helper.shutil.disk_usage',return_value=type('U',(),{'free':10**15})()):
                patches=host.patches()
                for item in patches:item.start()
                try:helper.restore({'job':JOB,'plaintextChecksum':hashlib.sha256(b'payload').hexdigest()})
                finally:
                    for item in patches:item.stop()
            return host
    def test_an_isolated_restore_never_attaches_the_socket_and_says_so(self):
        host=self.restore(socket_manifest())
        self.assertFalse(any('docker.sock' in part for call in host.calls for part in call),'the isolated copy never gets the socket')
        result=host.result()[-1]['result']
        self.assertEqual(result['verification']['isolatedRestore']['notAttached'],'Docker socket not attached in the isolated copy')
        self.assertFalse(result['restoreTested'])
    def test_a_restore_without_a_socket_dependency_is_unchanged(self):
        result=self.restore(fixture_manifest()).result()[-1]['result']
        self.assertNotIn('notAttached',result['verification']['isolatedRestore'])
    def test_a_forged_runtime_dependency_stops_the_restore(self):
        with self.assertRaisesRegex(ValueError,'runtime dependencies'):self.restore(socket_manifest([{**SOCKET,'source':'/etc/shadow'}]))

if __name__=='__main__':unittest.main()
