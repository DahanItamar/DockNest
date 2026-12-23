import base64, hashlib, io, json, os, pathlib, sys, tempfile, time, unittest, uuid
from unittest.mock import patch
sys.path.insert(0,str(pathlib.Path(__file__).parent))
import helper_path
import helper
from boot_recovery import recover_jobs

SITE='11111111-2222-4333-8444-555555555555'
MOVE='0b5e8d3c-1f2a-4c3d-9e8f-123456789abc'
PAGE=b'<!doctype html><!-- dbm-maintenance-v1 --><p>Back soon</p>'

class MaintenanceCase(unittest.TestCase):
    def setUp(self):
        holder=tempfile.TemporaryDirectory();self.addCleanup(holder.cleanup)
        self.base=pathlib.Path(holder.name);self.directory=self.base/'page';self.directory.mkdir()
        (self.directory/'ready').touch();(self.directory/'maintenance.html').write_bytes(PAGE)
        self.flag=self.directory/'enabled';self.healthy=True;self.public=None;self.health_body=b'app';self.warnings=[]
        for name,value in {'sync_directory':lambda *_:None,'sync_maintenance_flag':lambda *_:None,'public_probe':self.probe,'health':lambda *_,**__:self.healthy,'fetch':self.fetch,'skip_refused_probes':lambda cfg:cfg.setdefault('_skippedProbes',[]) and {} or {},
                'heal_lock':lambda *_:True,'inspect':self.missing,'request_runtime':lambda *_:None,'refuse_foreign_runtime':lambda *_:None,'restart_services':lambda *_:None,'warn':self.warnings.append}.items():
            item=patch('helper.'+name,side_effect=value);item.start();self.addCleanup(item.stop)
    def missing(self,ids):raise RuntimeError('No such object')
    def probe(self,m,domains=()):
        if self.public is not None:return self.public
        return (503,PAGE) if self.flag.exists() else (200,b'app')
    def fetch(self,url,timeout,domains=(),redirects=5):
        return (503,PAGE) if self.health_body is None and self.flag.exists() else (200,self.health_body or b'app')
    def config(self,**extra):
        return {'kind':'docker','containers':['shop'],'domains':['shop.example.invalid'],'stagingRoot':str(self.base),
            'maintenance':{'required':True,'directory':str(self.directory),'publicUrl':'https://shop.example.invalid/','healthUrl':'http://127.0.0.1:3500/',**extra}}
    def op(self,operation,**request):
        stream=io.StringIO()
        with patch.object(helper,'EVENT_STREAM',stream):helper.main({'operation':operation,'siteKey':SITE,**request})
        return json.loads(stream.getvalue().splitlines()[-1])['result']
    def person(self,enabled,**request):return self.op('maintenance',config=self.config(),enabled=enabled,**request)
    def backup(self):
        cfg=self.config();helper.maintenance(cfg,True);helper.maintenance(cfg,False)

class PersonsMaintenanceSurvivesJobs(MaintenanceCase):
    def test_a_backup_keeps_it(self):
        self.person(True);self.assertTrue(self.flag.exists())
        self.backup()
        self.assertTrue(self.flag.exists(),'the backup turned off maintenance a person turned on')
    def test_a_backup_that_stops_nothing_keeps_it(self):
        self.person(True);helper.maintenance(self.config(),False)
        self.assertTrue(self.flag.exists(),'the backup turned off maintenance a person turned on')
    def test_the_backup_watchdog_keeps_it(self):
        self.person(True);root=self.base/str(uuid.uuid4());root.mkdir()
        with patch('helper.os.getpgid',side_effect=ProcessLookupError,create=True),patch('helper.complete_recovery') as completed,patch('helper.atomic_json') as record:
            helper.recover(root,['shop'],self.config(),0,123)
        completed.assert_called_once();self.assertTrue(record.call_args.args[1]['recovered'])
        self.assertTrue(self.flag.exists(),'the watchdog turned off maintenance a person turned on')
    def test_boot_recovery_keeps_it(self):
        self.person(True);roots=self.base/'jobs';root=roots/str(uuid.uuid4());root.mkdir(parents=True)
        (root/'boot-recovery.json').write_text(json.dumps({'version':1,'bootId':'previous','running':['db'],'identities':{'db':'image-db'},'config':self.config()}))
        states=[{'Id':'db','Image':'image-db','State':{'Running':False}}]
        with patch('boot_recovery.private_path',side_effect=lambda p,*a,**k:pathlib.Path(p)),patch('boot_recovery.os.geteuid',return_value=0,create=True),patch('boot_recovery.inspect',return_value=states),\
             patch('boot_recovery.restart_services'),patch('boot_recovery.health',return_value=True),patch('boot_recovery.atomic_json'),patch('boot_recovery.complete_recovery'):
            self.assertEqual(recover_jobs([str(roots)],'current')['recovered'],1)
        self.assertTrue(self.flag.exists(),'boot recovery turned off maintenance a person turned on')
    def test_a_move_that_resumes_the_old_server_keeps_it(self):
        self.person(True)
        with patch('helper.MOVES_ROOT',self.base/'moves'),patch('helper.backup_plan',return_value={'restartOrder':[],'services':[]}),patch('helper.emit'):
            helper.move_resume_source({'moveId':MOVE,'config':self.config(),'running':[]})
        self.assertTrue(self.flag.exists(),'the move turned off maintenance a person turned on')
    def test_a_move_that_starts_the_stopped_copy_keeps_it(self):
        self.person(True);d=self.base/'moves'/MOVE;d.mkdir(parents=True)
        (d/'resources.json').write_text(json.dumps({'deployed':{'live':{'running':[]}}}));(d/'nginx.json').write_text(json.dumps({'maintenanceDirectory':str(self.directory)}))
        (d/'stopped.json').write_text(json.dumps({'containers':[]}))
        with patch('helper.MOVES_ROOT',self.base/'moves'),patch('helper.docker',return_value=b''),patch('helper.move_path',side_effect=lambda p,own=False:pathlib.Path(p)),patch('helper.emit'):
            helper.move_start_target({'moveId':MOVE})
        self.assertTrue(self.flag.exists(),'the move turned off maintenance a person turned on')
    def test_safe_edit_with_its_backup_keeps_it(self):
        self.person(True);self.backup()
        before=helper.edit_maintenance_on_now(self.config());helper.edit_maintenance(self.config(),True)
        if not before:helper.edit_maintenance(self.config(),False,['shop'])
        self.assertTrue(self.flag.exists(),'Safe Edit turned off maintenance a person turned on')

class WhoOwnsTheFlag(MaintenanceCase):
    def age(self,seconds):
        at=time.time()-seconds;os.utime(self.flag,(at,at));return self.flag.stat().st_mtime_ns
    def test_only_the_exact_word_in_a_small_regular_file_counts_as_a_persons(self):
        self.assertIsNone(helper.maintenance_holder(self.directory))
        for content,expected in ((b'manual','manual'),(b'',"job"),(b'manual\n','job'),(b'MANUAL','job'),(b' manual','job'),(b'manual'+b' '*100000,'job'),(b'job','job')):
            with self.subTest(content[:12]):
                self.flag.write_bytes(content);self.assertEqual(helper.maintenance_holder(self.directory),expected)
    @unittest.skipIf(os.name=='nt','symbolic links need rights on Windows')
    def test_a_symbolic_link_or_a_pipe_is_never_a_persons_flag(self):
        real=self.base/'elsewhere';real.write_bytes(b'manual');os.symlink(real,self.flag)
        self.assertEqual(helper.maintenance_holder(self.directory),'job')
        helper.maintenance(self.config(),False);self.assertFalse(os.path.lexists(self.flag));self.assertEqual(real.read_bytes(),b'manual')
        os.mkfifo(self.flag);self.assertEqual(helper.maintenance_holder(self.directory),'job')
    def test_a_job_leaves_the_content_and_the_time_of_the_flag_alone(self):
        self.person(True);before=self.age(3600)
        self.backup()
        self.assertEqual((self.flag.read_bytes(),self.flag.stat().st_mtime_ns),(b'manual',before))
    def test_a_job_still_needs_a_healthy_app(self):
        self.person(True);self.healthy=False
        with self.assertRaisesRegex(ValueError,'Health probe failed'):helper.maintenance(self.config(),False)
        self.assertTrue(self.flag.exists())
    def test_a_job_turns_its_own_page_off_as_before(self):
        helper.maintenance(self.config(),True);self.assertEqual(self.flag.read_bytes(),b'')
        helper.maintenance(self.config(),False);self.assertFalse(self.flag.exists())
    def test_a_flag_that_cannot_be_read_stays_up_and_does_not_fail_the_backup(self):
        self.person(True)
        with patch('helper.maintenance_holder',return_value='unknown'):self.backup()
        self.assertTrue(self.flag.exists());self.assertEqual(len(self.warnings),1)
        self.assertNotIn(str(self.directory),self.warnings[0])
    def test_a_read_error_is_not_mistaken_for_a_jobs_flag(self):
        self.person(True)
        with patch('helper.os.open',side_effect=PermissionError(13,'denied')):self.assertEqual(helper.maintenance_holder(self.directory),'unknown')
        with patch('helper.os.open',side_effect=OSError(5,'io')):self.assertEqual(helper.maintenance_holder(self.directory),'unknown')
    def test_taking_over_keeps_the_time_and_never_creates_a_flag(self):
        helper.adopt_maintenance(self.config());self.assertFalse(self.flag.exists())
        self.flag.touch();before=self.age(7200)
        helper.adopt_maintenance(self.config())
        self.assertEqual((self.flag.read_bytes(),self.flag.stat().st_mtime_ns),(b'manual',before))
    def test_taking_over_leaves_other_content_and_never_raises(self):
        self.flag.write_bytes(b'x');helper.adopt_maintenance(self.config());self.assertEqual(self.flag.read_bytes(),b'x')
        for cfg in ({},{'maintenance':None},{'maintenance':{'directory':'relative'}},{'maintenance':{'directory':str(self.base/'none')}}):helper.adopt_maintenance(cfg)
        self.flag.write_bytes(b'')
        with patch('helper.write_maintenance_owner',side_effect=OSError(28,'full')):helper.adopt_maintenance(self.config())
    def test_a_check_does_not_take_over_a_flag_a_job_may_have_just_made(self):
        app={'id':SITE,'config':self.config(),'ownerHold':True}
        self.flag.touch();self.assertEqual(self.op('maintenance-sync',apps=[app])['apps'][0]['holder'],'job')
        self.age(300);self.assertEqual(self.op('maintenance-sync',apps=[app])['apps'][0]['holder'],'manual')
    def test_a_flag_that_is_younger_than_the_upgrade_is_never_taken_over(self):
        app={'id':SITE,'config':self.config(),'ownerHold':True,'holdSeconds':3600}
        self.flag.touch();self.age(600);self.assertEqual(self.op('maintenance-sync',apps=[app])['apps'][0]['holder'],'job')
        self.age(3700);self.assertEqual(self.op('maintenance-sync',apps=[app])['apps'][0]['holder'],'manual')
    def capture_until_the_app_would_stop(self,**request):
        class Reached(Exception):pass
        cfg={**self.config(),'cleanShutdownConfirmed':True,'stagingRoot':str(self.base/'staging')};job=str(uuid.uuid4());container={'Id':'web','Image':'image','State':{'Running':True},'Mounts':[],'SizeRw':0}
        with patch('helper.preflight',return_value=[container]),patch('helper.backup_plan',return_value={'fingerprint':'plan','services':[],'restartOrder':['web']}),patch('helper.online_sqlite_checks'),\
             patch('helper.create_staging_root',side_effect=lambda path:pathlib.Path(path).mkdir(parents=True)),patch('helper.docker',return_value=b'[]'),patch('helper.mount_exclusions',return_value={}),\
             patch('helper.shutil.disk_usage',return_value=type('Usage',(),{'free':1<<50})()),patch('helper.atomic_json',side_effect=Reached),self.assertRaises(Reached):
            helper.capture({'config':cfg,'job':job,'planFingerprint':'plan',**request})
    def test_the_first_backup_after_the_upgrade_takes_a_page_over_before_it_stops_the_app(self):
        self.flag.touch();before=self.age(7200)
        self.capture_until_the_app_would_stop();self.assertEqual(self.flag.read_bytes(),b'')
        self.capture_until_the_app_would_stop(ownerHold=True,holdSeconds=7300);self.assertEqual(self.flag.read_bytes(),b'','a flag made after the upgrade is a job\'s')
        self.capture_until_the_app_would_stop(ownerHold=True,holdSeconds=60);self.assertEqual((self.flag.read_bytes(),self.flag.stat().st_mtime_ns),(b'manual',before))
        self.backup();self.assertTrue(self.flag.exists())
    def test_a_check_without_a_recorded_person_takes_nothing_over(self):
        self.flag.touch();self.age(86400)
        self.assertEqual(self.op('maintenance-sync',apps=[{'id':SITE,'config':self.config()}])['apps'][0]['holder'],'job')
    def test_a_stopped_copy_keeps_the_time_of_a_page_that_was_on(self):
        self.person(True);before=self.age(900);d=self.base/'moves'/MOVE;d.mkdir(parents=True);(d/'nginx.json').write_text(json.dumps({'maintenanceDirectory':str(self.directory)}))
        with patch('helper.MOVES_ROOT',self.base/'moves'),patch('helper.docker',return_value=b''),patch('helper.move_path',side_effect=lambda p,own=False:pathlib.Path(p)),patch('helper.atomic_json'),patch('helper.emit'):
            helper.move_stop_target({'moveId':MOVE})
        self.assertEqual((self.flag.read_bytes(),self.flag.stat().st_mtime_ns),(b'manual',before))
    def test_recovery_can_be_acknowledged_while_a_persons_page_is_on(self):
        cfg=self.config();cfg['_skippedProbes']=[];job=str(uuid.uuid4())
        self.flag.touch()
        with patch('helper.emit'),self.assertRaisesRegex(ValueError,'Maintenance remains enabled'):helper.verify_recovery({'job':job,'config':cfg})
        self.flag.write_bytes(b'manual')
        with patch('helper.emit') as emitted:helper.verify_recovery({'job':job,'config':cfg})
        self.assertTrue(emitted.call_args.kwargs['result']['healthVerified']);self.assertTrue(self.flag.exists())
    def test_set_up_does_not_open_an_app_a_person_closed(self):
        self.person(True);(self.directory/'ready').unlink()
        with patch('helper.os.geteuid',return_value=0,create=True),patch('helper.re.search',return_value=None),self.assertRaisesRegex(ValueError,'Turn maintenance off first'):helper.setup_maintenance({'siteId':SITE,'config':self.config()})
        self.assertEqual(self.flag.read_bytes(),b'manual')

class TurningOnAndOff(MaintenanceCase):
    def test_on_reports_the_state_of_the_server(self):
        result=self.person(True)
        self.assertEqual((result['code'],result['on'],result['holder'],result['ready']),(None,True,'manual',True));self.assertLess(result['onForSeconds'],5)
        self.assertEqual(result['pageSha256'],hashlib.sha256(PAGE).hexdigest())
        result=self.person(False);self.assertEqual((result['code'],result['on'],result['holder']),(None,False,None))
    def test_an_app_without_a_page_is_refused_instead_of_reported_as_on(self):
        (self.directory/'ready').unlink()
        result=self.person(True);self.assertEqual((result['code'],result['on']),('not_set_up',False));self.assertFalse(self.flag.exists())
    def test_a_page_that_does_not_show_in_public_is_undone(self):
        self.public=(200,b'app')
        result=self.person(True);self.assertEqual((result['code'],result['on']),('public_check',False));self.assertFalse(self.flag.exists())
    def test_a_public_address_that_does_not_answer_is_undone(self):
        with patch('helper.public_probe',side_effect=TimeoutError()):result=self.person(True)
        self.assertEqual((result['code'],result['on']),('public_check',False))
    def test_a_health_address_behind_the_page_is_undone(self):
        self.health_body=None
        result=self.person(True);self.assertEqual((result['code'],result['on']),('health_behind_page',False));self.assertFalse(self.flag.exists())
    def test_an_unhealthy_app_can_be_closed(self):
        self.healthy=False
        with patch('helper.fetch',side_effect=OSError('refused')):self.assertEqual((self.person(True)['code'],self.flag.read_bytes()),(None,b'manual'))
    def test_a_jobs_flag_left_behind_is_taken_over_and_given_back_when_turning_on_fails(self):
        self.flag.touch();self.assertEqual(self.person(True)['holder'],'manual')
        self.flag.write_bytes(b'');self.health_body=None
        self.assertEqual((self.person(True)['code'],self.flag.read_bytes()),('health_behind_page',b''))
    def test_the_page_can_be_sent_first(self):
        page=PAGE+b'new';result=self.person(True,page=base64.b64encode(page).decode(),pageSha256=hashlib.sha256(page).hexdigest())
        self.assertEqual((result['code'],result['pageSha256']),(None,hashlib.sha256(page).hexdigest()))
    def test_a_page_that_arrives_damaged_stops_turning_on(self):
        result=self.person(True,page=base64.b64encode(b'half').decode(),pageSha256='0'*64)
        self.assertEqual((result['code'],result['on']),('publish_failed',False));self.assertEqual((self.directory/'maintenance.html').read_bytes(),PAGE)
    def test_off_needs_a_healthy_app_and_keeps_the_owner_and_the_time(self):
        self.person(True);at=time.time()-500;os.utime(self.flag,(at,at));before=self.flag.stat().st_mtime_ns
        self.healthy=False;self.assertEqual(self.person(False)['code'],'unhealthy')
        self.healthy=True;self.public=(502,b'bad gateway');self.assertEqual(self.person(False)['code'],'public_check')
        self.assertEqual((self.flag.read_bytes(),self.flag.stat().st_mtime_ns),(b'manual',before))
    def test_off_works_when_the_set_up_marker_is_gone(self):
        self.person(True);(self.directory/'ready').unlink()
        self.assertEqual((self.person(False)['code'],self.flag.exists()),(None,False))
    def test_off_when_already_off_never_turns_it_on(self):
        self.public=(502,b'bad gateway')
        self.assertEqual((self.person(False)['code'],self.flag.exists()),(None,False))
    def test_a_busy_app_changes_nothing(self):
        with patch('helper.heal_lock',return_value=None),patch('helper.time.sleep'),patch('helper.time.monotonic',side_effect=range(0,1000,20)):self.assertEqual(self.person(True)['code'],'busy')
        self.assertFalse(self.flag.exists())
    def docker(self,**states):
        def inspect(ids):
            if any(name not in states for name in ids):raise RuntimeError('No such object')
            return [{'Id':'id-'+name,'Name':'/'+name,'State':{'Running':states[name] is True,'Status':'running' if states[name] is True else 'exited','ExitCode':0 if states[name] in (True,'always','once') else 137},'HostConfig':{'RestartPolicy':{'Name':'always' if states[name]=='always' else 'no'}}} for name in ids]
        return patch('helper.inspect',side_effect=inspect),patch('helper.health',side_effect=lambda names,*_,**__:all(states[name] is True for name in names))
    def switch(self,enabled,names,states,**request):
        cfg={**self.config(),'containers':names};inspect,health=self.docker(**states)
        with inspect,health,patch('helper.time.sleep'),patch('helper.time.monotonic',side_effect=range(0,10000,10)):return self.op('maintenance',config=cfg,enabled=enabled,**request)['code']
    def test_only_the_containers_that_ran_when_it_was_turned_on_must_run_again(self):
        names=['web','db','migrate']
        for request in ({},{'dueSeconds':0}):
            with self.subTest(request):
                self.assertIsNone(self.switch(True,names,{'web':True,'db':True,'migrate':False}))
                self.assertEqual(self.switch(False,names,{'web':True,'db':False,'migrate':False},**request),'unhealthy','a stopped container that ran before')
                self.assertEqual(self.switch(False,names,{'web':True,'migrate':False},**request),'unhealthy','a missing container that ran before')
                self.assertTrue(self.flag.exists());self.assertIsNone(self.switch(False,names,{'web':True,'db':True,'migrate':False},**request));self.assertFalse(self.flag.exists())
    def test_a_container_with_a_new_name_must_run_unless_it_is_a_finished_one_time_container(self):
        for old,new,states,code in ((['web','db'],['shop','db'],{'shop':False},'unhealthy'),(['web','db'],['shop','db'],{'shop':'always'},'unhealthy'),(['web','db'],['shop','db'],{},'unhealthy'),(['web','db'],['shop','db'],{'shop':True},None),
                (['web','db'],['web','db','setup'],{'web':True,'setup':'once'},None),(['web','db'],['web','db','setup'],{'web':True,'setup':False},'unhealthy'),(['web','db','old'],['web','db','old'],{'web':True,'old':False},None)):
            with self.subTest(names=new,states=states):
                self.assertIsNone(self.switch(True,old,{'web':True,'db':True,'old':False}))
                self.assertEqual(self.switch(False,new,{'db':True,**states}),code);self.assertEqual(self.flag.exists(),code is not None);self.flag.unlink(missing_ok=True)
    def test_a_failed_off_names_the_containers_that_are_not_running(self):
        names=['web','db','migrate']
        self.assertIsNone(self.switch(True,names,{'web':True,'db':True,'migrate':False}))
        for states,stopped in (({'web':True,'db':False,'migrate':False},['db']),({'migrate':False},['web','db'])):
            inspect,health=self.docker(**states)
            with self.subTest(states),inspect,health:self.assertEqual(self.op('maintenance',config={**self.config(),'containers':names},enabled=False).get('stopped'),stopped)
        inspect,_=self.docker(web=True,db=True,migrate=False)
        with inspect,patch('helper.health',return_value=False):result=self.op('maintenance',config={**self.config(),'containers':names},enabled=False)
        self.assertEqual((result['code'],'stopped' in result),('unhealthy',False),'every container runs, so the health check itself failed')
    def test_turning_on_again_keeps_the_first_list(self):
        names=['web','db'];self.assertIsNone(self.switch(True,names,{'web':True,'db':True}));before=self.flag.read_bytes()
        self.assertIsNone(self.switch(True,names,{'web':True,'db':False}));self.assertEqual(self.flag.read_bytes(),before)
        self.assertEqual(self.switch(False,names,{'web':True,'db':False}),'unhealthy')
        self.public=(502,b'bad gateway');self.assertEqual(self.switch(False,names,{'web':True,'db':True}),'public_check');self.assertEqual(self.flag.read_bytes(),before,'a failed off keeps the list')
    def test_without_a_usable_list_every_container_must_run(self):
        names=['web','migrate'];states={'web':True,'migrate':False}
        for content in (b'manual',b'manual\n{',b'manual\n{}',b'manual\n{"other":"other"}',b'manual\n{"web":1}'):
            with self.subTest(content):
                self.flag.write_bytes(content);self.assertEqual(helper.maintenance_holder(self.directory),'manual');self.assertEqual(self.switch(False,names,states),'unhealthy')
        self.flag.unlink();self.assertIsNone(self.switch(True,names,{'web':False,'migrate':False}));self.assertEqual(self.flag.read_bytes(),b'manual','an app that was down leaves no list')
        self.flag.write_bytes(b'');self.assertIsNone(self.switch(True,names,states));self.assertEqual(self.flag.read_bytes(),b'manual','a job may have stopped containers')
    def test_a_persons_flag_is_never_seen_without_its_owner(self):
        seen=[]
        def watched(name):
            real=getattr(os,name)
            def call(*args,**kwargs):
                if self.flag.exists():seen.append(self.flag.stat().st_size)
                return real(*args,**kwargs)
            return patch('helper.os.'+name,side_effect=call)
        with watched('open'),watched('close'),watched('utime'):self.assertIsNone(self.person(True)['code'])
        self.assertTrue(seen);self.assertNotIn(0,seen,'a helper that is stopped here would leave a flag that counts as a job\'s')
    def test_a_temporary_file_that_was_left_behind_does_nothing(self):
        (self.directory/'enabled.tmp-left').write_bytes(b'manual');self.assertFalse(self.op('maintenance-sync',apps=[{'id':SITE,'config':self.config()}])['apps'][0]['on'])
        self.assertIsNone(self.person(True)['code']);self.assertIsNone(self.person(False)['code']);self.assertFalse(self.flag.exists())
        self.assertEqual([item.name for item in self.directory.glob('enabled*')],['enabled.tmp-left'])
    def test_off_can_skip_the_checks_only_when_it_is_asked_to(self):
        self.person(True);self.healthy=False;self.public=(502,b'bad gateway')
        self.assertEqual((self.person(False)['code'],self.flag.exists()),('unhealthy',True))
        self.assertEqual((self.person(False,openAnyway='yes')['code'],self.flag.exists()),('unhealthy',True))
        result=self.person(False,openAnyway=True);self.assertEqual((result['code'],result['on'],self.flag.exists()),(None,False,False))
    def test_a_container_that_is_gone_is_a_failed_check_and_never_blocks_opening_anyway(self):
        self.person(True)
        with patch('helper.health',side_effect=RuntimeError('No such object: shop')):
            self.assertEqual((self.person(False)['code'],self.flag.exists()),('unhealthy',True))
            self.assertEqual((self.person(False,openAnyway=True)['code'],self.flag.exists()),(None,False))
    def test_a_timed_end_and_a_backup_never_skip_the_checks(self):
        self.person(True);self.healthy=False;waits=[]
        with patch('helper.time.sleep',side_effect=waits.append),patch('helper.time.monotonic',side_effect=lambda:len(waits)*2.0):self.assertEqual(self.person(False,dueSeconds=0,openAnyway=True)['code'],'unhealthy')
        self.flag.write_bytes(b'')
        with self.assertRaisesRegex(ValueError,'Health probe failed'):helper.maintenance(self.config(),False)
    def test_a_helper_user_without_the_lock_folder_can_still_switch(self):
        with patch('helper.heal_lock',side_effect=PermissionError(13,'denied')):self.assertIsNone(self.person(True)['code'])

class TimedEnd(MaintenanceCase):
    def end(self,due,**request):
        return self.person(False,dueSeconds=due,**request)
    def on_for(self,seconds):
        self.person(True);at=time.time()-seconds;os.utime(self.flag,(at,at))
    def test_it_ends_when_due_and_healthy(self):
        self.on_for(3700);self.assertEqual((self.end(3600)['code'],self.flag.exists()),(None,False))
    def test_it_is_not_due_by_the_clock_of_the_server(self):
        self.on_for(600);result=self.end(3600)
        self.assertEqual((result['code'],result['on']),('not_due',True));self.assertAlmostEqual(result['onForSeconds'],600,delta=3)
        self.assertEqual((self.end(3600,ignoreAge=True)['code'],self.flag.exists()),(None,False))
    def test_a_server_clock_that_went_back_is_not_due(self):
        self.on_for(-5000);result=self.end(60);self.assertEqual((result['code'],result['onForSeconds']),('not_due',0))
    def test_a_jobs_page_is_not_ended(self):
        self.flag.touch();self.assertEqual((self.end(0)['code'],self.flag.exists()),('not_manual',True))
    def test_a_page_that_is_already_off_is_done(self):
        self.assertEqual((self.end(0)['code'],self.flag.exists()),(None,False))
    def test_an_unhealthy_app_gets_a_minute_and_keeps_its_page(self):
        self.on_for(3700);self.healthy=False;waits=[]
        with patch('helper.time.sleep',side_effect=waits.append),patch('helper.time.monotonic',side_effect=lambda:len(waits)*2.0):result=self.end(3600)
        self.assertEqual((result['code'],result['holder']),('unhealthy','manual'));self.assertEqual(len(waits),30)
    def test_an_app_that_recovers_within_the_minute_ends(self):
        self.on_for(3700);self.healthy=False
        def recover(_):self.healthy=True
        with patch('helper.time.sleep',side_effect=recover):self.assertEqual((self.end(3600)['code'],self.flag.exists()),(None,False))

class CheckAndPublish(MaintenanceCase):
    def app(self,name,ready=True,**extra):
        directory=self.base/name;directory.mkdir()
        if ready:(directory/'ready').touch()
        (directory/'maintenance.html').write_bytes(PAGE)
        cfg=self.config();cfg['maintenance']['directory']=str(directory)
        return {'id':name,'config':cfg,**extra},directory
    def test_one_bad_app_never_stops_the_rest(self):
        page=PAGE+b'new';sha=hashlib.sha256(page).hexdigest()
        good,first=self.app('good',page=sha);missing,second=self.app('missing',ready=False,page=sha);last,third=self.app('last',page=sha)
        unsafe={'id':'unsafe','config':{'maintenance':{'directory':'../etc'}},'page':sha};broken={'id':'broken'}
        result={app['id']:app for app in self.op('maintenance-sync',apps=[good,unsafe,broken,missing,last],pages={sha:base64.b64encode(page).decode()})['apps']}
        self.assertEqual({name:app['code'] for name,app in result.items()},{'good':None,'unsafe':'bad_directory','broken':'other','missing':'not_set_up','last':None})
        self.assertEqual([(d/'maintenance.html').read_bytes()==page for d in (first,second,third)],[True,False,True])
        self.assertEqual((result['good']['published'],result['good']['pageSha256']),(True,sha))
    def test_a_page_that_is_current_is_not_written_again(self):
        app,directory=self.app('shop',page=hashlib.sha256(PAGE).hexdigest())
        with patch('helper.write_maintenance_page') as write:result=self.op('maintenance-sync',apps=[app])['apps'][0]
        write.assert_not_called();self.assertEqual((result['code'],result['published']),(None,False))
    def test_a_page_that_does_not_match_its_checksum_is_refused(self):
        app,directory=self.app('shop',page='0'*64)
        result=self.op('maintenance-sync',apps=[app],pages={'0'*64:base64.b64encode(b'half').decode()})['apps'][0]
        self.assertEqual((result['code'],(directory/'maintenance.html').read_bytes()),('page_mismatch',PAGE))
    def test_a_full_disk_is_named(self):
        page=PAGE+b'new';sha=hashlib.sha256(page).hexdigest();app,directory=self.app('shop',page=sha)
        with patch('helper.write_maintenance_page',side_effect=OSError(28,'No space left')):result=self.op('maintenance-sync',apps=[app],pages={sha:base64.b64encode(page).decode()})['apps'][0]
        self.assertEqual(result['code'],'disk_full')
    def test_publishing_never_touches_the_flag(self):
        page=PAGE+b'new';sha=hashlib.sha256(page).hexdigest();app,directory=self.app('shop',page=sha);(directory/'enabled').write_bytes(b'manual')
        result=self.op('maintenance-sync',apps=[app],pages={sha:base64.b64encode(page).decode()})['apps'][0]
        self.assertEqual((result['on'],result['holder'],(directory/'enabled').read_bytes()),(True,'manual',b'manual'))
    def test_an_app_that_is_being_switched_is_busy_and_only_that_app(self):
        page=PAGE+b'new';sha=hashlib.sha256(page).hexdigest();held,first=self.app('held',page=sha);free,second=self.app('free',page=sha)
        with patch('helper.heal_lock',side_effect=lambda site:None if site=='held' else True):result={app['id']:app for app in self.op('maintenance-sync',apps=[held,free],pages={sha:base64.b64encode(page).decode()})['apps']}
        self.assertEqual(result['held'],{'id':'held','published':False,'code':'busy'});self.assertEqual((first/'maintenance.html').read_bytes(),PAGE)
        self.assertEqual((result['free']['code'],(second/'maintenance.html').read_bytes()),(None,page))
    @unittest.skipIf(os.name=='nt','file locks need Linux')
    def test_a_check_during_off_waits_for_the_real_lock_and_frees_its_own(self):
        import fcntl
        self.person(True);root=self.base/'locks';root.mkdir();app={'id':SITE,'config':self.config()};seen=[]
        def lock(site):
            handle=open(root/site,'a')
            try:fcntl.flock(handle,fcntl.LOCK_EX|fcntl.LOCK_NB)
            except BlockingIOError:handle.close();return None
            return handle
        def probe(m,domains=()):
            stream=io.StringIO()
            with patch.object(helper,'EVENT_STREAM',stream):helper.sync_maintenance({'apps':[app]})
            seen.append(json.loads(stream.getvalue())['result']['apps'][0]);return (502,b'bad gateway')
        with patch('helper.heal_lock',side_effect=lock):
            with patch('helper.public_probe',side_effect=probe):self.assertEqual(self.person(False)['code'],'public_check')
            self.assertEqual(seen,[{'id':SITE,'published':False,'code':'busy'}])
            for _ in range(2):self.assertEqual(self.op('maintenance-sync',apps=[app])['apps'][0]['holder'],'manual')
    def test_an_unreadable_flag_is_not_reported_as_a_known_state(self):
        app,_=self.app('shop');(self.base/'shop'/'enabled').touch()
        with patch('helper.maintenance_holder',return_value='unknown'):self.assertEqual(self.op('maintenance-sync',apps=[app])['apps'][0]['code'],'unreadable')
    def test_too_many_apps_are_refused(self):
        with self.assertRaisesRegex(ValueError,'Invalid maintenance check'):self.op('maintenance-sync',apps=[{'id':'x'}]*101)

if __name__=='__main__':unittest.main()
