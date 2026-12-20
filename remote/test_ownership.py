import unittest, tempfile, pathlib, io, os, stat, tarfile, sys
from types import SimpleNamespace
from unittest.mock import patch
sys.path.insert(0,str(pathlib.Path(__file__).parent))
import helper_path
import helper

FILE,FOLDER,LINK=stat.S_IFREG,stat.S_IFDIR,stat.S_IFLNK

def member(name,kind='file',uid=1000,gid=1000,mode=0o644,link='',pax=None):
    info=tarfile.TarInfo(name);info.uid,info.gid,info.mode=uid,gid,mode
    info.type={'file':tarfile.REGTYPE,'folder':tarfile.DIRTYPE,'link':tarfile.SYMTYPE,'hardlink':tarfile.LNKTYPE}[kind]
    info.linkname=link;info.pax_headers=dict(pax or {})
    return info

def write_tar(path,members):
    with tarfile.open(path,'w',format=tarfile.PAX_FORMAT) as tar:
        for info in members:tar.addfile(info,io.BytesIO(b'') if info.isfile() else None)
    return path

class Disk:
    def __init__(self,root):
        self.root=str(root);self.entries={};self.links={};self.calls=[];self.inode=100
    def put(self,name,kind=FILE,uid=1000,gid=1000,mode=0o644,inode=None,target=None):
        self.inode+=1
        self.entries[os.path.join(self.root,*name.split('/'))]=SimpleNamespace(st_mode=kind|mode,st_uid=uid,st_gid=gid,st_ino=inode or self.inode,st_dev=7)
        if target is not None:self.links[os.path.join(self.root,*name.split('/'))]=target
    def lstat(self,path):
        self.calls.append(('lstat',path))
        parent=os.path.dirname(path)
        if parent in self.entries and not stat.S_ISDIR(self.entries[parent].st_mode):raise NotADirectoryError(20,'Not a directory',path)
        if path not in self.entries:raise FileNotFoundError(path)
        return self.entries[path]
    def readlink(self,path):
        self.calls.append(('readlink',path));return self.links[path]

def app_tree(disk):
    disk.put('data',FOLDER,mode=0o755)
    disk.put('data/uploads',FOLDER,mode=0o2775)
    disk.put('data/uploads/index.db',uid=1234,gid=5678,mode=0o640,inode=55)
    disk.put('data/uploads/copy.db',uid=1234,gid=5678,mode=0o640,inode=55)
    disk.put('data/bin',mode=0o755)
    disk.put('data/latest',LINK,mode=0o777,target='uploads/index.db')

APP=[member('data','folder',mode=0o755),member('data/uploads','folder',mode=0o2775),member('data/uploads/index.db',uid=1234,gid=5678,mode=0o640),
     member('data/uploads/copy.db','hardlink',uid=1234,gid=5678,mode=0o640,link='data/uploads/index.db'),member('data/bin',mode=0o4755),member('data/latest','link',mode=0o777,link='uploads/index.db')]

class Ownership(unittest.TestCase):
    def setUp(self):
        self.directory=tempfile.TemporaryDirectory();self.addCleanup(self.directory.cleanup)
        self.root=pathlib.Path(self.directory.name)/'restored';self.disk=Disk(self.root)
    def compare(self,members,translation=None,destination='/var/lib/app',state=None,archives=None):
        archive=archives or write_tar(pathlib.Path(self.directory.name)/'mount-0-0.tar',members)
        state=state or helper.ownership_state()
        helper.ownership_compare(state,archive,self.root,destination,translation,stat_of=self.disk.lstat,read_link=self.disk.readlink)
        return helper.ownership_summary(state)

    def test_a_matching_tree_passes_and_an_expected_setuid_strip_is_counted_not_flagged(self):
        app_tree(self.disk)
        summary=self.compare(APP)
        self.assertEqual(summary['compared'],6);self.assertEqual(summary['differences'],0);self.assertFalse(summary['partial'])
        self.assertEqual(summary['stripped'],{'setuid':1,'setgid':0,'capability':0})
        self.assertEqual(helper.ownership_status(summary),'passed')
        self.assertEqual(helper.ownership_detail(summary),'6 files compared; owners and permissions match; setuid removed 1')

    def test_changed_owner_group_and_numbers_are_reported_with_paths_relative_to_the_mount(self):
        app_tree(self.disk);self.disk.put('data/uploads/index.db',uid=0,gid=0,mode=0o640,inode=55)
        summary=self.compare(APP)
        self.assertEqual(summary['counts']['owner'],1);self.assertEqual(summary['counts']['group'],1);self.assertEqual(summary['differences'],2)
        self.assertEqual(summary['samples'][0],{'category':'owner','path':'var/lib/app/uploads/index.db','expected':'1234','actual':'0'})
        self.assertEqual(helper.ownership_status(summary),'noted')
        self.assertEqual(helper.ownership_detail(summary),'6 files compared; 2 differences: 1 owner, 1 group; setuid removed 1')

    def test_a_folder_keeps_setgid_and_sticky_so_losing_them_is_a_mode_difference(self):
        app_tree(self.disk);self.disk.put('data/uploads',FOLDER,mode=0o775)
        summary=self.compare(APP)
        self.assertEqual(summary['counts']['mode'],1)
        self.assertEqual(summary['samples'],[{'category':'mode','path':'var/lib/app/uploads','expected':'2775','actual':'0775'}])

    def test_setuid_and_setgid_kept_on_disk_match_the_backup_and_another_mode_change_is_still_seen(self):
        app_tree(self.disk);self.disk.put('data/bin',mode=0o4755)
        self.assertEqual(self.compare(APP)['stripped']['setuid'],0)
        self.disk.put('data/bin',mode=0o700)
        summary=self.compare(APP)
        self.assertEqual(summary['stripped']['setuid'],1);self.assertEqual(summary['samples'],[{'category':'mode','path':'var/lib/app/bin','expected':'0755','actual':'0700'}])

    def test_setgid_and_capabilities_on_files_are_expected_strips(self):
        self.disk.put('data',FOLDER,mode=0o755);self.disk.put('data/tool',mode=0o755);self.disk.put('data/group',mode=0o755)
        summary=self.compare([member('data','folder',mode=0o755),member('data/tool',mode=0o755,pax={'SCHILY.xattr.security.capability':'cap'}),member('data/group',mode=0o2755)])
        self.assertEqual(summary['stripped'],{'setuid':0,'setgid':1,'capability':1});self.assertEqual(summary['differences'],0)
        self.assertIn('setgid removed 1; capabilities removed 1',helper.ownership_detail(summary))

    def test_symlinks_are_compared_by_target_and_never_followed(self):
        app_tree(self.disk);self.disk.links[os.path.join(str(self.root),'data','latest')]='../../etc/shadow'
        summary=self.compare(APP)
        self.assertEqual(summary['samples'],[{'category':'symlink','path':'var/lib/app/latest','expected':'uploads/index.db','actual':'../../etc/shadow'}])
        self.assertEqual([call for call in self.disk.calls if call[0]=='readlink'],[('readlink',os.path.join(str(self.root),'data','latest'))])

    def test_a_hard_link_restored_as_a_separate_file_is_reported(self):
        app_tree(self.disk);self.disk.put('data/uploads/copy.db',uid=1234,gid=5678,mode=0o640,inode=99)
        summary=self.compare(APP)
        self.assertEqual(summary['samples'],[{'category':'hardlink','path':'var/lib/app/uploads/copy.db','expected':'linked','actual':'separate'}])

    def test_missing_entries_and_changed_types_are_reported(self):
        app_tree(self.disk);del self.disk.entries[os.path.join(str(self.root),'data','bin')];self.disk.put('data/latest',FILE,mode=0o644)
        summary=self.compare(APP)
        self.assertEqual(summary['counts']['missing'],1);self.assertEqual(summary['counts']['type'],1)
        self.assertIn({'category':'type','path':'var/lib/app/latest','expected':'link','actual':'file'},summary['samples'])

    def test_rootless_ids_are_compared_after_the_id_map_translation(self):
        source={'uid':1000,'gid':1000,'subuid':[100000,65536],'subgid':[100000,65536]};target={'uid':2000,'gid':2000,'subuid':[300000,65536],'subgid':[300000,65536]}
        self.disk.put('data',FOLDER,uid=2000,gid=2000,mode=0o755);self.disk.put('data/file',uid=300033,gid=300033,mode=0o600)
        members=[member('data','folder',uid=1000,gid=1000,mode=0o755),member('data/file',uid=100033,gid=100033,mode=0o600)]
        self.assertEqual(self.compare(members,(source,target))['differences'],0)
        self.assertEqual(self.compare(members)['differences'],4,'without the map the raw numbers differ')

    def test_incremental_levels_override_earlier_ones_and_deleted_entries_are_not_missing(self):
        base=pathlib.Path(self.directory.name)
        level0=write_tar(base/'level0.tar',[member('data','folder',mode=0o755,pax={'GNU.dumpdir':'Yold.txt\0Ykeep.txt\0'}),member('data/old.txt'),member('data/keep.txt',mode=0o600)])
        level1=write_tar(base/'level1.tar',[member('data','folder',mode=0o755,pax={'GNU.dumpdir':'Nkeep.txt\0Ynew.txt\0'}),member('data/new.txt',mode=0o640)])
        self.disk.put('data',FOLDER,mode=0o755);self.disk.put('data/keep.txt',mode=0o600);self.disk.put('data/new.txt',mode=0o640)
        summary=self.compare(None,archives=[level0,level1])
        self.assertEqual(summary['compared'],3);self.assertEqual(summary['differences'],0)

    def test_limits_stop_early_as_partial_without_failing(self):
        app_tree(self.disk)
        with patch.object(helper,'OWNERSHIP_LIMIT',2):summary=self.compare(APP)
        self.assertTrue(summary['partial']);self.assertEqual(summary['compared'],2);self.assertEqual(helper.ownership_status(summary),'noted')
        self.assertTrue(helper.ownership_detail(summary).endswith('stopped at the size or time limit'))
        quiet={'compared':5,'differences':0,'partial':True,'counts':{name:0 for name in helper.OWNERSHIP_CATEGORIES},'stripped':{'setuid':0,'setgid':0,'capability':0},'samples':[]}
        self.assertEqual(helper.ownership_detail(quiet),'5 files compared; no differences in the files compared; stopped at the size or time limit')
        self.assertNotIn('match',helper.ownership_detail(quiet))
        ticks=iter([0,0,0,999,999,999,999,999,999,999])
        summary=self.compare(APP,state=helper.ownership_state(clock=lambda:next(ticks)))
        self.assertTrue(summary['partial']);self.assertEqual(summary['compared'],1)

    def test_reading_archive_headers_counts_against_the_time_limit(self):
        base=pathlib.Path(self.directory.name)
        big=write_tar(base/'big.tar',[member('data','folder',mode=0o755)]+[member('data/f%05d'%n) for n in range(2500)])
        ticks=iter([0,0]+[999]*10)
        state=helper.ownership_state(clock=lambda:next(ticks))
        entries=helper.expected_entries([big],state)
        self.assertTrue(state['partial']);self.assertEqual(len(entries),1000)
        ticks=iter([0]+[999]*10)
        summary=self.compare(None,archives=[big],state=helper.ownership_state(clock=lambda:next(ticks)))
        self.assertTrue(summary['partial']);self.assertEqual(summary['compared'],0);self.assertEqual(self.disk.calls,[])

    def test_a_folder_a_later_level_replaced_with_a_link_or_file_drops_its_old_children(self):
        base=pathlib.Path(self.directory.name)
        level0=write_tar(base/'level0.tar',[member('data','folder',mode=0o755,pax={'GNU.dumpdir':'Dx\0Dy\0'}),member('data/x','folder',mode=0o755,pax={'GNU.dumpdir':'Yf\0'}),member('data/x/f'),member('data/y','folder',mode=0o755,pax={'GNU.dumpdir':'Yf\0'}),member('data/y/f')])
        level1=write_tar(base/'level1.tar',[member('data','folder',mode=0o755,pax={'GNU.dumpdir':'Yx\0Dy\0'}),member('data/x','link',link='y')])
        self.assertEqual(sorted(helper.expected_entries([level0,level1],helper.ownership_state())),['data','data/x','data/y','data/y/f'])
        level2=write_tar(base/'level2.tar',[member('data','folder',mode=0o755,pax={'GNU.dumpdir':'Yy\0Dx\0'}),member('data/y')])
        self.assertEqual(sorted(helper.expected_entries([level0,level2],helper.ownership_state())),['data','data/x','data/x/f','data/y'])

    def test_children_under_a_restored_link_or_file_are_missing_and_never_looked_up_through_it(self):
        self.disk.put('data',FOLDER,mode=0o755);self.disk.put('data/sub',LINK,mode=0o777,target='/etc');self.disk.put('data/other',FOLDER,mode=0o755)
        archive=[member('data','folder',mode=0o755),member('data/sub','folder',mode=0o755),member('data/sub/a'),member('data/sub/deep','folder',mode=0o755),member('data/sub/deep/b'),member('data/other','folder',mode=0o755),member('data/other/c')]
        self.disk.entries[os.path.join(str(self.root),'data','other')]=SimpleNamespace(st_mode=FILE|0o644,st_uid=1000,st_gid=1000,st_ino=9,st_dev=7)
        summary=self.compare(archive)
        self.assertEqual(summary['counts']['type'],2);self.assertEqual(summary['counts']['missing'],4);self.assertEqual(summary['compared'],7)
        looked=[call[1] for call in self.disk.calls if call[0]=='lstat']
        self.assertFalse([path for path in looked if path.startswith(os.path.join(str(self.root),'data','sub')+os.sep)],looked)
        self.assertFalse([call for call in self.disk.calls if call[0]=='readlink'])

    def test_a_hard_link_that_points_outside_the_folder_is_not_looked_up(self):
        self.disk.put('data',FOLDER,mode=0o755);self.disk.put('data/a')
        summary=self.compare([member('data','folder',mode=0o755),member('data/a','hardlink',link='../outside')])
        self.assertEqual(summary['counts']['hardlink'],1)
        self.assertFalse([call for call in self.disk.calls if 'outside' in call[1]])

    def test_samples_are_capped_and_paths_lose_control_and_direction_characters(self):
        names=['data']+['data/f%02d\u202e\x07\u061c\u2028\u2029'%n for n in range(30)]
        self.disk.put('data',FOLDER,mode=0o755)
        for name in names[1:]:self.disk.put(name,uid=0,mode=0o644)
        summary=self.compare([member('data','folder',mode=0o755)]+[member(name) for name in names[1:]])
        self.assertEqual(summary['counts']['owner'],30);self.assertEqual(len(summary['samples']),20)
        self.assertEqual(summary['samples'][0]['path'],'var/lib/app/f00')
        self.assertEqual(helper.ownership_detail(summary),'31 files compared; 30 differences: 30 owners')

    def test_static_sites_show_paths_inside_the_website_folder(self):
        self.disk.put('site',FOLDER,mode=0o755);self.disk.put('site/index.html',mode=0o600)
        summary=self.compare([member('site','folder',mode=0o755),member('site/index.html',mode=0o644)],destination='')
        self.assertEqual(summary['samples'],[{'category':'mode','path':'index.html','expected':'0644','actual':'0600'}])

    def test_the_check_reads_metadata_only_and_never_changes_files(self):
        app_tree(self.disk)
        refused=lambda *a,**k:self.fail('the ownership check must not change files')
        with patch.object(os,'chmod',refused),patch.object(os,'chown',refused,create=True),patch.object(os,'lchown',refused,create=True),patch.object(os,'fchmod',refused,create=True),patch.object(os,'removexattr',refused,create=True):
            self.compare(APP)
        self.assertEqual({call[0] for call in self.disk.calls},{'lstat','readlink'})

    def test_a_check_that_cannot_read_its_archive_is_skipped_and_never_fails(self):
        check=helper.ownership_check(helper.restored_ownership([(pathlib.Path(self.directory.name)/'absent.tar',self.root,'/data')]))
        self.assertEqual(check,{'name':'Files and permissions','kind':'ownership','target':None,'status':'skipped','detail':'Owners and permissions could not be compared.'})
        self.assertEqual(helper.ownership_check({'compared':2,'differences':1,'partial':False,'counts':{**{k:0 for k in helper.OWNERSHIP_CATEGORIES},'owner':1},'stripped':{'setuid':0,'setgid':0,'capability':0},'samples':[]})['status'],'noted')


if __name__=='__main__':
    unittest.main()
