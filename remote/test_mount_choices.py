import collections,contextlib,hashlib,io,json,os,pathlib,posixpath,stat,sys,tarfile,tempfile,types,unittest
from unittest.mock import Mock,patch
import helper_path
import helper
import test_incremental,test_moves,test_restore_tests

ROOT_LINE='1 0 8:1 / / rw - ext4 /dev/sda1 rw'
NFS_LINE='2 1 0:50 / %s rw - nfs4 storage:/export rw'
def table(*lines):return helper.mount_table('\n'.join([ROOT_LINE,*lines]))
def nfs(path='/mnt/media'):return NFS_LINE%path
def container(name,mounts,image='example/app:1',**extra):
    return {'Id':'id-'+name,'Name':'/'+name,'Image':'sha256:'+'a'*64,'SizeRw':0,'Config':{'Image':image},'HostConfig':{},'State':{'Running':True},'NetworkSettings':{'Networks':{}},'Mounts':[{'Type':'bind','Source':s,'Destination':d,'RW':True} for s,d in mounts],**extra}
def volume(name,destination):return {'Type':'volume','Name':name,'Source':'/var/lib/docker/volumes/%s/_data'%name,'Destination':destination,'RW':True}
def whole(source,mode='external',filesystem='nfs4',destinations=(('web','/media'),),**extra):
    return {'source':source,'path':source,'reason':'Kept on other storage','mode':mode,'confirmed':{'filesystem':filesystem,'destinations':[{'container':c,'destination':d} for c,d in destinations]},**extra}
def config(*exclusions,**extra):
    return {'containers':['id-web'],'exclusiveSourcesConfirmed':True,'cleanShutdownConfirmed':True,**({'mountExclusions':list(exclusions),'mountExclusionsConfirmed':True} if exclusions else {}),**extra}

class Touched(AssertionError):pass

class Harness(unittest.TestCase):
    def setUp(self):self.touched=[];self.mounts=table();self.stale=[];self.others=[];self.volumes={};self.links={}
    def guard(self,path):
        path=str(path).replace('\\','/')
        if any(helper.within(path,root) for root in self.stale):
            self.touched.append(path);raise Touched(path)
        return path
    @contextlib.contextmanager
    def server(self,*containers):
        def readlink(path,*_,**__):
            path=self.guard(path)
            if path in self.links:return self.links[path]
            raise OSError(22,'not a link')
        def realpath(path,*_,**__):
            path=self.guard(path)
            for link,target in self.links.items():
                if helper.within(path,link):return target+path[len(link):]
            return path
        def docker(*args):
            if args[0]=='ps':return '\n'.join(c['Id'] for c in [*containers,*self.others]).encode()
            if args[:2]==('volume','inspect'):return json.dumps([{'Driver':'local','Options':self.volumes.get(args[2])}]).encode()
            return b'[]'
        def inspect(ids):
            known={ref:c for c in [*containers,*self.others] for ref in (c['Id'],c['Name'].lstrip('/'))}
            return [known[ref] for ref in ids]
        facts=types.SimpleNamespace(st_dev=1,st_ino=2,st_mode=stat.S_IFDIR|0o755,st_uid=0,st_gid=0)
        with patch.multiple('helper',docker=Mock(side_effect=docker),inspect=Mock(side_effect=inspect),mount_table=Mock(side_effect=lambda text=None:self.mounts),running_processes=Mock(return_value=set())),\
             patch('helper.os.path.exists',side_effect=lambda p:bool(self.guard(p))),patch('helper.os.access',side_effect=lambda p,_:bool(self.guard(p))),\
             patch('helper.os.path.realpath',side_effect=realpath),patch('helper.os.path.abspath',side_effect=lambda p:str(p)),\
             patch('helper.os.path.islink',side_effect=lambda p:self.guard(p) in self.links),patch('helper.os.path.isdir',side_effect=lambda p:bool(self.guard(p))),\
             patch('helper.os.path.commonpath',side_effect=posixpath.commonpath),patch('helper.os.readlink',side_effect=readlink),\
             patch('helper.os.walk',side_effect=lambda p,**_:iter([(self.guard(p),[],[])])),patch('helper.os.stat',side_effect=lambda p,**_:(self.guard(p),facts)[1]),\
             patch('helper.os.geteuid',return_value=0,create=True),patch('helper.service_contracts',side_effect=lambda cfg,cs:[{'container':c['Id'],'engine':(cfg.get('_engines') or {}).get(c['Id'],'generic'),'role':'writer','dependsOn':[]} for c in cs]),patch('helper.validate_database_contracts'):
            yield
    def plan(self,cfg,*containers):
        with self.server(*containers):return helper.backup_plan(cfg)
    def folders(self,cfg,*containers):
        with self.server(*containers):return {item['source']:item for item in helper.mount_choices(cfg,list(containers))}
    def ready(self,cfg,*containers):
        with self.server(*containers),patch.multiple('helper',health=Mock(return_value=True),certificate_facts=Mock(return_value=None),proxy_routes=Mock(return_value=None),restore_check=Mock(return_value=None)):result=helper.readiness(cfg)
        return result,{item['name']:item for item in result['checks']}

class NetworkFolderTests(Harness):
    def test_a_network_folder_is_refused_until_the_person_chooses(self):
        self.mounts=table(nfs());web=container('web',[('/srv/app','/data'),('/mnt/media','/media')])
        with self.assertRaisesRegex(ValueError,r'/mnt/media \(nfs4\).*Folders.*External storage.*Temporary data'):self.plan(config(),web)
        for mode in ('external','temporary'):
            with self.subTest(mode=mode):
                plan=self.plan(config(whole('/mnt/media',mode)),web)
                self.assertEqual([s['path'] for s in plan['sources']],['/srv/app'])
                self.assertEqual(plan['coverage']['status'],'scoped')

    def test_a_left_out_folder_on_unreachable_storage_is_never_touched(self):
        self.mounts=table(nfs());self.stale=['/mnt/media'];web=container('web',[('/srv/app','/data'),('/mnt/media','/media')])
        self.others=[container('files',[('/mnt/media','/files')])]
        for cfg in (config(whole('/mnt/media')),config(whole('/mnt/media','temporary'))):
            with self.server(web):
                cs=helper.preflight(cfg);helper.backup_plan(cfg,cs)
                left=helper.mount_exclusions(cfg,cs)
                helper.protected_mounts(helper.copied(cs,left));helper.protected_paths(helper.copied(cs,left),left);helper.automatic_restore(helper.copied(cs,left))
        self.assertEqual(self.touched,[])

class UnchangedAppTests(Harness):
    APPS=(
        ('plain',config(),[container('web',[('/srv/app','/data'),('/srv/logs','/logs')])]),
        ('child',config({'source':'/srv/app','path':'/srv/app/cache','reason':'cache'},{'source':'/srv/app','path':'/srv/app/media','reason':'nas','requiredForRestore':True}),[container('web',[('/srv/app','/data')])]),
        ('volume',config(composeFiles=[]),[{**container('web',[('/srv/app','/data')]),'Mounts':[volume('shop','/data')]}]),
    )
    EXPECTED={
        'plain':('7d92214bd9d50dd0334622992dd19ef8d9e4ebb7a72d4d44dc335680ba7791f7','d8e74131f1635d01117d2338e86fca41781fe40a81e8eb784e882255d8401753'),
        'child':('4eec6dd217f43ba6b1dd2d474f80333bc1edbeec7823ab25f85ee476646bfa00','91e85b58c68bcc13c9b677d294b83daeb67520177033dba2db129d27365a4cfc'),
        'volume':('b7712e788fe37700959d526e331ac574d233c4770e956511ec11175586d1b4c6','6ff5c9eca889db1da0fad35c98d06fc09007e9144468c7d7cb46ae402abc981d'),
    }
    def test_apps_without_a_whole_folder_choice_keep_their_plan_and_fingerprints(self):
        for name,cfg,containers in self.APPS:
            with self.subTest(app=name):
                plan=self.plan(dict(cfg),*containers)
                self.assertEqual((plan['fingerprint'],plan['chainFingerprint']),self.EXPECTED[name])
                self.assertEqual(plan['coverage']['excludedPaths'],cfg.get('mountExclusions',[]))
                self.assertIs(helper.copied(containers,{}),containers)
    def test_child_exclusions_keep_their_rules(self):
        web=container('web',[('/srv/app','/data')]);child={'source':'/srv/app','path':'/srv/app/cache','reason':'cache'}
        with self.server(web):
            self.assertEqual(helper.mount_exclusions(config(child),[web]),{'/srv/app':['/srv/app/cache']})
            for wrong in ({**child,'path':'/srv/app'},{**child,'path':'/srv/other'},{**child,'source':'/srv/none'}):
                with self.assertRaisesRegex(ValueError,'exact child path'):helper.mount_exclusions(config(wrong),[web])
            with self.assertRaisesRegex(ValueError,'whole folder'):helper.mount_exclusions(config({**child,'mode':'external'}),[web])
            with self.assertRaisesRegex(ValueError,'Confirm excluded data'):helper.mount_exclusions({'mountExclusions':[whole('/srv/app',filesystem='ext4',destinations=[('web','/data')])]},[web])

class RefusalTests(Harness):
    def refused(self,cfg,text,*containers):
        with self.server(*containers),self.assertRaisesRegex(ValueError,text):helper.backup_plan(cfg)
    def test_required_folders_cannot_be_left_out(self):
        local=lambda source,place:whole(source,filesystem='ext4',destinations=[('web',place)])
        web=container('web',[('/srv/app','/data'),('/srv/media','/media')])
        for key in ('composeFiles','configFiles'):
            with self.server(web),self.assertRaisesRegex(ValueError,'Compose or configuration files, required'):helper.mount_exclusions(config(local('/srv/app','/data'),**{key:['/srv/app/compose.yaml']}),[web])
        self.refused(config(local('/srv/app','/data'),services=[{'container':'web','sqliteFiles':['/data/app.sqlite']}]),'SQLite database, required',web)
        nested=container('web',[('/srv/app','/data'),('/srv/app/db','/db')])
        self.refused(config(local('/srv/app/db','/db'),services=[{'container':'web','sqliteFiles':['/data/db/app.sqlite']}]),'SQLite database, required',nested)
        for source in ('/etc','/root/.ssh'):self.refused(config(local(source,'/x')),'cannot be left out here',container('web',[(source,'/x')]))
        for source in ('/run/app','/sys/fs','/srv/docker.sock'):self.refused(config(local(source,'/x')),'System folder',container('web',[(source,'/x')]))
        self.links={'/srv/link':'/srv/app'}
        self.refused(config(local('/srv/link','/link')),'Same folder as /srv/app',container('web',[('/srv/app','/data'),('/srv/link','/link')]))
    def test_a_database_keeps_its_folders_and_other_folders_can_be_left_out(self):
        web=container('web',[('/mnt/media','/media'),('/srv/app','/app')]);local=container('web',[('/srv/app','/app')])
        for db,extra in ((container('db',[('/srv/db','/var/lib/postgresql/data')],'postgres:16'),{}),(container('db',[('/srv/db','/data')],'example/store:1'),{'_engines':{'id-db':'postgres'}})):
            self.mounts=table(nfs());cfg=config(whole('/mnt/media'),containers=['id-web','id-db'],**extra)
            self.assertEqual([s['path'] for s in self.plan(cfg,web,db)['sources']],['/srv/app','/srv/db'])
            self.refused(config(whole('/srv/db',filesystem='ext4',destinations=[('db',db['Mounts'][0]['Destination'])]),containers=['id-web','id-db'],**extra),'Database data, required',local,db)
            shared=container('web',[('/srv','/all')])
            self.refused(config(whole('/srv',filesystem='ext4',destinations=[('web','/all')]),containers=['id-web','id-db'],**extra),'Database data, required',shared,db)
        child=config({'source':'/srv/app','path':'/srv/app/cache','reason':'cache'},containers=['id-web','id-db'],_engines={'id-db':'postgres'})
        with self.server(container('web',[('/srv/app','/app')]),db),self.assertRaisesRegex(ValueError,'native database adapters retain full capture'):helper.backup_plan(child)
    def test_volumes_with_driver_options_stay_refused(self):
        web=container('web',[]);web['Mounts']=[volume('media','/media')];self.volumes={'media':{'type':'nfs'}}
        self.refused(config(whole(web['Mounts'][0]['Source'],filesystem='ext4')),'driver-configured volumes',web)
        item=self.folders(config(),web)[web['Mounts'][0]['Source']]
        self.assertEqual((item['canExclude'],item['canInclude'],item['choice'],item['reason']),(False,False,None,'Docker volume with driver options, not supported'))

class ChangedFolderTests(Harness):
    def test_a_folder_that_changed_after_the_choice_blocks_until_it_is_confirmed_again(self):
        web=container('web',[('/srv/app','/data'),('/mnt/media','/media')]);cfg=config(whole('/mnt/media'))
        self.mounts=table(nfs());self.plan(cfg,web)
        moved=container('web',[('/srv/app','/data'),('/mnt/media','/library')]);gone=container('web',[('/srv/app','/data')])
        for mounts,app,text in ((table(),web,'its storage was nfs4 and is now ext4'),(table(nfs().replace('nfs4','cifs')),web,'is now cifs'),(table(nfs()),moved,'at another place'),(table(nfs()),gone,'no longer uses')):
            with self.subTest(text=text):
                self.mounts=mounts
                with self.assertRaisesRegex(ValueError,text):self.plan(cfg,app)
                result,checks=self.ready(cfg,app)
                self.assertFalse(result['ready']);self.assertRegex(checks['Folders left out of backups']['message'],text)
                self.assertTrue(checks['Containers and configuration files']['ok'],checks);self.assertTrue(checks['Per-service database consistency contracts']['ok'])
    def test_storage_that_mounts_on_demand_does_not_look_changed(self):
        web=container('web',[('/srv/app','/data'),('/mnt/media','/media')]);cfg=config(whole('/mnt/media',filesystem='autofs'))
        waiting='5 1 0:9 / /mnt/media rw - autofs systemd-1 rw'
        for mounts in (table(waiting),table(waiting,nfs())):
            self.mounts=mounts;self.plan(cfg,web)

class OverlapTests(Harness):
    def exclusions(self,cfg,*containers):
        with self.server(*containers):return helper.mount_exclusions(cfg,list(containers))
    def test_a_copied_parent_leaves_the_folder_inside_it_out(self):
        self.mounts=table(nfs('/srv/app/media'));web=container('web',[('/srv/app','/data'),('/srv/app/media','/media')])
        cfg=config(whole('/srv/app/media'))
        self.assertEqual(self.exclusions(cfg,web),{'/srv/app':['/srv/app/media'],'/srv/app/media':['/srv/app/media']})
        self.stale=['/srv/app/media'];plan=self.plan(cfg,web)
        self.assertEqual([(s['path'],s['excludedPaths']) for s in plan['sources']],[('/srv/app',['/srv/app/media'])]);self.assertEqual(self.touched,[])
    def test_a_left_out_parent_does_not_drop_a_copied_folder_inside_it(self):
        web=container('web',[('/srv/all','/all'),('/srv/all/keep','/keep')])
        plan=self.plan(config(whole('/srv/all',filesystem='ext4',destinations=[('web','/all')])),web)
        self.assertEqual([(s['path'],s.get('excludedPaths')) for s in plan['sources']],[('/srv/all/keep',None)])
    def test_a_link_to_a_folder_inside_a_copied_parent_is_followed(self):
        self.links={'/srv/link':'/srv/app/media'};web=container('web',[('/srv/app','/data'),('/srv/link','/media')])
        self.assertEqual(self.exclusions(config(whole('/srv/link',filesystem='ext4')),web)['/srv/app'],['/srv/app/media'])
    def test_other_containers_may_use_a_left_out_folder_but_not_a_copied_one(self):
        self.mounts=table(nfs());web=container('web',[('/srv/app','/data'),('/mnt/media','/media')]);cfg=config(whole('/mnt/media'))
        self.others=[container('player',[('/mnt/media/films','/films')])];self.plan(cfg,web)
        self.others=[container('player',[('/srv/app/files','/files')])]
        with self.assertRaisesRegex(ValueError,'shares a mount'):self.plan(cfg,web)
    def test_edit_snapshots_skip_the_folder_and_keep_what_is_inside_it(self):
        c={'Mounts':[{'Type':'volume','Name':n,'Source':s,'RW':True} for n,s in (('a','/srv/app'),('b','/srv/app/media'),('c','/srv/app/media/keep'))]}
        with patch('helper.mount_table',return_value=table()):sets=helper.edit_data_sets(config(whole('/srv/app/media',filesystem='ext4')),[c])
        self.assertEqual([(s['path'],s['exclude']) for s in sets],[('/srv/app',['/srv/app/media']),('/srv/app/media/keep',[])])

class ReadinessTests(Harness):
    def test_an_undecided_network_folder_has_its_own_check_and_fails_no_other(self):
        self.mounts=table(nfs());self.stale=['/mnt/media'];web=container('web',[('/srv/app','/data'),('/mnt/media','/media')])
        result,checks=self.ready(config(),web)
        self.assertFalse(result['ready']);self.assertEqual(checks['Network folders']['folders'],['/mnt/media'])
        self.assertIn('/mnt/media (nfs4) needs a choice',checks['Network folders']['message'])
        for name in ('Containers and configuration files','Per-service database consistency contracts'):self.assertTrue(checks[name]['ok'],checks[name])
        self.assertNotIn('Unsupported source filesystem',json.dumps(result));self.assertEqual(self.touched,[])
        item=next(i for i in result['folders'] if i['source']=='/mnt/media')
        self.assertEqual((item['choice'],item['suggestedChoice'],item['canInclude'],item['canExclude'],item['network'],item['filesystem']),(None,'external',False,True,True,'nfs4'))
        self.assertEqual(item['confirm'],{'filesystem':'nfs4','destinations':[{'container':'web','destination':'/media'}]})
        with self.assertRaises(ValueError):self.plan(config(),web)
    def test_a_decided_folder_is_ready_and_listed(self):
        self.mounts=table(nfs());web=container('web',[('/srv/app','/data'),('/mnt/media','/media')])
        for mode,text in (('external','External storage: /mnt/media.'),('temporary','Temporary data: /mnt/media.')):
            _,checks=self.ready(config(whole('/mnt/media',mode)),web)
            self.assertNotIn('Network folders',checks);self.assertEqual((checks['Folders left out of backups']['ok'],checks['Folders left out of backups']['message']),(True,text))
    def test_an_app_with_only_local_folders_gets_no_new_check(self):
        result,checks=self.ready(config(),container('web',[('/srv/app','/data')]))
        self.assertFalse({'Network folders','Folders that need a choice','Folders left out of backups'}&set(checks))
        self.assertEqual([(i['choice'],i['suggestedChoice'],i['canExclude'],i['reason']) for i in result['folders']],[('include','include',True,None)])
    def test_a_database_on_a_network_folder_says_it_cannot_be_left_out(self):
        self.mounts=table(nfs('/mnt/db'));_,checks=self.ready(config(),container('web',[('/mnt/db','/var/lib/mysql')],'mariadb:11'))
        self.assertIn('Database data, required. Move it to a local disk',checks['Network folders']['message'])
    def test_other_disks_docknest_cannot_copy_are_not_called_network_folders(self):
        self.mounts=table('4 1 8:9 / /mnt/usb rw - exfat /dev/sdb1 rw');_,checks=self.ready(config(),container('web',[('/mnt/usb','/usb')]))
        self.assertNotIn('Network folders',checks);self.assertIn('/mnt/usb (exfat)',checks['Folders that need a choice']['message'])
    def test_suggestions(self):
        for path,kind,expected in (('/srv/app/cache','ext4','temporary'),('/var/tmp/x','ext4','temporary'),('/srv/app','ext4','include'),('/x','tmpfs','temporary'),('/x','fuse.rclone','external')):
            self.assertEqual(helper.suggested_choice(path,kind,kind not in helper.LOCAL_FILESYSTEMS),expected,path)
    def test_the_folder_list_needs_no_saved_app(self):
        self.mounts=table(nfs());self.stale=['/mnt/media'];web=container('web',[('/srv/app','/data'),('/mnt/media','/media')]);db=container('db',[('/srv/db','/var/lib/mysql')],'mysql:8')
        with self.server(web,db),patch('helper.emit') as emit,patch('helper.configuration_paths',return_value={'composeFiles':['/srv/app/compose.yaml'],'configFiles':[]}):helper.list_folders({'containers':['web','db']})
        found={i['source']:i for i in emit.call_args.kwargs['result']['folders']}
        self.assertEqual({k:(v['choice'],v['reason']) for k,v in found.items()},{'/srv/app':('include','Compose or configuration files, required'),'/mnt/media':(None,None),'/srv/db':('include','Database data, required')})
        for names in (None,[],['-x'],['a']*31):
            with self.assertRaisesRegex(ValueError,'Name 1 to 30'):helper.list_folders({'containers':names})

class Manifests(unittest.TestCase):
    def manifest(self,*items,mounts=()):
        return {'excludedPaths':list(items),'containers':[{'Id':'id-web','Name':'/web','Mounts':[{'Type':'bind','Source':s,'Destination':d,'RW':True} for s,d in mounts]}]}

class ManifestTests(Manifests):
    def test_records_state_the_mode_and_what_an_older_version_must_refuse(self):
        web=container('web',[('/srv/cache','/cache'),('/mnt/media','/media')])
        cfg=config(whole('/mnt/media'),whole('/srv/cache','temporary','ext4',[('web','/cache')]))
        with patch('helper.probe_folder',side_effect=lambda path:{'type':'folder','uid':33,'gid':44,'mode':0o750}):external,temporary=helper.exclusion_records(cfg,[web])
        self.assertEqual((external['mode'],external['requiredForRestore'],external['folder']),('external',True,{'type':'folder'}))
        self.assertEqual((temporary['mode'],temporary['requiredForRestore'],temporary['folder']),('temporary',False,{'type':'folder','uid':33,'gid':44,'mode':0o750}))
        self.assertNotIn('requiredForRestore',cfg['mountExclusions'][0])
        for user,expected in (('',(0,0,0o755)),('1000:100',(1000,100,0o755)),('node',(0,0,0o1777))):
            app={**web,'Config':{'Image':'x','User':user}}
            with patch('helper.probe_folder',return_value={'type':'timeout'}):record=helper.exclusion_records(cfg,[app])[1]['folder']
            self.assertEqual((record['uid'],record['gid'],record['mode']),expected,user)
    def test_a_probe_of_storage_that_does_not_answer_is_bounded(self):
        process=Mock();process.communicate.side_effect=helper.subprocess.TimeoutExpired('stat',5)
        with patch('helper.subprocess.Popen',return_value=process):self.assertEqual(helper.probe_folder('/mnt/media'),{'type':'timeout'})
        process.kill.assert_called_once();process.wait.assert_not_called()
    def test_only_the_archive_of_a_left_out_folder_may_be_absent(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d)
            for name in ('images.tar','mount-0-0.tar'):(root/name).write_bytes(b'x')
            manifest=self.manifest(whole('/mnt/media'),mounts=[('/srv/app','/data'),('/mnt/media','/media')]);manifest['artifacts']=helper.artifact_inventory(root)
            self.assertTrue(helper.verify_artifacts(root,manifest))
            with self.assertRaisesRegex(ValueError,'does not cover'):helper.verify_artifacts(root,{**manifest,'excludedPaths':[]})
    def test_the_run_definition_never_makes_an_empty_folder_for_external_storage(self):
        web=container('web',[('/mnt/media','/media'),('/srv/cache','/cache')]);web['Mounts'].append(volume('films','/films'))
        text=helper.run_definition([web],['sha256:s'],{'/mnt/media':'external','/srv/cache':'temporary',web['Mounts'][2]['Source']:'external'})['run-definition/compose.yaml']
        self.assertEqual((text.count('"create_host_path": false'),text.count('"create_host_path": true'),text.count('"external": true')),(1,1,1),text)
        self.assertNotIn('create_host_path',helper.run_definition([web],['sha256:s'])['run-definition/compose.yaml'])

class RestoreTests(Manifests):
    def attach(self,manifest,*references,readonly=True,empty=False,probe=None,**extra):
        root='/var/lib/docker-backup-manager/external-restore'
        mounts=helper.mount_table('\n'.join([ROOT_LINE,'9 1 0:60 / %s %s - nfs4 storage:/x rw'%(root,'ro' if readonly else 'rw')]))
        with patch('helper.mount_table',return_value=mounts),patch('helper.probe_folder',return_value=probe),patch('helper.folder_empty',return_value=empty),patch.object(pathlib.Path,'resolve',lambda self:self),patch.object(pathlib.Path,'is_dir',lambda self:True),patch.object(pathlib.Path,'stat',lambda self,**_:types.SimpleNamespace(st_dev=1,st_ino=2)):
            return helper.external_restore_plan(manifest,[{'capturedPath':c,'source':root+'/'+s} for c,s in references],**extra)
    def test_missing_external_storage_is_refused_by_name(self):
        manifest=self.manifest(whole('/mnt/media'),mounts=[('/mnt/media','/media')])
        with self.assertRaisesRegex(ValueError,'External storage is not connected: /mnt/media'):self.attach(manifest)
        with self.assertRaisesRegex(ValueError,'already be mounted read-only'):self.attach(manifest,('/mnt/media','1'),readonly=False)
        with self.assertRaisesRegex(ValueError,'does not answer'):self.attach(manifest,('/mnt/media','1'),probe={'type':'timeout'})
    def test_external_storage_attaches_read_only_wherever_the_app_used_it(self):
        manifest=self.manifest(whole('/srv/app/media'),mounts=[('/srv/app','/data'),('/srv/app/media','/media')])
        plan=self.attach(manifest,('/srv/app/media','1'))
        self.assertEqual([d['destination'] for d in plan['references'][0]['destinations']],['/media','/data/media']);self.assertTrue(plan['references'][0]['readOnly']);self.assertFalse(plan['references'][0]['empty'])
        same=self.manifest(whole('/srv/app/media'),mounts=[('/srv/app','/data'),('/srv/app/media','/data/media')])
        self.assertEqual([d['destination'] for d in self.attach(same,('/srv/app/media','1'))['references'][0]['destinations']],['/data/media'])
    def test_empty_storage_is_reported_and_does_not_change_the_identity(self):
        manifest=self.manifest(whole('/mnt/media'),mounts=[('/mnt/media','/media')])
        empty,full=self.attach(manifest,('/mnt/media','1'),empty=True),self.attach(manifest,('/mnt/media','1'))
        self.assertTrue(empty['references'][0]['empty']);self.assertEqual(empty['fingerprint'],full['fingerprint'])
    def test_temporary_folders_cannot_be_attached_and_need_nothing(self):
        manifest=self.manifest(whole('/srv/cache','temporary','ext4'),mounts=[('/srv/cache','/cache')])
        self.assertEqual(self.attach(manifest)['references'],[])
        with self.assertRaisesRegex(ValueError,'temporary data'):self.attach(manifest,('/srv/cache','1'))
    def test_temporary_folders_start_empty_and_external_ones_are_never_made_up(self):
        items=[whole('/srv/cache','temporary','ext4',folder={'type':'folder','uid':0,'gid':0,'mode':0o750}),whole('/srv/app/tmp','temporary','ext4'),whole('/srv/marker','temporary','ext4',folder={'type':'file','uid':0,'gid':0,'mode':0o640}),whole('/mnt/media'),whole('/srv/app/media')]
        manifest=self.manifest(*items,mounts=[(i['source'],'/d%d'%n) for n,i in enumerate(items)]+[('/srv/app','/data')])
        with tempfile.TemporaryDirectory() as d,patch('helper.os.chown',create=True) as chown:
            root=pathlib.Path(d);app=root/'data-0-5'/'app';app.mkdir(parents=True);sources={('bind','/srv/app'):app}
            nested=helper.place_left_out(manifest,sources,root)
            self.assertEqual(set(sources),{('bind',s) for s in ('/srv/app','/srv/cache','/srv/app/tmp','/srv/marker')})
            self.assertEqual(nested,[app/'tmp']);self.assertTrue(sources[('bind','/srv/marker')].is_file());self.assertEqual(list(sources[('bind','/srv/cache')].iterdir()),[])
            self.assertTrue((app/'media').is_dir());self.assertEqual(chown.call_count,3)
            (root/'again').mkdir()
            with self.assertRaisesRegex(ValueError,'holds data at the temporary folder'):helper.place_left_out(manifest,{('bind','/srv/app'):app},root/'again')
    def test_a_link_in_the_restored_parent_is_not_followed(self):
        manifest=self.manifest(whole('/srv/app/a/tmp','temporary','ext4'),mounts=[('/srv/app/a/tmp','/t'),('/srv/app','/data')])
        with tempfile.TemporaryDirectory() as d:
            app=pathlib.Path(d)/'app';app.mkdir();(app/'a').write_text('not a folder')
            with self.assertRaisesRegex(ValueError,'is a link or a file now'):helper.place_left_out(manifest,{('bind','/srv/app'):app},d)
    def test_a_move_refuses_external_storage_before_it_makes_anything(self):
        manifest={**self.manifest(whole('/mnt/media'),mounts=[('/mnt/media','/media')]),'architecture':'x86_64'}
        with patch('helper.docker') as docker,patch('helper.journal_resource') as journal:
            with self.assertRaisesRegex(ValueError,'external storage that a move cannot connect: /mnt/media'):helper.deploy_unpacked({},'m','test',None,None,None,manifest)
        docker.assert_not_called();journal.assert_not_called()

class CaptureTests(test_incremental.CaptureHarness):
    def choose(self,mode,source,**kwargs):
        choice=whole(source,mode,'ext4',[('app0','/data1')])
        with patch('helper.mount_table',return_value=table()),patch('helper.folder_forms',side_effect=lambda path,_:[path]),patch('helper.probe_folder',return_value={'type':'folder','uid':5,'gid':6,'mode':0o755}):
            return self.capture(kwargs.pop('containers'),kwargs.pop('incremental',None),exclusions={source:[source]},choices=[choice],**kwargs)
    def test_a_left_out_folder_is_never_sized_or_archived_and_stays_in_the_manifest(self):
        app,media=self.sources('app','media');containers=self.containers([[app,media]])
        for job,mode in enumerate(('external','temporary'),1):
            with self.subTest(mode=mode):
                self.calls.clear();manifest=self.choose(mode,media,containers=containers,job=job)
                self.assertEqual([call for call in self.calls if 'media' in call or any(str(part).endswith('media') for part in call)],[])
                self.assertIn('mount-0-0.tar',self.payload_names());self.assertNotIn('mount-0-1.tar',self.payload_names());self.assertNotIn('mount-0-1.tar',manifest['artifacts'])
                self.assertEqual([m['Source'] for m in manifest['containers'][0]['Mounts']],[app,media])
                record,=manifest['excludedPaths'];self.assertEqual((record['mode'],record['requiredForRestore'],record['path']),(mode,mode=='external',media))
                self.assertIn('# Folders left out as a whole',(self.root/'restore-guide.md').read_text());self.assertEqual(manifest['automaticRestore'],'accepted')
    def test_a_changed_choice_starts_a_new_chain(self):
        app,media=self.sources('app','media');containers=self.containers([[app,media]])
        full=self.capture(containers,self.full_request(),job=1);self.commit(1)
        manifest=self.choose('external',media,containers=containers,incremental=self.increment_request(full['snapshots']),job=2)
        self.assertEqual((manifest['backupKind'],manifest['fallback']),('full',{'reason':'mount-set-changed'}))
        self.assertNotIn('incremental',manifest['containers'][0]['Mounts'][1]);self.assertEqual(set(manifest['snapshots']),{helper.snapshot_key(app)});self.commit(2)
        again=self.choose('external',media,containers=containers,incremental=self.increment_request(manifest['snapshots']),job=3)
        self.assertEqual(again['backupKind'],'incremental')
        prints={helper.chain_fingerprint({'mountExclusions':[whole(media,mode)]} if mode else {},containers,{media:[media]} if mode else {}) for mode in (None,'external','temporary')}
        self.assertEqual(len(prints),3)

class IsolatedCopyTests(unittest.TestCase):
    def manifest(self,*modes):
        manifest=test_moves.fixture_manifest();web=manifest['containers'][0];web['HostConfig']['PortBindings']={}
        web['Mounts']=[{'Type':'bind','Source':s,'Destination':d,'RW':True} for s,d in (('/srv/app','/data'),('/mnt/media','/media'),('/srv/cache','/cache'))]
        choices=[whole('/mnt/media'),whole('/srv/cache','temporary','ext4',[('web','/cache')],folder={'type':'folder','uid':0,'gid':0,'mode':0o755})]
        return {**manifest,'containers':[web],'snapshotImages':['sha256:aaa'],'backupPlan':{'services':[],'restartOrder':['c0']},'excludedPaths':[c for c in choices if c['mode'] in modes]}
    def test_the_copy_gets_external_storage_read_only_and_an_empty_temporary_folder(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=pathlib.Path(temporary)/test_moves.JOB;root.mkdir();(root/'payload.tar.gz').write_bytes(b'payload')
            host=test_moves.FakeHost(temporary,self.manifest('external','temporary'))
            external={'references':[{'capturedPath':'/mnt/media','source':'/var/lib/docker-backup-manager/external-restore/1','destinations':[{'container':'c0','destination':'/media'}],'readOnly':True}],'fingerprint':'x'}
            with contextlib.ExitStack() as stack:
                for item in [*host.patches(),patch('helper.owned_job_root',return_value=root),patch('helper.shutil.disk_usage',return_value=types.SimpleNamespace(free=10**15)),patch('helper.external_restore_plan',return_value=external),patch('helper.os.chown',create=True)]:stack.enter_context(item)
                helper.restore({'job':test_moves.JOB,'plaintextChecksum':hashlib.sha256(b'payload').hexdigest()})
            create=next(c for c in host.calls if c[0]=='create');mounts=[value for flag,value in zip(create,create[1:]) if flag=='--mount']
            self.assertEqual(len(mounts),3);self.assertEqual([m for m in mounts if 'dst=/media' in m],['type=bind,src=/var/lib/docker-backup-manager/external-restore/1,dst=/media,readonly'])
            cache=next(m for m in mounts if 'dst=/cache' in m).split('src=')[1].split(',dst')[0]
            self.assertTrue(pathlib.Path(cache).is_relative_to(root));self.assertEqual(list(pathlib.Path(cache).iterdir()),[])
    def test_the_copy_is_refused_without_the_external_storage_before_anything_is_made(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=pathlib.Path(temporary)/test_moves.JOB;root.mkdir();(root/'payload.tar.gz').write_bytes(b'payload');host=test_moves.FakeHost(temporary,self.manifest('external'))
            with contextlib.ExitStack() as stack:
                for item in [*host.patches(),patch('helper.owned_job_root',return_value=root)]:stack.enter_context(item)
                with self.assertRaisesRegex(ValueError,'External storage is not connected: /mnt/media'):helper.restore({'job':test_moves.JOB,'plaintextChecksum':hashlib.sha256(b'payload').hexdigest()})
            self.assertEqual(host.calls,[])

@unittest.skipUnless(os.name=='posix','Moves place folders at absolute POSIX paths')
class MoveTests(unittest.TestCase):
    def deploy(self,temporary,manifest):
        base=pathlib.Path(temporary);root=base/'staging'/test_moves.JOB;root.mkdir(parents=True);(root/'payload.tar.gz').write_bytes(b'payload')
        host=test_moves.FakeHost(temporary,manifest)
        with contextlib.ExitStack() as stack:
            for item in [*host.patches(),patch('helper.owned_job_root',return_value=root),patch('helper.MOVES_ROOT',base/'moves'),patch('helper.shutil.disk_usage',return_value=types.SimpleNamespace(free=10**15)),patch('helper.shutil.which',return_value=None),patch('helper.move_root_allowed',return_value=True)]:stack.enter_context(item)
            helper.deploy_restore({'moveId':test_moves.MOVE,'job':test_moves.JOB,'mode':'test','plaintextChecksum':hashlib.sha256(b'payload').hexdigest(),'portMap':[{'from':8080,'to':8081,'containerPort':8080,'protocol':'tcp'}],'networks':[{'name':'shop_default','driver':'bridge','labels':{'com.docker.compose.project':'shop'}}],'envRewrite':{'keys':[],'from':[],'to':''}})
        return host,base
    def manifest(self,temporary,mode):
        manifest=test_moves.fixture_manifest();cache=str(pathlib.Path(temporary)/'srv'/'cache')
        for c in manifest['containers']:c['Mounts'][1]['Source']=str(pathlib.Path(temporary)/'srv'/'shop'/'config.txt')
        volume=manifest['containers'][0]['Mounts'][0];manifest['containers'][0]['Mounts'].append({'Type':'bind','Source':cache,'Destination':'/cache','RW':True})
        folder={'type':'folder','uid':os.getuid(),'gid':os.getgid(),'mode':0o750} if mode=='temporary' else None
        manifest['excludedPaths']=[{**whole(source,mode,'ext4',[('web',destination)]),**({'folder':folder} if folder else {})} for source,destination in ((cache,'/cache'),(volume['Source'],'/data'))]
        return manifest,cache,volume
    def test_temporary_folders_and_volumes_start_empty_on_the_new_server(self):
        with tempfile.TemporaryDirectory() as temporary:
            manifest,cache,volume=self.manifest(temporary,'temporary');host,base=self.deploy(temporary,manifest)
            self.assertEqual(list(pathlib.Path(cache).iterdir()),[]);self.assertEqual(stat.S_IMODE(os.stat(cache).st_mode),0o750)
            self.assertEqual(list((base/'volumes'/volume['Name']/'_data').iterdir()),[]);self.assertTrue((base/'volumes'/'shop_data1'/'_data'/'entry').exists())
    def test_external_storage_stops_the_move_before_anything_is_made(self):
        with tempfile.TemporaryDirectory() as temporary:
            manifest,cache,_=self.manifest(temporary,'external')
            with self.assertRaisesRegex(ValueError,'xternal storage'):self.deploy(temporary,manifest)
            self.assertFalse(os.path.exists(cache));self.assertFalse((pathlib.Path(temporary)/'volumes').exists())

@unittest.skipUnless(os.name=='posix','Linux only: the helper syncs folders as it does on the server')
class RestoreTestTests(unittest.TestCase):
    def test_a_restore_test_starts_temporary_folders_empty(self):
        manifest=test_restore_tests.manifest();web=manifest['containers'][0];web['Mounts'].append({'Type':'bind','Source':'/srv/cache','Destination':'/cache','RW':True})
        manifest['excludedPaths']=[whole('/srv/cache','temporary','ext4',[('web','/cache')],folder={'type':'folder','uid':os.getuid(),'gid':os.getgid(),'mode':0o750})]
        with tempfile.TemporaryDirectory() as temporary,test_restore_tests.Sandbox(temporary,manifest) as box:
            box.prepare();result=box.restore();self.assertEqual(result['outcome'],'ok',result)
            [(_,created)]=box.docker.containers.items();mounts=[value for flag,value in zip(created['args'],created['args'][1:]) if flag=='--mount']
            cache=next(m for m in mounts if 'dst=/cache' in m).split('src=')[1].split(',dst')[0]
            self.assertEqual(len(mounts),2);self.assertEqual(list(pathlib.Path(cache).iterdir()),[]);self.assertEqual(stat.S_IMODE(os.stat(cache).st_mode),0o750)

@unittest.skipUnless(os.name=='posix','Offline chain restores run on Linux')
class OfflineRestoreTests(unittest.TestCase):
    def test_an_offline_restore_names_external_storage_and_makes_temporary_folders(self):
        folder={'type':'folder','uid':os.getuid(),'gid':os.getgid(),'mode':0o750}
        manifest={'chain':{'id':'chain-a'},'containers':[{'Name':'/app','Mounts':[{'Type':'bind','Source':s,'Destination':d} for s,d in (('/mnt/media','/media'),('/srv/data','/data'),('/srv/cache','/cache'))]}],
            'excludedPaths':[whole('/mnt/media'),whole('/srv/cache','temporary','ext4',folder=folder)]}
        def unpack(req,root,payloads):root.mkdir(parents=True);return root,manifest,True
        def extract(unpacked,i,j,m,sources,output):
            place=pathlib.Path(output)/('data-%d-%d'%(i,j))/'data';place.mkdir(parents=True);(place/'a').write_text('a');sources[(m['Type'],m['Source'])]=place;return place
        with tempfile.TemporaryDirectory() as temporary:
            kit=pathlib.Path(temporary)/'kit';kit.mkdir();(kit/'01-backup-0.tar.gz').write_bytes(b'x');output=pathlib.Path(temporary)/'restored';stream=io.StringIO()
            (kit/'CHAIN.json').write_text(json.dumps({'packages':[{'file':'01-backup-0.tar.gz','backupId':'backup-0','sha256':'a'*64}]}))
            with patch('helper.unpack_chain',side_effect=unpack),patch('helper.extract_mount',side_effect=extract),patch('helper.mount_bytes',return_value=0),patch('helper.image_archives',return_value=[]),patch('helper.shutil.disk_usage',return_value=types.SimpleNamespace(free=10**15)),patch('helper.EVENT_STREAM',stream):helper.restore_chain_offline(str(kit),str(output))
            media,data,cache=json.loads(stream.getvalue().strip().splitlines()[-1])['result']['mounts']
            self.assertEqual(media,{'container':'/app','type':'bind','destination':'/media','path':None,'external':'/mnt/media'})
            self.assertTrue((pathlib.Path(data['path'])/'a').exists());self.assertNotIn('external',data)
            self.assertEqual(list(pathlib.Path(cache['path']).iterdir()),[]);self.assertEqual(stat.S_IMODE(os.stat(cache['path']).st_mode),0o750)

class KeyTests(unittest.TestCase):
    def test_key_scans_skip_left_out_folders(self):
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d).as_posix();source=base if base.startswith('/') else None
            rules=[{'kind':'env','name':'APP_KEY'}];mounts=[{'Name':'/web','Mounts':[{'Type':'bind','Source':'/mnt/media','Destination':'/m'}]}]
            with patch('helper.protected_mount',side_effect=AssertionError):self.assertEqual(helper.mount_key_files(rules,mounts,[],{'/mnt/media':{}}),[])

class GapTests(unittest.TestCase):
    def test_external_folders_are_not_said_to_be_copied(self):
        web={**container('web',[('/mnt/media','/media'),('/srv/cache','/cache')]),'Config':{'Image':'x','Labels':{}}}
        with patch('helper.mount_table',return_value=table(nfs())),patch('helper.project_roots',return_value=['/opt/web']):
            scan=helper.RestoreGapScan(config(whole('/mnt/media'),whole('/srv/cache','temporary','ext4')),[web]);helper.bind_gaps(scan)
        found=scan.report()['findings'];self.assertEqual(len(found),1);self.assertIn('external storage that backups do not copy',found[0]['message'])

if __name__=='__main__':unittest.main()
