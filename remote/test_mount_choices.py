import collections,contextlib,hashlib,io,json,os,pathlib,posixpath,shutil,stat,subprocess,sys,tarfile,tempfile,types,unittest
from unittest.mock import Mock,patch
import helper_path
import helper
import test_incremental,test_move_cleanup,test_moves,test_restore_tests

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
    def setUp(self):self.touched=[];self.mounts=table();self.stale=[];self.others=[];self.volumes={};self.links={};self.probes={};self.asked=[];self.awake=None;self.unwakeable=False
    def guard(self,path):
        path=str(path).replace('\\','/')
        if any(helper.within(path,root) for root in self.stale):
            self.touched.append(path);raise Touched(path)
        return path
    def probe(self,paths,seconds=helper.PROBE_SECONDS,wake=False):
        paths=[str(path) for path in paths];self.asked.append((paths,seconds,wake))
        if wake and self.awake:self.mounts=self.awake
        if wake and self.unwakeable is not False:return dict.fromkeys(paths,self.unwakeable)
        return {path:self.probes.get(path,{'type':'folder','uid':0,'gid':0,'mode':0o755}) for path in paths}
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
        with patch.multiple('helper',docker=Mock(side_effect=docker),inspect=Mock(side_effect=inspect),mount_table=Mock(side_effect=lambda text=None:self.mounts),running_processes=Mock(return_value=set()),probe_folders=Mock(side_effect=self.probe)),\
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
            self.refused(config(whole('/srv/db',filesystem='ext4',destinations=[('db',db['Mounts'][0]['Destination'])]),containers=['id-web','id-db'],**extra),'Used by a database, required',local,db)
            shared=container('web',[('/srv','/all')])
            self.refused(config(whole('/srv',filesystem='ext4',destinations=[('web','/all')]),containers=['id-web','id-db'],**extra),'Used by a database, required',shared,db)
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
    def listed(self,cfg,*containers):
        with self.server(*containers),patch('helper.emit') as emit,patch('helper.configuration_paths',return_value={'composeFiles':[],'configFiles':[]}):helper.list_folders({'containers':['web'],'config':cfg})
        return {row['source']:row for row in emit.call_args.kwargs['result']['folders']}
    def capture(self,cfg,*containers):
        with self.server(*containers):
            try:helper.capture({'config':cfg,'job':test_moves.JOB,'planFingerprint':'other'})
            except ValueError as error:return None if str(error).startswith('Backup plan changed') else str(error)
    WAITING='5 1 0:9 / /mnt/usb rw - autofs systemd-1 rw';DISK='6 5 8:9 / /mnt/usb rw - ext4 /dev/sdz rw';SHARE='6 5 0:7 / /mnt/usb rw - nfs4 storage:/x rw'
    def test_a_left_out_local_disk_that_mounts_on_demand_is_the_same_disk_while_it_sleeps(self):
        asleep,mounted,share=table(self.WAITING),table(self.WAITING,self.DISK),table(self.WAITING,self.SHARE);web=container('web',[('/srv/app','/data'),('/mnt/usb','/media')])
        self.mounts,self.awake=asleep,mounted;row=self.listed({},web)['/mnt/usb'];self.assertEqual((row['confirm']['filesystem'],row['canExclude']),('ext4',True))
        for mode in ('external','temporary'):
            cfg=config({**whole('/mnt/usb',mode),'confirmed':row['confirm']})
            for mounts in (asleep,mounted):
                self.mounts=mounts;self.assertIsNone(self.capture(cfg,web));self.mounts=mounts;self.assertTrue(self.ready(cfg,web)[1]['Folders left out of backups']['ok']);self.mounts=mounts;self.assertIsNone(self.listed(cfg,web)['/mnt/usb']['changed'])
            for before,after,text in ((asleep,None,'was ext4 and is now autofs'),(asleep,share,'was ext4 and is now autofs'),(share,None,'was ext4 and is now autofs')):
                self.mounts,self.awake=before,after;self.assertIn(text,self.capture(cfg,web));self.mounts=before;self.assertIn(text,self.ready(cfg,web)[1]['Folders left out of backups']['message']);self.awake=mounted
    def test_a_choice_for_a_network_share_on_demand_is_asked_again_when_it_becomes_a_local_disk(self):
        web=container('web',[('/srv/app','/data'),('/mnt/usb','/media')]);self.mounts=table(self.WAITING,self.SHARE);row=self.listed({},web)['/mnt/usb'];cfg=config({**whole('/mnt/usb'),'confirmed':row['confirm']});self.assertIsNone(self.capture(cfg,web))
        for mounts in (table(self.WAITING,self.DISK),table()):
            self.mounts=mounts;self.assertIn('was autofs and is now ext4',self.capture(cfg,web));self.assertIn('was autofs and is now ext4',self.ready(cfg,web)[1]['Folders left out of backups']['message'])
            row=self.listed(cfg,web)['/mnt/usb'];self.assertIn('was autofs and is now ext4',row['changed']);self.assertEqual(row['confirm']['filesystem'],'ext4')
    def test_an_included_disk_that_mounts_on_demand_is_refused_before_anything_stops(self):
        web=container('web',[('/srv/app','/data'),('/mnt/usb','/media')]);asleep,mounted=table(self.WAITING),table(self.WAITING,self.DISK)
        for mounts in (asleep,mounted):
            self.awake=mounted;self.mounts=mounts;self.assertRegex(self.capture(config(),web),'/mnt/usb is on a disk that mounts on demand.*Mount the disk permanently.*External storage or Temporary data')
            self.mounts=mounts
            with self.assertRaisesRegex(ValueError,'mounts on demand'):self.plan(config(),web)
            self.mounts=mounts;result,checks=self.ready(config(),web);self.assertFalse(result['ready']);self.assertIn('/mnt/usb is on a disk that mounts on demand',checks['Folders that need a choice']['message']);self.assertTrue(checks['Containers and configuration files']['ok'])
            self.mounts=mounts;row=self.listed({},web)['/mnt/usb'];self.assertEqual((row['choice'],row['canInclude'],row['canExclude'],row['network'],row['filesystem']),(None,False,True,False,'ext4'))
        self.mounts=mounted;database=container('web',[('/mnt/usb','/var/lib/mysql')],'mysql:8');self.assertRegex(self.ready(config(),database)[1]['Folders that need a choice']['message'],'Mount the disk permanently[.]$')
        self.mounts=table(self.WAITING,self.DISK)
        with patch('helper.pathlib.Path.is_absolute',return_value=True),patch('helper.pathlib.Path.is_file',return_value=True),patch('helper.pathlib.Path.is_symlink',return_value=False),self.assertRaisesRegex(ValueError,'/mnt/usb/compose.yaml is on a disk that mounts on demand'):self.plan(config(composeFiles=['/mnt/usb/compose.yaml']),container('web',[('/srv/app','/data')]))
    def test_a_permanent_disk_below_a_folder_that_mounts_on_demand_stays_included(self):
        self.mounts=table('5 1 0:9 / /mnt rw - autofs systemd-1 rw',self.DISK);self.assertEqual(self.plan(config(),container('web',[('/mnt/usb','/media')]))['sources'][0]['filesystem'],'ext4')
    def test_storage_is_only_woken_where_it_mounts_on_demand(self):
        web=container('web',[('/srv/app','/data'),('/mnt/media','/media')]);self.mounts=table('5 1 0:9 / /proc/sys/fs/binfmt_misc rw - autofs systemd-1 rw',nfs());self.plan(config(whole('/mnt/media')),web)
        self.assertEqual(self.asked,[])

class HostFolderTests(unittest.TestCase):
    def tearDown(self):helper.use_host_folders({})
    def inside(self,text):
        real=pathlib.Path.read_bytes
        return patch.object(pathlib.Path,'read_bytes',lambda path:text.encode() if path.name=='mountinfo' else real(path))
    def test_a_folder_outside_the_helper_runtime_is_described_by_the_server(self):
        inside='1 0 0:30 / / rw - overlay overlay rw\n2 1 8:1 /apps /srv/app rw - ext4 /dev/sda1 rw'
        given={'mountinfo':'\n'.join([ROOT_LINE,nfs('/data/media'),NFS_LINE.replace('2 1','3 1')%'/mnt/dead']),'folders':[{'source':'/mnt/media','real':'/data/media','stat':'directory|33|44|2775'},{'source':'/mnt/dead','silent':True},{'source':'../x'},None]}
        with self.inside(inside),patch('helper.subprocess.Popen',side_effect=Touched):
            self.assertEqual(len(helper.mount_table()),2);helper.use_host_folders({'hostFolders':given});mounts=helper.mount_table()
            self.assertEqual([helper.folder_kind(path,mounts) for path in ('/mnt/media','/mnt/dead','/srv/app')],['nfs4','nfs4','ext4'])
            self.assertEqual(helper.folder_forms('/mnt/media',mounts),['/mnt/media','/data/media'])
            self.assertEqual(helper.probe_folders(['/mnt/media','/mnt/dead']),{'/mnt/media':{'type':'folder','uid':33,'gid':44,'mode':0o2775},'/mnt/dead':{'type':'timeout'}})
            helper.use_host_folders({});self.assertEqual(len(helper.mount_table()),2)
            with self.assertRaises(ValueError):helper.use_host_folders({'hostFolders':{'mountinfo':'','folders':[]}})
    def test_unusual_spaces_in_a_mount_path_do_not_shift_the_fields(self):
        for path in ('/mnt/a\u00a0b','/mnt/a\u2028b','/mnt/a\x0bb','/mnt/a\u3000b'):
            with self.subTest(path=path),self.inside('\n'.join([ROOT_LINE,nfs(path)])):
                helper.use_host_folders({});self.assertEqual([(m['path'],m['filesystem'],m['parent']) for m in helper.mount_table()],[('/','ext4','0'),(path,'nfs4','1')])
                self.assertEqual([(m['path'],m['id'],m['parent']) for m in helper.mount_details()],[('/','1','0'),(path,'2','1')])
                helper.use_host_folders({'hostFolders':{'mountinfo':'\n'.join([ROOT_LINE,nfs(path)]),'folders':[{'source':path,'real':path,'stat':'directory|0|0|755'}]}});self.assertEqual(helper.folder_kind(path,helper.mount_table()),'nfs4')
    def test_storage_the_server_describes_keeps_old_data_on_it(self):
        with self.inside(ROOT_LINE):
            self.assertTrue(helper.local_only('/mnt/media/films',helper.mount_table()))
            helper.use_host_folders({'hostFolders':{'mountinfo':'\n'.join([ROOT_LINE,nfs()]),'folders':[{'source':'/mnt/media','real':'/mnt/media','silent':True}]}});mounts=helper.mount_table()
            self.assertFalse(helper.local_only('/mnt/media/films',mounts));self.assertEqual(helper.mounts_at('/mnt',mounts),['/mnt/media'])

    def test_the_first_choice_on_a_nas_is_not_called_changed_by_the_next_backup(self):
        inside='1 0 0:30 / / rw - overlay overlay rw\n2 1 0:50 / /mnt/tank/media rw - nfs4 n:/x rw';films=volume('films','/films')
        host='\n'.join([ROOT_LINE,'4 1 0:40 / /mnt/tank/media rw - autofs a rw','5 4 0:50 / /mnt/tank/media rw - nfs4 n:/x rw'])
        web=container('web',[('/mnt/tank/media','/media')]);web['Mounts'].append(films);sources=['/mnt/tank/media',films['Source']]
        with self.inside(inside),patch('helper.os.readlink',side_effect=OSError),patch('helper.docker',return_value=b'[{"Driver":"local","Options":null}]'),patch('helper.inspect',return_value=[web]),patch('helper.emit') as emit,patch('helper.configuration_paths',return_value={}):
            facts={'hostFolders':{'mountinfo':host,'folders':[{'source':source,'real':source,'stat':'directory|0|0|755'} for source in sources]}}
            helper.use_host_folders(facts);helper.list_folders({'containers':['web']});rows={row['source']:row for row in emit.call_args.kwargs['result']['folders']}
            self.assertEqual([rows[source]['filesystem'] for source in sources],['autofs','ext4'])
            for source in sources:
                item={'source':source,'path':source,'mode':'external','reason':'x','confirmed':rows[source]['confirm']};helper.use_host_folders(facts);self.assertIsNone(helper.confirmation_problem(item,[web],helper.mount_table()))
    def test_databases_are_looked_for_where_the_helper_sees_the_folder(self):
        with patch('helper.uncopied_kind',return_value=None),patch('helper.os.scandir',side_effect=OSError) as look:
            helper.use_host_folders({'hostFolders':{'mountinfo':ROOT_LINE,'folders':[{'source':'/mnt/apps','real':'/mnt/tank/apps','stat':'directory|0|0|755'}]}});helper.sqlite_inside('/mnt/apps',table(),helper.sqlite_budget())
        self.assertEqual(look.call_args.args[0],'/mnt/apps')

class StorageTests(Harness):
    def test_storage_that_does_not_answer_stops_the_backup_before_the_app_is_stopped(self):
        self.mounts=table(nfs());web=container('web',[('/srv/app','/data'),('/mnt/media','/media')])
        for mode in ('external','temporary'):
            for probe,text in (({'type':'timeout'},'does not answer'),(None,'cannot be opened')):
                with self.subTest(mode=mode,probe=probe):
                    self.probes={'/mnt/media':probe};cfg=config(whole('/mnt/media',mode))
                    with self.server(web),patch('helper.create_staging_root',side_effect=Touched) as made,self.assertRaisesRegex(ValueError,'/mnt/media '+text):helper.capture({'config':cfg,'job':test_moves.JOB})
                    made.assert_not_called();result,checks=self.ready(cfg,web)
                    self.assertFalse(result['ready']);self.assertRegex(checks['Folders left out of backups']['message'],text)
    def test_a_backup_waits_longer_for_sleeping_storage_than_a_page_does(self):
        self.mounts=table(nfs());web=container('web',[('/srv/app','/data'),('/mnt/media','/media')]);cfg=config(whole('/mnt/media'))
        with self.server(web),self.assertRaisesRegex(ValueError,'Backup plan changed'):helper.capture({'config':cfg,'job':test_moves.JOB,'planFingerprint':'other'})
        (_,seconds,_),=self.asked;self.assertTrue(20<seconds<=30,seconds);self.assertEqual([key for key in cfg if key.startswith('_storage')],[])
        self.asked.clear();self.ready(cfg,web);self.assertEqual([seconds for _,seconds,_ in self.asked],[5])
    def test_storage_that_cannot_be_woken_stops_the_backup_and_is_a_problem_in_readiness(self):
        waiting='5 1 0:9 / /mnt/media rw - autofs systemd-1 rw';web=container('web',[('/srv/app','/data'),('/mnt/media','/media')])
        for mode in ('external','temporary'):
            for answer,text in (({'type':'timeout'},'/mnt/media does not answer'),(None,'/mnt/media cannot be opened')):
                with self.subTest(mode=mode,answer=answer):
                    self.mounts=table(waiting);self.unwakeable=answer;cfg=config(whole('/mnt/media',mode,'autofs'))
                    with self.server(web),patch('helper.create_staging_root',side_effect=Touched),self.assertRaisesRegex(ValueError,text):helper.capture({'config':cfg,'job':test_moves.JOB})
                    result,checks=self.ready(cfg,web);self.assertFalse(result['ready']);self.assertRegex(checks['Folders left out of backups']['message'],text)
    def test_waking_and_asking_share_one_limit(self):
        waiting='5 1 0:9 / /mnt/media rw - autofs systemd-1 rw';self.mounts=table(waiting);self.awake=table(waiting,nfs());web=container('web',[('/srv/app','/data'),('/mnt/media','/media')]);clock=[100.0]
        def slow(*args,**kwargs):clock[0]+=20;return self.probe(*args,**kwargs)
        with self.server(web),patch('helper.probe_folders',side_effect=slow),patch('helper.time.monotonic',side_effect=lambda:clock[0]),self.assertRaisesRegex(ValueError,'Backup plan changed'):helper.capture({'config':config(whole('/mnt/media',filesystem='autofs')),'job':test_moves.JOB,'planFingerprint':'other'})
        self.assertEqual([(seconds,wake) for _,seconds,wake in self.asked],[(30,True),(10,False)])
    def test_a_temporary_folder_that_was_cleaned_away_is_made_again(self):
        web=container('web',[('/srv/app','/data'),('/srv/cache','/cache')]);self.probes={'/srv/cache':None}
        cfg=config(whole('/srv/cache','temporary','ext4',[('web','/cache')]))
        with self.server(web):self.assertEqual(helper.answering_storage(cfg),{'/srv/cache':None})
        self.probes={'/srv/cache':{'type':'other'}}
        with self.server(web),self.assertRaisesRegex(ValueError,'not a folder or a file'):helper.answering_storage(cfg)

class StackedMountTests(Harness):
    LOCAL='2 1 8:2 / /srv/data rw - ext4 /dev/sdb1 rw'
    def test_the_mount_that_is_visible_decides_not_the_first_one_listed(self):
        web=container('web',[('/srv/data','/data')])
        share_over_disk=table(self.LOCAL,'7 2 0:50 / /srv/data rw - nfs4 storage:/export rw');disk_over_share=table('2 1 0:50 / /srv/data rw - nfs4 storage:/export rw','7 2 8:2 / /srv/data rw - ext4 /dev/sdb1 rw')
        for mounts in (share_over_disk,[share_over_disk[0],share_over_disk[2],share_over_disk[1]]):
            self.mounts=mounts
            with self.assertRaisesRegex(ValueError,r'/srv/data \(nfs4\)'):self.plan(config(),web)
            with self.server(web),self.assertRaisesRegex(ValueError,'Unsupported source filesystem: nfs4'):helper.classify_source('/srv/data',mounts)
            self.assertEqual(self.folders(config(),web)['/srv/data']['filesystem'],'nfs4')
        self.mounts=disk_over_share;self.assertEqual([(s['filesystem'],s['mountId']) for s in self.plan(config(),web)['sources']],[('ext4','7')])
        self.assertEqual((self.folders(config(),web)['/srv/data']['filesystem'],self.folders(config(),web)['/srv/data']['canInclude']),('ext4',True))
    def test_a_mount_hidden_below_a_newer_one_does_not_count(self):
        mounts=table('2 1 8:2 / /srv/data/inner rw - ext4 /dev/sdb1 rw','7 1 0:50 / /srv/data rw - nfs4 storage:/export rw')
        self.assertEqual(helper.visible_mount('/srv/data/inner/a',mounts)['filesystem'],'nfs4');self.assertEqual(helper.visible_mount('/srv/other',mounts)['path'],'/')
        self.assertIsNone(helper.visible_mount('relative',mounts))
    def test_a_table_without_mount_parents_uses_the_last_of_the_deepest_mounts(self):
        plain=[{k:v for k,v in m.items() if k!='parent'} for m in table(self.LOCAL,nfs('/srv/data'))]
        self.assertEqual(helper.visible_mount('/srv/data',plain)['filesystem'],'nfs4')
    def test_old_data_is_only_local_when_the_visible_mount_is_not_used_elsewhere(self):
        below='2 1 8:2 /below /srv/data rw - ext4 /dev/sdb1 rw';above='7 2 8:3 /above /srv/data rw - ext4 /dev/sdc1 rw'
        for order in ((below,above),(above,below)):
            self.assertTrue(helper.local_only('/srv/data/x',table(*order)))
            self.assertFalse(helper.local_only('/srv/data/x',table(*order,'8 1 8:3 /above/x /export rw - ext4 /dev/sdc1 rw')))
            self.assertFalse(helper.local_only('/srv/data/x',table(*order,'8 7 0:50 / /srv/data rw - nfs4 storage:/export rw')))
    def test_a_move_reads_the_visible_mount_of_the_new_server(self):
        details=helper.mount_details('\n'.join([ROOT_LINE,self.LOCAL,'7 2 0:50 / /srv/data ro - nfs4 storage:/export ro']))
        found=helper.covering_mount('/srv/data/x',details);self.assertEqual((found['filesystem'],'ro' in found['options']),('nfs4',True))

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
    def test_a_link_into_a_copied_folder_cannot_drop_data_that_nothing_names(self):
        self.links={'/srv/link':'/srv/app/media'};web=container('web',[('/srv/app','/data'),('/srv/link','/media')]);link=whole('/srv/link',filesystem='ext4')
        with self.assertRaisesRegex(ValueError,'/srv/link cannot be left out of backups: Link to /srv/app/media inside the folder /srv/app, which is included'):self.plan(config(link),web)
        item=self.folders(config(),web)['/srv/link'];self.assertFalse(item['canExclude']);self.assertIn('Link to /srv/app/media',item['reason'])
        _,checks=self.ready(config(link),web);self.assertIn('Link to /srv/app/media',checks['Folders left out of backups']['message'])
        named={'source':'/srv/app','path':'/srv/app/media','reason':'Kept elsewhere'}
        self.assertEqual(self.exclusions(config(link,named),web)['/srv/app'],['/srv/app/media'])
    def test_a_temporary_folder_cannot_hold_an_included_one(self):
        web=container('web',[('/srv/tmp','/t'),('/srv/tmp/keep','/keep')]);item=whole('/srv/tmp','temporary','ext4',[('web','/t')]);inner=whole('/srv/tmp/keep','temporary','ext4',[('web','/keep')])
        with self.assertRaisesRegex(ValueError,'It holds /srv/tmp/keep, which is included'):self.plan(config(item),web)
        _,checks=self.ready(config(item),web);self.assertIn('It holds /srv/tmp/keep',checks['Folders left out of backups']['message'])
        self.assertEqual(self.folders(config(),web)['/srv/tmp']['foldersInside'],['/srv/tmp/keep'])
        self.assertEqual(self.plan(config(item,inner),web)['sources'],[]);self.plan(config({**item,'mode':'external'}),web)
    def test_a_link_loop_in_a_copied_folder_does_not_stop_the_backup(self):
        self.links={'/srv/app/loop':'/srv/app/loop'}
        with self.server(container('web',[('/srv/app','/data')])):self.assertEqual(helper.follow_links('/srv/app/loop',self.mounts),'/srv/app/loop')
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
        self.assertIn('Used by a database, required. Move it to a local disk',checks['Network folders']['message'])
    def test_other_disks_docknest_cannot_copy_are_not_called_network_folders(self):
        self.mounts=table('4 1 8:9 / /mnt/usb rw - exfat /dev/sdb1 rw');_,checks=self.ready(config(),container('web',[('/mnt/usb','/usb')]))
        self.assertNotIn('Network folders',checks);self.assertIn('/mnt/usb (exfat)',checks['Folders that need a choice']['message'])
    def test_suggestions(self):
        for path,kind,expected in (('/srv/app/cache','ext4','temporary'),('/var/tmp/x','ext4','temporary'),('/srv/app','ext4','include'),('/x','tmpfs','temporary'),('/x','fuse.rclone','external')):
            self.assertEqual(helper.suggested_choice(path,kind,kind not in helper.LOCAL_FILESYSTEMS),expected,path)
    def test_an_undeclared_sqlite_file_in_a_left_out_folder_is_a_warning(self):
        self.mounts=table(nfs('/srv/share'));web=container('web',[('/srv/app','/data'),('/srv/share','/share')])
        with patch('helper.sqlite_inside',side_effect=lambda source,*_:source+'/app.db') as look:
            _,checks=self.ready(config(whole('/srv/app','temporary','ext4',[('web','/data')]),whole('/srv/share',destinations=[('web','/share')])),web);check=checks['SQLite databases in left-out folders']
            self.assertEqual((check['ok'],check['required']),(False,False));self.assertIn('/srv/app',check['message']);self.assertNotIn('app.db',json.dumps(self.ready(config(whole('/srv/app','temporary','ext4',[('web','/data')])),web)[0]),'every role reads this result')
            self.assertEqual({call.args[0] for call in look.call_args_list},{'/srv/app'},'network storage is never scanned')
            self.assertNotIn('SQLite databases in left-out folders',self.ready(config(whole('/srv/share',destinations=[('web','/share')])),web)[1])
    def test_the_look_for_sqlite_files_is_short_and_stays_on_the_disk(self):
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d).resolve();top=base.as_posix();budget=lambda **extra:{**helper.sqlite_budget(),**extra};mounts=table()
            with patch('helper.follow_links',side_effect=lambda path,_:path),patch('helper.uncopied_kind',side_effect=lambda source,_:None):
                look=lambda mounts=mounts,**extra:helper.sqlite_inside(top,mounts,budget(**extra))
                (base/'a'/'b'/'c').mkdir(parents=True);(base/'notes.db').write_text('not a database');(base/'a'/'b'/'c'/'deep.db').write_bytes(b'SQLite format 3\x00x');self.assertIsNone(look())
                (base/'a'/'b'/'app.sqlite3').write_bytes(b'SQLite format 3\x00x');self.assertEqual(look(),top+'/a/b/app.sqlite3')
                self.assertIsNone(look(entries=1));self.assertIsNone(look(until=0));self.assertIsNone(look([*mounts,{**mounts[0],'path':top+'/a'}]))
            with patch('helper.uncopied_kind',return_value='nfs4'),patch('helper.os.scandir',side_effect=Touched):self.assertIsNone(helper.sqlite_inside('/srv/share',mounts,budget()))
    def test_a_big_folder_does_not_hide_a_database_in_another_left_out_folder(self):
        files=['f%d'%i for i in range(helper.SQLITE_ENTRIES+100)];held={'/srv/files':files,'/srv/cache':files,'/srv/data':['app.db'],'/srv/other':['app.db']};looked=[]
        def scandir(path):
            looked.append(path);return contextlib.nullcontext(iter([types.SimpleNamespace(name=name,is_symlink=lambda:False,is_dir=lambda **_:False) for name in held[path]]))
        web=container('web',[(source,source) for source in held]);cfg=config(*(whole(source,'temporary','ext4',[('web',source)]) for source in ('/srv/cache','/srv/data')))
        with self.server(web),patch('helper.os.scandir',side_effect=scandir),patch('helper.sqlite_header',return_value=True):
            found=lambda **extra:{row['source'] for row in helper.mount_choices(cfg,[web],**extra) if row.get('sqliteFile')}
            self.assertEqual(found(left_out_only=True),{'/srv/data'});self.assertEqual(looked,['/srv/cache','/srv/data'],'readiness looks only at folders that are left out')
            looked.clear();self.assertEqual(found(),{'/srv/data','/srv/other'});self.assertEqual(looked,['/srv/cache','/srv/data','/srv/files','/srv/other'],'left-out folders come first')
    def test_the_folder_list_needs_no_saved_app(self):
        self.mounts=table(nfs());self.stale=['/mnt/media'];web=container('web',[('/srv/app','/data'),('/mnt/media','/media')]);db=container('db',[('/srv/db','/var/lib/mysql')],'mysql:8')
        with self.server(web,db),patch('helper.emit') as emit,patch('helper.configuration_paths',return_value={'composeFiles':['/srv/app/compose.yaml'],'configFiles':[]}):helper.list_folders({'containers':['web','db']})
        found={i['source']:i for i in emit.call_args.kwargs['result']['folders']}
        self.assertEqual({k:(v['choice'],v['reason']) for k,v in found.items()},{'/srv/app':('include','Compose or configuration files, required'),'/mnt/media':(None,None),'/srv/db':('include','Used by a database, required')})
        for names in (None,[],['-x'],['a']*31):
            with self.assertRaisesRegex(ValueError,'Name 1 to 30'):helper.list_folders({'containers':names})

class Manifests(unittest.TestCase):
    def manifest(self,*items,mounts=()):
        return {'excludedPaths':list(items),'containers':[{'Id':'id-web','Name':'/web','Mounts':[{'Type':'bind','Source':s,'Destination':d,'RW':True} for s,d in mounts]}]}

class ManifestTests(Manifests):
    def test_records_state_the_mode_and_what_an_older_version_must_refuse(self):
        web=container('web',[('/srv/cache','/cache'),('/mnt/media','/media')])
        cfg=config(whole('/mnt/media'),whole('/srv/cache','temporary','ext4',[('web','/cache')]))
        with patch('helper.probe_folders',side_effect=lambda paths:{path:{'type':'folder','uid':33,'gid':44,'mode':0o750} for path in paths}):external,temporary=helper.exclusion_records(cfg,[web])
        self.assertEqual((external['mode'],external['requiredForRestore'],external['folder']),('external',True,{'type':'folder'}))
        self.assertEqual((temporary['mode'],temporary['requiredForRestore'],temporary['folder']),('temporary',False,{'type':'folder','uid':33,'gid':44,'mode':0o750}))
        self.assertNotIn('requiredForRestore',cfg['mountExclusions'][0])
        for user,expected in (('',(0,0,0o755)),('1000:100',(1000,100,0o755)),('node',(0,0,0o1777))):
            app={**web,'Config':{'Image':'x','User':user}}
            with patch('helper.probe_folders',side_effect=lambda paths:dict.fromkeys(paths,{'type':'timeout'})):record=helper.exclusion_records(cfg,[app])[1]['folder']
            self.assertEqual((record['uid'],record['gid'],record['mode']),expected,user)
    def test_a_rootless_app_records_an_owner_that_a_restore_can_map(self):
        ids={'uid':1001,'gid':1002,'subuid':[100000,65536],'subgid':[200000,65536]};cfg=config(whole('/srv/cache','temporary','ext4',[('web','/cache')]));folder=lambda uid,gid:{'type':'folder','uid':uid,'gid':gid,'mode':0o750}
        cases=[('',None,(1001,1002)),('1000:100',None,(100999,200099)),('70000',None,(1001,1002)),('node',None,(1001,1002)),('',folder(1001,1002),(1001,1002)),('',folder(100999,200099),(100999,200099)),('',folder(0,0),(1001,1002)),('',folder(1003,200099),(1001,200099))]
        for user,found,expected in cases:
            app={**container('web',[('/srv/cache','/cache')]),'Config':{'Image':'x','User':user}}
            with self.subTest(user=user,found=found),patch('helper.current_runtime',return_value=types.SimpleNamespace(rootless=True)),patch('helper.host_id_map',return_value=ids):
                record=helper.exclusion_records(cfg,[app],{'/srv/cache':found})[0]['folder'];self.assertEqual((record['uid'],record['gid']),expected)
                self.assertEqual(record['mode'],found['mode'] if found else 0o1777 if user=='node' else 0o755)
                for kind in ('uid','gid'):self.assertGreater(helper.translate_id(record[kind],ids,{'uid':1005,'gid':1005,'subuid':[300000,65536],'subgid':[300000,65536]},kind),0)
    def test_a_podman_app_that_keeps_the_id_of_its_user_records_that_id(self):
        ids={'uid':1001,'gid':1002,'subuid':[100000,65536],'subgid':[200000,65536]};cfg=config(whole('/srv/cache','temporary','ext4',[('web','/cache')]))
        kept={'UsernsMode':'private','IDMappings':{'UidMap':['0:1:1001','1001:0:1','1002:1002:64535'],'GidMap':['0:1:1002','1002:0:1','1003:1003:64534']}};named={'UsernsMode':'private','IDMappings':{'UidMap':['0:1:33','33:0:1','34:34:65503'],'GidMap':['0:1:33','33:0:1','34:34:65503']}}
        automatic={'UsernsMode':'private','IDMappings':{'UidMap':['0:1:1024'],'GidMap':['0:1:1024']}}
        for host,user,expected in ((kept,'1001:1002',(1001,1002)),(kept,'1001',(1001,1002)),(kept,'',(1001,1002)),(kept,'0:0',(1001,1002)),(kept,'33:33',(100033,200033)),(kept,'999999',(1001,1002)),(named,'33:33',(1001,1002)),({'UsernsMode':'keep-id'},'1001:1002',(1001,1002)),(automatic,'5:0',(100005,200000)),({'UsernsMode':'','IDMappings':None},'1000:100',(100999,200099))):
            app={**container('web',[('/srv/cache','/cache')]),'Config':{'Image':'x','User':user},'HostConfig':host}
            with self.subTest(host=host,user=user),patch('helper.current_runtime',return_value=types.SimpleNamespace(rootless=True)),patch('helper.host_id_map',return_value=ids):
                record=helper.exclusion_records(cfg,[app],{'/srv/cache':None})[0]['folder'];self.assertEqual((record['uid'],record['gid']),expected)
    def test_a_probe_of_storage_that_does_not_answer_is_bounded(self):
        process=Mock();process.communicate.side_effect=helper.subprocess.TimeoutExpired('stat',5)
        with patch('helper.subprocess.Popen',return_value=process) as started,patch.object(helper.os,'killpg',create=True) as group:self.assertEqual(helper.probe_folder('/mnt/media'),{'type':'timeout'})
        self.assertEqual(group.call_args.args[0],process.pid);self.assertTrue(started.call_args.kwargs['start_new_session']);process.wait.assert_not_called()
    def test_a_probe_asks_the_storage_and_not_the_cache_of_the_kernel(self):
        process=Mock();process.communicate.return_value=(b'directory|0|0|755\n',None)
        with patch('helper.subprocess.Popen',return_value=process) as started:helper.probe_folder('/mnt/media')
        self.assertIn('--cached=never',' '.join(started.call_args.args[0]))
    @unittest.skipUnless(shutil.which('sh') and shutil.which('stat'),'needs a shell with stat')
    def test_a_probe_works_with_a_stat_that_cannot_skip_the_cache(self):
        with tempfile.TemporaryDirectory() as d:
            old=pathlib.Path(d)/'old';old.write_text('case "$*" in *--cached*)echo "unrecognized option" >&2;exit 1;;esac\necho "directory|1|2|755"\n')
            script=helper.FRESH_STAT.replace('stat ','sh "$OLD" ')
            for text,expected in ((script,'directory|1|2|755'),(helper.FRESH_STAT,'directory')):
                out=subprocess.run(['sh','-c',text,'probe','%F|%u|%g|%a' if text is script else '%F',d.replace('\\','/')],env={**os.environ,'OLD':str(old).replace('\\','/')},stdout=subprocess.PIPE,stderr=subprocess.PIPE).stdout.decode().strip()
                self.assertEqual(out,expected)
    @unittest.skipUnless(shutil.which('sh') and shutil.which('stat'),'needs a shell with stat')
    def test_a_probe_puts_a_question_to_the_storage_that_no_cache_can_answer(self):
        with tempfile.TemporaryDirectory() as d:
            share=pathlib.Path(d)/'share';share.write_text('case "$*" in "-f /")echo ok;;-f*)exit 1;;*)echo remembered;;esac\n')
            out=subprocess.run(['sh','-c',helper.FRESH_STAT.replace('stat ','sh "$SHARE" '),'probe','%F',d.replace('\\','/'),''],env={**os.environ,'SHARE':str(share).replace('\\','/')},stdout=subprocess.PIPE,stderr=subprocess.PIPE)
        self.assertEqual((out.stdout,out.returncode!=0),(b'',True))
    @unittest.skipUnless(shutil.which('sh') and shutil.which('stat'),'needs a shell with stat')
    def test_a_probe_never_takes_a_remembered_answer_after_the_storage_failed(self):
        with tempfile.TemporaryDirectory() as d:
            broken=pathlib.Path(d)/'broken';broken.write_text('case "$*" in *--cached*" /")echo directory;;*--cached*)exit 1;;*)echo remembered;;esac\n')
            out=subprocess.run(['sh','-c',helper.FRESH_STAT.replace('stat ','sh "$BROKEN" '),'probe','%F',d.replace('\\','/')],env={**os.environ,'BROKEN':str(broken).replace('\\','/')},stdout=subprocess.PIPE,stderr=subprocess.PIPE)
        self.assertEqual((out.stdout,out.returncode!=0),(b'',True))
    @unittest.skipUnless(shutil.which('sh') and shutil.which('stat'),'needs a shell with stat')
    def test_waking_asks_for_what_is_inside_a_folder_and_leaves_a_file_alone(self):
        with tempfile.TemporaryDirectory() as d:
            place=pathlib.Path(d).as_posix();file=place+'/file';pathlib.Path(file).touch()
            plain=pathlib.Path(d)/'plain';plain.write_text('case "$1" in -f)exit 1;;esac\nexec stat "$@"\n')
            for script,path,wake,expected in ((True,place,'wake',place+'/.'),(True,place,'',place),(True,file,'wake',file),(False,place,'wake',place)):
                out=subprocess.run(['sh','-c',helper.FRESH_STAT.replace('stat ','sh "$PLAIN" ') if script else helper.FRESH_STAT,'probe','%n',path,wake],env={**os.environ,'PLAIN':plain.as_posix()},stdout=subprocess.PIPE,stderr=subprocess.PIPE).stdout.decode().strip();self.assertEqual(out,expected)
    def test_a_probe_reads_the_folder_behind_a_link_and_keeps_its_group_bit(self):
        for text,expected in (('directory|33|44|2775',{'type':'folder','uid':33,'gid':44,'mode':0o2775}),('regular empty file|0|0|4755',{'type':'file','uid':0,'gid':0,'mode':0o755}),('directory|0|0|1777',{'type':'folder','uid':0,'gid':0,'mode':0o1777}),('socket|0|0|755',{'type':'other','uid':0,'gid':0,'mode':0o755}),('',None)):
            process=Mock();process.communicate.return_value=(text.encode()+b'\n',None)
            with patch('helper.subprocess.Popen',return_value=process) as started:self.assertEqual(helper.probe_folder('/srv/cache'),expected,text)
            self.assertIn('stat -L ',started.call_args.args[0][2])
        self.assertEqual(helper.folder_record({'folder':{'type':'folder','uid':1,'gid':2,'mode':0o6775}}),('folder',1,2,0o2775))
        self.assertEqual(helper.folder_record({'folder':{'type':'file','uid':1,'gid':2,'mode':0o6755}}),('file',1,2,0o755))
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
    def attach(self,manifest,*references,readonly=True,empty=False,probe=None,mounts=None,**extra):
        root='/var/lib/docker-backup-manager/external-restore'
        mounts=mounts or helper.mount_table('\n'.join([ROOT_LINE,'9 1 0:60 / %s %s - nfs4 storage:/x rw'%(root,'ro' if readonly else 'rw')]))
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
    def test_nested_left_out_folders_are_placed_in_any_order(self):
        cases=((['/srv/app/tmp/x','/srv/app/tmp'],'temporary'),(['/srv/app/tmp','/srv/app/tmp/x'],'temporary'),(['/srv/app/tmp/x','/srv/app/tmp'],'external'),(['/srv/app/tmp','/srv/app/tmp/x'],'external'),(['/srv/tmp/x/y','/srv/tmp'],'temporary'),(['/srv/tmp','/srv/tmp/x/y'],'temporary'),(['/srv/tmp/x/y','/srv/tmp'],'external'))
        for order,mode in cases:
            with self.subTest(order=order,mode=mode),tempfile.TemporaryDirectory() as d,patch('helper.os.chown',create=True):
                child,parent=sorted(order,key=len,reverse=True);manifest=self.manifest(whole(child,mode,'ext4'),whole(parent,'temporary','ext4'),mounts=[('/srv/app','/data'),*((s,'/d%d'%n) for n,s in enumerate(order))])
                app=pathlib.Path(d)/'data'/'app';app.mkdir(parents=True);sources={('bind','/srv/app'):app};helper.place_left_out(manifest,sources,d)
                place=sources[('bind',parent)];inner=place/posixpath.relpath(child,parent)
                self.assertTrue(inner.is_dir());self.assertEqual(sources.get(('bind',child)),inner if mode=='temporary' else None);self.assertEqual(list(inner.iterdir()),[])
                self.assertEqual(place.is_relative_to(app),parent.startswith('/srv/app/'))
    def test_attached_storage_is_judged_by_the_mount_that_is_visible(self):
        root='/var/lib/docker-backup-manager/external-restore/1';manifest=self.manifest(whole('/mnt/media'),mounts=[('/mnt/media','/media')])
        stacked=lambda below,above:helper.mount_table('\n'.join([ROOT_LINE,'8 1 0:60 / %s %s - nfs4 storage:/x rw'%(root,below),'9 8 0:61 / %s %s - nfs4 storage:/y rw'%(root,above)]))
        self.assertEqual(self.attach(manifest,('/mnt/media','1'),mounts=stacked('rw','ro'))['references'][0]['mountId'],'9')
        with self.assertRaisesRegex(ValueError,'already be mounted read-only'):self.attach(manifest,('/mnt/media','1'),mounts=stacked('ro','rw'))
    def test_storage_attached_read_only_must_have_the_folders_mounted_inside_it(self):
        manifest=self.manifest(whole('/mnt/media'),mounts=[('/mnt/media','/media'),('/srv/subs','/media/subs/new'),('/srv/app','/data')])
        self.assertEqual(self.attach(manifest,('/mnt/media','1'),probe={'type':'folder'})['references'][0]['destinations'],[{'container':'id-web','destination':'/media'}])
        with patch('helper.probe_folder') as probe:
            probe.side_effect=lambda path:None if path.endswith('/subs/new') else {'type':'folder'}
            with self.assertRaisesRegex(ValueError,'has no subs/new'):helper.refuse_unattachable(manifest,[{'capturedPath':'/mnt/media','source':'/x/1','destinations':[{'container':'id-web','destination':'/media'}]}])
            self.assertEqual([call.args[0] for call in probe.call_args_list],['/x/1/subs/new'])
    def test_a_move_refuses_a_part_that_a_restore_needs_before_it_makes_anything(self):
        part={'source':'/srv/app','path':'/srv/app/raw','reason':'Kept elsewhere','requiredForRestore':True};manifest={**self.manifest(part,mounts=[('/srv/app','/data')]),'architecture':'x86_64'}
        with patch('helper.docker') as docker,patch('helper.journal_resource') as journal:
            with self.assertRaisesRegex(ValueError,'a move cannot connect: /srv/app/raw'):helper.deploy_unpacked({},'m','test',None,None,None,manifest)
        docker.assert_not_called();journal.assert_not_called()
    def test_a_move_refuses_a_temporary_folder_it_cannot_make_before_it_makes_anything(self):
        for item,mounts,text in ((whole('/srv/media','temporary'),[('/srv/media','/media')],r'on other storage \(nfs4\)'),(whole('/srv/tmp','temporary','tmpfs'),[('/srv/tmp','/t')],'tmpfs'),(whole('/srv/tmp','temporary','ext4'),[('/srv/tmp/keep','/k'),('/srv/tmp','/t')],'holds a folder that is included')):
            with self.subTest(text=text),patch('helper.docker') as docker,patch('helper.journal_resource') as journal:
                with self.assertRaisesRegex(ValueError,text):helper.deploy_unpacked({},'m','test',None,None,None,{**self.manifest(item,mounts=mounts),'architecture':'x86_64'})
                docker.assert_not_called();journal.assert_not_called()
    def test_a_move_places_temporary_parents_before_what_is_inside_them(self):
        def place(target,*_):made.append(target);return target
        for order in (['/srv/tmp/x/y','/srv/tmp','/srv/app/tmp/x','/srv/app/tmp'],['/srv/app/tmp','/srv/tmp','/srv/tmp/x/y','/srv/app/tmp/x']):
            made=[];folders={s:whole(s,'temporary','ext4') for s in order}
            with patch('helper.place_tree',side_effect=lambda archive,target,*rest:place(target)),patch('helper.folder_inside',side_effect=lambda holder,parent:pathlib.PurePosixPath(holder)/parent),patch('helper.make_empty',side_effect=lambda path,item:place(pathlib.PurePath(path).as_posix())):
                helper.place_temporary(folders,[{'Mounts':[{'Type':'bind','Source':s,'Destination':'/d'} for s in order]}],{},['/srv/app'],{},None,{},'m','live')
            self.assertEqual(sorted(made),sorted(order));self.assertLess(made.index('/srv/tmp'),made.index('/srv/tmp/x/y'));self.assertLess(made.index('/srv/app/tmp'),made.index('/srv/app/tmp/x'))
    def test_a_move_reports_where_temporary_folders_are_on_local_disks_of_the_new_server(self):
        cache,share=whole('/srv/cache','temporary','ext4'),whole('/srv/share','temporary','ext4');data=volume('films','/films');films=whole(data['Source'],'temporary','ext4')
        mounts=helper.mount_table('\n'.join(['1 0 8:1 / / rw - xfs /dev/sda1 rw',nfs('/srv/share')]))
        cs=[{'Mounts':[{'Type':'bind','Source':s,'Destination':'/d'} for s in ('/srv/cache','/srv/share')]+[data]}]
        with patch('helper.mount_table',return_value=mounts),patch('helper.os.readlink',side_effect=OSError),patch('helper.docker',return_value=json.dumps([{'Mountpoint':'/data/docker/volumes/films/_data'}]).encode()):
            placed=helper.placed_folders({i['source']:i for i in (cache,share,films)},cs)
        self.assertEqual({p['source']:(p['placed'],p['filesystem']) for p in placed},{'/srv/cache':('/srv/cache','xfs'),data['Source']:('/data/docker/volumes/films/_data','xfs')})
    def test_a_move_check_names_temporary_folders_that_block_it(self):
        web=container('web',[('/srv/app/media','/media'),('/srv/tmp','/t'),('/srv/tmp/keep','/k'),('/srv/cache','/cache')])
        chosen={s:whole(s,'temporary') for s in ('/srv/app/media','/srv/tmp','/srv/cache')}
        with patch('helper.mount_table',return_value=table(nfs('/srv/app/media'))),patch('helper.os.readlink',side_effect=OSError):facts={f['source']:f for f in helper.left_out_facts(chosen,[web])}
        self.assertEqual(facts,{'/srv/app/media':{'source':'/srv/app/media','mode':'temporary','filesystem':'nfs4'},'/srv/tmp':{'source':'/srv/tmp','mode':'temporary','holds':['/srv/tmp/keep']},'/srv/cache':{'source':'/srv/cache','mode':'temporary'}})
    def test_a_move_refuses_external_storage_before_it_makes_anything(self):
        manifest={**self.manifest(whole('/mnt/media'),mounts=[('/mnt/media','/media')]),'architecture':'x86_64'}
        with patch('helper.docker') as docker,patch('helper.journal_resource') as journal:
            with self.assertRaisesRegex(ValueError,'external storage that a move cannot connect: /mnt/media'):helper.deploy_unpacked({},'m','test',None,None,None,manifest)
        docker.assert_not_called();journal.assert_not_called()

class CaptureTests(test_incremental.CaptureHarness):
    def choose(self,mode,source,**kwargs):
        choice=whole(source,mode,'ext4',[('app0','/data1')])
        with patch('helper.mount_table',return_value=table()),patch('helper.folder_forms',side_effect=lambda path,_:[path]),patch('helper.probe_folders',side_effect=lambda paths,*_:dict.fromkeys(paths,{'type':'folder','uid':5,'gid':6,'mode':0o755})):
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
    def test_the_copy_gets_nested_temporary_folders_in_any_order(self):
        for order in (('/srv/cache/a/b','/srv/cache'),('/srv/cache','/srv/cache/a/b')):
            with self.subTest(order=order),tempfile.TemporaryDirectory() as temporary:
                root=pathlib.Path(temporary)/test_moves.JOB;root.mkdir();(root/'payload.tar.gz').write_bytes(b'payload');manifest=self.manifest();web=manifest['containers'][0]
                web['Mounts']=[web['Mounts'][0],*({'Type':'bind','Source':s,'Destination':'/c%d'%len(s),'RW':True} for s in order)];manifest['excludedPaths']=[whole(s,'temporary','ext4') for s in order]
                host=test_moves.FakeHost(temporary,manifest)
                with contextlib.ExitStack() as stack:
                    for item in [*host.patches(),patch('helper.owned_job_root',return_value=root),patch('helper.shutil.disk_usage',return_value=types.SimpleNamespace(free=10**15)),patch('helper.os.chown',create=True)]:stack.enter_context(item)
                    helper.restore({'job':test_moves.JOB,'plaintextChecksum':hashlib.sha256(b'payload').hexdigest()})
                create=next(c for c in host.calls if c[0]=='create');places={v.split('dst=')[1]:pathlib.Path(v.split('src=')[1].split(',dst')[0]) for flag,v in zip(create,create[1:]) if flag=='--mount' and 'dst=/c' in v}
                self.assertEqual(places['/c14'],places['/c10']/'a'/'b');self.assertEqual(list(places['/c14'].iterdir()),[])
    def test_the_copy_is_refused_without_the_external_storage_before_anything_is_made(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=pathlib.Path(temporary)/test_moves.JOB;root.mkdir();(root/'payload.tar.gz').write_bytes(b'payload');host=test_moves.FakeHost(temporary,self.manifest('external'))
            with contextlib.ExitStack() as stack:
                for item in [*host.patches(),patch('helper.owned_job_root',return_value=root)]:stack.enter_context(item)
                with self.assertRaisesRegex(ValueError,'External storage is not connected: /mnt/media'):helper.restore({'job':test_moves.JOB,'plaintextChecksum':hashlib.sha256(b'payload').hexdigest()})
            self.assertEqual(host.calls,[])

@unittest.skipUnless(os.name=='posix','Moves place folders at absolute POSIX paths')
class MoveTests(unittest.TestCase):
    class MarkedHost(test_moves.FakeHost):
        def safe_extract(self,archive,destination):
            super().safe_extract(archive,destination);entry=pathlib.Path(destination)/'entry'
            if entry.is_dir():(entry/'from-backup.txt').write_text(pathlib.Path(archive).name)
    def deploy(self,temporary,manifest,make_host=test_moves.FakeHost):
        base=pathlib.Path(temporary);root=base/'staging'/test_moves.JOB;root.mkdir(parents=True);(root/'payload.tar.gz').write_bytes(b'payload')
        host=make_host(temporary,manifest)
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
            manifest,cache,volume=self.manifest(temporary,'temporary');host,base=self.deploy(temporary,manifest,self.MarkedHost);included=base/'volumes'/'shop_data1'/'_data'
            self.assertEqual(list(pathlib.Path(cache).iterdir()),[]);self.assertEqual(stat.S_IMODE(os.stat(cache).st_mode),0o750)
            self.assertEqual(list((base/'volumes'/volume['Name']/'_data').iterdir()),[]);self.assertEqual({p.name:p.read_text() for p in included.iterdir()},{'from-backup.txt':'mount-1-0.tar'})
    def test_nested_temporary_folders_are_made_in_any_order(self):
        for reverse in (False,True):
            with self.subTest(reverse=reverse),tempfile.TemporaryDirectory() as temporary:
                manifest,cache,_=self.manifest(temporary,'temporary');web=manifest['containers'][0];folder=manifest['excludedPaths'][0]['folder'];inner=cache+'/a/b'
                nested=[{'Type':'bind','Source':inner,'Destination':'/inner','RW':True},web['Mounts'].pop()];web['Mounts']+=reversed(nested) if reverse else nested
                manifest['excludedPaths'].append(whole(inner,'temporary','ext4',[('web','/inner')],folder={**folder,'mode':0o2700}));self.deploy(temporary,manifest)
                self.assertEqual(list(pathlib.Path(inner).iterdir()),[]);self.assertEqual(stat.S_IMODE(os.stat(cache).st_mode),0o750);self.assertEqual(stat.S_IMODE(os.stat(inner).st_mode),0o2700)
    def test_external_storage_stops_the_move_before_anything_is_made(self):
        with tempfile.TemporaryDirectory() as temporary:
            manifest,cache,_=self.manifest(temporary,'external')
            with self.assertRaisesRegex(ValueError,'xternal storage'):self.deploy(temporary,manifest)
            self.assertFalse(os.path.exists(cache));self.assertFalse((pathlib.Path(temporary)/'volumes').exists())

@unittest.skipUnless(os.name=='posix','Linux only: the helper syncs folders as it does on the server')
class RestoreTestTests(unittest.TestCase):
    def test_a_restore_test_starts_temporary_folders_empty(self):
        manifest=test_restore_tests.manifest();web=manifest['containers'][0];web['Mounts']+=[{'Type':'bind','Source':s,'Destination':d,'RW':True} for s,d in (('/srv/cache/a/b','/inner'),('/srv/cache','/cache'))]
        manifest['excludedPaths']=[whole(s,'temporary','ext4',[('web',d)],folder={'type':'folder','uid':os.getuid(),'gid':os.getgid(),'mode':0o750}) for s,d in (('/srv/cache/a/b','/inner'),('/srv/cache','/cache'))]
        with tempfile.TemporaryDirectory() as temporary,test_restore_tests.Sandbox(temporary,manifest) as box:
            box.prepare();result=box.restore();self.assertEqual(result['outcome'],'ok',result)
            [(_,created)]=box.docker.containers.items();mounts=[value for flag,value in zip(created['args'],created['args'][1:]) if flag=='--mount']
            cache=next(m for m in mounts if 'dst=/cache' in m).split('src=')[1].split(',dst')[0]
            inner=next(m for m in mounts if 'dst=/inner' in m).split('src=')[1].split(',dst')[0]
            self.assertEqual(len(mounts),3);self.assertEqual(pathlib.Path(inner),pathlib.Path(cache)/'a'/'b');self.assertEqual([list(pathlib.Path(inner).iterdir()),[p.name for p in pathlib.Path(cache).iterdir()]],[[],['a']]);self.assertEqual(stat.S_IMODE(os.stat(cache).st_mode),0o750)

@unittest.skipUnless(os.name=='posix','Offline chain restores run on Linux')
class OfflineRestoreTests(unittest.TestCase):
    def test_an_offline_restore_names_external_storage_and_makes_temporary_folders(self):
        folder={'type':'folder','uid':os.getuid(),'gid':os.getgid(),'mode':0o750}
        manifest={'chain':{'id':'chain-a'},'containers':[{'Name':'/app','Mounts':[{'Type':'bind','Source':s,'Destination':d} for s,d in (('/mnt/media','/media'),('/srv/data','/data'),('/srv/cache/a/b','/inner'),('/srv/cache','/cache'))]}],
            'excludedPaths':[whole('/mnt/media'),whole('/srv/cache/a/b','temporary','ext4',folder=folder),whole('/srv/cache','temporary','ext4',folder=folder)]}
        def unpack(req,root,payloads):root.mkdir(parents=True);return root,manifest,True
        def extract(unpacked,i,j,m,sources,output):
            place=pathlib.Path(output)/('data-%d-%d'%(i,j))/'data';place.mkdir(parents=True);(place/'a').write_text('a');sources[(m['Type'],m['Source'])]=place;return place
        with tempfile.TemporaryDirectory() as temporary:
            kit=pathlib.Path(temporary)/'kit';kit.mkdir();(kit/'01-backup-0.tar.gz').write_bytes(b'x');output=pathlib.Path(temporary)/'restored';stream=io.StringIO()
            (kit/'CHAIN.json').write_text(json.dumps({'packages':[{'file':'01-backup-0.tar.gz','backupId':'backup-0','sha256':'a'*64}]}))
            with patch('helper.unpack_chain',side_effect=unpack),patch('helper.extract_mount',side_effect=extract),patch('helper.mount_bytes',return_value=0),patch('helper.image_archives',return_value=[]),patch('helper.shutil.disk_usage',return_value=types.SimpleNamespace(free=10**15)),patch('helper.EVENT_STREAM',stream):helper.restore_chain_offline(str(kit),str(output))
            media,data,inner,cache=json.loads(stream.getvalue().strip().splitlines()[-1])['result']['mounts']
            self.assertEqual(media,{'container':'/app','type':'bind','destination':'/media','path':None,'external':'/mnt/media'})
            self.assertTrue((pathlib.Path(data['path'])/'a').exists());self.assertNotIn('external',data)
            self.assertEqual(pathlib.Path(inner['path']),pathlib.Path(cache['path'])/'a'/'b');self.assertEqual([p.name for p in pathlib.Path(cache['path']).iterdir()],['a']);self.assertEqual(stat.S_IMODE(os.stat(cache['path']).st_mode),0o750)

class OldCopyTests(test_move_cleanup.CleanupCase):
    def test_a_folder_that_was_temporary_during_the_move_is_kept_after_the_choice_changed_to_include(self):
        for name in ('media','.'):
            with self.subTest(inside=name):
                self.setUp();data=self.folder('data','app.db','media/photo.jpg');left=(data/name).as_posix();self.old_copy(data,mountExclusions=[whole(left,'temporary','ext4')])
                result=self.run_op(helper.move_remove_old,config={'mountExclusions':[]},deleteData=True)
                self.assertEqual((data/'media'/'photo.jpg').read_text(),'only copy');self.assertEqual((result['paths'],result['kept']),([],[data.as_posix()]))

class KeyTests(unittest.TestCase):
    def test_key_scans_skip_left_out_folders(self):
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d).as_posix();source=base if base.startswith('/') else None
            rules=[{'kind':'env','name':'APP_KEY'}];mounts=[{'Name':'/web','Mounts':[{'Type':'bind','Source':'/mnt/media','Destination':'/m'}]}]
            with patch('helper.protected_mount',side_effect=AssertionError):self.assertEqual(helper.mount_key_files(rules,mounts,[],{'/mnt/media':{}}),[])

class DiscoveryKeyTests(Harness):
    def scan(self,cfg,*containers):
        request={'keys':{'fingerprintKey':'A'*43+'=','rules':[{'id':'app-key','app':'App','kind':'file','path':'app.key'}],'apps':[{'id':'one','config':cfg}]}};walked=[]
        def walk(path,**_):
            dirs=['nas','data'] if str(path)=='/srv/app' else [];walked.append(self.guard(path));yield str(path),dirs,[]
            for name in dirs:walked.append(self.guard(str(path)+'/'+name));yield str(path)+'/'+name,[],[]
        with self.server(*containers),patch('helper.os.path.isfile',side_effect=lambda p:walked.append(self.guard(p))),patch('helper.os.walk',side_effect=walk):
            return helper.discover_keys(request,list(containers)).get('keyScans'),walked
    def test_discovery_never_walks_a_network_folder_without_a_choice_or_a_left_out_folder(self):
        self.mounts=table(nfs());self.stale=['/mnt/media'];web=container('web',[('/srv/app','/data'),('/mnt/media','/media'),('/srv/cache','/cache')])
        cache=whole('/srv/cache','temporary','ext4',[('web','/cache')])
        for cfg in (config(cache),config(cache,whole('/mnt/media')),config(cache,whole('/mnt/media',filesystem='cifs'))):
            self.touched.clear();scans,walked=self.scan(cfg,web)
            self.assertEqual((list(scans),self.touched),(['one'],[]));self.assertIn('/srv/app',walked);self.assertFalse([path for path in walked if helper.within(path,'/srv/cache')])
    def test_discovery_stays_out_of_a_network_mount_inside_a_copied_folder(self):
        self.mounts=table(nfs('/srv/app/nas'))
        with self.server():self.assertEqual(helper.network_mounts(),['/srv/app/nas'])
        with patch('helper.network_mounts',return_value=['/srv/app/nas']),patch('helper.mount_key_files',return_value=[]) as files:helper.key_hits({'rules':[],'secret':b''},config(),[container('web',[('/srv/app','/data')])])
        self.assertIn('/srv/app/nas',files.call_args.args[4])

class GapTests(unittest.TestCase):
    def test_external_folders_are_not_said_to_be_copied(self):
        web={**container('web',[('/mnt/media','/media'),('/srv/cache','/cache')]),'Config':{'Image':'x','Labels':{}}}
        with patch('helper.mount_table',return_value=table(nfs())),patch('helper.project_roots',return_value=['/opt/web']):
            scan=helper.RestoreGapScan(config(whole('/mnt/media'),whole('/srv/cache','temporary','ext4')),[web]);helper.bind_gaps(scan)
        found=scan.report()['findings'];self.assertEqual(len(found),1);self.assertIn('external storage that backups do not copy',found[0]['message'])

if __name__=='__main__':unittest.main()
