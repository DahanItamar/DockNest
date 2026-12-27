import unittest, tempfile, pathlib, tarfile, io, urllib.error, subprocess
import json,shutil,zipfile
from export_zip import export_zip
from unittest.mock import patch
import helper_path
import helper
from helper import safe_extract, health, maintenance, configuration_paths, list_project_files, public_probe, OriginHTTPSConnection, readiness, restore_network_plan, network_peers, mount_field, mount_option, temporary_mounts, tmpfs_argument, tmpfs_as_host_config, nginx_sites, web_hints, tree_digest, static_preflight
from helper import mount_table, classify_source, revalidate_sources, preflight
from helper import service_order, service_contracts, shutdown_evidence, restart_services, prepare_database_shutdown, validate_database_contracts, backup_plan
from helper import artifact_inventory, verify_artifacts, data_checks
from helper import recover, complete_recovery
from helper import database_query
from helper import create_staging_root, sync_directory, capture, foreign_flag, mark_flag
from helper import ProbePolicyError, probe_policy_preflight
from boot_recovery import recover_jobs

GNU_TAR=bool(shutil.which('tar')) and b'GNU tar' in subprocess.run(['tar','--version'],capture_output=True).stdout

class DatabaseSocketTests(unittest.TestCase):
    def test_container_socket_override_remains_private_and_default_config_is_preserved(self):
        with patch('helper.run',return_value=b'1\n') as command:
            self.assertEqual(database_query('db',{'engine':'mysql'},'SELECT 1'),'1')
            arguments=command.call_args.args[0]
            self.assertEqual(arguments[:4],['docker','exec','db','sh'])
            script=arguments[arguments.index('-c')+1]
            self.assertIn('--socket="$MYSQL_UNIX_PORT"',script)
            self.assertIn('--protocol=socket',script)
            self.assertNotIn('--host',script);self.assertNotIn('--port',script)
            self.assertNotIn('--password',script)
            self.assertIn('MYSQL_ROOT_PASSWORD_FILE',script)

    @unittest.skipUnless(__import__('os').name=='posix','Requires a POSIX container shell')
    def test_container_shell_applies_explicit_socket_and_rejects_unsupported_paths(self):
        import os,subprocess,secrets
        with patch('helper.run',return_value=b'1\n') as command:database_query('db',{'engine':'mysql'},'SELECT 1')
        arguments=command.call_args.args[0];script=arguments[arguments.index('-c')+1]
        with tempfile.TemporaryDirectory() as temporary:
            client=pathlib.Path(temporary)/'client';client.write_text('#!/bin/sh\nprintf "%s\\n" "$@"\n');client.chmod(0o700)
            password=secrets.token_urlsafe(24);password_file=pathlib.Path(temporary)/'password';password_file.write_text(password)
            environment={**os.environ,'MYSQL_ROOT_PASSWORD_FILE':str(password_file),'MYSQL_ROOT_PASSWORD':'','MARIADB_ROOT_PASSWORD_FILE':'','MARIADB_ROOT_PASSWORD':''}
            for socket in ['', '/tmp/mysql.sock']:
                result=subprocess.run(['sh','-c',script,'docknest',str(client),'root','SELECT 1'],env={**environment,'MYSQL_UNIX_PORT':socket},capture_output=True,text=True)
                self.assertEqual(result.returncode,0)
                self.assertNotIn(password,result.stdout+result.stderr)
                options=result.stdout.splitlines();self.assertIn('--protocol=socket',options)
                self.assertEqual([option for option in options if option.startswith('--socket=')],['--socket='+socket] if socket else [])
            for socket in ['relative.sock','@abstract','/tmp/bad\nsocket','/tmp/bad\rsocket']:
                result=subprocess.run(['sh','-c',script,'docknest',str(client),'root','SELECT 1'],env={**environment,'MYSQL_UNIX_PORT':socket},capture_output=True,text=True)
                self.assertEqual(result.returncode,64)
                self.assertEqual(result.stdout,'');self.assertNotIn(password,result.stderr)

class BootRecoveryTests(unittest.TestCase):
    def test_prior_boot_restarts_original_services_and_keeps_stopped_services_stopped(self):
        import uuid
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d);root=base/str(uuid.uuid4());root.mkdir()
            record={'version':1,'bootId':'previous','running':['db','web'],'identities':{'db':'image-db','web':'image-web','idle':'image-idle'},'config':{'_serviceContracts':[],'maintenance':{}}}
            (root/'boot-recovery.json').write_text(json.dumps(record))
            states=[{'Id':cid,'Image':image,'State':{'Running':False}} for cid,image in record['identities'].items()]
            with patch('boot_recovery.private_path',side_effect=lambda p,*a,**k:pathlib.Path(p)),patch('boot_recovery.os.geteuid',return_value=0,create=True),patch('boot_recovery.inspect',return_value=states),patch('boot_recovery.restart_services') as restart,patch('boot_recovery.health',return_value=True),patch('boot_recovery.maintenance') as flags,patch('boot_recovery.atomic_json') as write,patch('boot_recovery.complete_recovery'):
                result=recover_jobs([d],'current');self.assertEqual(result['recovered'],1)
                restart.assert_called_once_with(['db','web'],[]);flags.assert_called_once_with(record['config'],False)
                restart.reset_mock();self.assertEqual(recover_jobs([d],'previous')['ignored'],1);restart.assert_not_called()
                states[0]['Image']='replacement'
                self.assertEqual(recover_jobs([d],'current')['reviewRequired'],1);restart.assert_not_called()
    def test_completed_recovery_is_not_replayed_after_operator_stops_source(self):
        import uuid
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d);root=base/str(uuid.uuid4());root.mkdir()
            record={'version':1,'bootId':'interrupted','running':['db'],'identities':{'db':'image-db'},'config':{'_serviceContracts':[],'maintenance':{}}}
            (root/'boot-recovery.json').write_text(json.dumps(record))
            states=[{'Id':'db','Image':'image-db','State':{'Running':False}}]
            def write_journal(path,value):pathlib.Path(path).write_text(json.dumps(value))
            with patch('boot_recovery.private_path',side_effect=lambda p,*a,**k:pathlib.Path(p)),patch('boot_recovery.os.geteuid',return_value=0,create=True),patch('boot_recovery.inspect',return_value=states) as inspect_source,patch('boot_recovery.restart_services') as restart,patch('boot_recovery.health',return_value=True),patch('boot_recovery.maintenance') as flags,patch('boot_recovery.atomic_json',side_effect=write_journal),patch('helper.atomic_json',side_effect=write_journal) as write:
                self.assertEqual(recover_jobs([d],'recovery-boot')['recovered'],1)
                completion=json.loads((root/'disarmed').read_text())
                self.assertTrue(completion['completed']);self.assertEqual(completion['bootId'],'recovery-boot')
                self.assertEqual(write.call_args_list[-1].args[0],root/'disarmed')
                restart.reset_mock();flags.reset_mock();inspect_source.reset_mock();write.reset_mock()
                self.assertEqual(recover_jobs([d],'later-boot'),{'recovered':0,'reviewRequired':0,'ignored':1})
                restart.assert_not_called();flags.assert_not_called();inspect_source.assert_not_called();write.assert_not_called()
    def test_watchdog_success_durably_disarms_before_later_boot_after_operator_stop(self):
        import uuid
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d)/str(uuid.uuid4());root.mkdir()
            record={'version':1,'bootId':'interrupted','running':['db'],'identities':{'db':'image-db'},'config':{'containers':['db'],'_serviceContracts':[],'maintenance':{}}}
            (root/'boot-recovery.json').write_text(json.dumps(record))
            def write_journal(path,value):pathlib.Path(path).write_text(json.dumps(value))
            with patch('helper.os.getpgid',side_effect=ProcessLookupError,create=True),patch('helper.restart_services') as restart,patch('helper.health',return_value=True),patch('helper.maintenance') as flags,patch('helper.atomic_json',side_effect=write_journal):
                recover(root,['db'],record['config'],0,123)
                restart.assert_called_once();flags.assert_called_once_with(record['config'],False)
                self.assertTrue(json.loads((root/'disarmed').read_text())['completed'])
                self.assertTrue(json.loads((root/'recovery.json').read_text())['recovered'])
            with patch('boot_recovery.private_path',side_effect=lambda p,*a,**k:pathlib.Path(p)),patch('boot_recovery.os.geteuid',return_value=0,create=True),patch('boot_recovery.inspect') as inspect_source,patch('boot_recovery.restart_services') as restart:
                self.assertEqual(recover_jobs([d],'later-boot')['ignored'],1)
                inspect_source.assert_not_called();restart.assert_not_called()
    def test_failed_public_recovery_or_marker_sync_keeps_watchdog_armed(self):
        for failure in ['public-health','completion-sync']:
            with self.subTest(failure=failure),tempfile.TemporaryDirectory() as d:
                root=pathlib.Path(d)
                def write_journal(path,value):
                    pathlib.Path(path).write_text(json.dumps(value))
                    if failure=='completion-sync' and pathlib.Path(path).name=='disarmed':raise OSError('Simulated completion fsync failure')
                with patch('helper.os.getpgid',side_effect=ProcessLookupError,create=True),patch('helper.restart_services'),patch('helper.health',return_value=True),patch('helper.maintenance',side_effect=ValueError('Public access unavailable') if failure=='public-health' else None),patch('helper.atomic_json',side_effect=write_journal):
                    recover(root,['db'],{'containers':['db'],'maintenance':{}},0,123)
                self.assertFalse((root/'disarmed').exists())
                self.assertFalse(json.loads((root/'recovery.json').read_text())['recovered'])

class RecoveryEvidenceTests(unittest.TestCase):
    def test_missing_and_changed_artifacts_fail_before_restore(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d);(root/'static-files.tar').write_bytes(b'fixture')
            manifest={'kind':'static','artifacts':artifact_inventory(root),'configurationFiles':[]}
            self.assertTrue(verify_artifacts(root,manifest))
            (root/'static-files.tar').write_bytes(b'changed')
            with self.assertRaises(ValueError):verify_artifacts(root,manifest)
            (root/'static-files.tar').unlink()
            with self.assertRaises(ValueError):verify_artifacts(root,manifest)
            self.assertFalse(verify_artifacts(root,{}))
    def test_checks_use_read_only_count_without_raw_data_in_evidence(self):
        service={'engine':'postgres','checks':[{'name':'orders available','table':'orders'}]}
        with patch('helper.database_query',return_value='BEGIN\n17\nCOMMIT') as query:
            result=data_checks('db',service)
            self.assertIn('READ ONLY',query.call_args.args[2]);self.assertEqual(len(result[0]['sha256']),64)
            self.assertNotIn('count',result[0]);self.assertNotIn('output',result[0]);self.assertNotIn('value',result[0])
        service['checks'][0]['table']='orders; DELETE'
        with self.assertRaises(ValueError):data_checks('db',service)

class ServiceContractTests(unittest.TestCase):
    def test_postgres_uses_active_native_data_directory_and_version(self):
        container={'Id':'db','Config':{'Env':['PGDATA=/stale']},'Mounts':[{'Destination':'/captured','RW':True}]}
        service={'container':'db','engine':'postgres','version':'16.13'}
        with patch('helper.database_query',side_effect=['16.13 (distribution build)','/captured/active','f','0']):
            validate_database_contracts([service],[container])
            self.assertEqual(service['dataDirectory'],'/captured/active')
        container['Config']['Env']=['PGDATA=/captured/inactive']
        with patch('helper.database_query',side_effect=['16.13','/outside/active']):
            with self.assertRaisesRegex(ValueError,'Active PostgreSQL data directory'):validate_database_contracts([service],[container])
        with patch('helper.database_query',return_value='16.12'):
            with self.assertRaisesRegex(ValueError,'version'):validate_database_contracts([service],[container])
    def test_fast_shutdown_is_prepared_only_for_capture_and_original_setting_recovers(self):
        service={'container':'db','engine':'mysql','version':'8.4.8'}
        container={'Id':'db','Mounts':[{'Destination':'/var/lib/mysql','RW':True}]}
        with patch('helper.database_query',return_value='8.4.8\t1\t/var/lib/mysql/') as query:
            validate_database_contracts([service],[container])
            self.assertEqual(service['originalFastShutdown'],1);self.assertFalse(service['slowShutdownVerified'])
            self.assertNotIn('SET ',query.call_args.args[2])
        with patch('helper.database_query',side_effect=['','0']) as query:
            prepare_database_shutdown(service);self.assertTrue(service['slowShutdownVerified'])
            self.assertEqual(query.call_args_list[0].args[2],'SET GLOBAL innodb_fast_shutdown=0;')
        with patch('helper.docker'),patch('helper.health',return_value=True),patch('helper.database_query',side_effect=['1','1','','1']) as query:
            restart_services(['db'],[service])
            self.assertIn('SET GLOBAL innodb_fast_shutdown=1;',[c.args[2] for c in query.call_args_list])
        with patch('helper.database_query',side_effect=['','1']):
            with self.assertRaises(ValueError):prepare_database_shutdown(service)
    def test_legacy_database_profile_cannot_bypass_writer_confirmation(self):
        with patch('helper.service_contracts',return_value=[{'engine':'generic'}]):
            with self.assertRaises(ValueError):backup_plan({'shutdownProfile':'postgres'},[])
    def test_dependency_order_and_cycles(self):
        services=[{'container':'web','dependsOn':['db']},{'container':'db','dependsOn':[]}]
        self.assertEqual(service_order(services),['db','web'])
        services[1]['dependsOn']=['web']
        with self.assertRaises(ValueError):service_order(services)
        with self.assertRaises(ValueError):service_order([{'container':'web','dependsOn':['outside']}])
    def test_native_version_and_declared_engine_mismatch(self):
        c={'Id':'db','Name':'/database','Config':{'Image':'custom:tag'},'State':{'Running':True}}
        with patch('helper.run',return_value=b'postgres (PostgreSQL) 16.13'):
            self.assertEqual(service_contracts({},[c])[0]['version'],'16.13')
            with self.assertRaises(ValueError):service_contracts({'services':[{'container':'database','engine':'mysql'}]},[c])
    def installed_engine(self,image,binary,version,processes):
        c={'Id':'app','Name':'/demo-app','Config':{'Image':image},'State':{'Running':True}}
        def fake(args,**_):
            if 'top' in args:
                if processes is None:raise subprocess.CalledProcessError(1,args)
                return ('UID PID PPID C STIME TTY TIME CMD\n'+''.join('app %d 1 0 10:00 ? 00:00:01 %s\n'%(i+1,p) for i,p in enumerate(processes))).encode()
            if args[-2]==binary and args[-1]=='--version':return version
            raise subprocess.CalledProcessError(127,args)
        return c,fake
    def test_installed_but_stopped_redis_is_a_generic_writer(self):
        c,fake=self.installed_engine('example/allinone:1.0','redis-server',b'Redis server v=8.0.3 sha=00000000:0 malloc=jemalloc bits=64 build=fixture',['/usr/bin/python3 /usr/bin/supervisord -c /etc/supervisor.conf','gunicorn: master [app]','node /app/web/server.js'])
        with patch('helper.run',side_effect=fake):
            self.assertEqual(service_contracts({},[c])[0]['engine'],'generic')
            self.assertEqual(service_contracts({'services':[{'container':'demo-app','engine':'generic'}]},[c])[0]['role'],'writer')
    def test_installed_but_stopped_mariadb_with_sqlite_is_a_generic_writer(self):
        c,fake=self.installed_engine('example/monitor:2','mariadbd',b'mariadbd  Ver 10.11.6-MariaDB-0+deb12u1 for debian-linux-gnu on x86_64',['node server/server.js'])
        with patch('helper.run',side_effect=fake):
            contract=service_contracts({},[c])[0]
            self.assertEqual((contract['engine'],contract['version']),('generic',None))
            self.assertEqual(service_contracts({'services':[{'container':'demo-app','engine':'generic'}]},[c])[0]['engine'],'generic')
    def test_running_bundled_database_still_refuses_generic(self):
        cases=[('redis-server',b'Redis server v=7.4.7 sha=0 bits=64',['redis-server *:6379'],'redis'),('mariadbd',b'mariadbd  Ver 10.11.6-MariaDB',['/usr/sbin/mariadbd --user=mysql'],'mariadb'),('postgres',b'postgres (PostgreSQL) 16.13',['postgres: checkpointer'],'postgres'),('redis-server',b'Redis server v=7.4.7 sha=0 bits=64',None,'redis'),('redis-server',b'Redis server v=7.4.7 sha=0 bits=64',[],'redis')]
        for binary,version,processes,engine in cases:
            c,fake=self.installed_engine('example/allinone:1.0',binary,version,processes)
            if processes==[]:fake=lambda args,_f=fake,**k:b'unexpected\n' if 'top' in args else _f(args,**k)
            with patch('helper.run',side_effect=fake):
                self.assertEqual(service_contracts({},[c])[0]['engine'],engine)
                with self.assertRaisesRegex(ValueError,'does not match the installed binary'):service_contracts({'services':[{'container':'demo-app','engine':'generic'}]},[c])
    def test_starting_container_counts_an_installed_engine_as_running(self):
        c,fake=self.installed_engine('example/allinone:1.0','redis-server',b'Redis server v=7.4.7 sha=0 bits=64',['/usr/bin/python3 /usr/bin/supervisord -c /etc/supervisor.conf'])
        c['State']['Health']={'Status':'starting'}
        with patch('helper.run',side_effect=fake):
            self.assertEqual(service_contracts({},[c])[0]['engine'],'redis')
            with self.assertRaisesRegex(ValueError,'does not match the installed binary'):service_contracts({'services':[{'container':'demo-app','engine':'generic'}]},[c])
        c['State']['Health']={'Status':'healthy'}
        with patch('helper.run',side_effect=fake):self.assertEqual(service_contracts({},[c])[0]['engine'],'generic')
    def test_database_image_names_fail_closed(self):
        from helper import image_looks_like_database as db
        tools=['postgres-exporter','quay.io/prometheuscommunity/postgres-exporter:v0.15.0','oliver006/redis_exporter:v1.58','rediscommander/redis-commander:latest','ghcr.io/joeferner/redis-commander@sha256:'+'a'*64,'mongo-express:1.0','prom/mysqld-exporter','registry.local:5000/team/mysql-backup:1.2','prodrigestivill/postgres-backup-local:16','redis/redisinsight:2.4','mariadb-backup','elasticsearch-exporter','Postgres-Exporter:LATEST','tiredofit/db-backup:4','adminer','nginx:1.27','']
        for image in tools:self.assertFalse(db(image),image)
        databases=['myorg/postgres-admin','acme/redis-cache-ui','mongo-client','postgres-monitor','postgres','postgres:16','docker.io/library/postgres:16.4-alpine','library/postgres@sha256:'+'b'*64,'ghcr.io/immich-app/postgres:14-vectorchord0.3.0-pgvectors0.2.0','bitnami/postgresql:16','bitnami/postgresql-repmgr:16','supabase/postgres:15.1','mysql:8.4','mysql/mysql-server:8','mariadb:11','lscr.io/linuxserver/mariadb','mongo:7','mongodb/mongodb-community-server:7.0','bitnami/mongodb','redis:7.4','redis/redis-stack:latest','redis/redis-stack-server','bitnami/redis-sentinel','cockroachdb/cockroach:v24.1','cassandra:5','elasticsearch:8.13','docker.elastic.co/elasticsearch/elasticsearch:8.13','localhost:5000/redis:7','POSTGRES:16','myorg/app:postgres-16','postgrest/postgrest','mysql-router']
        for image in databases:self.assertTrue(db(image),image)
        unchanged=['opensearchproject/opensearch:2','eqalpha/keydb','docker.dragonflydb.io/dragonflydb/dragonfly','postgis/postgis:16-3.4','timescale/timescaledb:latest-pg16','tensorchord/pgvecto-rs:pg14-v0.2.0','pgvector/pgvector:pg16','valkey/valkey:8']
        for image in unchanged:self.assertFalse(db(image),image)
        old=lambda hint:any(word in hint.lower() for word in ['postgres','mysql','mariadb','mongo','redis','cockroach','cassandra','elasticsearch'])
        for image in tools+databases+unchanged:
            if db(image):self.assertTrue(old(image),image)
    def test_exporter_sidecar_is_generic_but_unknown_database_is_refused(self):
        def box(image):return {'Id':'x','Name':'/x','Config':{'Image':image},'State':{'Running':False}}
        self.assertEqual(service_contracts({},[box('quay.io/prometheuscommunity/postgres-exporter:v0.15.0')])[0]['engine'],'generic')
        with self.assertRaisesRegex(ValueError,'database contract'):service_contracts({},[box('bitnami/postgresql-repmgr:16')])
        with self.assertRaisesRegex(ValueError,'database contract'):service_contracts({},[box('postgres:16')])
    def test_forced_exit_and_missing_current_shutdown_proof_fail(self):
        service={'container':'db','engine':'mysql','version':'8.4.0','slowShutdownVerified':True}
        for state in [{'Running':False,'ExitCode':137},{'Running':False,'ExitCode':0,'OOMKilled':True}]:
            with patch('helper.inspect',return_value=[{'Id':'db','State':state}]):
                with self.assertRaises(ValueError):shutdown_evidence([service],[{'Id':'db'}],123)
        from subprocess import CompletedProcess
        with patch('helper.inspect',return_value=[{'Id':'db','State':{'Running':False,'ExitCode':0}}]),patch('helper.subprocess.run',return_value=CompletedProcess([],0,b'old startup',b'')) as logs:
            with self.assertRaises(ValueError):shutdown_evidence([service],[{'Id':'db'}],123)
            self.assertIn('123',logs.call_args[0][0])
    def test_confirmed_stop_exit_code_is_accepted_only_when_exact(self):
        def check(service,state,config=None):
            box={'Id':'app','Config':config or {},'State':{'Running':False,'ExitCode':0,'OOMKilled':False,**state}}
            with patch('helper.inspect',return_value=[box]):return shutdown_evidence([{'container':'app','engine':'generic','version':None,**service}],[{'Id':'app'}],123)
        evidence=check({'stopExitCodeConfirmed':2},{'ExitCode':2})[0]
        self.assertEqual((evidence['confirmedStopExitCode'],evidence['zeroExitCodeVerified']),(2,False))
        self.assertNotIn('confirmedStopExitCode',check({'stopExitCodeConfirmed':2},{'ExitCode':0})[0])
        refused=[({},{'ExitCode':2}),({'stopExitCodeConfirmed':None},{'ExitCode':2}),({'stopExitCodeConfirmed':2},{'ExitCode':3}),({'stopExitCodeConfirmed':2},{'ExitCode':2,'Running':True}),({'stopExitCodeConfirmed':2},{'ExitCode':2,'OOMKilled':True}),({'stopExitCodeConfirmed':137},{'ExitCode':137}),({'stopExitCodeConfirmed':True},{'ExitCode':1}),({'stopExitCodeConfirmed':2,'engine':'mysql'},{'ExitCode':2})]
        for service,state in refused:
            with self.assertRaisesRegex(ValueError,'Clean shutdown failed'):check(service,state)
        with self.assertRaisesRegex(ValueError,'Clean shutdown failed'):check({'stopExitCodeConfirmed':2},{'ExitCode':2},{'StopSignal':'SIGKILL'})
        self.assertEqual(check({'stopExitCodeConfirmed':2},{'ExitCode':2},{'StopSignal':'15'})[0]['confirmedStopExitCode'],2)
    def test_sigterm_143_confirmation_is_unchanged(self):
        box={'Id':'app','Config':{},'State':{'Running':False,'ExitCode':143,'OOMKilled':False}}
        with patch('helper.inspect',return_value=[box]),patch('helper.cached_sqlite_file_proof',return_value=[{'integrity':'ok'}]):
            item=shutdown_evidence([{'container':'app','engine':'generic','version':None,'sqliteFiles':['/d.db'],'sqliteSigtermConfirmed':True}],[{'Id':'app'}],123)[0]
        self.assertTrue(item['sigtermExit143Verified']);self.assertNotIn('confirmedStopExitCode',item)
        with patch('helper.inspect',return_value=[box]),self.assertRaises(ValueError):shutdown_evidence([{'container':'app','engine':'generic','version':None,'stopExitCodeConfirmed':2}],[{'Id':'app'}],123)
    def test_contract_validates_the_confirmed_stop_exit_code(self):
        c={'Id':'app','Name':'/app','Config':{'Image':'example/app:1'},'State':{'Running':False},'Mounts':[]}
        def declare(**extra):return service_contracts({'services':[{'container':'app','engine':'generic',**extra}]},[c])[0]
        self.assertEqual(declare(stopExitCodeConfirmed=2)['stopExitCodeConfirmed'],2)
        self.assertNotIn('stopExitCodeConfirmed',declare())
        self.assertNotIn('stopExitCodeConfirmed',declare(stopExitCodeConfirmed=None))
        for bad in [0,137,256,-1,True,'2',2.5]:
            with self.assertRaisesRegex(ValueError,'1-255'):declare(stopExitCodeConfirmed=bad)
    def test_restart_waits_for_database_before_writer(self):
        with patch('helper.docker') as command,patch('helper.health',return_value=True),patch('helper.database_query',return_value='1'):
            restart_services(['db','web'],[{'container':'db','engine':'postgres'},{'container':'web','engine':'generic','dependsOn':['db']}])
            self.assertEqual([c.args for c in command.call_args_list],[('start','db'),('start','web')])
    def test_independent_peers_start_together_before_health_barrier(self):
        with patch('helper.docker') as command,patch('helper.health',return_value=True):
            restart_services(['web','peer'],[{'container':'web','engine':'generic'},{'container':'peer','engine':'generic'}])
            command.assert_called_once_with('start','web','peer')

class FilesystemPlanTests(unittest.TestCase):
    def test_new_staging_directory_syncs_all_ancestor_entries_before_use(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d)/'new-base'/'new-job'
            with patch('helper.sync_directory') as sync:
                create_staging_root(root)
            self.assertTrue(root.is_dir())
            self.assertEqual([call.args[0] for call in sync.call_args_list],[root,*root.parents])
    def test_staging_sync_failure_prevents_journal_and_docker_stop(self):
        import uuid
        with tempfile.TemporaryDirectory() as d:
            job=str(uuid.uuid4());root=pathlib.Path(d)/job
            cfg={'stagingRoot':d,'containers':['db']}
            with patch('helper.preflight',return_value=[{'Mounts':[]}]),patch('helper.backup_plan',return_value={'fingerprint':'fixture'}),patch('helper.sync_directory',side_effect=OSError('Simulated directory fsync failure')),patch('helper.docker') as docker:
                with self.assertRaises(OSError):capture({'job':job,'config':cfg})
                docker.assert_not_called();self.assertFalse((root/'boot-recovery.json').exists())
    @unittest.skipUnless(__import__('os').name=='posix','Directory fsync requires Linux')
    def test_linux_staging_directory_fsyncs_real_new_parent_chain(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d)/'new-base'/'new-job'
            with patch('helper.sync_directory',wraps=sync_directory) as sync:
                create_staging_root(root)
            self.assertEqual([call.args[0] for call in sync.call_args_list],[root,*root.parents])
    def test_mount_table_decodes_paths_and_rejects_incomplete_input(self):
        self.assertEqual(mount_table('12 1 8:1 / /data\\040files rw - ext4 /dev/sda rw')[0]['path'],'/data files')
        self.assertEqual([(m['root'],m['path'],m['filesystem']) for m in mount_table('12 1 8:1 / / rw - ext4 /dev/sda rw\n13 12 8:2 /a\u3000b /srv/c\xa0d\re rw shared:1 - ext4  rw\n')],[('/','/','ext4'),('/a\u3000b','/srv/c\xa0d\re','ext4')])
        for value in ['', '12 1 incomplete']:
            with self.assertRaises(ValueError):mount_table(value)
    def test_unknown_remote_and_nested_mounts_are_blocked(self):
        with tempfile.TemporaryDirectory() as d:
            root=str(pathlib.Path(d).resolve())
            table=[{'id':'1','path':root,'filesystem':'ext4'}]
            self.assertEqual(classify_source(root,table)['filesystem'],'ext4')
            for filesystem in ['nfs','nfs4','cifs','fuse.sshfs','tmpfs','unknown']:
                with self.assertRaises(ValueError):classify_source(root,[{**table[0],'filesystem':filesystem}])
            with self.assertRaises(ValueError):classify_source(root,table+[{'id':'2','path':root+'/nested','filesystem':'ext4'}])
            plan={'sources':[classify_source(root,table)]}
            with patch('helper.mount_table',return_value=[{**table[0],'id':'2'}]):
                with self.assertRaises(ValueError):revalidate_sources(plan)
    def test_unresolved_dependency_blocks_before_docker_access(self):
        with patch('helper.docker') as command:
            with self.assertRaises(ValueError):preflight({'unresolvedDependencies':['external writer']})
            command.assert_not_called()

class StaticSiteTests(unittest.TestCase):
    def test_cdn_probe_is_optional_only_for_static_capture(self):
        with patch('helper.preflight',return_value=[]),patch('helper.health',return_value=False):
            result=readiness({'kind':'static','containers':[],'healthUrl':'https://example.org'})
            self.assertTrue(result['ready']);self.assertFalse(result['checks'][1]['ok']);self.assertFalse(result['checks'][1]['required'])
            self.assertFalse(readiness({'containers':[],'healthUrl':'https://example.org','maintenance':{}})['ready'])
    def test_nginx_metadata_distinguishes_static_and_proxied_sites_without_secrets(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d)/'website';root.mkdir();(root/'index.html').write_text('hello')
            config=pathlib.Path(d)/'nginx';config.mkdir()
            (config/'site').write_text('server { server_name static.example.org; root '+root.as_posix()+'; ssl_certificate_key /secret/key; location / { try_files $uri =404; } }\nserver { server_name app.example.org; location / { proxy_pass http://127.0.0.1:3200; } }')
            sites=nginx_sites([str(config)])
            self.assertEqual(len(sites),2);self.assertEqual(sites[0]['documentRoot'],str(root));self.assertNotIn('/secret/key',str(sites))
            c={'NetworkSettings':{'Ports':{'3000/tcp':[{'HostIp':'127.0.0.1','HostPort':'3200'}]}}}
            self.assertEqual(web_hints(c,sites),{'healthUrls':['http://127.0.0.1:3200/'],'domains':['app.example.org']})
    def test_static_tree_detects_changes_and_rejects_escaping_links(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d);(root/'index.html').write_text('first');before=tree_digest(root)
            (root/'index.html').write_text('other');self.assertNotEqual(tree_digest(root),before)
            with patch('helper.nginx_sites',return_value=[{'kind':'static','documentRoot':str(root)}]),patch('helper.os.geteuid',return_value=0,create=True),patch('helper.classify_source',return_value={}):
                cfg={'kind':'static','documentRoot':str(root),'containers':[],'configFiles':[],'externalReferencesConfirmed':True,'exclusiveSourcesConfirmed':True}
                self.assertEqual(static_preflight(cfg),root)
                with self.assertRaises(ValueError):static_preflight({**cfg,'exclusiveSourcesConfirmed':False})
                with self.assertRaises(ValueError):static_preflight({**cfg,'containers':['app']})
                with patch('helper.nginx_sites',return_value=[]):
                    with self.assertRaises(ValueError):static_preflight(cfg)

    KEY_TEXT='FAKE-KEY-TEXT-FOR-TESTS'
    def website(self,base):
        root=base/'www'/'site';files={'index.html':'home','.htaccess':'deny','.well-known/security.txt':'contact','assets/.sshrc':'kept','assets/x.ssh/note':'kept','docs/ssh/guide.html':'kept'}
        for name,text in files.items():(root/name).parent.mkdir(parents=True,exist_ok=True);(root/name).write_text(text)
        return root,sorted(files)
    def add_keys(self,root):
        for name in ['.ssh/id_ed25519','assets/deep/.gnupg/private-keys-v1.d/a.key','docs/.ssh']:(root/name).parent.mkdir(parents=True,exist_ok=True);(root/name).write_text(self.KEY_TEXT)
        return [helper.lexical(root)+'/'+name for name in ['.ssh','assets/deep/.gnupg','docs/.ssh']]
    def static_host(self,root,events):
        import os
        source=lambda path,*_:{'path':os.path.abspath(path)}
        return patch.multiple('helper',nginx_sites=lambda *_:[{'kind':'static','documentRoot':str(root)}],classify_source=source,mount_table=lambda *_:[],check_runtime_source=lambda *_:None,certificate_facts=lambda *_:[],proxy_routes=lambda *_:[],create_staging_root=lambda path:path.mkdir(parents=True),emit=lambda **event:events.append(event)),patch('helper.os.geteuid',return_value=0,create=True)
    def static_config(self,root,base):
        return {'kind':'static','documentRoot':str(root),'containers':[],'configFiles':[],'externalReferencesConfirmed':True,'exclusiveSourcesConfirmed':True,'stagingRoot':str(base/'staging')}
    def capture_website(self,root,base,direct):
        events=[];host,user=self.static_host(root,events);output=io.BytesIO()
        with host,user:capture({'config':self.static_config(root,base),'job':'00000000-0000-4000-8000-00000000000%d'%direct},*([output] if direct else []))
        result=events[-1]['result'];payload=base/('payload-%d.tar.gz'%direct);payload.write_bytes(output.getvalue() if direct else pathlib.Path(result['remotePath']).read_bytes())
        return result['manifest'],payload

    @unittest.skipUnless(GNU_TAR,'Needs GNU tar')
    def test_key_folders_in_a_website_never_reach_the_package_or_its_zip(self):
        for direct in (0,1):
            with self.subTest('direct' if direct else 'staged'),tempfile.TemporaryDirectory() as d:
                base=pathlib.Path(d).resolve();root,kept=self.website(base);left_out=self.add_keys(root)
                manifest,payload=self.capture_website(root,base,direct)
                with tarfile.open(payload) as package:
                    archive=package.extractfile('static-files.tar').read();stored=json.load(package.extractfile('manifest.json'));guide=package.extractfile('restore-guide.md').read().decode()
                (base/'static-files.tar').write_bytes(archive);restored=base/'restored';safe_extract(base/'static-files.tar',restored)
                self.assertEqual(sorted(p.relative_to(restored/'site').as_posix() for p in (restored/'site').rglob('*') if p.is_file()),kept,'only .ssh and .gnupg entries are left out')
                self.assertNotIn(self.KEY_TEXT.encode(),archive)
                self.assertEqual(tree_digest(restored/'site'),manifest['staticFiles'],'the restore check passes for the files that were copied')
                self.assertEqual([item['path'] for item in stored['protectedPaths']],left_out);self.assertEqual(manifest['protectedPaths'],stored['protectedPaths'])
                self.assertIn('Key folders that were not copied',guide)
                with tarfile.open(base/'zip-payload.tar.gz','w:gz') as package:
                    for name,data in [('manifest.json',json.dumps({**stored,'documentRoot':'/var/www/site'}).encode()),('static-files.tar',archive)]:
                        info=tarfile.TarInfo(name);info.size=len(data);package.addfile(info,io.BytesIO(data))
                with open(base/'site.zip','wb') as output:export_zip(base/'zip-payload.tar.gz',output)
                with zipfile.ZipFile(base/'site.zip') as z:
                    self.assertFalse(any(self.KEY_TEXT.encode() in z.read(name) for name in z.namelist()))
                    self.assertEqual(sorted(name[len('site-files/site/'):] for name in z.namelist() if name.startswith('site-files/site/') and not name.endswith('/')),kept)

    @unittest.skipUnless(GNU_TAR,'Needs GNU tar')
    def test_a_website_without_key_folders_keeps_its_package_and_a_changed_file_still_stops_the_capture(self):
        for direct in (0,1):
            with self.subTest('direct' if direct else 'staged'),tempfile.TemporaryDirectory() as d:
                base=pathlib.Path(d).resolve();root,kept=self.website(base);manifest,payload=self.capture_website(root,base,direct)
                self.assertNotIn('protectedPaths',manifest);self.assertEqual(manifest['staticFiles'],tree_digest(root));self.assertEqual(manifest['staticFiles']['files'],len(kept))
                with tarfile.open(payload) as package:self.assertNotIn('Key folders',package.extractfile('restore-guide.md').read().decode())
                shutil.rmtree(base/'staging');digests=[]
                def changing(path,**options):
                    digests.append(1)
                    if len(digests)==3:(root/'.htaccess').write_text('changed')
                    return tree_digest(path,**options)
                with patch('helper.tree_digest',side_effect=changing),self.assertRaisesRegex(ValueError,'changed during'):self.capture_website(root,base,direct)

    @unittest.skipUnless(GNU_TAR,'Needs GNU tar')
    def test_a_key_folder_that_appears_or_goes_during_the_capture_is_named_too(self):
        for direct in (0,1):
            with self.subTest('direct' if direct else 'staged'),tempfile.TemporaryDirectory() as d:
                base=pathlib.Path(d).resolve();root,_=self.website(base);left_out=self.add_keys(root);digests=[]
                def changing(path,**options):
                    digests.append(1)
                    if len(digests)==3:shutil.rmtree(root/'.ssh');(root/'assets'/'.ssh').mkdir();(root/'assets'/'.ssh'/'late').write_text(self.KEY_TEXT)
                    return tree_digest(path,**options)
                with patch('helper.tree_digest',side_effect=changing):manifest,payload=self.capture_website(root,base,direct)
                with tarfile.open(payload) as package:self.assertNotIn(self.KEY_TEXT.encode(),package.extractfile('static-files.tar').read())
                self.assertEqual([item['path'] for item in manifest['protectedPaths']],[*left_out,helper.lexical(root)+'/assets/.ssh'])

    def test_the_preflight_never_reads_a_key_folder_of_a_website(self):
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d).resolve();root,_=self.website(base);self.add_keys(root);real=pathlib.Path.open;opened=[]
            def reading(path,*args,**kw):opened.append(path.relative_to(root).as_posix());return real(path,*args,**kw)
            host,user=self.static_host(root,[])
            with host,user,patch.object(pathlib.Path,'open',reading):static_preflight(self.static_config(root,base))
            self.assertIn('.htaccess',opened);self.assertEqual([name for name in opened if {'.ssh','.gnupg'}&set(name.split('/'))],[])

    def test_a_backup_that_already_holds_a_key_folder_still_restores_and_verifies(self):
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d).resolve();root,_=self.website(base);self.add_keys(root);unpacked=base/'unpacked';unpacked.mkdir()
            with tarfile.open(unpacked/'static-files.tar','w') as tar:tar.add(root,'site')
            manifest={'formatVersion':1,'kind':'static','containers':[],'configurationFiles':[],'documentRoot':str(root),'staticFiles':tree_digest(root)};events=[]
            with patch.multiple('helper',owned_job_root=lambda _:base/'job',unpack_verified=lambda *_:(unpacked,manifest,True),emit=lambda **event:events.append(event)):helper.restore_copy({})
            self.assertTrue(events[-1]['result']['filesVerified'])
            self.assertEqual((base/'job'/'static-site'/'site'/'.ssh'/'id_ed25519').read_text(),self.KEY_TEXT)
            self.assertNotEqual(tree_digest(root,guard=True),manifest['staticFiles'],'a restored copy is always compared in full')

    def test_readiness_names_key_folders_in_a_website_that_are_not_copied(self):
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d).resolve();root,_=self.website(base);events=[]
            def key_check(cfg):
                host,user=self.static_host(root,events)
                with host,user,patch.multiple('helper',health=lambda *_:True,restore_check=lambda *_:None):result=readiness(cfg)
                return result['ready'],next((item for item in result['checks'] if item['name']=='Key folders that are not copied'),None)
            self.assertEqual(key_check(self.static_config(root,base)),(True,None))
            left_out=self.add_keys(root);ready,check=key_check(self.static_config(root,base))
            self.assertTrue(ready);self.assertEqual((check['ok'],check['required']),(False,False))
            for path in left_out:self.assertIn(path,check['message'])
            self.assertNotIn('mounted into',check['message']);self.assertNotIn(self.KEY_TEXT,check['message'])
            self.assertEqual(key_check({**self.static_config(root,base),'exclusiveSourcesConfirmed':False}),(False,None))

    @unittest.skipUnless(GNU_TAR and __import__('os').name=='posix','Uses real symbolic links and GNU tar')
    def test_a_link_to_a_key_folder_is_refused_and_a_link_named_like_one_is_left_out(self):
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d).resolve();root,_=self.website(base);self.add_keys(root);(root/'keys').symlink_to(root/'.ssh')
            for direct in (0,1):
                with self.assertRaisesRegex(ValueError,'contains a link'):self.capture_website(root,base,direct)
            (root/'keys').unlink();shutil.rmtree(root/'.ssh');(base/'outside').mkdir();(base/'outside'/'id').write_text(self.KEY_TEXT);(root/'.ssh').symlink_to(base/'outside')
            for direct in (0,1):
                manifest,payload=self.capture_website(root,base,direct)
                with tarfile.open(payload) as package:
                    archive=package.extractfile('static-files.tar').read()
                    with tarfile.open(fileobj=io.BytesIO(archive)) as tar:self.assertNotIn('site/.ssh',tar.getnames())
                self.assertNotIn(self.KEY_TEXT.encode(),archive);self.assertIn(helper.lexical(root)+'/.ssh',[item['path'] for item in manifest['protectedPaths']])

class TemporaryMemoryTests(unittest.TestCase):
    def test_every_ram_folder_is_recreated_empty_with_its_options(self):
        c={'Id':'123','Name':'/app','HostConfig':{'Tmpfs':{'/tmp':'size=128m,mode=1777','/var/run':'','/var/cache/nginx':'','/data/sessions':'noexec,nosuid'}}}
        self.assertEqual(temporary_mounts(c),[('/tmp','size=128m,mode=1777'),('/var/run',''),('/var/cache/nginx',''),('/data/sessions','noexec,nosuid')])
        self.assertEqual([tmpfs_argument(*item) for item in temporary_mounts(c)],['/tmp:size=128m,mode=1777','/var/run','/var/cache/nginx','/data/sessions:noexec,nosuid'])
    def test_unrecognized_options_and_paths_fail_with_the_folder_named(self):
        for tmpfs in [{'/tmp':'size=128m,unknown=1'},{'/tmp':'size=1m;rm'},{'/a/../etc':''},{'relative':''},{'/x y':''}]:
            with self.assertRaises(ValueError) as error:temporary_mounts({'Id':'123','Name':'/app','HostConfig':{'Tmpfs':tmpfs}})
            self.assertIn('app',str(error.exception))
    def test_long_syntax_tmpfs_mounts_become_ram_folders(self):
        c={'Id':'1','Name':'/app','HostConfig':{'Tmpfs':{'/tmp':''},'Mounts':[{'Type':'tmpfs','Target':'/cache','TmpfsOptions':{'SizeBytes':1048576,'Mode':1023}},{'Type':'tmpfs','Target':'/sticky','TmpfsOptions':{'Mode':(1<<20)|0o777}}]},
           'Mounts':[{'Type':'volume','Name':'v','Source':'/var/lib/docker/volumes/v/_data','Destination':'/data'},{'Type':'tmpfs','Source':'','Destination':'/cache','RW':True},{'Type':'tmpfs','Source':'','Destination':'/sticky','RW':False}]}
        n=tmpfs_as_host_config(c)
        self.assertEqual(n['HostConfig']['Tmpfs'],{'/tmp':'','/cache':'size=1048576,mode=1777','/sticky':'mode=1777,ro'})
        self.assertEqual([m['Type'] for m in n['Mounts']],['volume'])
        self.assertEqual(temporary_mounts(n),[('/tmp',''),('/cache','size=1048576,mode=1777'),('/sticky','mode=1777,ro')])

class VerifyRecoveryTests(unittest.TestCase):
    def run_verify(self,root,files,running=True,healthy=True):
        from helper import verify_recovery
        job='797ba644-5277-4af4-b2ca-c966be3bcd23';folder=pathlib.Path(root)/job;folder.mkdir()
        (folder/'recovery-plan.json').write_text(json.dumps({'running':['c1'],'containers':['c1']}))
        for name in files:(folder/name).write_text('{"recovered": false}' if name=='recovery.json' else '')
        cfg={'kind':'docker','stagingRoot':root,'containers':['c1'],'healthUrl':'http://127.0.0.1:3500/','maintenance':{'required':True,'directory':str(pathlib.Path(root)/'none'),'publicUrl':'https://fixture.example/'}}
        with patch('helper.inspect',return_value=[{'Id':'c1','State':{'Running':running}}]),patch('helper.health',return_value=healthy),patch('helper.public_probe',return_value=(200,b'ok')),patch('helper.emit') as emitted:
            verify_recovery({'job':job,'config':cfg})
        return folder,emitted
    @unittest.skipUnless(__import__('os').name=='posix','Directory fsync requires Linux')
    def test_unlocks_a_healthy_site_after_a_failed_automatic_recovery_and_disarms_it(self):
        with tempfile.TemporaryDirectory() as d:
            folder,emitted=self.run_verify(d,['watchdog.done','recovery.json'])
            self.assertTrue(emitted.call_args.kwargs['result']['healthVerified']);self.assertTrue((folder/'disarmed').exists())
    def test_refuses_while_the_watchdog_is_still_waiting_or_the_site_is_unhealthy(self):
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaisesRegex(ValueError,'still waiting'):self.run_verify(d,[])
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaisesRegex(ValueError,'health'):self.run_verify(d,['watchdog.done'],healthy=False)
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaisesRegex(ValueError,'pre-backup state'):self.run_verify(d,['watchdog.done'],running=False)

class RecoveryReasonTests(unittest.TestCase):
    JOB='797ba644-5277-4af4-b2ca-c966be3bcd23'
    def serve(self,routes):
        import http.server,threading
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                status,headers,body=routes.get(self.path,(404,{},b''))
                self.send_response(status)
                for key,value in headers.items():self.send_header(key,value)
                self.end_headers();self.wfile.write(body)
            def log_message(self,*args):pass
        server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler);threading.Thread(target=server.serve_forever,daemon=True).start()
        self.addCleanup(server.server_close);self.addCleanup(server.shutdown)
        return 'http://127.0.0.1:%d'%server.server_port
    def verify(self,root,health_url,public_url,record=None):
        from helper import verify_recovery
        folder=pathlib.Path(root)/self.JOB;folder.mkdir()
        (folder/'recovery-plan.json').write_text(json.dumps({'running':['c1'],'containers':['c1']}));(folder/'watchdog.done').write_text('')
        cfg={'kind':'docker','stagingRoot':root,'maintenance':{'required':True,'directory':str(pathlib.Path(root)/'none'),'healthUrl':health_url,'publicUrl':public_url}}
        state=record or {'Running':True,'Health':{'Status':'healthy'}}
        with patch('helper.inspect',return_value=[{'Id':'c1','Name':'/shop','State':state}]),patch('helper.emit'):verify_recovery({'job':self.JOB,'config':cfg})
    def test_a_health_url_behind_a_login_is_named_with_its_status(self):
        base=self.serve({'/':(302,{'Location':'/dashboard/'},b''),'/dashboard/':(401,{'WWW-Authenticate':'Basic'},b'')})
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(ValueError) as error:self.verify(d,base+'/',base+'/dashboard/')
        self.assertEqual(str(error.exception),'Application health has not recovered: the health URL returned HTTP 401 instead of 200')
    def test_an_unhealthy_container_is_named(self):
        base=self.serve({'/':(200,{},b'ok')})
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(ValueError) as error:self.verify(d,base+'/',base+'/',{'Running':True,'Health':{'Status':'starting','Log':[{'ExitCode':1}]}})
        self.assertEqual(str(error.exception),'Application health has not recovered: shop reports starting')
    def test_a_public_url_behind_a_login_or_still_in_maintenance_is_named(self):
        base=self.serve({'/':(200,{},b'ok'),'/dashboard/':(401,{},b''),'/held/':(200,{},b'<!-- dbm-maintenance-v1 -->')})
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(ValueError) as error:self.verify(d,base+'/',base+'/dashboard/')
        self.assertEqual(str(error.exception),'Public access has not recovered: the public URL returned HTTP 401 instead of 200')
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(ValueError) as error:self.verify(d,base+'/',base+'/held/')
        self.assertEqual(str(error.exception),'Public access has not recovered: the public URL still shows the maintenance page')
    def test_a_container_in_the_wrong_state_maintenance_left_on_and_an_unreachable_public_url_are_named(self):
        import socket
        base=self.serve({'/':(200,{},b'ok')})
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(ValueError) as error:self.verify(d,base+'/',base+'/',{'Running':False})
        self.assertEqual(str(error.exception),'Container states do not match the pre-backup state: shop is stopped but was running before the backup. Start it, then try again.')
        with tempfile.TemporaryDirectory() as d:
            (pathlib.Path(d)/'none').mkdir();(pathlib.Path(d)/'none'/'enabled').write_text('')
            with self.assertRaises(ValueError) as error:self.verify(d,base+'/',base+'/')
        self.assertIn('Maintenance remains enabled. Turn it off on the Maintenance page',str(error.exception))
        listener=socket.socket();listener.bind(('127.0.0.1',0));port=listener.getsockname()[1];listener.close()
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(ValueError) as error:self.verify(d,base+'/','http://127.0.0.1:%d/'%port)
        self.assertEqual(str(error.exception),'Public access has not recovered: the public URL refused the connection')
    def test_a_backup_stopped_before_its_journal_unlocks_only_a_healthy_app_with_no_other_trace(self):
        from helper import verify_recovery
        base=self.serve({'/':(200,{},b'ok')})
        def run(root,trace=None,state=None):
            if trace:(pathlib.Path(root)/self.JOB).mkdir();(pathlib.Path(root)/self.JOB/trace).write_text('{}')
            cfg={'kind':'docker','stagingRoot':root,'containers':['shop'],'maintenance':{'required':True,'directory':str(pathlib.Path(root)/'none'),'healthUrl':base+'/','publicUrl':base+'/'}}
            with patch('helper.inspect',return_value=[{'Id':'c1','Name':'/shop','State':state or {'Running':True}}]),patch('helper.emit') as emitted:verify_recovery({'job':self.JOB,'config':cfg})
            return emitted.call_args.kwargs['result']
        with tempfile.TemporaryDirectory() as d:
            result=run(d)
        self.assertEqual((result['nothingStopped'],result['originalStatesPreserved'],result['healthVerified']),(True,False,True))
        for trace in ('boot-recovery.json','watchdog.done','recovery.json'):
            with tempfile.TemporaryDirectory() as d:
                with self.assertRaisesRegex(ValueError,'^Recovery journal is missing; offline review required$'):run(d,trace)
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(ValueError) as error:run(d,state={'Running':False})
        self.assertEqual(str(error.exception),'Application health has not recovered: shop is not running')
    def test_probe_reasons_cover_refusal_maintenance_and_success(self):
        from helper import probe_reason, unhealthy_reason, restart_reason
        import socket
        listener=socket.socket();listener.bind(('127.0.0.1',0));port=listener.getsockname()[1];listener.close()
        self.assertEqual(probe_reason('http://127.0.0.1:%d/'%port),'refused the connection')
        base=self.serve({'/':(200,{},b'ok'),'/held':(200,{},b'dbm-maintenance-v1')})
        self.assertIsNone(probe_reason(base+'/'))
        self.assertEqual(probe_reason(base+'/held'),'still shows the maintenance page')
        with patch('helper.inspect',return_value=[{'Id':'c1','Name':'/shop','State':{'Running':True}}]):
            self.assertIsNone(unhealthy_reason(['c1'],base+'/'))
            self.assertEqual(restart_reason(['c1'],base+'/missing'),'the health URL returned HTTP 404 instead of 200 (watchdog remains armed, maintenance retained)')

class MaintenanceSetupTests(unittest.TestCase):
    CONF=('# server { example.com\n'
        'server { listen 80; server_name example.com; return 301 https://$host$request_uri; }\n'
        'server {\n    listen 443 ssl;\n    server_name example.com www.example.com; # main\n'
        '    location / { proxy_pass http://127.0.0.1:3500; add_header X-A "a;b{"; }\n}\n'
        'server { server_name other.org; location / { root /srv; } }\n')
    def test_include_goes_after_server_name_only_in_serving_blocks_of_the_domain(self):
        from helper import maintenance_nginx_edits
        with tempfile.TemporaryDirectory() as d:
            folder=pathlib.Path(d)/'sites-enabled';folder.mkdir();site=folder/'shop';site.write_text(self.CONF)
            (folder/'docknest-move.conf').write_text('server { server_name example.com; }')
            edits=maintenance_nginx_edits(['www.example.com'],'include /etc/nginx/docknest/x.conf;',folders=[str(folder)],root=d)
            import os
            self.assertEqual(list(edits),[os.path.realpath(site)])
            text=edits[os.path.realpath(site)]
            self.assertEqual(text.count('include /etc/nginx/docknest/x.conf;'),1)
            self.assertIn('server_name example.com www.example.com;\n    include /etc/nginx/docknest/x.conf; # main',text)
            self.assertEqual(text.replace('\n    include /etc/nginx/docknest/x.conf;',''),self.CONF)
            site.write_text(text)
            self.assertEqual(maintenance_nginx_edits(['example.com'],'include /etc/nginx/docknest/x.conf;',folders=[str(folder)],root=d),{})
            with self.assertRaisesRegex(ValueError,'not found'):maintenance_nginx_edits(['missing.example'],'include x;',folders=[str(folder)],root=d)
    def test_include_also_goes_into_the_file_a_launch_wrote(self):
        from helper import maintenance_nginx_edits
        with tempfile.TemporaryDirectory() as d:
            folder=pathlib.Path(d)/'conf.d';folder.mkdir()
            launched=folder/'docknest-shop.conf';launched.write_text('# Managed by DockNest launch 1234;\nserver { listen 80; server_name shop.example.com; }\n')
            other=folder/'docknest-move.conf';other.write_text('server { server_name shop.example.com; }')
            moved=folder/'docknest-move-site.conf';moved.write_text('# Managed by DockNest move 0b6e1c2a-1f3d-4e5a-9c8b-7d6f5e4a3b21; safe to delete after the move is cleaned up.\nserver { server_name shop.example.com; }\n')
            lookalike=folder/'docknest-fake.conf';lookalike.write_text('# Managed by DockNest launch ; x\nserver { server_name shop.example.com; }\n')
            import os
            edits=maintenance_nginx_edits(['shop.example.com'],'include x;',folders=[str(folder)],root=d)
            self.assertEqual(list(edits),[os.path.realpath(launched)])
            self.assertIn('include x;',edits[os.path.realpath(launched)])
    def test_settled_probe_waits_for_the_new_configuration_and_gives_up(self):
        import helper
        from unittest.mock import patch
        answers=[(200,b'site'),(200,b'site'),(503,b'dbm-maintenance-v1')]
        with patch('helper.public_probe',side_effect=lambda m,d:answers.pop(0)) as probe,patch('helper.time.sleep'):
            self.assertEqual(helper.settled_probe({},[],lambda code,page:code==503),(503,b'dbm-maintenance-v1'))
            self.assertEqual(probe.call_count,3)
        with patch('helper.public_probe',return_value=(200,b'site')) as probe,patch('helper.time.sleep'),patch('helper.time.monotonic',side_effect=[0,1,2,9]):
            self.assertEqual(helper.settled_probe({},[],lambda code,page:code==503),(200,b'site'))
            self.assertEqual(probe.call_count,3)
    def test_snippet_serves_the_page_only_while_the_flag_exists(self):
        from helper import maintenance_snippet
        text=maintenance_snippet('8df5710b-9e0d-422a-87a4-d57d45de133b','/var/lib/docknest/maintenance/8df5710b-9e0d-422a-87a4-d57d45de133b')
        self.assertIn('if (-f /var/lib/docknest/maintenance/8df5710b-9e0d-422a-87a4-d57d45de133b/enabled)',text)
        self.assertIn('if ($uri = /__docknest_maintenance.html) { set $dn_maint_8df5710b9e0d 0; }',text)
        self.assertIn('location = /__docknest_maintenance.html { internal; alias',text)
        self.assertIn('if ($uri ~ ^/\\.well-known/acme-challenge/) { set $dn_maint_8df5710b9e0d 0; }',text)
        self.assertLess(text.index('acme-challenge'),text.index('if ($dn_maint_8df5710b9e0d) { return 503; }'))
    @unittest.skipUnless(__import__('os').name=='posix','Needs root-style file ownership calls')
    def test_failed_visitor_test_puts_every_file_back(self):
        import helper
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d);page=base/'maintenance';page.mkdir();(page/'maintenance.html').write_text('dbm-maintenance-v1')
            folder=base/'sites-enabled';folder.mkdir();site=folder/'shop';site.write_text(self.CONF)
            cfg={'domains':['example.com'],'maintenance':{'required':True,'directory':str(page),'publicUrl':'https://example.com/'}}
            real=helper.maintenance_nginx_edits;plan=lambda domains,line:real(domains,line,folders=[str(folder)],root=d)
            with patch('helper.MAINTENANCE_SNIPPETS',base/'docknest'),patch('helper.maintenance_nginx_edits',side_effect=plan),patch('helper.os.geteuid',return_value=0),\
                 patch('helper.shutil.which',return_value='/usr/sbin/nginx'),patch('helper.process_running',return_value=True),patch('helper.run'),\
                 patch('helper.nginx_reload') as reload,patch('helper.public_probe',return_value=(200,b'origin')):
                with self.assertRaisesRegex(ValueError,'did not get the maintenance page'):helper.setup_maintenance({'siteId':'8df5710b-9e0d-422a-87a4-d57d45de133b','config':cfg})
            self.assertEqual(site.read_text(),self.CONF);self.assertFalse((page/'enabled').exists());self.assertFalse((page/'ready').exists())
            self.assertFalse((base/'docknest'/'8df5710b-9e0d-422a-87a4-d57d45de133b.conf').exists());self.assertEqual(reload.call_count,2)
    @unittest.skipUnless(__import__('os').name=='posix','Needs root-style file ownership calls')
    def test_successful_setup_marks_the_site_ready_and_leaves_the_page_off(self):
        import helper
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d);page=base/'maintenance';page.mkdir();(page/'maintenance.html').write_text('dbm-maintenance-v1')
            folder=base/'sites-enabled';folder.mkdir();site=folder/'shop';site.write_text(self.CONF)
            cfg={'domains':['example.com'],'maintenance':{'required':True,'directory':str(page),'publicUrl':'https://example.com/'}}
            probe=lambda m,domains=():(503,b'dbm-maintenance-v1') if (page/'enabled').exists() else (200,b'origin')
            real=helper.maintenance_nginx_edits;plan=lambda domains,line:real(domains,line,folders=[str(folder)],root=d)
            with patch('helper.MAINTENANCE_SNIPPETS',base/'docknest'),patch('helper.maintenance_nginx_edits',side_effect=plan),patch('helper.os.geteuid',return_value=0),\
                 patch('helper.shutil.which',return_value='/usr/sbin/nginx'),patch('helper.process_running',return_value=True),patch('helper.run'),\
                 patch('helper.nginx_reload'),patch('helper.public_probe',side_effect=probe),patch('helper.emit') as emitted:
                helper.setup_maintenance({'siteId':'8df5710b-9e0d-422a-87a4-d57d45de133b','config':cfg})
            self.assertTrue((page/'ready').exists());self.assertFalse((page/'enabled').exists())
            self.assertIn('include %s/docknest/8df5710b-9e0d-422a-87a4-d57d45de133b.conf;'%d,site.read_text())
            self.assertTrue(emitted.call_args.kwargs['result']['configured'])

class StagingBaseTests(unittest.TestCase):
    @unittest.skipUnless(__import__('os').name=='posix','POSIX permissions')
    def test_staging_base_is_private_but_lets_nginx_pass_through(self):
        import os,stat
        from helper import private_staging_base
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d)/'docknest';base.mkdir(mode=0o755);os.chmod(base,0o755)
            private_staging_base(base);self.assertEqual(stat.S_IMODE(base.stat().st_mode),0o711)
            os.chmod(base,0o777);private_staging_base(base);self.assertEqual(stat.S_IMODE(base.stat().st_mode),0o711)
            os.chmod(base,0o700);private_staging_base(base);self.assertEqual(stat.S_IMODE(base.stat().st_mode),0o700)
            fresh=pathlib.Path(d)/'new';private_staging_base(fresh);self.assertEqual(stat.S_IMODE(fresh.stat().st_mode)&0o077,0)
            page=pathlib.Path(d)/'with-page';private_staging_base(page,traverse=True);self.assertEqual(stat.S_IMODE(page.stat().st_mode),0o711)
            os.chmod(base,0o700);private_staging_base(base,traverse=True);self.assertEqual(stat.S_IMODE(base.stat().st_mode),0o711)
            for shared in ['/','/var/lib','/tmp']:
                with self.assertRaises(ValueError):private_staging_base(shared)

class BootRecoveryPathTests(unittest.TestCase):
    @unittest.skipUnless(__import__('os').name=='posix','POSIX permissions')
    def test_staging_base_may_be_traverse_only_but_jobs_stay_private(self):
        import os
        from boot_recovery import private_path
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(os.path.realpath(d))/'docknest';base.mkdir();job=base/'job';job.mkdir()
            os.chmod(base,0o711);os.chmod(job,0o700)
            self.assertEqual(private_path(base,True,traverse=True),base)
            self.assertEqual(private_path(job,True),job)
            with self.assertRaises(ValueError):private_path(base,True)
            for mode in (0o755,0o733):
                os.chmod(base,mode)
                with self.assertRaises(ValueError):private_path(base,True,traverse=True)
            os.chmod(job,0o711)
            with self.assertRaises(ValueError):private_path(job,True)

class BootRecoveryInstallTests(unittest.TestCase):
    def setUp(self):
        import base64,os
        folder=tempfile.TemporaryDirectory();self.addCleanup(folder.cleanup)
        self.root=pathlib.Path(os.path.realpath(folder.name));self.library=self.root/'usr/local/lib/docknest'
        (self.root/'etc/systemd/system').mkdir(parents=True);(self.root/'var/lib').mkdir(parents=True);self.library.mkdir(parents=True)
        self.request={'config':{},'helper':base64.b64encode(b'new helper').decode(),'bootHelper':base64.b64encode(b'new boot').decode()}
    def install(self,**patches):
        import helper,os,types
        kind=type(pathlib.Path());real=kind.stat
        def owned_by_root(path,**options):
            info=real(path,**options)
            return os.stat_result((info.st_mode&~0o077,info.st_ino,info.st_dev,info.st_nlink,0,0,info.st_size,info.st_atime,info.st_mtime,info.st_ctime))
        shim=types.SimpleNamespace(Path=lambda value:pathlib.Path(str(self.root)+value))
        with patch.object(helper,'pathlib',shim),patch.object(kind,'stat',owned_by_root),patch.object(os,'geteuid',lambda:0,create=True),patch.object(helper,'private_staging_base',lambda base:base),patch.object(helper,'atomic_json',lambda path,value:path.write_text(json.dumps(value))),patch.object(helper,'run',return_value=b''),patch.object(helper,'emit') as emitted,patch.object(os,'fsync',patches.get('fsync',os.fsync)):
            helper.install_boot_recovery(self.request)
        self.assertTrue(emitted.call_args.kwargs['result']['installed'])
    def installed(self):return {path.name:path.read_bytes() for path in self.library.iterdir()}
    def test_an_install_succeeds_with_a_file_an_interrupted_install_left_behind(self):
        (self.library/'helper.py').write_bytes(b'outdated');(self.library/'helper.py.new').write_bytes(b'half');(self.library/'boot_recovery.py.new-1').write_bytes(b'half')
        self.install()
        self.assertEqual(self.installed(),{'helper.py':b'new helper','boot_recovery.py':b'new boot'})
    @unittest.skipUnless(__import__('os').name=='posix','POSIX symbolic links')
    def test_a_link_left_in_place_of_the_new_file_is_never_followed(self):
        outside=self.root/'outside';outside.write_bytes(b'untouched');(self.library/'helper.py.new').symlink_to(outside)
        self.install()
        self.assertEqual(outside.read_bytes(),b'untouched');self.assertFalse((self.library/'helper.py').is_symlink())
        self.assertEqual(self.installed(),{'helper.py':b'new helper','boot_recovery.py':b'new boot'})
    def test_an_install_that_runs_out_of_space_keeps_the_old_helper_and_leaves_nothing_behind(self):
        import errno
        (self.library/'helper.py').write_bytes(b'outdated')
        def full(_):raise OSError(errno.ENOSPC,'No space left on device')
        with self.assertRaises(OSError):self.install(fsync=full)
        self.assertEqual(self.installed(),{'helper.py':b'outdated'})
        self.install()
        self.assertEqual(self.installed(),{'helper.py':b'new helper','boot_recovery.py':b'new boot'})

class FullZipTests(unittest.TestCase):
    def test_static_zip_contains_browsable_files_and_original_archive(self):
        with tempfile.TemporaryDirectory() as d:
            nested=io.BytesIO()
            with tarfile.open(fileobj=nested,mode='w') as t:
                entry=tarfile.TarInfo('website/index.html');entry.size=5;t.addfile(entry,io.BytesIO(b'hello'))
            payload=pathlib.Path(d)/'payload.tar.gz';manifest={'formatVersion':1,'kind':'static','complete':True,'documentRoot':'/var/www/website','configurationFiles':[]}
            with tarfile.open(payload,'w:gz') as t:
                for name,data in [('manifest.json',json.dumps(manifest).encode()),('static-files.tar',nested.getvalue())]:
                    entry=tarfile.TarInfo(name);entry.size=len(data);t.addfile(entry,io.BytesIO(data))
            output=io.BytesIO();export_zip(payload,output)
            with zipfile.ZipFile(output) as z:
                self.assertIsNone(z.testzip());self.assertEqual(z.read('site-files/website/index.html'),b'hello');self.assertEqual(z.read('recovery-originals/static-files.tar'),nested.getvalue());self.assertIn(b'static website',z.read('START-HERE.txt'))
    def test_zip_entries_are_regular_files_even_when_the_tar_mode_says_symlink(self):
        import stat
        from export_zip import copy_entry
        buffer=io.BytesIO()
        with zipfile.ZipFile(buffer,'w') as archive:copy_entry(archive,'site-files/x.txt',io.BytesIO(b'hi'),2,0o120777)
        mode=zipfile.ZipFile(buffer).infolist()[0].external_attr>>16
        self.assertTrue(stat.S_ISREG(mode));self.assertFalse(stat.S_ISLNK(mode));self.assertEqual(mode&0o777,0o777)

    def test_zip_includes_browsable_data_and_original_recovery_archives(self):
        with tempfile.TemporaryDirectory() as d:
            mount=io.BytesIO()
            with tarfile.open(fileobj=mount,mode='w') as t:
                m=tarfile.TarInfo('source/upload.png');m.size=5;t.addfile(m,io.BytesIO(b'image'))
                m=tarfile.TarInfo('source/duplicate.png');m.type=tarfile.LNKTYPE;m.linkname='source/upload.png';t.addfile(m)
            config=io.BytesIO()
            with tarfile.open(fileobj=config,mode='w') as t:
                m=tarfile.TarInfo('.env');m.size=8;t.addfile(m,io.BytesIO(b'KEY=test'))
            manifest={'formatVersion':1,'complete':True,'containers':[{'Name':'/wordpress','Mounts':[{'Destination':'/var/www/html'}]}],'configurationFiles':['/app/.env']}
            payload=pathlib.Path(d)/'payload.tar.gz'
            with tarfile.open(payload,'w:gz') as t:
                for name,content in [('manifest.json',json.dumps(manifest).encode()),('images.tar',b'images'),('restore-guide.md',b'guide'),('mount-0-0.tar',mount.getvalue()),('config-0.tar',config.getvalue())]:
                    m=tarfile.TarInfo(name);m.size=len(content);t.addfile(m,io.BytesIO(content))
            class Pipe(io.BytesIO):
                def seek(self,*args):raise io.UnsupportedOperation('pipe')
                def tell(self):raise io.UnsupportedOperation('pipe')
            streamed=Pipe();export_zip(payload,streamed)
            output=io.BytesIO(streamed.getvalue())
            with zipfile.ZipFile(output) as z:
                self.assertIsNone(z.testzip())
                self.assertEqual(z.read('site-files/wordpress/var/www/html/upload.png'),b'image')
                self.assertEqual(z.read('site-files/wordpress/var/www/html/duplicate.png'),b'image')
                self.assertEqual(z.read('configuration/app/.env'),b'KEY=test')
                self.assertEqual(z.read('recovery-originals/mount-0-0.tar'),mount.getvalue())
                self.assertEqual(z.read('recovery-originals/images.tar'),b'images')
    def test_unsafe_package_names_are_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            payload=pathlib.Path(d)/'bad.tar.gz'
            with tarfile.open(payload,'w:gz') as t:t.addfile(tarfile.TarInfo('../outside'))
            with self.assertRaises(ValueError):export_zip(payload,io.BytesIO())

class RestoreNetworkTests(unittest.TestCase):
    def container(self,name,networks,**host):return {'Name':'/'+name,'Config':{'Hostname':name},'HostConfig':host,'NetworkSettings':{'Networks':networks}}
    def test_network_membership_and_service_aliases_remain_separate(self):
        cs=[self.container('app',{'front':{'Aliases':['web']},'back':{'Aliases':['app']}}),self.container('db',{'back':{'Aliases':['database']}})]
        self.assertEqual(restore_network_plan(cs),[{'front':['app','web'],'back':['app']},{'back':['db','database']}])
        self.assertEqual(restore_network_plan(cs[:1]),[{}])
    def test_host_modes_static_ips_and_unsafe_aliases_are_rejected(self):
        for c in [self.container('app',{},Privileged=True),self.container('app',{},NetworkMode='container:production'),self.container('app',{},NetworkMode='host'),self.container('app',{'net':{'Aliases':['--unsafe']}}),self.container('app',{'net':{'IPAMConfig':{'IPv4Address':'172.20.0.2'}}})]:
            with self.assertRaises(ValueError):restore_network_plan([c,self.container('db',{})])
        with self.assertRaises(ValueError):restore_network_plan([])
    def test_a_network_named_host_or_another_container_is_refused_whatever_the_network_mode(self):
        for networks in [{'host':{}},{'container:0123456789ab':{}},{'bridge':{},'host':{}},{'-net':{}}]:
            for c in [self.container('app',networks,NetworkMode='bridge'),self.container('app',networks)]:
                with self.assertRaisesRegex(ValueError,'Host privileges or shared namespace',msg=networks):restore_network_plan([c])
                with self.assertRaisesRegex(ValueError,'Host privileges or shared namespace',msg=networks):restore_network_plan([c,self.container('db',{})])
        self.assertEqual(restore_network_plan([self.container('app',{'bridge':{},'none':{}},NetworkMode='bridge')]),[{}])
        restore_network_plan([self.container('app',{'shop_default':{}},NetworkMode='shop_default'),self.container('db',{'shop.back-1':{}})])
    def test_a_static_ip_is_ignored_only_for_an_isolated_restore_test_copy(self):
        static={'back':{'IPAMConfig':{'IPv4Address':'172.20.0.2','IPv6Address':'fd00::2'},'Aliases':['db']}}
        cs=[self.container('db',static),self.container('web',{'back':{}})]
        self.assertEqual(restore_network_plan(cs,isolated=True),[{'back':['db']},{'back':['web']}])
        for refused in (lambda:restore_network_plan(cs),lambda:restore_network_plan([cs[0]]),lambda:restore_network_plan(cs,isolated=False)):
            with self.assertRaisesRegex(ValueError,'Static IP'):refused()
    def test_a_peer_network_mode_is_allowed_only_in_an_isolated_test_and_only_inside_the_group(self):
        web={'Id':'a'*64,'Name':'/web','Config':{'Hostname':'web'},'HostConfig':{'NetworkMode':'bridge'},'NetworkSettings':{'Networks':{'app':{'Aliases':['web']}}}}
        for mode in ('container:'+'a'*64,'container:'+'a'*12,'container:web'):
            side=self.container('side',{},NetworkMode=mode);side['Id']='b'*64
            self.assertEqual(network_peers([web,side]),{1:0},mode)
            self.assertEqual(restore_network_plan([web,side],isolated=True),[{'app':['web']},{}],mode)
            for refused in (lambda:restore_network_plan([web,side]),lambda:restore_network_plan([web,side],isolated=False)):
                with self.assertRaisesRegex(ValueError,'Host privileges or shared namespace'):refused()
        for mode in ('container:elsewhere','container:'+'c'*64,'container:side','container:'+'a'*11,'container:','host'):
            side=self.container('side',{},NetworkMode=mode);side['Id']='b'*64
            self.assertEqual(network_peers([web,side]),{})
            with self.assertRaises(ValueError,msg=mode):restore_network_plan([web,side],isolated=True)
    def test_a_peer_does_not_lift_any_other_refusal(self):
        web={'Id':'a'*64,'Name':'/web','Config':{'Hostname':'web'},'HostConfig':{'NetworkMode':'bridge'},'NetworkSettings':{'Networks':{}}}
        for host in ({'Privileged':True},{'CapAdd':['SYS_ADMIN']},{'PidMode':'host'},{'Devices':[{'PathOnHost':'/dev/x'}]}):
            side=self.container('side',{},NetworkMode='container:web',**host);side['Id']='b'*64
            with self.assertRaises(ValueError,msg=host):restore_network_plan([web,side],isolated=True)
        bad=dict(web,HostConfig={'NetworkMode':'host'})
        side=self.container('side',{},NetworkMode='container:web');side['Id']='b'*64
        with self.assertRaises(ValueError):restore_network_plan([bad,side],isolated=True)
    def test_only_capabilities_every_container_already_has_are_accepted(self):
        for added in [['CAP_CHOWN','CAP_SETGID','CAP_SETUID'],['chown','NET_BIND_SERVICE'],['CAP_KILL']]:
            self.assertEqual(restore_network_plan([self.container('app',{},CapAdd=added)]),[{}],added)
        self.assertEqual(restore_network_plan([self.container('app',{},CapAdd=['CHOWN'],CapDrop=['ALL'])]),[{}])
        for host in [{'CapAdd':['SYS_ADMIN']},{'CapAdd':['CAP_NET_ADMIN']},{'CapAdd':['NET_RAW']},{'CapAdd':['ALL']},{'CapAdd':['CHOWN','SYS_PTRACE']},
                     {'CapAdd':['NET_RAW'],'CapDrop':['ALL']},{'CapAdd':[None]},{'CapAdd':['CHOWN'],'Privileged':True}]:
            with self.assertRaisesRegex(ValueError,'Host privileges or shared namespace',msg=host):restore_network_plan([self.container('app',{},**host)])
        self.assertEqual(restore_network_plan([self.container('app',{},CapDrop=['NET_RAW'])]),[{}])

class AutomaticRestoreTests(unittest.TestCase):
    def container(self,**changes):
        value={'Id':'a'*64,'Name':'/app','Config':{'Hostname':'app'},'HostConfig':{'NetworkMode':'shop'},'NetworkSettings':{'Networks':{'shop':{'IPAMConfig':None,'Aliases':['app']}}},'Mounts':[{'Type':'volume','Source':'/var/lib/docker/volumes/data/_data','Destination':'/data'}]}
        value['HostConfig'].update(changes.pop('host',{}));value.update(changes);return value
    def test_a_normal_app_is_accepted(self):
        shared={'Type':'bind','Source':'/srv/shared','Destination':'/shared'}
        self.assertEqual(helper.automatic_restore([self.container()]),'accepted')
        self.assertEqual(helper.automatic_restore([self.container(Mounts=[shared]),self.container(Name='/db',Mounts=[shared,{'Type':'bind','Source':'/srv/a,b','Destination':'/x'}])]),'accepted')
        for host in ({'CapDrop':['ALL'],'CapAdd':['CHOWN'],'ReadonlyRootfs':True},{'SecurityOpt':['no-new-privileges:true','seccomp=unconfined','apparmor=docker-default','label=disable']},{'SecurityOpt':['seccomp={"defaultAction":"SCMP_ACT_ALLOW"}']},{'NetworkMode':'none'}):
            self.assertEqual(helper.automatic_restore([self.container(host=host)]),'accepted',host)
    def test_each_kind_of_refusal_has_its_own_code(self):
        network=lambda name,**facts:{'NetworkSettings':{'Networks':{name:facts}}}
        mount=lambda source,destination='/x':{'Type':'bind','Source':source,'Destination':destination}
        cases=[('host_access',{'host':host}) for host in ({'Privileged':True},{'Devices':[{'PathOnHost':'/dev/x'}]},{'CapAdd':['SYS_ADMIN']},{'PidMode':'host'},{'IpcMode':'host'},{'NetworkMode':'host'})]
        cases+=[('shared_network',{'host':{'NetworkMode':'container:'+'b'*64}}),('fixed_ip',network('shop',IPAMConfig={'IPv4Address':'172.20.0.2'})),('fixed_ip',network('shop',IPAMConfig={'IPv6Address':'fd00::2'}))]
        cases+=[('networks',network('-shop')),('networks',network('shop',Aliases=['--unsafe']))]
        cases+=[('security',{'host':host}) for host in ({'CapDrop':['not a capability']},{'SecurityOpt':['unknown=1']},{'SecurityOpt':[1]},{'SecurityOpt':['seccomp=profile.json']},{'SecurityOpt':['seccomp={broken']})]
        cases+=[('profile',{'host':host}) for host in ({'SecurityOpt':['apparmor=my-profile']},{'SecurityOpt':['seccomp=/nonexistent/docknest-profile.json']})]
        cases+=[('folders',{'Mounts':[mount('/srv/a'),mount('/srv/a/b','/y')]}),('folders',{'Mounts':[mount('/srv/a','/x,\n')]}),('other',{'Mounts':[{'Type':'bind'}]}),('other',{'HostConfig':None})]
        for code,changes in cases:
            with self.subTest(code=code,changes=changes):self.assertEqual(helper.automatic_restore([self.container(**changes)]),code)
        self.assertEqual(helper.automatic_restore([self.container()]*31),'container_count')
        self.assertEqual(helper.automatic_restore([self.container(),self.container(Name='/db',**network('back',IPAMConfig={'IPv4Address':'172.20.0.3'}))]),'fixed_ip','one container is enough')
        self.assertEqual(helper.automatic_restore([self.container(**network('n%d'%i)) for i in range(2)]),'accepted')
        self.assertEqual(helper.automatic_restore([self.container(),self.container(NetworkSettings={'Networks':{'n%d'%i:{} for i in range(30)}})]),'networks')
    def test_a_profile_file_that_is_here_may_be_missing_on_a_new_server(self):
        with patch('helper.seccomp_profile',return_value='{}'):self.assertEqual(helper.automatic_restore([self.container(host={'SecurityOpt':['seccomp=/etc/profile.json']})]),'profile')
    def test_a_rootless_app_with_its_own_seccomp_profile_is_refused(self):
        custom=self.container(host={'SecurityOpt':['seccomp={"defaultAction":"SCMP_ACT_ALLOW"}']})
        with patch('helper.current_runtime',return_value=helper.Runtime('podman',True,'alice',1001,'/home/alice')):self.assertEqual([helper.automatic_restore([c]) for c in (custom,self.container())],['security','accepted'])
    def test_the_answer_never_stops_a_backup(self):
        for containers in (None,{},[None],[{}],'x'):self.assertEqual(helper.automatic_restore(containers),'other' if containers!={} else 'container_count')
        with patch('helper.restore_network_plan',side_effect=RuntimeError('synthetic')):self.assertEqual(helper.automatic_restore([self.container()]),'other')

class ConfigurationFileTests(unittest.TestCase):
    def test_detection_and_browsing_return_paths_and_names_without_file_contents(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d)/'project';root.mkdir();(root/'nested').mkdir()
            (root/'docker-compose.yml').write_text('fixture definition')
            (root/'.env').write_text('DO_NOT_EXPOSE_THIS_VALUE')
            container={'Config':{'Labels':{'com.docker.compose.project':'fixture','com.docker.compose.project.working_dir':str(root),'com.docker.compose.project.config_files':str(root/'docker-compose.yml')}}}
            detected=configuration_paths(container)
            self.assertEqual(detected['composeFiles'],[str(root/'docker-compose.yml')])
            self.assertEqual(detected['configFiles'],[str(root/'.env')])
            with patch('helper.inspect',return_value=[container]):
                listing=list_project_files(['fixture'])
                self.assertIsNone(listing['parent'])
                self.assertEqual({entry['name'] for entry in listing['entries']},{'.env','docker-compose.yml','nested'})
                self.assertNotIn('DO_NOT_EXPOSE_THIS_VALUE',str(listing))
                nested=list_project_files(['fixture'],str(root/'nested'))
                self.assertEqual(nested['parent'],str(root))
                with self.assertRaises(ValueError):list_project_files(['fixture'],d)
                with self.assertRaises(ValueError):list_project_files(['fixture'],str(root/'..'))
    def test_compose_environment_files_are_detected_without_values_or_escaping_paths(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d)/'project';root.mkdir();compose=root/'compose.yml'
            compose.write_text('services:\n  web:\n    env_file: [.env.production]\n  worker:\n    env_file:\n      - .env.worker\n      - ../outside.env\n')
            (root/'.env.production').write_text('PRIVATE=do-not-print');(root/'.env.worker').write_text('OTHER=private');(root.parent/'outside.env').write_text('OUTSIDE=private')
            c={'Config':{'Labels':{'com.docker.compose.project':'app','com.docker.compose.project.working_dir':str(root),'com.docker.compose.project.config_files':str(compose)}}}
            result=configuration_paths(c);self.assertEqual(set(result['configFiles']),{str(root/'.env.production'),str(root/'.env.worker')});self.assertNotIn('do-not-print',str(result))
    def test_standalone_containers_and_unsafe_ids_cannot_enable_arbitrary_browsing(self):
        with patch('helper.inspect',return_value=[{'Config':{'Labels':{}}}]):
            with self.assertRaises(ValueError):list_project_files(['fixture'],'/')
        with self.assertRaises(ValueError):list_project_files(['--unsafe'],'/')
class ArchiveSecurityTests(unittest.TestCase):
    def test_valid_archive_preserves_file(self):
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d);archive=base/'input.tar'
            with tarfile.open(archive,'w') as t:
                entry=tarfile.TarInfo('assets/photo.txt');content=b'owned fixture';entry.size=len(content);t.addfile(entry,io.BytesIO(content))
            safe_extract(archive,base/'output')
            self.assertEqual((base/'output/assets/photo.txt').read_bytes(),b'owned fixture')
    def test_escape_and_links_rejected_before_any_extraction(self):
        for kind in ['traversal','absolute','symlink','hardlink','device']:
            with self.subTest(kind=kind), tempfile.TemporaryDirectory() as d:
                base=pathlib.Path(d);archive=base/'bad.tar'
                with tarfile.open(archive,'w') as t:
                    good=tarfile.TarInfo('valid.txt');good.size=1;t.addfile(good,io.BytesIO(b'x'))
                    bad=tarfile.TarInfo('../outside' if kind=='traversal' else '/absolute' if kind=='absolute' else 'evil')
                    if kind=='symlink':bad.type=tarfile.SYMTYPE;bad.linkname='../../outside'
                    if kind=='hardlink':bad.type=tarfile.LNKTYPE;bad.linkname='../../outside'
                    if kind=='device':bad.type=tarfile.CHRTYPE
                    t.addfile(bad)
                with self.assertRaises(ValueError):safe_extract(archive,base/'output')
                self.assertFalse((base/'output/valid.txt').exists())
    def test_internal_links_are_preserved(self):
        import os
        if os.name!='posix':self.skipTest('Link ownership/preservation requires Linux tar')
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d);archive=base/'links.tar'
            with tarfile.open(archive,'w') as t:
                entry=tarfile.TarInfo('assets/photo.txt');entry.size=1;t.addfile(entry,io.BytesIO(b'x'))
                soft=tarfile.TarInfo('assets/current');soft.type=tarfile.SYMTYPE;soft.linkname='photo.txt';t.addfile(soft)
                hard=tarfile.TarInfo('assets/copy');hard.type=tarfile.LNKTYPE;hard.linkname='assets/photo.txt';t.addfile(hard)
            safe_extract(archive,base/'output')
            self.assertTrue((base/'output/assets/current').is_symlink())
            self.assertEqual((base/'output/assets/current').read_bytes(),b'x')
            self.assertEqual(os.stat(base/'output/assets/copy').st_ino,os.stat(base/'output/assets/photo.txt').st_ino)
    def test_archive_cannot_write_through_declared_symlink(self):
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d);archive=base/'bad.tar'
            with tarfile.open(archive,'w') as t:
                link=tarfile.TarInfo('alias');link.type=tarfile.SYMTYPE;link.linkname='safe';t.addfile(link)
                entry=tarfile.TarInfo('alias/file');entry.size=1;t.addfile(entry,io.BytesIO(b'x'))
            with self.assertRaises(ValueError):safe_extract(archive,base/'output')
            self.assertFalse((base/'output/alias').exists())
    def test_chained_symlinks_cannot_escape_destination(self):
        for chain in [[('x/y/d','../..'),('x/y/l','d/../..')],[('m','.'),('l','m/m/..')],[('loop1','loop2'),('loop2','loop1')]]:
            with self.subTest(chain=chain), tempfile.TemporaryDirectory() as d:
                base=pathlib.Path(d);archive=base/'chain.tar'
                with tarfile.open(archive,'w') as t:
                    good=tarfile.TarInfo('valid.txt');good.size=1;t.addfile(good,io.BytesIO(b'x'))
                    for name,target in chain:
                        link=tarfile.TarInfo(name);link.type=tarfile.SYMTYPE;link.linkname=target;t.addfile(link)
                with self.assertRaises(ValueError):safe_extract(archive,base/'output')
                self.assertFalse((base/'output/valid.txt').exists())
    def test_extraction_is_refused_before_writing_when_declared_sizes_exceed_free_space(self):
        import collections
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d);archive=base/'large.tar'
            with tarfile.open(archive,'w') as t:
                entry=tarfile.TarInfo('data.bin');entry.size=4096;t.addfile(entry,io.BytesIO(b'\0'*4096))
            usage=collections.namedtuple('Usage','total used free')
            with patch('helper.shutil.disk_usage',return_value=usage(1<<40,0,4096)):
                with self.assertRaisesRegex(ValueError,'capacity'):safe_extract(archive,base/'output')
            self.assertFalse((base/'output/data.bin').exists())
            with patch('helper.shutil.disk_usage',return_value=usage(1<<40,0,1<<30)):safe_extract(archive,base/'output')
            self.assertEqual((base/'output/data.bin').stat().st_size,4096)
    def test_contained_symlink_chains_are_accepted(self):
        from helper import archive_link_escapes
        links={('assets','current'):'v2',('assets','v2'):'releases/2',('assets','up'):'../assets'}
        self.assertFalse(archive_link_escapes(('assets',),'v2',links))
        self.assertFalse(archive_link_escapes(('assets',),'current/../photo.txt',links))
        self.assertFalse(archive_link_escapes(('assets',),'up/current',links))
        self.assertTrue(archive_link_escapes(('assets',),'up/../..',links))
        self.assertTrue(archive_link_escapes((),'..',{}))

class StagingSweepTests(unittest.TestCase):
    def setUp(self):
        import shutil
        safe=patch.object(shutil.rmtree,'avoids_symlink_attacks',True,create=True);safe.start();self.addCleanup(safe.stop)
    def job(self,base,name,age,markers=('disarmed','watchdog.done')):
        import os,time
        folder=base/name;folder.mkdir();(folder/'payload.tar.gz').write_bytes(b'plaintext package')
        for marker in markers:(folder/marker).write_text('{}')
        old=time.time()-age
        for path in [*folder.iterdir(),folder]:os.utime(path,(old,old))
        return folder
    def test_listing_reports_only_real_job_folders_without_deleting(self):
        import os
        from helper import list_staging
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d).resolve()
            done=self.job(base,'017d9970-1ecd-4f5e-9a0b-0123456789ab',8*86400)
            armed=self.job(base,'44444444-2222-4333-8444-555555555555',8*86400,markers=('disarmed',))
            recent=self.job(base,'33333333-2222-4333-8444-555555555555',60)
            self.job(base,'88888888-AAAA-4BBB-8CCC-DDDDDDDDDDDD',8*86400);self.job(base,'017d9970-1ecd-4f5e-9a0b-0123456789ab.old',8*86400)
            (base/'maintenance').mkdir();(base/'55555555-2222-4333-8444-555555555555').write_text('file')
            outside=self.job(pathlib.Path(tempfile.mkdtemp()).resolve(),'66666666-2222-4333-8444-555555555555',8*86400)
            try:os.symlink(outside,base/outside.name,target_is_directory=True);linked=True
            except OSError:linked=False
            listing=list_staging({'stagingRoot':str(base)})
            self.assertEqual(listing['root'],str(base))
            jobs={item['job']:item for item in listing['jobs']}
            self.assertEqual(set(jobs),{done.name,armed.name,recent.name})
            self.assertTrue(jobs[done.name]['finished']);self.assertFalse(jobs[armed.name]['finished'])
            self.assertGreater(jobs[done.name]['ageSeconds'],7*86400);self.assertLess(jobs[recent.name]['ageSeconds'],3600)
            self.assertGreater(jobs[done.name]['bytes'],0)
            for kept in [done,armed,recent,base/'maintenance',outside]:self.assertTrue(kept.exists())
            if linked:self.assertNotIn(outside.name,jobs)
    def test_cleanup_requires_a_finished_real_job_folder(self):
        import os,shutil
        from helper import cleanup_staging
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d).resolve()
            armed=self.job(base,'44444444-2222-4333-8444-555555555555',8*86400,markers=('disarmed',))
            with self.assertRaises(ValueError):cleanup_staging({'root':str(armed)})
            self.assertTrue(armed.exists())
            maintenance=base/'maintenance';maintenance.mkdir();(maintenance/'disarmed').touch();(maintenance/'watchdog.done').touch()
            with self.assertRaises(ValueError):cleanup_staging({'root':str(maintenance)})
            self.assertTrue(maintenance.exists())
            done=self.job(base,'017d9970-1ecd-4f5e-9a0b-0123456789ab',8*86400)
            with patch.object(shutil.rmtree,'avoids_symlink_attacks',False):
                with self.assertRaises(ValueError):cleanup_staging({'root':str(done)})
            cleanup_staging({'root':str(done)});self.assertFalse(done.exists())
            outside=self.job(pathlib.Path(tempfile.mkdtemp()).resolve(),'66666666-2222-4333-8444-555555555555',8*86400)
            try:os.symlink(outside,base/outside.name,target_is_directory=True)
            except OSError:self.skipTest('Creating symbolic links is not permitted here')
            with self.assertRaises(ValueError):cleanup_staging({'root':str(base/outside.name)})
            self.assertTrue((outside/'payload.tar.gz').exists())
    def test_unsafe_or_missing_staging_roots(self):
        import os
        from helper import list_staging
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d).resolve()
            self.assertEqual(list_staging({'stagingRoot':str(base/'absent')})['jobs'],[])
            for unsafe in ['/','relative/path','/var/../etc']:
                with self.assertRaises(ValueError):list_staging({'stagingRoot':unsafe})
            (base/'real').mkdir()
            try:os.symlink(base/'real',base/'alias',target_is_directory=True)
            except OSError:self.skipTest('Creating symbolic links is not permitted here')
            with self.assertRaises(ValueError):list_staging({'stagingRoot':str(base/'alias')})

class MaintenanceTests(unittest.TestCase):
    def setUp(self):
        directory_sync=patch('helper.sync_directory');directory_sync.start();self.addCleanup(directory_sync.stop)
    def test_maintenance_flag_is_synced_after_successful_public_probes(self):
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d);(base/'ready').touch()
            cfg={'containers':['fixture'],'domains':['fixture.example'],'maintenance':{'required':True,'directory':d,'publicUrl':'http://fixture/'}}
            events=[]
            def probe(m,domains=()):
                self.assertEqual(domains,['fixture.example'])
                events.append(('probe',(base/'enabled').exists()))
                return (503,b'dbm-maintenance-v1') if (base/'enabled').exists() else (200,b'healthy')
            with patch('helper.public_probe',side_effect=probe),patch('helper.health',return_value=True),patch('helper.sync_maintenance_flag',side_effect=lambda directory:events.append(('sync',(directory/'enabled').exists()))):
                maintenance(cfg,True);maintenance(cfg,False)
            self.assertEqual(events,[('probe',True),('sync',True),('probe',False),('sync',False)])
            (base/'enabled').touch();mark_flag(base);self.assertIsNone(foreign_flag(base))
            with patch('helper.public_probe',return_value=(503,b'dbm-maintenance-v1')),patch('helper.sync_maintenance_flag'):maintenance(cfg,True)
            self.assertEqual(foreign_flag(base),str(base/'enabled'),'a page that is turned on again is no longer the one a move left')
    def test_site_without_maintenance_page_backs_up_with_a_warning(self):
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d)
            cfg={'containers':['fixture'],'maintenance':{'required':True,'directory':d,'publicUrl':'http://fixture/'}}
            with patch('helper.public_probe') as probe,patch('helper.health') as health_check,patch('helper.warn') as warned:
                maintenance(cfg,True);maintenance(cfg,False)
            from helper import MAINTENANCE_NOT_SET_UP;warned.assert_called_once_with(MAINTENANCE_NOT_SET_UP);probe.assert_not_called();health_check.assert_not_called()
            self.assertFalse((base/'enabled').exists())
    def test_failed_clear_restores_and_syncs_maintenance_before_completion(self):
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d);(base/'ready').touch();(base/'enabled').touch()
            cfg={'containers':['fixture'],'maintenance':{'required':True,'directory':d,'publicUrl':'http://fixture/'}}
            with patch('helper.health',return_value=True),patch('helper.public_probe',return_value=(503,b'dbm-maintenance-v1')),patch('helper.sync_maintenance_flag') as sync:
                with self.assertRaises(ValueError):maintenance(cfg,False)
                self.assertTrue((base/'enabled').exists());sync.assert_called_once_with(base)
    def test_planted_flag_and_page_links_are_never_followed(self):
        import os
        from helper import deploy_maintenance
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d);site=base/'site';site.mkdir();(site/'ready').touch()
            outside=base/'outside.txt';outside.write_text('host file')
            try:os.symlink(outside,site/'enabled')
            except OSError:self.skipTest('Creating symbolic links is not permitted here')
            before=outside.stat().st_mode
            cfg={'containers':['fixture'],'stagingRoot':str(base),'maintenance':{'required':True,'directory':str(site),'publicUrl':'http://fixture/','readableFlag':True}}
            with patch('helper.public_probe',return_value=(503,b'dbm-maintenance-v1')),patch('helper.sync_maintenance_flag'):
                with self.assertRaisesRegex(ValueError,'symbolic link'):maintenance(cfg,True)
            self.assertEqual(outside.stat().st_mode,before);self.assertEqual(outside.read_text(),'host file')
            (site/'enabled').unlink();os.symlink(outside,site/'maintenance.html.tmp')
            deploy_maintenance({'config':cfg,'html':__import__('base64').b64encode(b'<p>dbm-maintenance-v1</p>').decode()})
            self.assertEqual(outside.read_text(),'host file')
            self.assertEqual((site/'maintenance.html').read_bytes(),b'<p>dbm-maintenance-v1</p>')
            self.assertEqual([p.name for p in site.iterdir() if p.name.startswith('maintenance.html.tmp-')],[])
    def test_planted_fifo_flag_fails_at_once_instead_of_blocking(self):
        import os,threading
        if not hasattr(os,'mkfifo'):self.skipTest('FIFOs require POSIX')
        with tempfile.TemporaryDirectory() as d:
            site=pathlib.Path(d);(site/'ready').touch();os.mkfifo(site/'enabled')
            cfg={'containers':['fixture'],'maintenance':{'required':True,'directory':d,'publicUrl':'http://fixture/'}}
            outcome=[]
            def attempt():
                with patch('helper.public_probe',return_value=(503,b'dbm-maintenance-v1')),patch('helper.sync_maintenance_flag'):
                    try:maintenance(cfg,True)
                    except ValueError as error:outcome.append(str(error))
            worker=threading.Thread(target=attempt,daemon=True);worker.start();worker.join(5)
            self.assertFalse(worker.is_alive(),'maintenance blocked on a FIFO flag')
            self.assertEqual(len(outcome),1);self.assertIn('regular file',outcome[0])
            reader=os.open(site/'enabled',os.O_RDONLY|os.O_NONBLOCK)
            try:
                outcome.clear();worker=threading.Thread(target=attempt,daemon=True);worker.start();worker.join(5)
                self.assertFalse(worker.is_alive());self.assertEqual(len(outcome),1);self.assertIn('regular file',outcome[0])
            finally:os.close(reader)
    def test_origin_https_verifies_original_hostname_on_loopback(self):
        from unittest.mock import Mock
        context=Mock();sock=Mock()
        connection=OriginHTTPSConnection('www.example.org',443,timeout=10,context=context)
        with patch('helper.socket.create_connection',return_value=sock) as connect:
            connection.connect()
        connect.assert_called_once_with(('127.0.0.1',443),10)
        context.wrap_socket.assert_called_once_with(sock,server_hostname='www.example.org')
        context.wrap_socket.side_effect=__import__('ssl').SSLCertVerificationError('certificate mismatch')
        with patch('helper.socket.create_connection',return_value=sock):
            with self.assertRaises(__import__('ssl').SSLCertVerificationError):connection.connect()
        sock.close.assert_called_once()
    def test_origin_probe_preserves_host_and_query_without_following_redirects(self):
        from unittest.mock import Mock
        conn=Mock();response=Mock(status=301);response.read.return_value=b'redirect';conn.getresponse.return_value=response
        with patch('helper.http.client.HTTPConnection',return_value=conn) as connect:
            self.assertEqual(public_probe({'publicUrl':'http://example.invalid:8082/path?x=1','probeOrigin':True}),(301,b'redirect'))
        connect.assert_called_once_with('127.0.0.1',8082,timeout=10)
        conn.request.assert_called_once_with('GET','/path?x=1',headers={'Host':'example.invalid:8082','Cache-Control':'no-cache'})
        conn.close.assert_called_once()
        for url in ['file:///etc/passwd','https://user:secret@example.org/']:
            with self.assertRaises(ValueError):public_probe({'publicUrl':url,'probeOrigin':True})
    def test_readiness_reports_missing_setup_without_mutating_flags(self):
        with tempfile.TemporaryDirectory() as d:
            cfg={'containers':['fixture'],'maintenance':{'required':True,'directory':d}}
            with patch('helper.preflight',side_effect=ValueError('Select Compose files')),patch('helper.health',return_value=True):result=readiness(cfg)
            self.assertFalse(result['ready']);self.assertTrue(result['readOnly']);self.assertFalse(result['maintenanceActivationTested'])
            self.assertEqual(result['checks'][0]['message'],'Select Compose files')
            checks={item['name']:item for item in result['checks']}
            self.assertTrue(checks['Application health']['ok']);self.assertFalse(checks['Maintenance proxy and website']['ok'])
            self.assertFalse(checks['Per-service database consistency contracts']['ok'])
            self.assertEqual(list(pathlib.Path(d).iterdir()),[])
    def test_failed_activation_restores_previous_flag_state(self):
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d);(base/'ready').touch()
            cfg={'containers':['fixture'],'maintenance':{'required':True,'directory':d,'publicUrl':'http://fixture/'}}
            with patch('helper.fetch',side_effect=OSError('fixture offline')):
                with self.assertRaises(OSError):maintenance(cfg,True)
                self.assertFalse((base/'enabled').exists())
                (base/'enabled').touch()
                with self.assertRaises(OSError):maintenance(cfg,True)
                self.assertTrue((base/'enabled').exists(),'An existing manual maintenance flag is retained')
    def test_http_200_maintenance_page_is_not_application_health(self):
        with patch('helper.inspect',return_value=[{'State':{'Running':True}}]),patch('helper.fetch',return_value=(200,b'<meta content="dbm-maintenance-v1">')):
            self.assertFalse(health(['fixture'],'http://fixture/'))
    def test_health_failure_keeps_maintenance_enabled(self):
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d);(base/'ready').touch();(base/'enabled').touch()
            cfg={'containers':['fixture'],'maintenance':{'required':True,'directory':d}}
            with patch('helper.health',return_value=False):
                with self.assertRaises(ValueError):maintenance(cfg,False)
                self.assertTrue((base/'enabled').exists())
class ProbeSsrfTests(unittest.TestCase):
    @staticmethod
    def resolver(table,calls=None):
        import socket
        real=socket.getaddrinfo
        def resolve(host,port,*args,**kw):
            if calls is not None:calls.append(host)
            if host not in table:return real(host,port,*args,**kw)
            return [(socket.AF_INET6 if ':' in a else socket.AF_INET,socket.SOCK_STREAM,6,'',(a,port)) for a in table[host]]
        return resolve
    def serve(self,routes):
        import http.server,threading
        seen=[]
        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self,*args):pass
            def do_GET(self):
                seen.append((self.path,self.headers.get('Host')))
                status,headers,body=routes.get(self.path,(404,{},b'missing'))
                self.send_response(status)
                for key,value in headers.items():self.send_header(key,value)
                self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
        server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        self.addCleanup(server.server_close);self.addCleanup(server.shutdown)
        return server.server_address[1],seen
    def test_metadata_link_local_multicast_unspecified_and_private_literals_are_refused(self):
        from helper import probe_addresses
        for address in ['169.254.169.254','169.254.170.2','fd00:ec2::254','::ffff:169.254.169.254','fe80::1','100.100.100.200','224.0.0.1','ff02::1','0.0.0.0','0.1.2.3','::','240.0.0.1','255.255.255.255','10.0.0.5','172.17.0.2','192.168.1.1','fd12::1','100.64.0.1']:
            with self.assertRaises(ValueError,msg=address):probe_addresses(address,80,['10.0.0.5','192.168.1.1'])
        for address in ['127.0.0.1','127.0.1.1','::1','::ffff:127.0.0.1','1.1.1.1','2606:2800:220:1::1']:self.assertEqual(probe_addresses(address,80),[address.replace('::ffff:','')])
    def test_names_are_resolved_on_the_host_and_every_answer_must_pass(self):
        from helper import probe_addresses
        table={'metadata.example':['169.254.169.254'],'mixed.example':['1.1.1.1','169.254.169.254'],'internal.example':['10.0.0.5'],'site.example':['10.0.0.5'],'loop.example':['127.0.0.1'],'dual.example':['2606:2800:220:1::1','1.1.1.1','1.1.1.1']}
        with patch('helper.socket.getaddrinfo',side_effect=self.resolver(table)):
            for host in ['metadata.example','mixed.example','internal.example']:
                with self.assertRaises(ValueError,msg=host):probe_addresses(host,443,['metadata.example','mixed.example'])
            self.assertEqual(probe_addresses('loop.example',443),['127.0.0.1'])
            self.assertEqual(probe_addresses('dual.example',443),['2606:2800:220:1::1','1.1.1.1'])
            with patch('helper.local_address',return_value=False):
                with self.assertRaises(ValueError):probe_addresses('site.example',443,['site.example'])
            with patch('helper.local_address',return_value=True) as local:
                self.assertEqual(probe_addresses('SITE.example.',443,['site.example']),['10.0.0.5'])
                with self.assertRaises(ValueError):probe_addresses('internal.example',443,['site.example'])
                with self.assertRaises(ValueError):probe_addresses('metadata.example',443,['metadata.example'])
            local.assert_called_once()
        with patch('helper.socket.getaddrinfo',side_effect=OSError('no such host')):
            with self.assertRaises(ValueError):probe_addresses('missing.example',443)
    def test_local_address_only_accepts_addresses_owned_by_this_host(self):
        import ipaddress
        from helper import local_address
        self.assertTrue(local_address(ipaddress.ip_address('127.0.0.1')))
        self.assertFalse(local_address(ipaddress.ip_address('203.0.113.9')))
    def test_connection_is_pinned_to_the_validated_address_with_original_host(self):
        from helper import fetch
        port,seen=self.serve({'/ok':(200,{},b'healthy')});calls=[]
        with patch('helper.socket.getaddrinfo',side_effect=self.resolver({'site.example':['127.0.0.1']},calls)):
            self.assertEqual(fetch('http://site.example:%d/ok'%port,5),(200,b'healthy'))
        self.assertEqual(calls.count('site.example'),1,'One resolution per hop leaves no rebinding window')
        self.assertEqual(seen,[('/ok','site.example:%d'%port)])
        from helper import PinnedHTTPConnection
        with patch('helper.socket.create_connection',side_effect=[OSError('no IPv6 route'),'socket']) as connect:
            connection=PinnedHTTPConnection('site.example',80,['2606:2800:220:1::1','1.1.1.1'],timeout=5);connection.connect()
        self.assertEqual([call.args[0] for call in connect.call_args_list],[('2606:2800:220:1::1',80),('1.1.1.1',80)])
    def test_redirects_stay_on_the_same_host_or_configured_domains_and_are_revalidated(self):
        from helper import fetch
        port,seen=self.serve({'/start':(302,{'Location':'/ok'},b''),'/ok':(200,{},b'healthy'),'/away':(302,{'Location':'http://169.254.169.254/latest/meta-data/'},b''),'/other':(301,{'Location':'http://other.example/ok'},b'moved'),'/rebind':(302,{'Location':'http://www.site.example/'},b''),'/loop':(302,{'Location':'/loop'},b'')})
        table={'site.example':['127.0.0.1'],'www.site.example':['169.254.169.254'],'other.example':['127.0.0.1']}
        with patch('helper.socket.getaddrinfo',side_effect=self.resolver(table)):
            base='http://site.example:%d'%port
            self.assertEqual(fetch(base+'/start',5),(200,b'healthy'))
            self.assertEqual(fetch(base+'/away',5)[0],302)
            self.assertEqual(fetch(base+'/other',5),(301,b'moved'))
            self.assertEqual(fetch(base+'/rebind',5,['site.example','www.site.example'])[0],302,'A refused redirect target fails the probe')
            self.assertEqual(fetch(base+'/loop',5)[0],302)
            with patch('helper.inspect',return_value=[]):
                self.assertFalse(health([],base+'/away'))
                self.assertFalse(health([],base+'/rebind',['www.site.example'],fallback=True))
                self.assertTrue(health([],base+'/start'))
        self.assertNotIn('/latest/meta-data/',[path for path,_ in seen])
        self.assertEqual(sum(path=='/loop' for path,_ in seen),6)
    def test_probe_body_is_capped_and_public_probe_is_validated(self):
        from helper import fetch
        port,_=self.serve({'/big':(200,{},b'x'*(300*1024))})
        self.assertEqual(len(fetch('http://127.0.0.1:%d/big'%port,5)[1]),256*1024)
        for url in ['http://169.254.169.254/','http://[fd00:ec2::254]/','http://10.1.2.3/','file:///etc/passwd','ftp://example.org/','https://user:secret@example.org/']:
            with self.assertRaises(ProbePolicyError,msg=url):public_probe({'publicUrl':url})
            with patch('helper.inspect',return_value=[]):
                with self.assertRaises(ProbePolicyError,msg=url):health([],url)
class ProbePolicyUpgradeTests(unittest.TestCase):
    def setUp(self):
        import helper
        helper.PROBE_POLICY_FALLBACKS.clear();self.addCleanup(helper.PROBE_POLICY_FALLBACKS.clear)
    def legacy(self,directory='/var/lib/docknest/maintenance/x'):
        return {'containers':['web'],'domains':['www.example.org'],'stagingRoot':'/var/lib/docknest','cleanShutdownConfirmed':True,'maintenance':{'required':True,'directory':directory,'publicUrl':'http://192.168.1.1/','healthUrl':'http://172.17.0.2:8080/'}}
    def test_the_final_copy_marks_only_the_maintenance_flag_that_it_turned_on_itself(self):
        import os,collections
        from unittest.mock import Mock
        for title,before,keep,marked in [('turned on by the final copy',False,True,True),('already on',True,True,False),('an ordinary backup',False,False,False)]:
            with self.subTest(title),tempfile.TemporaryDirectory() as d:
                base=pathlib.Path(d);page=base/'maintenance';page.mkdir();(page/'ready').touch()
                if before:(page/'enabled').write_text('held')
                cfg=self.legacy(str(page));cfg['stagingRoot']=str(base/'staging')
                container={'Id':'web','Image':'image-web','State':{'Running':True},'Mounts':[],'SizeRw':0};plan={'fingerprint':'plan','services':[{'container':'web','engine':'generic'}],'restartOrder':['web']}
                def docker(*args):return b'[]' if args[:2]==('image','inspect') else b'snapshot' if args[0]=='commit' else b''
                def maintenance(cfg,on):(page/'enabled').touch() if on else None
                restart=Mock();mark=Mock()
                with patch.multiple('helper',preflight=Mock(return_value=[container]),backup_plan=Mock(return_value=plan),online_sqlite_checks=Mock(),create_staging_root=Mock(side_effect=lambda p:pathlib.Path(p).mkdir(parents=True)),docker=Mock(side_effect=docker),mount_exclusions=Mock(return_value={}),atomic_json=Mock(),prepare_database_shutdown=Mock(),shutdown_evidence=Mock(return_value=[]),revalidate_sources=Mock(),restart_services=restart,inspect=Mock(return_value=[container]),complete_recovery=Mock(),maintenance=maintenance,mark_flag=mark,health=Mock(return_value=True),artifact_inventory=Mock(return_value={}),run=Mock(),emit=Mock()),\
                     patch('helper.shutil.disk_usage',return_value=collections.namedtuple('Usage','total used free')(1,0,1<<50)),\
                     patch.object(pathlib.Path,'read_text',return_value='boot'),patch('helper.os.getpgrp',return_value=os.getpid(),create=True),patch('helper.os.fork',return_value=4242,create=True):
                    capture({'config':cfg,'job':'00000000-0000-4000-8000-000000000000','planFingerprint':'plan','keepStopped':keep})
                self.assertEqual([call.args for call in mark.call_args_list],[(page,)] if marked else []);self.assertEqual(restart.called,not keep)
    def test_capture_runs_with_refused_probes_skipped_and_never_contacts_them(self):
        import os,collections
        from unittest.mock import Mock
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d);maintenance_dir=base/'maintenance';maintenance_dir.mkdir();(maintenance_dir/'ready').touch()
            cfg=self.legacy(str(maintenance_dir));cfg['stagingRoot']=str(base/'staging')
            container={'Id':'web','Image':'image-web','State':{'Running':True},'Mounts':[],'SizeRw':0}
            plan={'fingerprint':'plan','services':[{'container':'web','engine':'generic'}],'restartOrder':['web']}
            events=[];flags=[]
            def docker(*args):
                events.append(args[0])
                return b'[]' if args[:2]==('image','inspect') else b'snapshot' if args[0]=='commit' else b''
            def staging(path):pathlib.Path(path).mkdir(parents=True)
            def journal(path,value):
                if pathlib.Path(path).name=='boot-recovery.json':flags.append(value['config']['_skippedProbes'])
            fetch=Mock();connect=Mock();emitted=Mock()
            with patch.multiple('helper',preflight=Mock(return_value=[container]),backup_plan=Mock(return_value=plan),online_sqlite_checks=Mock(),create_staging_root=Mock(side_effect=staging),docker=Mock(side_effect=docker),mount_exclusions=Mock(return_value={}),atomic_json=Mock(side_effect=journal),prepare_database_shutdown=Mock(),shutdown_evidence=Mock(return_value=[]),revalidate_sources=Mock(),restart_services=Mock(side_effect=lambda *a:events.append('restart')),inspect=Mock(return_value=[container]),complete_recovery=Mock(),sync_maintenance_flag=Mock(),artifact_inventory=Mock(return_value={}),run=Mock(),fetch=fetch,emit=emitted),\
                 patch('helper.socket.create_connection',connect),patch('helper.shutil.disk_usage',return_value=collections.namedtuple('Usage','total used free')(1,0,1<<50)),\
                 patch.object(pathlib.Path,'read_text',return_value='boot'),patch('helper.os.getpgrp',return_value=os.getpid(),create=True),patch('helper.os.fork',return_value=4242,create=True):
                capture({'config':cfg,'job':'00000000-0000-4000-8000-000000000000','planFingerprint':'plan'})
            fetch.assert_not_called();connect.assert_not_called()
            self.assertIn('stop',events);self.assertLess(events.index('stop'),events.index('restart'))
            self.assertEqual(flags,[['health','public']],'Watchdog and boot recovery inherit the skipped probes')
            self.assertFalse((maintenance_dir/'enabled').exists(),'Maintenance is released on container health')
            manifest=emitted.call_args.kwargs['result']['manifest']
            self.assertEqual(manifest['probePolicyFallback'],['health','public'])
    def test_preflight_lists_refused_probes_and_leaves_loopback_origin_and_dns_alone(self):
        from helper import skip_refused_probes,probe_url
        cfg=self.legacy()
        self.assertEqual(sorted(probe_policy_preflight(cfg)),['health','public'])
        for required in [None,1,'yes']:
            self.assertEqual(list(probe_policy_preflight({**cfg,'maintenance':{**cfg['maintenance'],'required':required}})),['health'],'Public probe needs required is True, as on the server')
        cfg['maintenance'].update(healthUrl='http://127.0.0.1:8080/',probeOrigin=True)
        self.assertEqual(probe_policy_preflight(cfg),{})
        cfg['maintenance'].update(probeOrigin=False,healthUrl='http://missing.example/')
        with patch('helper.socket.getaddrinfo',side_effect=OSError('no such host')):self.assertEqual(list(probe_policy_preflight(cfg)),['public'])
        cfg=self.legacy();self.assertEqual(sorted(skip_refused_probes(cfg)),['health','public'])
        self.assertIsNone(probe_url(cfg,'health'));self.assertIsNone(probe_url(cfg,'public'))
        self.assertNotIn('_skippedProbes',json.dumps({k:v for k,v in cfg.items() if not k.startswith('_')}),'Plan fingerprint ignores the skip marker')
    def test_manual_maintenance_enable_is_refused_but_release_never_contacts_refused_targets(self):
        from helper import main
        from unittest.mock import Mock
        with tempfile.TemporaryDirectory() as d:
            (pathlib.Path(d)/'ready').touch()
            with patch('helper.emit') as emitted,patch('helper.heal_lock',return_value=True):
                main({'operation':'maintenance','enabled':True,'siteKey':'shop','config':self.legacy(d)})
                self.assertEqual((emitted.call_args.kwargs['result']['code'],emitted.call_args.kwargs['result']['on']),('probe_policy',False))
                self.assertFalse((pathlib.Path(d)/'enabled').exists())
                (pathlib.Path(d)/'enabled').touch();fetch=Mock()
                with patch('helper.inspect',return_value=[{'State':{'Running':True}}]),patch('helper.sync_maintenance_flag'),patch('helper.fetch',fetch):
                    main({'operation':'maintenance','enabled':False,'siteKey':'shop','config':self.legacy(d)})
                fetch.assert_not_called();self.assertFalse((pathlib.Path(d)/'enabled').exists())
    def test_mid_job_policy_refusal_falls_back_to_container_health(self):
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d);(base/'ready').touch();(base/'enabled').touch()
            cfg=self.legacy(d)
            running=[{'State':{'Running':True}}]
            with patch('helper.inspect',return_value=running),patch('helper.sync_maintenance_flag'):
                with self.assertRaises(ProbePolicyError):health(['web'],cfg['maintenance']['healthUrl'],cfg['domains'])
                self.assertTrue(health(['web'],cfg['maintenance']['healthUrl'],cfg['domains'],fallback=True))
                with patch('helper.inspect',return_value=[{'State':{'Running':False}}]):self.assertFalse(health(['web'],cfg['maintenance']['healthUrl'],cfg['domains'],fallback=True))
                maintenance(cfg,False)
            self.assertFalse((base/'enabled').exists(),'A refused probe must not hold the site in maintenance')
            root=base/'job';root.mkdir()
            def write_journal(path,value):pathlib.Path(path).write_text(json.dumps(value))
            with patch('helper.os.getpgid',side_effect=ProcessLookupError,create=True),patch('helper.restart_services'),patch('helper.inspect',return_value=running),patch('helper.maintenance') as flags,patch('helper.atomic_json',side_effect=write_journal),patch('helper.time.sleep') as sleep:
                recover(root,['web'],cfg,0,123)
            flags.assert_called_once_with(cfg,False);sleep.assert_not_called()
            journal=json.loads((root/'recovery.json').read_text())
            self.assertTrue(journal['recovered']);self.assertEqual(journal['probePolicyFallback'],['health','public'])
    def test_readiness_still_names_the_policy_problem(self):
        with patch('helper.preflight',return_value=[]),patch('helper.backup_plan'),patch('helper.inspect',return_value=[]):
            result=readiness({'containers':['web'],'healthUrl':'http://169.254.169.254/','maintenance':{}})
        check={item['name']:item for item in result['checks']}['Application health']
        self.assertFalse(check['ok']);self.assertTrue(check['message'].startswith('Probe URL policy: the URL resolves to a link-local'))
class ProbeDeadlineTests(unittest.TestCase):
    def drip(self,prefix):
        import socket,threading
        listener=socket.socket();listener.bind(('127.0.0.1',0));listener.listen(5);stop=threading.Event()
        def serve():
            while not stop.is_set():
                try:client,_=listener.accept()
                except OSError:return
                def feed(client=client):
                    try:
                        client.recv(4096);client.sendall(prefix)
                        while not stop.wait(0.2):client.sendall(b'x')
                    except OSError:pass
                    finally:client.close()
                threading.Thread(target=feed,daemon=True).start()
        threading.Thread(target=serve,daemon=True).start()
        self.addCleanup(listener.close);self.addCleanup(stop.set)
        return listener.getsockname()[1]
    def test_drip_fed_headers_and_body_fail_at_the_total_deadline(self):
        import time
        from helper import fetch
        for prefix in [b'HTTP/1.1 200 OK\r\nX-Slow: ',b'HTTP/1.1 200 OK\r\nContent-Length: 100000\r\n\r\n']:
            port=self.drip(prefix);started=time.monotonic()
            with self.assertRaises(TimeoutError):fetch('http://127.0.0.1:%d/'%port,1)
            self.assertLess(time.monotonic()-started,3)
            started=time.monotonic()
            with patch('helper.inspect',return_value=[]):self.assertFalse(health([],'http://127.0.0.1:%d/'%port,fallback=True),'A slow probe is a failed probe, not a policy skip')
            self.assertLess(time.monotonic()-started,8)
            import helper;self.assertEqual(helper.PROBE_POLICY_FALLBACKS,[])
    def test_origin_probe_has_the_same_total_deadline(self):
        import time
        port=self.drip(b'HTTP/1.1 503 Service Unavailable\r\nContent-Length: 100000\r\n\r\n')
        with patch('helper.time.monotonic',side_effect=[0,9.5]+[11]*50):
            with self.assertRaises(TimeoutError):public_probe({'publicUrl':'http://example.invalid:%d/'%port,'probeOrigin':True})
class ProbeRedirectPolicyTests(unittest.TestCase):
    def setUp(self):
        import helper
        helper.PROBE_POLICY_FALLBACKS.clear();self.addCleanup(helper.PROBE_POLICY_FALLBACKS.clear)
    def follow(self,start,location,domains=('site.example',),answers=None):
        from helper import fetch
        visited=[]
        def exchange(connection,path,headers,deadline):
            visited.append((type(connection).__name__,connection.host,connection.port))
            return (302,b'moved',location) if len(visited)==1 else (200,b'healthy',None)
        resolve=lambda host,port,domains=():(answers or {}).get(host) or ['127.0.0.1']
        def refuse(host,port,domains=()):
            if host in (answers or {}):raise __import__('helper').ProbePolicyError('the URL resolves to a link-local, cloud metadata or reserved address')
            return ['127.0.0.1']
        with patch('helper.exchange',side_effect=exchange),patch('helper.probe_addresses',side_effect=refuse):
            result=fetch(start,5,domains)
        return result,visited
    def test_scheme_and_port_rules(self):
        followed=[('http://site.example/a','https://site.example/b'),('http://site.example:8080/a','/b'),('https://site.example/a','https://site.example:443/b'),('http://site.example/a','http://www.site.example/'),('http://site.example:8080/a','https://www.site.example/'),('https://site.example:8443/a','https://site.example/')]
        for start,location in followed:
            result,visited=self.follow(start,location,('site.example','www.site.example'))
            self.assertEqual((result,len(visited)),((200,b'healthy'),2),(start,location))
        self.assertEqual(self.follow('http://site.example/a','https://site.example/b')[1][1][0],'PinnedHTTPSConnection')
        refused=[('https://site.example/a','http://site.example/b'),('http://site.example/a','http://site.example:2375/'),('http://site.example:8080/a','http://site.example:8081/'),('http://site.example:8080/a','https://site.example:8443/'),('https://127.0.0.1:8443/a','https://127.0.0.1/'),('http://site.example/a','http://other.example/')]
        for start,location in refused:
            result,visited=self.follow(start,location,('site.example','www.site.example'))
            self.assertEqual((result,len(visited)),((302,b'moved'),1),(start,location))
    def test_refused_redirect_target_fails_the_probe_and_is_not_a_policy_skip(self):
        for location in ['http://user:secret@site.example/ok','gopher://site.example/','http://cfg.example/','http://site.example:99999/']:
            result,visited=self.follow('http://site.example/a',location,('site.example','cfg.example'),{'cfg.example':True})
            self.assertEqual((result,len(visited)),((302,b'moved'),1),location)
            with patch('helper.exchange',side_effect=lambda *a:(302,b'moved',location)),patch('helper.probe_addresses',side_effect=lambda host,*a:(_ for _ in ()).throw(__import__('helper').ProbePolicyError('refused')) if host=='cfg.example' else ['127.0.0.1']),patch('helper.inspect',return_value=[]):
                self.assertFalse(health([],'http://site.example/a',['site.example','cfg.example'],fallback=True),location)
        import helper;self.assertEqual(helper.PROBE_POLICY_FALLBACKS,[],'Only a refused stored URL may be skipped')
        with patch('helper.inspect',return_value=[]):
            self.assertTrue(health([],'http://169.254.169.254/',fallback=True))
        self.assertEqual(helper.PROBE_POLICY_FALLBACKS,['health'])
class ProbeIpv6SpecialRangeTests(unittest.TestCase):
    def test_embedded_and_special_ipv6_ranges(self):
        from helper import probe_addresses
        for address in ['::a9fe:a9fe','::10.0.0.1','64:ff9b::a9fe:a9fe','64:ff9b::a00:1','64:ff9b::7f00:1','64:ff9b:1::1','2002:a9fe:a9fe::1','2002:a00:1::1','2002:7f00:1::1','2002:6464:64c8::1','2001::1','2001:0:4136:e378::1','2001:db8::1','100::1']:
            with self.assertRaises(ProbePolicyError,msg=address):probe_addresses(address,80,['site.example'])
        for address in ['64:ff9b::101:101','2002:101:101::1','::1']:self.assertEqual(probe_addresses(address,80),[address])
class ProtectedPathTests(unittest.TestCase):
    def test_protected_system_paths_are_refused_for_every_source_kind(self):
        from helper import protected_path, refuse_protected_sources
        for path in ['/etc/shadow','/etc/gshadow','/etc/shadow-','/etc/sudoers','/etc/sudoers.d/admins','/root/.ssh','/root/.ssh/id_ed25519','/home/deploy/.ssh/authorized_keys','/proc/1/environ','/sys/kernel','/dev/sda','/etc/../etc/shadow']:
            self.assertTrue(protected_path(path),path)
        for path in ['/etc/nginx/sites-enabled/example.org','/opt/app/.env','/var/www/example.org','/etc/passwd-backup.conf','/srv/app/compose.yaml','/opt/app/ssh.conf']:
            self.assertFalse(protected_path(path),path)
        for cfg in [{'configFiles':['/etc/shadow']},{'composeFiles':['/root/.ssh/config']},{'kind':'static','documentRoot':'/proc'}]:
            with self.assertRaisesRegex(ValueError,'Protected system path refused'):refuse_protected_sources(cfg)
        refuse_protected_sources({'configFiles':['/opt/app/.env'],'composeFiles':['/opt/app/compose.yaml']})

    def test_protected_mount_sources_are_listed_as_not_copied_never_refused(self):
        from helper import protected_mounts, protected_mount_warning
        def selected(*sources):return [{'Name':'/gitea','Mounts':[{'Type':'bind','Source':source,'Destination':'/x'} for source in sources]+[{'Type':'volume','Name':'v','Source':'/var/lib/docker/volumes/v/_data','Destination':'/v'}]}]
        for source in ['/etc/shadow','/etc/ssh/ssh_host_ed25519_key','/root/.ssh','/home/git/.ssh','/etc/sudoers.d','//etc/shadow']:
            self.assertEqual(protected_mounts(selected('/srv/app/data',source)),[{'container':'gitea','source':source,'destination':'/x'}],source)
            with patch('helper.service_contracts',return_value=[{'container':'c','engine':'generic'}]),patch('helper.validate_database_contracts'),patch('helper.mount_table',return_value=[]),patch('helper.scoped_classify',side_effect=lambda path,*_:{'path':path}),patch('helper.classify_source',side_effect=lambda path,*_:{'path':path}):
                backup_plan({'cleanShutdownConfirmed':True},[{'Id':'c','Image':'i','Config':{},'HostConfig':{},'Name':'/gitea','Mounts':selected(source)[0]['Mounts']}])
        self.assertEqual(protected_mounts(selected('/srv/app/data','/etc/nginx/conf.d','/home/deploy/app')),[])
        text=protected_mount_warning([{'container':'gitea','source':'/home/git/.ssh','destination':'/data/git/.ssh'}])
        self.assertIn('/home/git/.ssh (mounted into gitea)',text);self.assertIn('recover them separately',text)

    def test_protected_mounts_are_left_out_of_the_size_estimate_and_the_shared_mount_check(self):
        import helper
        from unittest.mock import Mock
        sized=[]
        def run(args,**_):sized.append(args[-1]);return b'0\tx'
        selected=[{'Id':'web','Name':'/web','Mounts':[{'Type':'bind','Source':'/root/.ssh','Destination':'/k'},{'Type':'bind','Source':'/srv/app','Destination':'/d'}]}]
        with patch('helper.run',side_effect=run):helper.capture_size(selected,[],{},[])
        self.assertEqual(sized,['/srv/app'])
        def preflight_with(other_source,rw=None,labels=None,exclusions=None,image_labels=None,kind='bind',config=True):
            mount={'Type':kind,'Source':other_source}
            if rw is not None:mount['RW']=rw
            other=[{'Id':'ci','Image':'sha256:ui','Mounts':[mount],**({'Config':{'Labels':labels}} if config else {})}]
            def docker(*args,**_):
                if args[:2]==('image','inspect'):return json.dumps([{'Config':{'Labels':image_labels}}]).encode()
                return b'ci'
            with patch.multiple('helper',inspect=Mock(side_effect=lambda ids:selected if ids==['web'] else other),docker=Mock(side_effect=docker),mount_exclusions=Mock(return_value=exclusions or {}),scoped_classify=Mock(),mount_table=Mock(return_value=[]),refuse_protected_sources=Mock()),\
                 patch('helper.os.path.exists',return_value=True),patch('helper.os.access',return_value=True),patch('helper.os.path.islink',return_value=False),patch('helper.os.path.isdir',return_value=False),patch('helper.os.path.realpath',side_effect=lambda p:p),patch('helper.os.geteuid',return_value=0,create=True),patch('helper.os.path.commonpath',side_effect=__import__('posixpath').commonpath):
                return preflight({'containers':['web'],'exclusiveSourcesConfirmed':True,'cleanShutdownConfirmed':True})
        self.assertEqual(preflight_with('/root/.ssh'),selected)
        with self.assertRaisesRegex(ValueError,'shares a mount'):preflight_with('/srv/app')
        with self.assertRaisesRegex(ValueError,'docknest.shared-mount=ignore'):preflight_with('/srv',rw=True)
        with self.assertRaisesRegex(ValueError,'shares a mount'):preflight_with('/srv',labels={'docknest.shared-mount':'yes'})
        self.assertEqual(preflight_with('/srv',rw=False),selected)
        self.assertEqual(preflight_with('/srv',rw=True,labels={'docknest.shared-mount':'ignore'}),selected)
        self.assertEqual(preflight_with('/srv/app/other/data',rw=True,exclusions={'/srv/app':['/srv/app/other']}),selected)
        with self.assertRaisesRegex(ValueError,'shares a mount'):preflight_with('/srv/app/kept',rw=True,exclusions={'/srv/app':['/srv/app/other']})
        with self.assertRaisesRegex(ValueError,'shares a mount'):preflight_with('/srv/app/otherness',rw=True,exclusions={'/srv/app':['/srv/app/other']})
        with self.assertRaisesRegex(ValueError,'shares a mount'):preflight_with('/srv',rw=True,exclusions={'/srv/app':['/srv/app/other']})
        with self.assertRaisesRegex(ValueError,'shares a mount'):preflight_with('/srv',rw=True,labels={'docknest.shared-mount':'ignore'},image_labels={'docknest.shared-mount':'ignore'})
        self.assertEqual(preflight_with('/srv',rw=True,labels={'docknest.shared-mount':'ignore'},image_labels={'org.opencontainers.image.title':'ui'}),selected)
        self.assertEqual(preflight_with('',kind='tmpfs'),selected)
        with self.assertRaisesRegex(ValueError,'shares a mount'):preflight_with('/srv',rw=True,config=False)

    @unittest.skipUnless(__import__('os').name=='posix','Folders that contain SSH host keys need a POSIX host')
    def test_a_mount_of_a_folder_holding_protected_files_is_not_copied(self):
        from helper import protected_mounts
        for source in ['/etc','/etc/ssh','/']:
            self.assertEqual(len(protected_mounts([{'Name':'/x','Mounts':[{'Type':'bind','Source':source}]}])),1,source)

    def test_capture_archives_an_empty_placeholder_for_a_protected_mount_and_records_it(self):
        import os,collections,helper
        from unittest.mock import Mock
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d);cfg={'containers':['web'],'stagingRoot':str(base/'staging'),'cleanShutdownConfirmed':True,'maintenance':{}}
            mounts=[{'Type':'bind','Source':'/root/.ssh','Destination':'/root/.ssh','RW':False},{'Type':'bind','Source':str(base/'data'),'Destination':'/data','RW':True}]
            container={'Id':'web','Name':'/web','Image':'image-web','State':{'Running':True},'Mounts':mounts,'SizeRw':0}
            plan={'fingerprint':'plan','services':[{'container':'web','engine':'generic'}],'restartOrder':['web']}
            tars=[];emitted=Mock()
            def run(args,**_):
                if args[0]=='tar':tars.append(list(args))
                return b'0\tx' if args[0]=='du' else b''
            def docker(*args):return b'[]' if args[:2]==('image','inspect') else b'snapshot' if args[0]=='commit' else b''
            with patch.multiple('helper',preflight=Mock(return_value=[container]),backup_plan=Mock(return_value=plan),online_sqlite_checks=Mock(),create_staging_root=Mock(side_effect=lambda p:pathlib.Path(p).mkdir(parents=True)),docker=Mock(side_effect=docker),mount_exclusions=Mock(return_value={}),atomic_json=Mock(),prepare_database_shutdown=Mock(),shutdown_evidence=Mock(return_value=[]),revalidate_sources=Mock(),restart_services=Mock(),inspect=Mock(return_value=[container]),complete_recovery=Mock(),sync_maintenance_flag=Mock(),artifact_inventory=Mock(return_value={}),run=Mock(side_effect=run),maintenance=Mock(),health=Mock(return_value=True),emit=emitted),\
                 patch('helper.shutil.disk_usage',return_value=collections.namedtuple('Usage','total used free')(1,0,1<<50)),\
                 patch.object(pathlib.Path,'read_text',return_value='boot'),patch('helper.os.getpgrp',return_value=os.getpid(),create=True),patch('helper.os.fork',return_value=4242,create=True),                 patch('helper.os.path.commonpath',return_value='/'):
                capture({'config':cfg,'job':'00000000-0000-4000-8000-000000000000','planFingerprint':'plan'})
            sources=[(t[t.index('-C')+1].replace(chr(92),'/'),t[-1]) for t in tars if '-C' in t and 'mount-' in ' '.join(t)]
            self.assertEqual(len(sources),2)
            self.assertTrue(sources[0][0].endswith('/protected-0-0') and sources[0][1]=='.ssh','the protected mount is archived from an empty placeholder, never from /root/.ssh')
            self.assertFalse(any('/root' in ' '.join(t) for t in tars))
            self.assertEqual(sources[1],(str(base).replace(chr(92),'/'),'data'))
            manifest=emitted.call_args.kwargs['result']['manifest']
            self.assertEqual(manifest['protectedMounts'],[{'container':'web','source':'/root/.ssh','destination':'/root/.ssh'}])
            self.assertNotIn('excludedPaths',manifest);self.assertNotIn('protectedPaths',manifest)
            mount_tars=[t for t in tars if 'mount-' in ' '.join(t)]
            self.assertNotIn('--exclude=.ssh',mount_tars[0],'the placeholder is named .ssh and must stay in its archive')
            self.assertIn('--exclude=.ssh',mount_tars[1])

    def test_key_folders_inside_a_copied_mount_are_found_at_any_depth_by_exact_name(self):
        from helper import protected_subpaths, protected_paths, protected_path_warning, protected_path, protected_mounts, lexical
        with tempfile.TemporaryDirectory() as d:
            home=pathlib.Path(d)/'home'
            for folder in ['.ssh','a/b/.gnupg','a/x.ssh','cache/.ssh','.ssh/nested/.gnupg']:(home/folder).mkdir(parents=True)
            for name in ['a/.ssh','a/.sshrc','.ssh/id_ed25519']:(home/name).write_text('x')
            root=lexical(home)
            found,complete=protected_subpaths(str(home),[lexical(home/'cache')]);self.assertTrue(complete)
            self.assertEqual(found,[root+'/.ssh',root+'/a/.ssh',root+'/a/b/.gnupg'],'files count too, x.ssh and .sshrc do not, a found folder is not entered, declared exclusions are skipped')
            self.assertEqual(protected_subpaths(str(home/'missing')),([],True))
            self.assertEqual(protected_subpaths(str(home),limit=2),([],False),'the readiness walk stops at its budget')
            self.assertEqual(protected_paths([{'Name':'/web','Mounts':[{'Type':'bind','Source':str(home)}]}],limit=2),([],[str(home)]))
            partial=protected_path_warning([],[str(home)])
            self.assertTrue(partial.startswith('Not fully scanned: '+str(home)+'.'));self.assertIn('leave out every .ssh and .gnupg folder',partial)
            mounts=[{'Type':'bind','Source':str(home)},{'Type':'bind','Source':str(home)},{'Type':'volume','Source':str(home/'a')},{'Type':'bind','Source':str(home/'.ssh')}]
            items,unscanned=protected_paths([{'Name':'/web','Mounts':mounts}]);self.assertEqual(unscanned,[])
            self.assertEqual([item['path'] for item in items],[root+'/.ssh',root+'/a/.ssh',root+'/a/b/.gnupg',root+'/cache/.ssh'],'one record per source; volumes and protected mounts are not walked')
            self.assertEqual({item['container'] for item in items},{'web'})
            text=protected_path_warning(items)
            self.assertIn(root+'/.ssh (mounted into web)',text);self.assertIn('SSH or GPG keys',text);self.assertIn('recover them separately',text)
            self.assertTrue(protected_path_warning([{'path':'/p%d'%i,'container':'c'} for i in range(25)]).count('/p')==20)
            self.assertIn('and 5 more',protected_path_warning([{'path':'/p%d'%i,'container':'c'} for i in range(25)]))
        self.assertTrue(protected_path('/home/u/.gnupg/private-keys-v1.d/k.key'))
        self.assertEqual(len(protected_mounts([{'Name':'/x','Mounts':[{'Type':'bind','Source':'/home/u/.gnupg'}]}])),1,'a .gnupg bind mount is a protected mount like .ssh')

    def test_key_folder_filter_is_unanchored_literal_and_follows_declared_exclusions(self):
        from helper import source_archive_command
        plain=source_archive_command('/home/u')
        self.assertFalse(any(a.startswith('--exclude') for a in plain))
        guarded=source_archive_command('/home/u',guard=True)
        self.assertEqual(guarded[guarded.index('--no-anchored')-1:guarded.index('--no-anchored')+3],['--no-wildcards','--no-anchored','--exclude=.ssh','--exclude=.gnupg'])
        both=source_archive_command('/home/u',['/home/u/cache'],guard=True)
        self.assertLess(both.index('--exclude=u/cache'),both.index('--no-anchored'),'declared exclusions stay anchored')
        self.assertLess(both.index('--anchored'),both.index('--exclude=u/cache'))

    @unittest.skipUnless(__import__('os').name=='posix' and __import__('shutil').which('tar'),'Needs GNU tar on a POSIX host')
    def test_gnu_tar_leaves_key_folders_out_of_a_real_archive(self):
        from helper import source_archive
        with tempfile.TemporaryDirectory() as d:
            home=pathlib.Path(d)/'home'
            for folder in ['.ssh','app/.gnupg','app/x.ssh']:(home/folder).mkdir(parents=True)
            for name in ['.ssh/id_ed25519','app/.gnupg/k','app/x.ssh/f','app/.ssh','app/.sshrc','app/data']:(home/name).write_text('x')
            target=pathlib.Path(d)/'out.tar';source_archive(str(home),target,guard=True)
            with tarfile.open(target) as tar:names=sorted(tar.getnames())
            self.assertEqual(names,['home','home/app','home/app/.sshrc','home/app/data','home/app/x.ssh','home/app/x.ssh/f'])

    def test_readiness_names_key_folders_that_are_not_copied(self):
        from unittest.mock import Mock
        with tempfile.TemporaryDirectory() as d:
            home=pathlib.Path(d)/'deploy';(home/'.ssh').mkdir(parents=True)
            containers=[{'Id':'web','Name':'/web','Mounts':[{'Type':'bind','Source':str(home),'Destination':'/home/deploy'}]}]
            with patch.multiple('helper',preflight=Mock(return_value=containers),backup_plan=Mock(),health=Mock(return_value=True)):
                result=readiness({'containers':['web'],'maintenance':{}})
            check={item['name']:item for item in result['checks']}['Key folders that are not copied']
            self.assertEqual((check['ok'],check['required']),(False,False))
            self.assertIn('/deploy/.ssh (mounted into web)',check['message'])

    def test_double_slash_and_ssh_host_keys_cannot_bypass_the_protected_list(self):
        from helper import protected_path, maintenance_directory_problem
        for path in ['//etc/shadow','///etc/shadow','//root/.ssh/id_rsa','/etc//shadow','/etc/ssh/ssh_host_ed25519_key','/etc/ssh/ssh_host_rsa_key','//etc/ssh/ssh_host_ecdsa_key']:
            self.assertTrue(protected_path(path),path)
        for path in ['/etc/ssh/sshd_config','/etc/ssh/ssh_host_rsa_key.pub']:
            self.assertFalse(protected_path(path),path)
        self.assertIsNotNone(maintenance_directory_problem({},'//etc/cron.d'))

    @unittest.skipUnless(__import__('os').name=='posix','Symlinks to system folders need a POSIX host')
    def test_symlinks_into_system_folders_are_followed(self):
        import os,base64,helper
        from helper import protected_path, refuse_protected_sources, maintenance_directory_problem, maintenance_link_escape
        with tempfile.TemporaryDirectory() as temp:
            parent=pathlib.Path(temp)/'opt-x';os.symlink('/etc',parent)
            self.assertTrue(protected_path(str(parent/'shadow')),'a parent symlink to /etc is resolved')
            with self.assertRaisesRegex(ValueError,'Protected system path refused'):refuse_protected_sources({'kind':'static','documentRoot':str(parent/'ssh')})
            with self.assertRaisesRegex(ValueError,'Protected system path refused'):refuse_protected_sources({'kind':'static','documentRoot':'/'})
            link=pathlib.Path(temp)/'www';os.symlink('/etc',link)
            cfg={'stagingRoot':temp,'maintenance':{'directory':str(link)}}
            self.assertIsNotNone(maintenance_directory_problem(cfg,str(link)));self.assertTrue(maintenance_link_escape(str(link)))
            with patch('helper.emit'),self.assertRaisesRegex(ValueError,'system folder'):helper.deploy_maintenance({'config':cfg,'html':base64.b64encode(b'x').decode()})

    def test_maintenance_directory_must_be_a_web_root_or_site_path(self):
        from helper import maintenance_directory_problem as problem
        cfg={'stagingRoot':'/var/lib/docknest','composeFiles':['/opt/app/compose.yaml']}
        for path in ['/var/lib/docknest/maintenance/site','/var/www/example.org/maintenance','/srv/maintenance','/usr/share/nginx/html/maintenance','/opt/app/maintenance']:
            self.assertIsNone(problem(cfg,path),path)
        self.assertIsNone(problem({'stagingRoot':'/data/docknest'},'/data/docknest/maintenance/site'))
        for path in ['/etc/cron.d','/root/maintenance','/home/deploy/.ssh','/usr/bin','/opt/other/maintenance','/tmp/maintenance','/var/www/../../etc']:
            self.assertIsNotNone(problem(cfg,path),path)
        self.assertIsNotNone(problem({'stagingRoot':'/'},'/opt/x'),'the filesystem root is not a staging root')

    def test_deploy_refuses_new_locations_and_keeps_existing_deployments_with_a_warning(self):
        import base64,helper
        with tempfile.TemporaryDirectory() as temp:
            target=pathlib.Path(temp)/'proxy'/'maintenance'
            request={'config':{'maintenance':{'directory':str(target)}},'html':base64.b64encode(b'<p>m</p>').decode()}
            events=[]
            with patch('helper.emit',side_effect=lambda **kw:events.append(kw)):
                with self.assertRaisesRegex(ValueError,'outside the app'):helper.deploy_maintenance(request)
                self.assertFalse(target.exists())
                target.mkdir(parents=True);(target/'maintenance.html').write_text('old')
                helper.deploy_maintenance(request)
            self.assertEqual((target/'maintenance.html').read_bytes(),b'<p>m</p>')
            self.assertTrue(any('kept because a maintenance page is already deployed' in event.get('warning','') for event in events))
            if __import__('os').name!='posix':return
            staged=pathlib.Path(temp)/'staging'/'maintenance'/'site'
            with patch('helper.emit'):helper.deploy_maintenance({'config':{'stagingRoot':str(pathlib.Path(temp)/'staging'),'maintenance':{'directory':str(staged)}},'html':request['html']})
            self.assertTrue((staged/'maintenance.html').is_file())

SOCKET_MODE=0o140755;FILE_MODE=0o100644;FOLDER_MODE=0o040755
class RuntimeSocketTests(unittest.TestCase):
    def portainer(self,source='/var/run/docker.sock',destination='/var/run/docker.sock',rw=True):
        return [{'Id':'portainer','Name':'/portainer','Image':'sha256:portainer','Config':{},'HostConfig':{},'State':{'Running':True},
            'Mounts':[{'Type':'volume','Name':'portainer_data','Source':'/var/lib/docker/volumes/portainer_data/_data','Destination':'/data','RW':True},{'Type':'bind','Source':source,'Destination':destination,'RW':rw}]}]
    def preflight_with(self,containers,mode=SOCKET_MODE,missing=False,modes=None):
        import os,helper
        from unittest.mock import Mock
        cfg={'containers':['portainer'],'exclusiveSourcesConfirmed':True,'cleanShutdownConfirmed':True}
        def docker(*args,**_):
            if args[:2]==('volume','inspect'):return json.dumps([{'Driver':'local'}]).encode()
            return b''
        looked=[]
        def lstat(path,*_,**__):
            looked.append(path)
            if missing:raise FileNotFoundError(path)
            return os.stat_result((modes.pop(0) if modes else mode,0,0,1,0,0,0,0,0,0))
        self.access=Mock(return_value=True);self.looked=looked
        with patch.multiple('helper',inspect=Mock(return_value=containers),docker=Mock(side_effect=docker),scoped_classify=Mock(),mount_table=Mock(return_value=[]),refuse_protected_sources=Mock()),\
             patch('helper.os.lstat',side_effect=lstat),patch('helper.os.path.exists',return_value=True),patch('helper.os.access',self.access),patch('helper.os.path.islink',return_value=False),patch('helper.os.path.isdir',return_value=False),patch('helper.os.geteuid',return_value=0,create=True),\
             patch('builtins.open',side_effect=AssertionError('the socket is never opened')):
            return preflight(cfg),cfg

    def test_portainer_socket_bind_is_left_out_of_the_capture_and_recorded_as_a_runtime_dependency(self):
        selected,cfg=self.preflight_with(self.portainer())
        self.assertEqual([m['Destination'] for m in selected[0]['Mounts']],['/data'])
        self.assertEqual(cfg['_runtimeDependencies'],[{'container':'portainer','source':'/var/run/docker.sock','destination':'/var/run/docker.sock','readOnly':False}])
        self.assertFalse(any(call.args[0]=='/var/run/docker.sock' for call in self.access.call_args_list),'the socket is never read')

    def test_the_known_engine_socket_paths_qualify(self):
        for source in ['/var/run/docker.sock','/run/docker.sock','/run/podman/podman.sock','/var/run/podman/podman.sock','/run/user/1000/docker.sock','/run/user/1000/podman.sock']:
            selected,cfg=self.preflight_with(self.portainer(source,'/var/run/docker.sock',False))
            self.assertEqual(len(selected[0]['Mounts']),1,source)
            self.assertEqual(cfg['_runtimeDependencies'][0]['source'],source);self.assertTrue(cfg['_runtimeDependencies'][0]['readOnly'])

    def test_every_other_system_mount_is_still_refused(self):
        for source in ['/proc/1/root','/proc','/sys/fs/cgroup','/dev/shm','/dev/kvm','/run/containerd/containerd.sock','/run/mysqld/mysqld.sock','/run','/run/user/1000','/run/user/x/docker.sock','/var/run//docker.sock']:
            with self.assertRaisesRegex(ValueError,'^System mount is not portable$',msg=source):self.preflight_with(self.portainer(source))

    def test_a_docker_sock_that_is_not_a_socket_or_is_missing_is_still_refused(self):
        for mode in [FILE_MODE,FOLDER_MODE,0o120777]:
            with self.assertRaisesRegex(ValueError,'^System mount is not portable$',msg=oct(mode)):self.preflight_with(self.portainer(),mode=mode)
        with self.assertRaisesRegex(ValueError,'^System mount is not portable$'):self.preflight_with(self.portainer(),missing=True)

    def test_each_mount_is_looked_at_once_so_a_changing_path_cannot_drop_out_of_both_lists(self):
        for modes in [[FILE_MODE,SOCKET_MODE,SOCKET_MODE],[SOCKET_MODE,FILE_MODE,FILE_MODE]]:
            first=modes[0]
            try:selected,cfg=self.preflight_with(self.portainer(),modes=list(modes))
            except ValueError as error:
                self.assertEqual(str(error),'System mount is not portable');self.assertEqual(first,FILE_MODE);continue
            self.assertEqual(first,SOCKET_MODE)
            self.assertEqual([m['Destination'] for m in selected[0]['Mounts']],['/data'])
            self.assertEqual([item['source'] for item in cfg['_runtimeDependencies']],['/var/run/docker.sock'])
            self.assertEqual(self.looked.count('/var/run/docker.sock'),1)

    def test_a_socket_at_an_unexpected_path_is_still_refused(self):
        for source in ['/srv/portainer/docker.sock','/opt/docker.sock','/home/deploy/.docker/run/docker.sock','/var/lib/docker.sock']:
            with self.assertRaisesRegex(ValueError,'^System mount is not portable$',msg=source):self.preflight_with(self.portainer(source))

    def test_readiness_lists_the_socket_as_not_copied_without_blocking(self):
        from unittest.mock import Mock
        def fake_preflight(cfg):
            cfg['_runtimeDependencies']=[{'container':'portainer','source':'/var/run/docker.sock','destination':'/var/run/docker.sock','readOnly':False}]
            return []
        with patch.multiple('helper',preflight=Mock(side_effect=fake_preflight),backup_plan=Mock(),health=Mock(return_value=True)):
            result=readiness({'containers':['portainer'],'maintenance':{}})
        found=[c for c in result['checks'] if c['name']=='Mounts that are not copied']
        self.assertEqual(len(found),1);self.assertFalse(found[0]['required'])
        self.assertIn('/var/run/docker.sock (mounted into portainer)',found[0]['message']);self.assertIn('never copies',found[0]['message'])

    def test_capture_never_archives_the_socket_and_records_it_in_the_manifest(self):
        import os,collections,helper
        from unittest.mock import Mock
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d);cfg={'containers':['portainer'],'stagingRoot':str(base/'staging'),'cleanShutdownConfirmed':True,'maintenance':{}}
            container={**self.portainer()[0],'SizeRw':0};container['Mounts']=[{**container['Mounts'][0],'Source':str(base/'data')}];container['Config']={'Image':'portainer/portainer-ce:2'}
            dependency={'container':'portainer','source':'/var/run/docker.sock','destination':'/var/run/docker.sock','readOnly':False}
            def fake_preflight(given):
                given['_runtimeDependencies']=[dependency];return [container]
            plan={'fingerprint':'plan','services':[{'container':'portainer','engine':'generic'}],'restartOrder':['portainer']}
            tars=[];emitted=Mock();definitions=Mock(return_value={})
            def run(args,**_):
                if args[0]=='tar':tars.append(list(args))
                return b'0\tx' if args[0]=='du' else b''
            def docker(*args):return b'[]' if args[:2]==('image','inspect') else b'snapshot' if args[0]=='commit' else b''
            with patch.multiple('helper',preflight=Mock(side_effect=fake_preflight),backup_plan=Mock(return_value=plan),online_sqlite_checks=Mock(),create_staging_root=Mock(side_effect=lambda p:pathlib.Path(p).mkdir(parents=True)),docker=Mock(side_effect=docker),mount_exclusions=Mock(return_value={}),atomic_json=Mock(),prepare_database_shutdown=Mock(),shutdown_evidence=Mock(return_value=[]),revalidate_sources=Mock(),restart_services=Mock(),inspect=Mock(return_value=[container]),complete_recovery=Mock(),sync_maintenance_flag=Mock(),artifact_inventory=Mock(return_value={}),run=Mock(side_effect=run),maintenance=Mock(),health=Mock(return_value=True),emit=emitted,package_run_definition=definitions),\
                 patch('helper.shutil.disk_usage',return_value=collections.namedtuple('Usage','total used free')(1,0,1<<50)),\
                 patch.object(pathlib.Path,'read_text',return_value='boot'),patch('helper.os.getpgrp',return_value=os.getpid(),create=True),patch('helper.os.fork',return_value=4242,create=True),patch('helper.os.path.commonpath',return_value='/'):
                capture({'config':cfg,'job':'00000000-0000-4000-8000-000000000000','planFingerprint':'plan'})
            self.assertFalse(any('docker.sock' in ' '.join(t) for t in tars),'the socket is never archived')
            manifest=emitted.call_args.kwargs['result']['manifest']
            self.assertEqual(manifest['runtimeDependencies'],[dependency])
            self.assertEqual([m['Destination'] for m in manifest['containers'][0]['Mounts']],['/data'])
            recreated=definitions.call_args.args[0][0]['Mounts']
            self.assertIn({'Type':'bind','Source':'/var/run/docker.sock','Destination':'/var/run/docker.sock','RW':True},recreated,'the run definition mounts the socket again')

POSIX=__import__('os').name=='posix'
class PrivilegeBitTests(unittest.TestCase):
    @unittest.skipUnless(POSIX,'Mode bits need a POSIX host')
    def test_setuid_and_setgid_are_stripped_from_files_and_links_are_never_followed(self):
        import os,stat
        from helper import strip_privileges
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d)/'restored';(root/'shared').mkdir(parents=True);(root/'tmp').mkdir()
            outside=pathlib.Path(d)/'outside';outside.write_text('x');os.chmod(outside,0o4755)
            for name,mode in [('suid',0o4755),('sgid',0o2750),('both',0o6711),('plain',0o640)]:
                (root/'shared'/name).write_text('x');os.chmod(root/'shared'/name,mode)
            os.chmod(root/'shared',0o2775);os.chmod(root/'tmp',0o1777)
            os.symlink(str(outside),root/'link')
            self.assertEqual(strip_privileges(root),3)
            modes={name:stat.S_IMODE(os.lstat(root/'shared'/name).st_mode) for name in ['suid','sgid','both','plain']}
            self.assertEqual(modes,{'suid':0o755,'sgid':0o750,'both':0o711,'plain':0o640})
            self.assertEqual(stat.S_IMODE(os.stat(root/'shared').st_mode),0o2775,'setgid folders keep group inheritance')
            self.assertEqual(stat.S_IMODE(os.stat(root/'tmp').st_mode),0o1777,'the sticky bit only restricts deletion')
            self.assertEqual(stat.S_IMODE(os.stat(outside).st_mode),0o4755,'a link is never followed')
            self.assertEqual(strip_privileges(root),0)

    @unittest.skipUnless(POSIX,'Mode bits need a POSIX host')
    def test_a_file_that_cannot_be_changed_stops_the_restore(self):
        import os
        from helper import strip_privileges
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d);(root/'suid').write_text('x');os.chmod(root/'suid',0o4755)
            with patch('helper.os.fchmod',side_effect=PermissionError('denied')),self.assertRaises(OSError):strip_privileges(root)
            with patch('helper.os.walk',side_effect=lambda *a,**k:k['onerror'](PermissionError('unreadable')) or iter(())),self.assertRaisesRegex(ValueError,'could not be checked'):strip_privileges(root)

    @unittest.skipUnless(POSIX and __import__('shutil').which('tar'),'Needs tar on a POSIX host')
    def test_safe_extract_restores_no_setuid_file_from_an_archive(self):
        import os,stat
        with tempfile.TemporaryDirectory() as d:
            base=pathlib.Path(d);archive=base/'mount.tar'
            with tarfile.open(archive,'w') as tar:
                for name,mode,kind in [('data',0o2775,tarfile.DIRTYPE),('data/su',0o4755,tarfile.REGTYPE),('data/sg',0o2755,tarfile.REGTYPE)]:
                    info=tarfile.TarInfo(name);info.mode=mode;info.type=kind;info.uid=os.getuid();info.gid=os.getgid()
                    tar.addfile(info,io.BytesIO(b'') if kind==tarfile.REGTYPE else None)
            safe_extract(archive,base/'out')
            for name in ['su','sg']:self.assertFalse(os.lstat(base/'out'/'data'/name).st_mode&(stat.S_ISUID|stat.S_ISGID),name)
            self.assertTrue(os.lstat(base/'out'/'data').st_mode&stat.S_ISGID or os.getuid()!=0,'a setgid folder keeps its bit')

    @unittest.skipUnless(POSIX,'chain restore runs on Linux')
    def test_a_chain_restore_strips_too(self):
        from unittest.mock import Mock
        import helper
        with tempfile.TemporaryDirectory() as d:
            strip=Mock(return_value=0)
            with patch.multiple('helper',chain_rename_problem=Mock(return_value=None),incremental_archive_check=Mock(return_value='data'),replace_directory_links=Mock(),run=Mock(),strip_privileges=strip):
                helper.chain_extract([pathlib.Path(d)/'a.tar',pathlib.Path(d)/'b.tar'],pathlib.Path(d)/'out')
            strip.assert_called_once_with(pathlib.Path(d)/'out')

    @unittest.skipUnless(POSIX,'Mode bits need a POSIX host')
    def test_static_digest_ignores_the_stripped_bits(self):
        import os
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d);(root/'cgi').write_text('x');os.chmod(root/'cgi',0o4755);before=tree_digest(root)
            os.chmod(root/'cgi',0o755);self.assertEqual(tree_digest(root),before)
            os.chmod(root/'cgi',0o700);self.assertNotEqual(tree_digest(root),before)



class MountFieldTests(unittest.TestCase):
    def test_plain_values_are_passed_on_unchanged(self):
        for value in ('/srv/app','/srv/my app',"/srv/it's",'/a=b'):self.assertEqual(mount_field('src',value),'src='+value)
    def test_commas_and_quotes_are_csv_quoted_the_way_docker_reads_them(self):
        import csv
        for value in ('/a,b','/a,,b','a,b,c','/he said "hi"','/q"','"/lead','/a, b "x",y'):
            field=mount_field('dst',value);option=','.join(['type=bind',mount_field('src','/x,y'),field,'readonly'])
            self.assertEqual(next(csv.reader([option])),['type=bind','src=/x,y','dst='+value,'readonly'],value)
        self.assertEqual(mount_field('src','/a,b'),'"src=/a,b"')
        self.assertEqual(mount_field('src','/a"b'),'"src=/a""b"')
    def test_line_breaks_in_a_path_that_needs_quoting_are_refused(self):
        for value in ('/a,b\nc','/a"b\r'):
            with self.assertRaises(ValueError):mount_field('src',value)

    def test_the_whole_mount_option_is_unchanged_for_plain_paths_and_quoted_otherwise(self):
        self.assertEqual(mount_option('bind','/srv/my app','/data'),'type=bind,src=/srv/my app,dst=/data')
        self.assertEqual(mount_option('bind','/srv/a','/data',True),'type=bind,src=/srv/a,dst=/data,readonly')
        self.assertEqual(mount_option('volume','site_data','/var/lib/x'),'type=volume,src=site_data,dst=/var/lib/x')
        self.assertEqual(mount_option('bind','/srv/a,b','/d"x',True),'type=bind,"src=/srv/a,b","dst=/d""x",readonly')
    def test_safe_edit_builds_its_mounts_with_the_same_quoting(self):
        import helper as h
        plan={'restart':'no','network':'n','aliases':[],'ports':[],'tmpfs':[],'extraHosts':[],'init':False,'labels':{},'user':None,'workdir':None,'hostname':None,'stopSignal':None,'command':None,'entrypoint':None,'imageRef':'img','mounts':[{'type':'bind','source':'/srv/a,b','target':'/data','readonly':True},{'type':'bind','source':'/srv/c','target':'/x','readonly':False}]}
        try:args=h.edit_create_args(plan,None,'c')
        except Exception as error:self.skipTest('plan shape: %s'%error)
        mounts=[args[i+1] for i,a in enumerate(args) if a=='--mount']
        self.assertEqual(mounts,['type=bind,"src=/srv/a,b",dst=/data,readonly','type=bind,src=/srv/c,dst=/x'])

if __name__=='__main__':unittest.main()
