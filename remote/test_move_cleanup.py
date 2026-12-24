import unittest, tempfile, pathlib, json, io, os, shutil, subprocess, sys
from unittest.mock import patch
sys.path.insert(0,str(pathlib.Path(__file__).parent))
import helper_path
import helper

MOVE='0b5e8d3c-1f2a-4c3d-9e8f-123456789abc'
def posix(path):return str(path).replace('\\','/')
def mount(path,filesystem='ext4',device='8:1',root='/'):
    return {'id':'1','device':device,'root':root,'path':posix(path),'filesystem':filesystem,'readOnly':False}
DISK=mount('/')

class FakeDocker:
    def __init__(self,base):
        self.base=pathlib.Path(base);self.containers=[];self.volumes={};self.calls=[];self.labels={}
    def volume(self,name,**record):
        folder=self.base/'volumes'/name/'_data';folder.mkdir(parents=True);(folder/'db.sqlite').write_text('rows')
        self.volumes[name]={'Name':name,'Driver':'local','Options':None,'Mountpoint':str(folder),**record};return folder
    def __call__(self,*args):
        self.calls.append(list(args))
        if args[0]=='ps':
            wanted=next((part[3:] for part in args if part.startswith('id=')),None)
            if '--format' in args:return b''
            return '\n'.join(c['Id'] for c in self.containers if wanted in (None,c['Id'])).encode()
        if args[0]=='inspect':return json.dumps([c for c in self.containers if c['Id'] in args[1:]]).encode()
        if args[0]=='rm':self.containers=[c for c in self.containers if c['Id'] not in args[1:]];return b''
        if args[:2]==('volume','ls'):
            wanted=next((part[6:-1] for part in args if part.startswith('name=^')),None)
            return '\n'.join(name for name in self.volumes if wanted in (None,name)).encode()
        if args[:2]==('volume','inspect'):
            if args[2] not in self.volumes:raise subprocess.CalledProcessError(1,['docker'])
            return json.dumps([self.volumes[args[2]]]).encode()
        if args[:2]==('volume','rm'):
            shutil.rmtree(self.base/'volumes'/args[2]);self.volumes.pop(args[2]);return b''
        return b''

class CleanupCase(unittest.TestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory(prefix='docknest-cleanup-');self.addCleanup(folder.cleanup)
        self.base=pathlib.Path(os.path.realpath(folder.name));self.docker=FakeDocker(self.base);self.d=self.base/'moves'/MOVE;self.d.mkdir(parents=True)
        self.tables=[[DISK]];self.reads=0
    def folder(self,name,*files):
        for file in files or ('app.db',):
            path=self.base/'srv'/name/file;path.parent.mkdir(parents=True,exist_ok=True);path.write_text('only copy')
        return self.base/'srv'/name
    def old_copy(self,*binds,volumes=(),**record):
        mounts=[{'Type':'bind','Source':str(path),'RW':True} for path in binds]+[{'Type':'volume','Name':name,'Source':self.docker.volumes[name]['Mountpoint'],'RW':True} for name in volumes]
        self.docker.containers=[{'Id':'o1','State':{'Running':False},'Mounts':mounts}]
        (self.d/'retired.json').write_text(json.dumps({'containers':[{'id':'o1','name':'web','restartPolicy':'always'}],**record}))
    def mount_table(self,*_):
        table=self.tables[min(self.reads,len(self.tables)-1)];self.reads+=1
        if table is None:raise ValueError('Cannot inspect Linux mount tables')
        return table
    def run_op(self,op,**req):
        events=io.StringIO();self.reads=0
        def path_of(value,own=False):
            path=pathlib.Path(value);self.assertTrue(helper.within(posix(path),posix(self.base)),'a test never deletes outside its own folder');return path
        with patch('helper.MOVES_ROOT',self.base/'moves'),patch('helper.docker',side_effect=self.docker),patch('helper.EVENT_STREAM',events),patch('helper.mount_table',side_effect=self.mount_table),patch('helper.nginx_sites',return_value=[]),\
            patch('helper.move_path',side_effect=path_of),patch('helper.unblock_mail'),patch('helper.atomic_json',side_effect=lambda p,v:pathlib.Path(p).write_text(json.dumps(v))):
            op({'moveId':MOVE,'config':{},**req})
        return json.loads(events.getvalue().splitlines()[-1])['result']
    def clean(self,**req):return self.run_op(helper.move_remove_old,deleteData=True,**req)

class OldCopyTests(CleanupCase):
    def assert_kept(self,folder,result,*files):
        for file in files or ('app.db',):self.assertEqual((folder/file).read_text(),'only copy')
        self.assertIn(posix(folder),result['kept']);self.assertNotIn(str(folder),result['paths'])
        self.assertEqual(self.docker.containers,[],'the old containers are removed anyway')
    def test_a_folder_and_a_volume_without_other_storage_are_deleted(self):
        data=self.folder('data');self.docker.volume('shop_db');self.old_copy(data,volumes=['shop_db'])
        result=self.clean()
        self.assertFalse(data.exists());self.assertEqual((result['paths'],result['volumes'],result['kept'],result['dataKept'],result['containers']),([str(data)],['shop_db'],[],False,1))
        self.assertNotIn('keptVolumes',result);self.assertEqual(sorted(p.name for p in self.d.iterdir()),['removed.json'])
        self.assertEqual(self.clean(),result,'a repeated call answers from the record')
    def test_a_folder_on_a_second_local_disk_is_deleted(self):
        data=self.folder('data');self.tables=[[DISK,mount(self.base/'srv','xfs','8:17')]];self.old_copy(data)
        self.assertEqual(self.clean()['paths'],[str(data)]);self.assertFalse(data.exists())
    def test_storage_mounted_inside_a_folder_keeps_the_folder_and_its_files(self):
        for title,extra in [('network share',{'filesystem':'nfs4','device':'0:50'}),('second disk',{'device':'8:33'}),('bind mount on the same filesystem',{'root':'/srv/photos'}),('automount',{'filesystem':'autofs','device':'0:40'})]:
            with self.subTest(title):
                self.setUp();data=self.folder('data','app.db','media/photo.jpg');other=self.folder('cache');self.old_copy(data,other)
                self.tables=[[DISK,mount(data/'media',**extra)]];result=self.clean()
                self.assert_kept(data,result,'app.db','media/photo.jpg');self.assertFalse(other.exists());self.assertEqual(result['paths'],[str(other)])
    def test_the_mount_table_is_read_again_right_before_each_deletion(self):
        for title,tables in [('mounted after the first check',[[DISK],None]),('unmounted after the first check',[None,[DISK]])]:
            with self.subTest(title):
                self.setUp();first=self.folder('first');data=self.folder('data','media/photo.jpg');self.old_copy(first,data)
                mounted=[DISK,mount(data/'media','nfs','0:50')]
                self.tables=[[DISK],[DISK],mounted] if tables[0] else [mounted,[DISK]]
                result=self.clean();self.assert_kept(data,result,'media/photo.jpg');self.assertEqual(result['paths'],[str(first)])
    def test_an_unreadable_mount_table_keeps_every_folder_and_volume(self):
        for title,tables in [('at the start',[None,[DISK]]),('before the deletion',[[DISK],None])]:
            with self.subTest(title):
                self.setUp();data=self.folder('data');files=self.docker.volume('shop_db');self.old_copy(data,volumes=['shop_db']);self.tables=tables
                result=self.clean();self.assert_kept(data,result);self.assertTrue((files/'db.sqlite').exists())
                self.assertEqual((result['paths'],result['volumes'],result['keptVolumes']),([],[],['shop_db']))
    def test_data_that_was_left_out_of_the_backup_is_never_deleted(self):
        for title,path in [('a child folder','media'),('the whole folder',''),('a folder around it','..')]:
            for where in ['config','record']:
                with self.subTest(title,where=where):
                    self.setUp();data=self.folder('app/data','app.db','media/photo.jpg');left=[{'source':str(data),'path':posix(os.path.normpath(data/path)),'reason':'Kept elsewhere'}]
                    self.old_copy(data,**({'mountExclusions':left} if where=='record' else {}))
                    self.assert_kept(data,self.clean(config={'mountExclusions':left} if where=='config' else {}),'app.db','media/photo.jpg')
    def test_an_exclusion_next_to_a_folder_does_not_keep_it(self):
        data=self.folder('data');media=self.folder('data-media');self.old_copy(data)
        self.assertEqual(self.clean(config={'mountExclusions':[{'source':str(media),'path':posix(media)}]})['paths'],[str(data)]);self.assertTrue(media.exists())
    def test_a_mount_point_and_network_storage_are_kept(self):
        for title,at,filesystem in [('network share','data','nfs4'),('folder on a network share','.','cifs'),('unknown filesystem','.','fuse.rclone'),('local disk','data','ext4')]:
            with self.subTest(title):
                self.setUp();data=self.folder('data');self.old_copy(data);self.tables=[[DISK,mount(self.base/'srv'/at,filesystem,'8:49')]]
                self.assert_kept(data,self.clean())
    def test_a_folder_that_is_also_mounted_elsewhere_is_not_only_local(self):
        at=lambda path,root,device='8:1':{**mount(path,device=device),'root':root}
        for table,alone in [([DISK],True),([DISK,at('/export/media','/srv/app/media')],False),([DISK,at('/export/app','/srv/app')],False),([DISK,at('/export/other','/srv/other')],True),([DISK,at('/export/media','/srv/app/media','8:2')],True),
                ([at('/','/@'),at('/export','/@/srv/app')],False),([at('/','/@'),at('/snapshots','/@snapshots')],True),([],False)]:
            with self.subTest(table):self.assertEqual(helper.local_only('/srv/app',table),alone)
    def test_key_folders_that_no_backup_holds_keep_their_folder(self):
        data=self.folder('data','app.db','git/.ssh/authorized_keys');self.old_copy(data)
        self.assert_kept(data,self.clean(),'app.db','git/.ssh/authorized_keys')
    def test_a_static_site_folder_follows_the_same_rules(self):
        config={'kind':'static'}
        for title,tables,kept in [('plain',[[DISK]],False),('mounted inside',None,True)]:
            with self.subTest(title):
                self.setUp();site=self.folder('site','index.html','media/photo.jpg');(self.d/'retired.json').write_text(json.dumps({'containers':[],'static':True}))
                self.tables=tables or [[DISK,mount(site/'media','nfs','0:50')]]
                result=self.clean(config={**config,'documentRoot':str(site)})
                self.assertEqual((site.exists(),result['kept']),(kept,[posix(site)] if kept else []))
    @unittest.skipUnless(os.name=='posix','Uses real symbolic links')
    def test_storage_is_found_through_a_symbolic_link(self):
        real=self.folder('disk/data','media/photo.jpg');(self.base/'srv'/'app').symlink_to(real.parent);data=self.base/'srv'/'app'/'data';self.old_copy(data)
        self.tables=[[DISK,mount(real/'media','nfs','0:50')]];self.assert_kept(data,self.clean(),'media/photo.jpg')
        self.setUp();real=self.folder('disk/data','media/photo.jpg');(self.base/'srv'/'app').symlink_to(real.parent);data=self.base/'srv'/'app'/'data';self.old_copy(data)
        self.assert_kept(data,self.clean(config={'mountExclusions':[{'source':str(data),'path':posix(real/'media')}]}),'media/photo.jpg')
    def test_a_call_repeated_after_a_failure_finishes_the_rest_and_deletes_nothing_twice(self):
        first=self.folder('first');second=self.folder('second');mounted=self.folder('third','media/photo.jpg');self.docker.volume('shop_db');self.old_copy(first,second,mounted,volumes=['shop_db'])
        self.tables=[[DISK,mount(mounted/'media','nfs','0:50')]];real=shutil.rmtree
        def failing(path,*args,**kw):
            if pathlib.Path(path)==second:raise OSError(16,'Device or resource busy')
            return real(path,*args,**kw)
        with patch('helper.shutil.rmtree',side_effect=failing),self.assertRaises(OSError):self.clean()
        self.assertEqual((first.exists(),second.exists(),self.docker.containers),(False,True,[]));self.assertTrue((self.d/'retired.json').exists());self.assertFalse((self.d/'removed.json').exists())
        self.folder('first','new-app.db');result=self.clean()
        self.assertTrue((first/'new-app.db').exists(),'a folder that was made again after its deletion belongs to someone else')
        self.assertFalse(second.exists());self.assert_kept(mounted,result,'media/photo.jpg')
        self.assertEqual((result['paths'],result['volumes'],result['containers']),([str(first),str(second)],['shop_db'],1));self.assertFalse((self.d/'removing.json').exists())
    def test_a_repeated_call_checks_the_storage_again(self):
        data=self.folder('data','media/photo.jpg');self.old_copy(data)
        with patch('helper.shutil.rmtree',side_effect=OSError(5,'Input/output error')),self.assertRaises(OSError):self.clean()
        self.tables=[[DISK,mount(data/'media','nfs','0:50')]];self.assert_kept(data,self.clean(),'media/photo.jpg')
    def test_the_retired_record_holds_what_the_backup_left_out(self):
        self.docker.containers=[{'Id':'o1','Name':'/web','State':{'Running':False},'HostConfig':{},'Mounts':[]}];left=[{'source':'/srv/a','path':'/srv/a/media','reason':'x'}]
        self.assertEqual(self.run_op(helper.move_retire_source,config={'containers':['o1'],'mountExclusions':left})['mountExclusions'],left)
        self.assertEqual(json.loads((self.d/'retired.json').read_text())['mountExclusions'],left)

class OldVolumeTests(CleanupCase):
    def test_a_volume_with_other_storage_or_left_out_data_is_kept(self):
        def at(*parts,filesystem='nfs'):return lambda files:[DISK,mount(files.joinpath(*parts),filesystem,'0:50')]
        plain=lambda files:[DISK]
        cases=[('mounted inside _data',at('media'),{},False),('mounted on _data',at(),{},False),('mounted next to _data',at('..','extra'),{},False),('network volume',plain,{'Options':{'type':'nfs','device':':/export','o':'addr=203.0.113.5'}},False),
            ('volume that is a folder elsewhere',plain,{'Options':{'type':'none','device':'/srv/photos','o':'bind'}},False),('another driver',plain,{'Driver':'rclone'},False),('no folder',plain,{'Mountpoint':''},False),('left out',plain,{},True)]
        for title,table,record,left in cases:
            with self.subTest(title):
                self.setUp();files=self.docker.volume('shop_db');self.docker.volume('plain');(files/'media').mkdir();(files/'media'/'photo.jpg').write_text('only copy')
                self.old_copy(volumes=['shop_db','plain']);self.docker.volumes['shop_db'].update(record)
                self.tables=[[{**item,'path':posix(os.path.normpath(item['path'])) if item is not DISK else '/'} for item in table(files)]]
                result=self.clean(config={'mountExclusions':[{'source':str(files),'path':posix(files/'media')}]} if left else {})
                self.assertEqual((result['volumes'],result['keptVolumes']),(['plain'],['shop_db']));self.assertEqual((files/'media'/'photo.jpg').read_text(),'only copy')
                self.assertNotIn(['volume','rm','shop_db'],self.docker.calls)
    def test_a_volume_with_only_a_size_limit_is_deleted(self):
        self.docker.volume('shop_db',Options={'size':'10G'});self.old_copy(volumes=['shop_db']);self.assertEqual(self.clean()['volumes'],['shop_db'])
    def test_a_volume_another_container_uses_is_reported_and_a_missing_one_is_not(self):
        self.docker.volume('shared');self.docker.volume('gone');self.old_copy(volumes=['shared','gone']);del self.docker.volumes['gone']
        self.docker.containers.append({'Id':'z','Mounts':[{'Type':'volume','Name':'shared','Source':'/x'}]})
        result=self.clean();self.assertEqual((result['volumes'],result['keptVolumes']),([],['shared']))

class NewCopyRemovalTests(CleanupCase):
    def copy(self):
        data=self.folder('data','app.db','media/photo.jpg');files=self.docker.volume('shop_db')
        (self.d/'resources.json').write_text(json.dumps({'created':{'paths':[{'path':str(data),'restoreEmpty':False}],'volumes':['shop_db']},'deployed':{}}));return data,files
    def test_storage_mounted_into_the_new_copy_stops_its_removal_before_anything_is_deleted(self):
        for title,place in [('folder',lambda data,files:data/'media'),('volume',lambda data,files:files/'media')]:
            with self.subTest(title):
                self.setUp();data,files=self.copy();self.tables=[[DISK,mount(place(data,files),'nfs','0:50')]]
                with self.assertRaisesRegex(ValueError,'Other storage is mounted in the data of this copy .*Unmount it on this server, then try again'):self.run_op(helper.deploy_teardown)
                self.assertTrue((data/'media'/'photo.jpg').exists());self.assertTrue((files/'db.sqlite').exists());self.assertFalse([c for c in self.docker.calls if 'rm' in c]);self.assertTrue(self.d.exists())
                self.tables=[[DISK]];self.assertTrue(self.run_op(helper.deploy_teardown)['removed']);self.assertFalse(data.exists() or files.exists() or self.d.exists())
    def test_storage_mounted_after_the_check_stops_the_deletion_of_that_folder(self):
        data,files=self.copy();self.tables=[[DISK],[DISK],[DISK,mount(data/'media','nfs','0:50')]]
        with self.assertRaisesRegex(ValueError,'Other storage is mounted'):self.run_op(helper.deploy_teardown)
        self.assertTrue((data/'media'/'photo.jpg').exists());self.assertFalse(files.exists());self.tables=[[DISK]];self.assertTrue(self.run_op(helper.deploy_teardown)['removed'])
    def test_an_unreadable_mount_table_stops_the_removal(self):
        data,files=self.copy();self.tables=[None]
        with self.assertRaisesRegex(ValueError,'could not read which storage is mounted'):self.run_op(helper.deploy_teardown)
        self.assertTrue(data.exists() and files.exists())

if __name__=='__main__':unittest.main()
