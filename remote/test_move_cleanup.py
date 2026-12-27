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
ROOT_LINE='29 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw'
def escaped(path):return posix(path).replace('\\','\\134').replace(' ','\\040').replace('\t','\\011').replace('\n','\\012')

MOUNT_TABLE,REMOVE_TREE=helper.mount_table,shutil.rmtree

class FakeDocker:
    def __init__(self,base):
        self.base=pathlib.Path(base);self.containers=[];self.volumes={};self.calls=[];self.lost=False;self.stuck=False;self.answer=None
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
        if args[0]=='rm' and self.stuck:raise subprocess.CalledProcessError(1,['docker'])
        if args[0]=='rm':self.containers=[c for c in self.containers if c['Id'] not in args[1:]];return b''
        if args[:2]==('volume','ls'):
            wanted=next((part[6:-1] for part in args if part.startswith('name=^')),None)
            return '\n'.join(name for name in self.volumes if wanted in (None,name)).encode()
        if args[:2]==('volume','inspect'):
            if isinstance(self.answer,Exception):raise self.answer
            if self.answer is not None:return self.answer
            if args[2] not in self.volumes:raise subprocess.CalledProcessError(1,['docker'])
            return json.dumps([self.volumes[args[2]]]).encode()
        if args[:2]==('volume','rm'):
            if args[2] not in self.volumes:raise subprocess.CalledProcessError(1,['docker'])
            REMOVE_TREE(self.base/'volumes'/args[2]);self.volumes.pop(args[2])
            if self.lost:raise subprocess.TimeoutExpired(['docker'],60)
            return b''
        return b''

UNREADABLE=[('no output',b''),('empty list',b'[]'),('no record',b'[null]'),('no folder',b'[{}]'),('relative folder',b'[{"Mountpoint":"volumes/shop_db/_data"}]'),('not JSON',b'<no value>'),
    ('docker failed',subprocess.CalledProcessError(1,['docker'])),('docker too slow',subprocess.TimeoutExpired(['docker'],60))]

class CleanupCase(unittest.TestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory(prefix='docknest-cleanup-');self.addCleanup(folder.cleanup)
        self.base=pathlib.Path(os.path.realpath(folder.name));self.docker=FakeDocker(self.base);self.d=self.base/'moves'/MOVE;self.d.mkdir(parents=True)
        self.tables=[[DISK]];self.reads=0;self.raw=None
    def folder(self,name,*files):
        for file in files or ('app.db',):
            path=self.base/'srv'/name/file;path.parent.mkdir(parents=True,exist_ok=True);path.write_text('only copy')
        return self.base/'srv'/name
    def old_copy(self,*binds,volumes=(),**record):
        mounts=[{'Type':'bind','Source':str(path),'RW':True} for path in binds]+[{'Type':'volume','Name':name,'Source':self.docker.volumes[name]['Mountpoint'],'RW':True} for name in volumes]
        self.docker.containers=[{'Id':'o1','State':{'Running':False},'Mounts':mounts}]
        (self.d/'retired.json').write_text(json.dumps({'containers':[{'id':'o1','name':'web','restartPolicy':'always'}],**record}))
    def mount_table(self,*_):
        if self.raw is not None:return self.parsed()
        table=self.tables[min(self.reads,len(self.tables)-1)];self.reads+=1
        if table is None:raise ValueError('Cannot inspect Linux mount tables')
        return table
    def parsed(self):
        bytes_of,text_of=pathlib.Path.read_bytes,pathlib.Path.read_text;table=lambda path:path.as_posix()=='/proc/self/mountinfo'
        def read_bytes(path):return self.raw.encode() if table(path) else bytes_of(path)
        def read_text(path,*args,**kw):return self.raw.replace('\r\n','\n').replace('\r','\n') if table(path) else text_of(path,*args,**kw)
        with patch('pathlib.Path.read_bytes',read_bytes),patch('pathlib.Path.read_text',read_text):return MOUNT_TABLE()
    def run_op(self,op,**req):
        events=io.StringIO();self.reads=0
        def path_of(value,own=False):
            path=pathlib.Path(value);self.assertTrue(helper.within(posix(path),posix(self.base)),'a test never deletes outside its own folder');return path
        with patch('helper.MOVES_ROOT',self.base/'moves'),patch('helper.docker',side_effect=self.docker),patch('helper.EVENT_STREAM',events),patch('helper.mount_table',side_effect=self.mount_table),patch('helper.nginx_sites',return_value=[]),\
            patch('helper.move_path',side_effect=path_of),patch('helper.unblock_mail'),patch('helper.atomic_json',side_effect=lambda p,v:pathlib.Path(p).write_text(json.dumps(v))):
            op({'moveId':MOVE,'config':{},'leftOut':[],'documentRoots':[],**req})
        return json.loads(events.getvalue().splitlines()[-1])['result']
    def clean(self,**req):return self.run_op(helper.move_remove_old,deleteData=True,**req)

class OldCopyTests(CleanupCase):
    def assert_kept(self,folder,result,*files):
        for file in files or ('app.db',):self.assertTrue((folder/file).is_file(),'%s is still there'%file);self.assertEqual((folder/file).read_text(),'only copy')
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
                result=self.clean();self.assertTrue((files/'db.sqlite').exists(),'the volume is still there');self.assert_kept(data,result)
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
    def test_key_folders_in_a_static_website_keep_its_folder(self):
        site=self.folder('site','index.html','assets/.ssh/id_ed25519');(self.d/'retired.json').write_text(json.dumps({'containers':[],'static':True}))
        result=self.clean(config={'kind':'static','documentRoot':str(site)},documentRoots=[str(site)])
        self.assertEqual((result['paths'],result['kept']),([],[posix(site)]));self.assertTrue((site/'index.html').exists() and (site/'assets'/'.ssh'/'id_ed25519').exists())
    def test_a_static_site_folder_follows_the_same_rules(self):
        config={'kind':'static'}
        for title,tables,kept in [('plain',[[DISK]],False),('mounted inside',None,True)]:
            with self.subTest(title):
                self.setUp();site=self.folder('site','index.html','media/photo.jpg');(self.d/'retired.json').write_text(json.dumps({'containers':[],'static':True}))
                self.tables=tables or [[DISK,mount(site/'media','nfs','0:50')]]
                result=self.clean(config={**config,'documentRoot':str(site)},documentRoots=[str(site)])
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

    def test_storage_is_found_in_the_raw_mount_table_whatever_its_names_hold(self):
        names=['pics\u30002024','pics\xa02024','pics\x852024','pics\u20282024','pics\x0b2024','pics\x0c2024','pics\x1c2024','pics\r2024','pics\r\n2024','pics 2024','pics\t2024','pics\\2024','plain']
        for name in names:
            for title,line in [('the folder that is mounted',lambda at,n:'40 29 8:17 /%s %s rw - ext4 /dev/sdb1 rw'%(escaped(n),escaped(at))),('the share that is mounted',lambda at,n:'40 29 0:50 / %s rw master:2 - nfs4 files:/%s rw'%(escaped(at),escaped(n))),
                    ('a mount somewhere else before it',lambda at,n:'39 29 8:18 / /srv-%s rw - ext4 /dev/sdc1 rw\n40 29 8:17 / %s rw - ext4 /dev/sdb1 rw'%(escaped(n),escaped(at))),('an empty device name',lambda at,n:'40 29 8:17 /%s %s rw - ext4  rw'%(escaped(n),escaped(at)))]:
                with self.subTest(title,name=name):
                    self.setUp();data=self.folder('data','app.db','media/photo.jpg');self.old_copy(data);self.raw=ROOT_LINE+'\n'+line(posix(data/'media'),name)+'\n'
                    self.assert_kept(data,self.clean(),'app.db','media/photo.jpg')
    def test_a_mount_point_with_an_unusual_space_in_its_name_is_found(self):
        for name in ['me\u3000dia','me\xa0dia','me dia']:
            with self.subTest(name):
                self.setUp();data=self.folder('data','app.db',name+'/photo.jpg');self.old_copy(data);self.raw=ROOT_LINE+'\n40 29 8:17 / '+escaped(data/name)+' rw - ext4 /dev/sdb1 rw\n'
                self.assert_kept(data,self.clean(),'app.db',name+'/photo.jpg')
    def test_a_raw_mount_table_without_other_storage_still_lets_the_data_go(self):
        data=self.folder('data');self.old_copy(data);self.raw=ROOT_LINE+'\n39 29 8:18 / /srv-pics\u30002024 rw - ext4 /dev/sdc1 rw\n';self.assertEqual(self.clean()['paths'],[str(data)]);self.assertFalse(data.exists())
    def test_what_the_backups_left_out_counts_together_with_the_record_and_the_settings(self):
        for where in ['backups','record']:
            with self.subTest(where):
                self.setUp();data=self.folder('data','app.db','media/photo.jpg');left=[posix(data/'media')];self.old_copy(data,**({'leftOut':left} if where=='record' else {}))
                self.assert_kept(data,self.clean(leftOut=left if where=='backups' else [],config={'mountExclusions':[]}),'app.db','media/photo.jpg')
    def test_unknown_exclusions_keep_all_data_and_say_so(self):
        for title,left in [('no answer from the backups',{'leftOut':None}),('an unreadable answer',{'leftOut':'x'}),('an unreadable entry',{'leftOut':[{}]}),('an unreadable setting',{'config':{'mountExclusions':[{'source':'/srv'}]}}),('settings of another kind',{'config':{'mountExclusions':'x'}})]:
            with self.subTest(title):
                self.setUp();data=self.folder('data');files=self.docker.volume('shop_db');self.old_copy(data,volumes=['shop_db']);result=self.clean(**left)
                self.assertTrue((files/'db.sqlite').exists());self.assert_kept(data,result);self.assertEqual((result['volumes'],result['keptVolumes'],result['leftOutUnknown']),([],['shop_db'],True))
    def test_a_record_that_holds_the_exclusions_does_not_need_the_backups_later(self):
        data=self.folder('data');self.old_copy(data,leftOut=[]);result=self.clean(leftOut=None);self.assertFalse(data.exists());self.assertNotIn('leftOutUnknown',result)
    def test_containers_that_are_gone_without_a_record_of_their_data_are_reported(self):
        for delete in [True,False]:
            with self.subTest(delete=delete):
                self.setUp();data=self.folder('data');self.old_copy(data);self.docker.containers=[];result=self.run_op(helper.move_remove_old,deleteData=delete)
                self.assertTrue(data.exists());self.assertEqual((result.get('dataUnknown'),result['paths'],result['volumes']),(True,[],[]))
    def test_the_data_of_the_containers_that_are_left_is_deleted_and_the_rest_is_reported(self):
        data=self.folder('data');self.old_copy(data);record=json.loads((self.d/'retired.json').read_text());record['containers'].append({'id':'o2','name':'db','restartPolicy':'no'});(self.d/'retired.json').write_text(json.dumps(record))
        result=self.clean();self.assertEqual((result['paths'],result.get('dataUnknown')),([str(data)],True))
    def test_the_record_names_the_data_so_it_is_found_after_the_containers_are_gone(self):
        data=self.folder('data');files=self.docker.volume('shop_db');self.old_copy(data,volumes=['shop_db']);(self.d/'retired.json').unlink()
        self.docker.containers[0].update(Name='/web',HostConfig={});self.docker.containers[0]['Mounts']+=[{'Type':'bind','Source':'/srv/read-only','RW':False},{'Type':'bind','Source':'/var/run/docker.sock','RW':True}]
        self.run_op(helper.move_retire_source,config={'containers':['o1']},leftOut=['/srv/x']);record=json.loads((self.d/'retired.json').read_text())
        self.assertEqual((record.get('volumes'),record.get('binds'),record.get('leftOut')),(['shop_db'],[str(data)],['/srv/x']))
        self.docker.containers=[];result=self.clean();self.assertFalse(data.exists() or files.exists());self.assertEqual((result['paths'],result['volumes'],'dataUnknown' in result),([str(data)],['shop_db'],False))
    def broken(self,*folders):
        real=shutil.rmtree
        def failing(path,*args,**kw):
            if pathlib.Path(path) in folders:(pathlib.Path(path)/'app.db').unlink(missing_ok=True);raise OSError(16,'Device or resource busy')
            return real(path,*args,**kw)
        with patch('helper.shutil.rmtree',side_effect=failing),self.assertRaises(OSError):self.clean()
    def test_a_retry_that_keeps_the_data_reports_what_was_already_deleted_and_what_remains(self):
        first=self.folder('first');second=self.folder('second','app.db','rest.db');third=self.folder('third');files=self.docker.volume('shop_db');self.old_copy(first,second,third,volumes=['shop_db']);self.broken(second)
        result=self.run_op(helper.move_remove_old,deleteData=False)
        self.assertTrue((second/'rest.db').exists() and third.exists());self.assertFalse(first.exists() or files.exists())
        self.assertEqual((result['paths'],result['volumes'],result['dataKept']),([str(first)],['shop_db'],False));self.assertEqual((result['kept'],result.get('partlyDeleted'),result.get('stopped')),([posix(second),posix(third)],[posix(second)],True))
    def test_a_folder_that_was_partly_deleted_and_then_kept_is_reported(self):
        data=self.folder('data','app.db','media/photo.jpg');self.old_copy(data);self.broken(data);self.tables=[[DISK,mount(data/'media','nfs','0:50')]]
        result=self.clean();self.assert_kept(data,result,'media/photo.jpg');self.assertEqual(result.get('partlyDeleted'),[posix(data)])
    def test_data_whose_deletion_ended_without_an_answer_counts_as_deleted(self):
        data=self.folder('data');files=self.docker.volume('shop_db');self.old_copy(data,volumes=['shop_db']);real=shutil.rmtree
        def ended(path,*args,**kw):real(path,*args,**kw);raise OSError(5,'Input/output error')
        self.docker.lost=True
        with self.assertRaises(subprocess.TimeoutExpired):self.clean()
        with patch('helper.shutil.rmtree',side_effect=ended),self.assertRaises(OSError):self.clean()
        result=self.run_op(helper.move_remove_old,deleteData=False)
        self.assertEqual((result['paths'],result['volumes'],result['kept'],'partlyDeleted' in result),([str(data)],['shop_db'],[],False))
    def test_a_static_folder_is_deleted_only_when_the_record_the_backup_and_the_settings_agree(self):
        for title,record,backups,kept in [('all agree','site',['site'],None),('record only','site',[],None),('backup only',None,['site'],None),('settings changed','old',['old'],['old']),('backup differs','site',['old'],['old','site']),('record differs','old',['site'],['old','site']),('no evidence',None,[],['site'])]:
            with self.subTest(title):
                self.setUp();folders={name:self.folder(name,'index.html') for name in ['site','old']};text=lambda name:str(folders[name])
                (self.d/'retired.json').write_text(json.dumps({'containers':[],'static':True,**({'documentRoot':text(record)} if record else {})}))
                result=self.clean(config={'kind':'static','documentRoot':text('site')},documentRoots=[text(name) for name in backups])
                self.assertEqual((folders['site'].exists(),folders['old'].exists()),(kept is not None,True));self.assertEqual(result['kept'],[posix(folders[name]) for name in kept or []])
    def test_the_static_folder_is_recorded_when_the_old_copy_is_retired(self):
        self.run_op(helper.move_retire_source,config={'kind':'static','documentRoot':'/srv/site'},leftOut=['/srv/site/media']);record=json.loads((self.d/'retired.json').read_text())
        self.assertEqual((record.get('documentRoot'),record.get('leftOut')),('/srv/site',['/srv/site/media']))

    def stopped_removal(self,*folders):
        self.old_copy(*folders);(self.d/'retired.json').unlink();self.docker.containers[0].update(Name='/web',HostConfig={});self.run_op(helper.move_retire_source,config={'containers':['o1']})
        self.docker.stuck=True
        with self.assertRaises(subprocess.CalledProcessError):self.clean()
        self.docker.stuck=False;self.assertTrue((self.d/'removing.json').is_file())
    def test_a_removal_that_was_given_up_leaves_nothing_behind_for_the_next_old_copy(self):
        before=self.folder('before');after=self.folder('after');self.stopped_removal(before)
        self.run_op(helper.move_unretire_source);self.docker.containers=[{'Id':'o2','Name':'/web','HostConfig':{},'State':{'Running':False},'Mounts':[{'Type':'bind','Source':str(after),'RW':True}]}]
        self.run_op(helper.move_retire_source,config={'containers':['o2']});left=(self.d/'removing.json').exists();result=self.clean()
        self.assertTrue((before/'app.db').is_file(),'the folder of the earlier copy is not part of this one');self.assertFalse(after.exists());self.assertEqual((result['paths'],left),([str(after)],False))
    def test_a_repeated_retire_keeps_the_progress_of_an_unfinished_removal(self):
        first=self.folder('first');second=self.folder('second');self.stopped_removal(first,second);self.broken(second);progress=(self.d/'removing.json').read_text();self.assertFalse(first.exists())
        self.run_op(helper.move_retire_source,config={'containers':[]});self.assertEqual((self.d/'removing.json').read_text(),progress)
        self.folder('first','new-app.db');result=self.clean();self.assertTrue((first/'new-app.db').exists());self.assertEqual((second.exists(),result['paths']),(False,[str(first),str(second)]))
    def test_a_copy_that_was_started_again_keeps_the_progress_of_its_removal(self):
        data=self.folder('data');self.stopped_removal(data);added=self.folder('added');self.docker.containers[0]['State']['Running']=True
        self.docker.containers[0]['Mounts'].append({'Type':'bind','Source':str(added),'RW':True});self.run_op(helper.move_retire_source,config={'containers':['o1']})
        self.assertTrue((self.d/'removing.json').is_file());self.docker.containers[0]['State']['Running']=False;self.assertEqual(self.clean()['paths'],[str(data),str(added)])
    def test_a_repeated_retire_of_a_static_site_keeps_its_record_and_progress(self):
        site=self.folder('site','app.db','rest.db');config={'kind':'static','documentRoot':str(site)};self.run_op(helper.move_retire_source,config=config)
        with patch('helper.shutil.rmtree',side_effect=OSError(16,'busy')),self.assertRaises(OSError):self.clean(config=config)
        record,progress=[(self.d/name).read_text() for name in ('retired.json','removing.json')]
        self.run_op(helper.move_retire_source,config={**config,'documentRoot':str(self.folder('other'))});self.assertEqual([(self.d/name).read_text() for name in ('retired.json','removing.json')],[record,progress])

class SilentStorageTests(CleanupCase):
    class Hang(BaseException):pass
    REFUSED='The storage at %s does not answer, so DockNest removed nothing. Connect it or unmount it, then try again.'
    def setUp(self):
        super().setUp();self.dead={'/mnt/dead'};self.probed=[];self.tables=[[DISK,mount('/mnt/dead','nfs4','0:50'),mount('/mnt/nas','cifs','0:51')]]
        self.data=self.folder('data');self.files=self.docker.volume('shop_db');self.old_copy(self.data,volumes=['shop_db'])
    def probe(self,paths,seconds=5,wake=False):
        self.probed.append(list(paths));return {path:{'type':'timeout'} if self.silent(path) else {'type':'folder','uid':0,'gid':0,'mode':0o755} for path in paths}
    def silent(self,path):return any(helper.within(str(path).replace('\\','/'),place) for place in self.dead)
    def run_op(self,op,**req):
        def touching(real):
            def touch(path,*args,**kw):
                if self.silent(path):raise self.Hang(path)
                return real(path,*args,**kw)
            return touch
        with patch('os.path.realpath',touching(os.path.realpath)),patch('os.lstat',touching(os.lstat)),patch('os.readlink',touching(os.readlink)),patch('helper.probe_folders',side_effect=self.probe),\
            patch('helper.left_out_known',side_effect=lambda value:isinstance(value,list)),patch('helper.nginx_servers',return_value=getattr(self,'servers',[])):return super().run_op(op,**req)
    def other(self,source):self.docker.containers.append({'Id':'x1','State':{'Running':True},'Mounts':[{'Type':'bind','Source':source,'RW':True}]})
    def assert_refused(self,place='/mnt/dead',**req):
        with self.assertRaises(ValueError) as refused:self.run_op(helper.move_remove_old,**{'deleteData':True,**req})
        self.assertEqual(str(refused.exception),self.REFUSED%place);self.assertIn('o1',[c['Id'] for c in self.docker.containers]);self.assertFalse([call for call in self.docker.calls if 'rm' in call])
        self.assertTrue((self.data/'app.db').is_file() and (self.files/'db.sqlite').is_file());self.assertEqual([p.name for p in self.d.iterdir()],['retired.json'])
    def assert_removed(self,**req):
        result=self.clean(**req);self.assertEqual((result['containers'],result['volumes'],result['paths'],result['kept'],result['dataKept'],'keptVolumes' in result),(1,['shop_db'],[str(self.data)],[],False,False));self.assertFalse(self.data.exists() or self.files.exists())
    def test_a_left_out_folder_on_storage_that_does_not_answer_stops_the_removal_before_anything_is_removed(self):
        left=[{'source':'/mnt/dead/films','path':'/mnt/dead/films'}]
        for title,req,record in [('backups',{'leftOut':['/mnt/dead/films']},{}),('settings',{'config':{'mountExclusions':left}},{}),('record',{},{'mountExclusions':left}),('record of the backups',{},{'leftOut':['/mnt/dead/films']})]:
            with self.subTest(title):
                self.setUp();self.old_copy(self.data,volumes=['shop_db'],**record);self.assert_refused(**req);self.assert_refused(deleteData=False,**req);self.dead=set();self.assert_removed(**req)
    def test_a_folder_of_another_app_on_storage_that_does_not_answer_stops_the_removal_before_anything_is_removed(self):
        for delete in (True,False):
            with self.subTest(delete=delete):self.setUp();self.assert_refused(deleteData=delete,keepPaths=['/mnt/dead'])
        self.dead=set();self.assert_removed(keepPaths=['/mnt/dead'])
    def test_a_container_docknest_does_not_manage_on_storage_that_does_not_answer_stops_the_removal_before_anything_is_removed(self):
        self.other('/mnt/dead/media');self.assert_refused();self.dead=set();self.assert_removed()
    def test_a_folder_a_volume_or_a_web_root_on_storage_that_does_not_answer_stops_the_removal(self):
        self.docker.containers[0]['Mounts'].append({'Type':'bind','Source':'/mnt/dead/shop','RW':True});self.assert_refused()
        self.setUp();self.docker.volumes['shop_db']['Mountpoint']='/mnt/dead/volumes/shop_db/_data';self.assert_refused()
        for children in ([('root',['/mnt/dead/site'],[])],[('location',['/'],[('root',['/mnt/dead/site'],[])])]):self.setUp();self.servers=[('site.conf',['shop.example.com'],children)];self.assert_refused()
        self.servers=[('site.conf',['shop.example.com'],[('root',['/mnt/dead/site'],[]),('location',['/'],[('proxy_pass',['http://127.0.0.1:8080'],[])])])];self.assert_removed()
    def test_a_removal_that_was_already_started_does_not_say_that_nothing_was_removed(self):
        again='The storage at /mnt/dead does not answer, so DockNest did not remove anything more. Connect it or unmount it, then try again.'
        with patch('helper.shutil.rmtree',side_effect=OSError(16,'busy')),self.assertRaises(OSError):self.clean()
        self.assertEqual((self.docker.containers,self.files.exists()),([],False));calls=len(self.docker.calls);progress=(self.d/'removing.json').read_text()
        for delete in (True,False):
            with self.assertRaises(ValueError) as refused:self.run_op(helper.move_remove_old,deleteData=delete,keepPaths=['/mnt/dead'])
            self.assertEqual(str(refused.exception),again)
        self.assertFalse([call for call in self.docker.calls[calls:] if 'rm' in call]);self.assertTrue((self.data/'app.db').is_file());self.assertEqual((self.d/'removing.json').read_text(),progress)
        self.dead=set();self.assertEqual(self.clean(keepPaths=['/mnt/dead'])['paths'],[str(self.data)])
        self.setUp();self.docker.containers=[]
        with self.assertRaises(ValueError) as refused:self.clean(keepPaths=['/mnt/dead'])
        self.assertEqual(str(refused.exception),again)
    def test_many_folders_on_one_mount_ask_its_storage_once(self):
        self.assert_removed(keepPaths=['/mnt/nas/%d/data'%n for n in range(2000)],leftOut=['/mnt/nas/films']);self.assertEqual(self.probed,[['/mnt/nas']])
        self.setUp();self.assert_refused(keepPaths=['/mnt/nas/a','/mnt/dead/a','/mnt/nas/b','/mnt/dead/b']);self.assertEqual(self.probed,[['/mnt/nas','/mnt/dead']])
    def test_storage_that_answers_changes_nothing_and_storage_that_is_not_needed_is_not_asked(self):
        self.other('/mnt/nas/media');self.assert_removed(keepPaths=['/mnt/nas/site','/srv/other'],leftOut=['/mnt/nas/films']);self.assertEqual(self.probed,[['/mnt/nas']])
        self.setUp();self.assert_removed(keepPaths=['/srv/other']);self.assertEqual(self.probed,[])
        self.setUp();self.other('/mnt/dead/media');self.docker.containers[0]['Mounts'].append({'Type':'bind','Source':'/mnt/dead/shop','RW':True})
        result=self.run_op(helper.move_remove_old,deleteData=False);self.assertEqual((result['dataKept'],self.probed),(True,[]),'data that is kept is not looked at')
    def test_storage_that_answers_with_an_error_does_not_stop_the_removal(self):
        self.dead=set()
        with patch.object(self,'probe',side_effect=lambda paths,*_:dict.fromkeys(paths)):self.assert_removed(keepPaths=['/mnt/nas/site'])
    def test_a_local_disk_mounted_below_storage_that_does_not_answer_is_found(self):
        self.tables=[[DISK,mount('/mnt/dead','nfs4','0:50'),mount('/mnt/dead/disk','ext4','8:33')]];self.assert_refused(keepPaths=['/mnt/dead/disk/site'])
    def test_storage_that_mounts_on_demand_is_asked_by_its_own_name(self):
        waiting=[DISK,mount('/net','autofs','0:60'),mount('/mnt/dead','autofs','0:61')]
        self.tables=[waiting];self.assert_refused(keepPaths=['/mnt/dead/site']);self.assertEqual(self.probed,[['/mnt/dead']])
        self.setUp();self.dead={'/net/files'};self.tables=[waiting];self.assert_refused('/net/files',keepPaths=['/net/other/site','/net/files/site','/net/files/more']);self.assertEqual(self.probed,[['/net'],['/net/other','/net/files']])
        self.setUp();self.dead=set();self.tables=[waiting,[*waiting,mount('/mnt/dead','nfs4','0:62')]];self.assert_removed(keepPaths=['/mnt/dead/a','/mnt/dead/b']);self.assertEqual(self.probed,[['/mnt/dead']])
    def test_storage_that_needs_time_to_wake_up_is_waited_for_like_in_a_backup(self):
        self.dead=set();answer=self.probe
        def slow(paths,seconds=5,wake=False):return answer(paths) if seconds>=8 else {path:{'type':'timeout'} for path in paths}
        with patch.object(self,'probe',side_effect=slow):self.assert_removed(keepPaths=['/mnt/nas/site'])
        self.assertEqual(self.probed,[['/mnt/nas']])
    def test_a_folder_that_mounts_on_demand_is_woken(self):
        waiting=[DISK,mount('/mnt/dead','autofs','0:61')];self.dead=set();self.tables=[waiting,[*waiting,mount('/mnt/dead','nfs4','0:62')]];answer=self.probe;woken=[]
        def probe(paths,seconds=5,wake=False):woken.append(wake);return answer(paths)
        with patch.object(self,'probe',side_effect=probe):self.assert_removed(keepPaths=['/mnt/dead/site'])
        self.assertEqual(woken,[True])
    def test_storage_that_mounts_in_many_steps_is_waited_for_two_minutes_in_total(self):
        places=['/net'+''.join('/%d'%n for n in range(1,depth)) for depth in range(1,12)]
        for each,asked in ((24,5),(25,5),(1,11)):
            with self.subTest(each=each):
                self.setUp();self.dead=set();self.tables=[[DISK,*(mount(place,'autofs','0:%d'%(70+n)) for n,place in enumerate(places[:count]))] for count in range(1,12)];clock=[100.0];limits=[]
                def slow(paths,seconds=5,wake=False):
                    self.probed.append(list(paths));limits.append(seconds);clock[0]+=min(each,seconds);return {path:{'type':'folder' if each<=seconds else 'timeout'} for path in paths}
                with patch.object(self,'probe',side_effect=slow),patch('helper.time.monotonic',side_effect=lambda:clock[0]):
                    if each==1:self.assert_removed(keepPaths=[places[-1]])
                    else:self.assert_refused(places[asked if each==24 else asked-1],keepPaths=[places[-1]])
                self.assertEqual(self.probed,[[place] for place in places[:asked]]);self.assertLessEqual(clock[0]-100,120);self.assertEqual(limits[:4],[30]*4)
    @unittest.skipUnless(os.name=='posix','Uses real symbolic links')
    def test_storage_that_does_not_answer_is_found_through_a_symbolic_link(self):
        (self.base/'srv'/'link').symlink_to('/mnt/dead/site');self.assert_refused(keepPaths=[str(self.base/'srv'/'link')])

class OldVolumeTests(CleanupCase):
    def test_volumes_that_are_kept_with_the_data_are_never_offered_by_server_cleanup(self):
        name='a'*64
        for title,volumes in [('nothing deleted',[name]),('one volume is already gone',[name,'gone'])]:
            with self.subTest(title):
                self.setUp()
                for volume in volumes:self.docker.volume(volume)
                self.old_copy(volumes=volumes);self.docker.volumes.pop('gone',None);result=self.run_op(helper.move_remove_old,deleteData=False)
                with patch('helper.MOVES_ROOT',self.base/'moves'),patch('helper.RESTORE_TESTS_ROOT',self.base/'tests'):journals=helper.cleanup_journals()
                facts={'containers':[],'images':[],'volumes':[{**self.docker.volumes[name],'CreatedAt':'2020-01-01T00:00:00Z'}],'snapshotImages':set(),'journals':journals,'now':helper.time.time(),'mounts':[DISK]}
                eligible,kept=helper.cleanup_classify(facts,helper.cleanup_protect({}));self.assertEqual(([v['id'] for v in eligible],[(v['id'],v['reason']) for v in kept]),([],[(name,'move')]))
                self.assertEqual((result['keptVolumes'],result['dataKept'],'stopped' in result),([name],True,False))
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
                self.assertTrue((files/'media'/'photo.jpg').is_file(),'the only copy is still there');self.assertEqual((files/'media'/'photo.jpg').read_text(),'only copy')
                self.assertNotIn(['volume','rm','shop_db'],self.docker.calls);self.assertEqual(result['volumes'],['plain']);self.assertEqual(result.get('keptVolumes'),['shop_db'])
    def test_a_volume_with_only_a_size_limit_is_deleted(self):
        self.docker.volume('shop_db',Options={'size':'10G'});self.old_copy(volumes=['shop_db']);self.assertEqual(self.clean()['volumes'],['shop_db'])
    def test_a_volume_that_is_already_gone_does_not_stop_the_removal(self):
        self.docker.volume('gone');self.docker.volume('shop_db');self.old_copy(volumes=['gone','shop_db']);del self.docker.volumes['gone']
        self.assertEqual(self.clean()['volumes'],['shop_db'])
    def test_a_volume_another_container_uses_is_kept_and_reported(self):
        self.docker.volume('shared');self.old_copy(volumes=['shared'])
        self.docker.containers.append({'Id':'z','Mounts':[{'Type':'volume','Name':'shared','Source':'/x'}]})
        result=self.clean();self.assertIn('shared',self.docker.volumes);self.assertEqual((result['volumes'],result.get('keptVolumes')),([],['shared']))

    def test_a_volume_docker_cannot_describe_is_kept(self):
        for title,answer in UNREADABLE:
            with self.subTest(title):
                self.setUp();files=self.docker.volume('shop_db');self.old_copy(volumes=['shop_db']);self.docker.answer=answer;result=self.clean()
                self.assertTrue((files/'db.sqlite').exists());self.assertEqual((result['volumes'],result['keptVolumes']),([],['shop_db']))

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
    def test_a_volume_docker_cannot_describe_stops_the_removal_with_a_plain_message(self):
        for title,answer in UNREADABLE:
            with self.subTest(title):
                self.setUp();data,files=self.copy();self.docker.answer=answer
                with self.assertRaises(ValueError) as refused:self.run_op(helper.deploy_teardown)
                self.assertEqual(str(refused.exception),'DockNest could not read where the volume shop_db of this copy keeps its data on this server, so it does not delete the data of this copy. Check that Docker works there, then try again.')
                self.assertTrue(data.exists() and (files/'db.sqlite').exists() and self.d.exists());self.assertFalse([c for c in self.docker.calls if 'rm' in c])
                self.docker.answer=None;self.assertTrue(self.run_op(helper.deploy_teardown)['removed']);self.assertFalse(data.exists() or files.exists())
    def test_a_stopped_step_keeps_its_own_message(self):
        self.copy();self.docker.answer=ValueError('DockNest stopped this step.')
        with self.assertRaisesRegex(ValueError,'^DockNest stopped this step.$'):self.run_op(helper.deploy_teardown)

if __name__=='__main__':unittest.main()
