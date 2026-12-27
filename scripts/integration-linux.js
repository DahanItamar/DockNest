import assert from 'node:assert/strict';
import { execFile,spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, writeFile, readFile, rm, readdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { writeHelperBundle } from '../src/helper-bundle.js';
import { renderMaintenancePage } from '../shared/maintenance-page.js';

const exec = promisify(execFile);
const run = async (...args) => {
  try { return (await exec('docker', args, { maxBuffer: 4 * 1024 * 1024 })).stdout.trim(); }
  catch(error) {
    if(args.includes('nginx')) throw new Error('Nginx fixture configuration/start failed: '+String(error.stderr).slice(0,1000));
    if(args.some(arg=>arg.includes('full-site.zip')))throw new Error('ZIP fixture verification failed: '+String(error.stderr).slice(0,1200));
    throw error;
  }
};
const token = randomUUID().slice(0, 8);
const hosts = [`docknest-qa-source-${token}`, `docknest-qa-target-${token}`,`docknest-qa-storage-${token}`];
const directory = resolve('data', `linux-qa-${token}`);
await mkdir(directory, { recursive: true });
process.env.DATA_DIR = join(directory, 'state');
process.env.BACKUP_DIR = join(directory, 'backups');
process.env.MASTER_KEY_FILE = join(directory, 'master.key');
process.env.SETUP_TOKEN_FILE = join(directory, 'setup.token');
process.env.APP_ORIGIN = 'http://127.0.0.1:3000';
process.env.NODE_ENV = 'test';
process.env.SECURE_COOKIES = 'false';
process.env.BACKUP_STORAGE = 'unconfigured';
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'), { mode: 0o600 });
const evidence = { formatVersion:2,release:process.env.GITHUB_SHA||(await exec('git',['rev-parse','HEAD'])).stdout.trim(),at:new Date().toISOString(), fixture: 'isolated Linux Docker-in-Docker with source, restore target, remote SFTP storage and S3-compatible storage', checks: [], partial: [] };
let db;
async function until(check, message, seconds = 90) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    try { if (await check()) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error(message);
}
function record(message) { evidence.checks.push(message); console.log('PASS ' + message); }
try {
  assert.match(await run('info', '--format', '{{.OSType}}'), /linux/);
  evidence.docker = await run('version', '--format', '{{.Server.Version}}');
  await run('build', '-t', 'docknest-qa-host:local', '-f', 'tests/integration/Dockerfile', '.');
  const { prepareServerKey } = await import('../src/server-onboarding.js');
  const { seal,open } = await import('../src/crypto.js');
  const { testServer, checkReadiness, enqueueBackup, claimJob, executeJob, planRestore, enqueueRestore, verifyEncrypted, verifyRecovery } = await import('../src/engine.js');
  const { remote, connect } = await import('../src/ssh.js');
  const {testStorageTarget,openRead,openWrite,storageJoin,removeFile,statFile}=await import('../src/storage.js');
  ({ db } = await import('../src/db.js'));
  (await import('../src/moves/dns.js')).dnsResolver.resolve = async () => [];
  const servers = [];
  for (const host of hosts) {
    await run('run', '-d', '--privileged', '--name', host, '-e', 'DOCKER_TLS_CERTDIR=', '-p', '127.0.0.1::22', 'docknest-qa-host:local');
    await until(async () => (await run('exec', host, 'docker', 'info', '--format', '{{.OSType}}')) === 'linux', 'Nested Docker engine failed to start');
    const key = await prepareServerKey();
    const publicFile = join(directory, host + '.pub');
    await writeFile(publicFile, key.publicKey + '\n');
    await run('cp', publicFile, host + ':/root/.ssh/authorized_keys');
    await run('exec', host, 'chown', 'root:root', '/root/.ssh/authorized_keys');
    await run('exec', host, 'chmod', '600', '/root/.ssh/authorized_keys');
    const publicHostKey = await run('exec', host, 'cat', '/etc/ssh/ssh_host_ed25519_key.pub');
    const server = { id: randomUUID(), name: host, host: '127.0.0.1', port: Number((await run('port', host, '22/tcp')).split(':').at(-1)), username: 'root', private_key: seal(key.privateKey), host_key: createHash('sha256').update(Buffer.from(publicHostKey.split(' ')[1], 'base64')).digest('hex') };
    const capabilities = await testServer(server);
    assert.equal(capabilities.uid, 0);
    await assert.rejects(connect({ ...server, host_key: '0'.repeat(64) }));
    db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,capabilities,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(server.id, host, server.host, server.port, 'root', server.private_key, server.host_key, JSON.stringify(capabilities), 'connected', new Date().toISOString());
    servers.push(server);
  }
  record('Three Linux SSH hosts connect; mismatched pinned host keys fail closed');
  const storageServer=servers[2],storagePassword=randomBytes(32).toString('base64url');
  await run('exec',hosts[2],'python3','-c',"from pathlib import Path;p=Path('/etc/ssh/sshd_config');p.write_text(p.read_text().replace('PermitRootLogin prohibit-password','PermitRootLogin yes').replace('PasswordAuthentication no','PasswordAuthentication yes'))");
  await new Promise((resolve,reject)=>{
   const process=spawn('docker',['exec','-i',hosts[2],'chpasswd'],{stdio:['pipe','ignore','ignore']});
   process.once('error',reject);process.once('close',code=>code===0?resolve():reject(new Error('Fixture password provisioning failed')));
   process.stdin.end('root:'+storagePassword+'\n');
  });
  await run('kill','--signal','HUP',hosts[2]);
  const storageOptions={host:storageServer.host,port:storageServer.port,username:'root',hostKey:storageServer.host_key,root:'/storage/docknest'};
  await until(async()=>Boolean((await testStorageTarget({...storageOptions,password:storagePassword})).readVerified),'Password SFTP fixture connection failed');
  await testStorageTarget({...storageOptions,privateKey:open(storageServer.private_key)});
  await assert.rejects(testStorageTarget({...storageOptions,password:storagePassword,hostKey:'0'.repeat(64)}));
  const destinationId=randomUUID(),storageNow=new Date().toISOString();
  db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(destinationId,'Remote QA Storage',storageServer.host,storageServer.port,'root',storageServer.host_key,'password',seal(storagePassword),storageOptions.root,1e12,'connected',storageNow,storageNow);
  db.prepare("INSERT INTO settings VALUES('backup_storage_target',?)").run(destinationId);
  record('Remote SFTP storage passes password and SSH-key write/read/rename probes; wrong host fingerprint fails closed');
  const only = process.env.INTEGRATION_ONLY || '';
  const shard = process.env.INTEGRATION_SHARD || '';
  if (shard) {
    if (only) throw new Error('INTEGRATION_SHARD and INTEGRATION_ONLY cannot be combined');
    const {LINUX_SHARDS,shardOf}=await import('./ci-shards.js');
    shardOf(LINUX_SHARDS,shard);evidence.shard=Number(shard);
  }
  if (only) {
    if (!['self-heal','launch','mongo','dumps','maintenance','mount-choices','safe-edit'].includes(only)) throw new Error(`INTEGRATION_ONLY supports only "self-heal", "launch", "mongo", "dumps", "maintenance", "mount-choices" or "safe-edit", not "${only.slice(0, 40)}"`);
    evidence.only = only;
    if (only === 'dumps') {
      const {runOnlineDumpScenario}=await import('./integration-online-dumps.js');
      await runOnlineDumpScenario({run,until,hosts,servers,db,record});
    } else if (only === 'maintenance') {
      const {runMaintenanceScenario}=await import('./integration-maintenance.js');
      await runMaintenanceScenario({run,until,hosts,servers,db,record,directory});
    } else if (only === 'mount-choices') {
      await run('cp','tests/integration/site',hosts[0]+':/fixture-site');
      await run('exec',hosts[0],'docker','build','-q','-t','docknest-fixture:local','/fixture-site');
      const {runMountChoicesScenario}=await import('./integration-mount-choices.js');
      await runMountChoicesScenario({run,until,hosts,servers,db,record,directory});
    } else if (only === 'safe-edit') {
      await run('cp','tests/integration/site',hosts[0]+':/fixture-site');
      await run('exec',hosts[0],'docker','build','-q','-t','docknest-fixture:local','/fixture-site');
      await run('exec',hosts[0],'docker','run','-d','--name','site-b','-v','site-b-data:/site','docknest-fixture:local');
      const {runSafeEditScenario}=await import('./integration-safe-edit.js');
      await runSafeEditScenario({run,until,hosts,servers,db,record});
    } else if (only === 'mongo') {
      const {runMongoCompatibility}=await import('./integration-mongo.js');
      await runMongoCompatibility({run,until,hosts,servers,db,directory,evidence,record});
    } else if (only === 'launch') {
      const {runLaunchScenario}=await import('./integration-launch.js');
      await runLaunchScenario({run,until,hosts,servers,db,record,evidence,directory});
    } else {
      const {runSelfHealScenario}=await import('./integration-self-heal.js');
      await runSelfHealScenario({run,until,hosts,servers,db,directory,record,evidence});
    }
  } else {
  await run('cp','remote',hosts[0]+':/qa-helper');
  await run('exec',hosts[0],'mkdir','-p','/qa-helper/bundle');
  await run('cp',writeHelperBundle(),hosts[0]+':/qa-helper/bundle/helper.py');
  await run('exec',hosts[0],'python3','/qa-helper/test_helper.py');
  await run('exec',hosts[0],'python3','/qa-helper/test_redis.py');
  await run('exec',hosts[0],'python3','/qa-helper/test_mongo.py');
  await run('exec',hosts[0],'python3','/qa-helper/test_dumps.py');
  await run('exec',hosts[0],'python3','/qa-helper/test_restore_tests.py');
  await run('exec',hosts[0],'python3','/qa-helper/test_restore_gaps.py');
  await run('exec',hosts[0],'python3','/qa-helper/test_domains.py');
  await run('exec',hosts[0],'python3','/qa-helper/test_maintenance.py');
  record('Linux helper unit tests preserve internal symlinks/hardlinks and reject archive traversal, device files and writes through symlinks');
  await run('cp', 'tests/integration/site', hosts[0] + ':/fixture-site');
  await run('exec', hosts[0], 'docker', 'build', '-t', 'docknest-fixture:local', '/fixture-site');
  await run('exec',hosts[0],'sh','-c',"printf 'snapshot-config' > /fixture-bind.txt; chmod 640 /fixture-bind.txt");
  await run('exec', hosts[0], 'docker', 'run', '-d', '--name', 'site-a', '--tmpfs','/tmp:size=32m,mode=1777','-p', '127.0.0.1:8080:8080', '-v', 'site-a-data:/site','-v','/fixture-bind.txt:/config/runtime.txt:ro', 'docknest-fixture:local');
  await run('exec',hosts[0],'docker','exec','site-a','python','-c',"from pathlib import Path;Path('/tmp/ephemeral.txt').write_text('temporary')");
  await run('exec', hosts[0], 'docker', 'run', '-d', '--name', 'site-b', '-v', 'site-b-data:/site', 'docknest-fixture:local');
  await until(async () => (await run('exec', hosts[0], 'docker', 'inspect', '--format', '{{.State.Health.Status}}', 'site-a')) === 'healthy', 'Fixture health failed');
  const siteId = randomUUID();
  const cfg = { containers: ['site-a'], stagingRoot: '/var/lib/docknest', exclusiveSourcesConfirmed: true, cleanShutdownConfirmed: true, shutdownProfile: 'generic', maintenanceRequired: true, maintenance: { required: true, directory: `/var/lib/docknest/maintenance/${siteId}`, publicUrl: 'http://127.0.0.1:8082/', healthUrl: 'http://127.0.0.1:8080/' } };
  cfg.temporaryMemoryFolders=[{container:'site-a',destination:'/tmp'}];
  const proxy = (await readFile('remote/maintenance-nginx.conf','utf8')).replaceAll('SITE_ID',siteId).replace('listen 80;','listen 8082;');
  const proxyFile=join(directory,'nginx.conf');
  const staticRoot='/var/www/static.example.invalid',staticDefinition='server { listen 8084; server_name static.example.invalid; root '+staticRoot+'; location / { try_files $uri $uri/ =404; } }\n';
  await run('exec',hosts[0],'mkdir','-p',staticRoot+'/assets','/etc/nginx/conf.d');
  await run('exec',hosts[0],'sh','-c',"printf 'static-snapshot' > "+staticRoot+"/index.html; printf 'asset-snapshot' > "+staticRoot+"/assets/logo.txt; chmod 640 "+staticRoot+"/assets/logo.txt");
  await run('exec',hosts[0],'sh','-c',"cd "+staticRoot+" && mkdir -p .ssh assets/.gnupg .well-known && printf 'fake-key-text' > .ssh/id_ed25519 && printf 'fake-key-text' > assets/.gnupg/a.key && printf 'contact' > .well-known/security.txt && printf 'deny' > .htaccess");
  const staticConfig=join(directory,'static.conf');await writeFile(staticConfig,staticDefinition);await run('cp',staticConfig,hosts[0]+':/etc/nginx/conf.d/static.conf');
  await writeFile(proxyFile,'events {}\nhttp {\ninclude /etc/nginx/conf.d/*.conf;\n'+proxy+'\n}\n');
  const visitorPage=Buffer.from(renderMaintenancePage({template:'business',mode:'auto',businessName:'Harbor Lane Bakery',logo:'a'.repeat(64),email:'hello@example.com',phone:'+1 555 0100',statusUrl:'https://status.example.com'},{font:'data:font/woff2;base64,'+(await readFile('public/fonts/Roboto-Latin.woff2')).toString('base64'),logo:'data:image/png;base64,'+randomBytes(102400).toString('base64')}));
  await remote(servers[0],{operation:'deploy-maintenance',config:cfg,html:visitorPage.toString('base64')});
  await run('cp',proxyFile,hosts[0]+':/etc/nginx/nginx.conf');
  await run('exec',hosts[0],'nginx','-t','-c','/etc/nginx/nginx.conf');
  await run('exec',hosts[0],'nginx','-c','/etc/nginx/nginx.conf');
  await run('exec',hosts[0],'touch',cfg.maintenance.directory+'/ready');
  const switchPage=async(config,enabled)=>{const answer=await remote(servers[0],{operation:'maintenance',siteKey:siteId,config,enabled});assert.deepEqual([answer.code,answer.on],[null,enabled]);};
  await switchPage(cfg,true);
  const headers=await run('exec',hosts[0],'curl','-si','http://127.0.0.1:8082/');
  assert.match(headers,/503 Service Temporarily Unavailable/);assert.match(headers,/Retry-After: 30/i);assert.match(headers,/Cache-Control: no-store/i);assert.match(headers,/dbm-maintenance-v1/);
  assert.equal((await run('exec',hosts[0],'sh','-c','curl -s http://127.0.0.1:8082/ | sha256sum')).slice(0,64),createHash('sha256').update(visitorPage).digest('hex'),'visitors get the whole page unchanged');
  const pageCheck=()=>run('exec',hosts[0],'curl','-sI','-o','/dev/null','-w','%{http_code}','http://127.0.0.1:8082/');
  assert.equal((await pageCheck()).trim(),'503');
  for(const [method,path] of [['GET','/api/action'],['POST','/submit'],['GET','/__backup_status']]){
    const response=await run('exec',hosts[0],'curl','-si','-X',method,'http://127.0.0.1:8082'+path);
    assert.match(response,/503 Service Temporarily Unavailable/);assert.match(response,/application\/json/);assert.doesNotMatch(response,/<script>/);
  }
  await switchPage(cfg,false);
  assert.ok(Number(await pageCheck())<502,'the open page sees that the app is back');
  const originCfg={...cfg,maintenance:{...cfg.maintenance,publicUrl:'http://example.invalid:8082/',probeOrigin:true}};
  assert.equal((await remote(servers[0],{operation:'readiness',config:originCfg})).ready,true);
  await switchPage(originCfg,true);
  await switchPage(originCfg,false);
  record('Read-only readiness and a local-origin hostname probe verify maintenance activation and recovery without external DNS');
  record('Real independent Nginx maintenance serves HTML 503/Retry-After/no-store for GET, JSON 503 for APIs and POST, and clears only after direct and public health checks');
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, servers[0].id, 'QA fixture', JSON.stringify(cfg), new Date().toISOString());
  assert.equal((await checkReadiness(siteId)).ready,true,'Readiness includes the real SFTP destination');
  enqueueBackup(siteId, 'qa');
  const job = claimJob();
  await executeJob(job);
  const finished = db.prepare('SELECT * FROM jobs WHERE id=?').get(job.id);
  assert.equal(finished.status, 'completed', finished.error);
  assert.equal(await run('exec', hosts[0], 'docker', 'inspect', '--format', '{{.State.Running}}', 'site-a'), 'true');
  assert.equal(await run('exec', hosts[0], 'docker', 'inspect', '--format', '{{.State.Running}}', 'site-b'), 'true');
  const backup = db.prepare('SELECT * FROM backups WHERE job_id=?').get(job.id);
  assert.equal(await verifyEncrypted(backup.path), backup.checksum);
  assert.ok(backup.path.startsWith('sftp:'+destinationId+':'));
  assert.match(backup.path,/\/BACKUP\/[^/]+\/qa-fixture--[a-f0-9-]+\/backup_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}Z--/);
  const {makeDirectory,renameFile}=await import('../src/storage.js');
  const {migrateStorage}=await import('../src/storage-migration.js');
  const originalPath=storageJoin('sftp:'+destinationId+':'+storageOptions.root+'/legacy-migration',backup.id+'.enc');
  await makeDirectory(originalPath.slice(0,originalPath.lastIndexOf('/')));
  await renameFile(backup.path,originalPath);
  db.prepare('UPDATE backups SET path=? WHERE id=?').run(originalPath,backup.id);
  db.prepare("UPDATE artifact_operations SET published=? WHERE backup_id=? AND state='completed'").run(originalPath,backup.id);
  db.prepare("INSERT INTO settings VALUES('deployment_hold','true') ON CONFLICT(key) DO UPDATE SET value='true'").run();
  assert.equal((await migrateStorage()).migrated,1);
  backup.path=db.prepare('SELECT path FROM backups WHERE id=?').get(backup.id).path;
  assert.equal(await verifyEncrypted(backup.path),backup.checksum);
  assert.equal(await verifyEncrypted(originalPath),backup.checksum);
  db.prepare("UPDATE settings SET value='false' WHERE key='deployment_hold'").run();
  record('A real SFTP archive migrates from a legacy path with authenticated original and copy, unchanged identity and retained rollback original; the following isolated restore uses the migrated path');
  const managerFiles=await readdir(directory,{recursive:true});
  assert.ok(!managerFiles.some(file=>/\.(enc|tar|gz)(\.partial)?$/.test(file)),'Manager stores no backup or restore payloads');
  const selectedRange=[];for await(const chunk of await openRead(backup.path,{start:0,end:15}))selectedRange.push(chunk);
  assert.equal(Buffer.concat(selectedRange).subarray(0,4).toString(),'DBM1');
  record('Backup is stored exclusively on remote SFTP in readable server/site folders with timestamped filenames; manager has no payload files; ranged reads work');
  assert.equal(JSON.parse(backup.manifest).restoreTested, false);
  record('Real capture preserves database, mounted asset and writable layer; source and unrelated site remain running; encrypted package authenticates');
  await run('exec', hosts[0], 'docker', 'exec', 'site-a', 'python', '-c', "from pathlib import Path;import sqlite3;Path('/site/asset.txt').write_text('live-edited');db=sqlite3.connect('/site/database.sqlite');db.execute(\"UPDATE records SET value='live-edited'\");db.commit()");
  const plan = await planRestore(backup.id, { serverId: servers[1].id });
  assert.equal(plan.executable, true, JSON.stringify(plan.blockers));
  assert.equal((await planRestore(backup.id, { serverId: servers[1].id, mode: 'replace' })).executable, false);
  const queued = await enqueueRestore(backup.id, plan, 'qa');
  const restoreJob = claimJob(); assert.equal(restoreJob.id, queued.id);
  await executeJob(restoreJob);
  const restoredJob = db.prepare('SELECT * FROM jobs WHERE id=?').get(restoreJob.id);
  assert.equal(restoredJob.status, 'completed', restoredJob.error);
  const result = JSON.parse(restoredJob.details).result;
  const validate = "import sqlite3,json,os;from pathlib import Path;print(json.dumps({'record':sqlite3.connect('/site/database.sqlite').execute('SELECT value FROM records').fetchone()[0],'asset':Path('/site/asset.txt').read_text(),'mode':oct(os.stat('/site/asset.txt').st_mode & 0o777),'uid':os.stat('/site/asset.txt').st_uid,'gid':os.stat('/site/asset.txt').st_gid,'symlink':os.readlink('/site/asset-link.txt'),'hardlink':os.stat('/site/asset.txt').st_ino==os.stat('/site/asset-hardlink.txt').st_ino,'config':Path('/config/runtime.txt').read_text(),'layer':Path('/app/writable.txt').read_text()}))";
  const values = JSON.parse(await run('exec', hosts[1], 'docker', 'exec', result.containerId, 'python', '-c', validate));
  assert.deepEqual(values, { record: 'snapshot-record', asset: 'snapshot-asset', mode: '0o640',uid:1234,gid:2345,symlink:'asset.txt',hardlink:true,config:'snapshot-config', layer: 'snapshot-layer' });
  assert.equal(await run('exec', hosts[1], 'docker', 'inspect', '--format', '{{.HostConfig.NetworkMode}}', result.containerId), 'none');
  assert.equal(await run('exec',hosts[1],'docker','exec',result.containerId,'python','-c',"from pathlib import Path;import os;assert not Path('/tmp/ephemeral.txt').exists();assert os.stat('/tmp').st_mode&0o7777==0o1777;assert ' /tmp tmpfs ' in Path('/proc/mounts').read_text();print('temporary-empty')"),'temporary-empty');
  record('Declared temporary RAM folders are recreated empty with original permissions, while persistent database data survives');
  const {exportBackupZip}=await import('./integration-zip.js');
  const fullZip=join(directory,'full-site.zip');await exportBackupZip(backup,fullZip);
  const {execFileSync}=await import('node:child_process');
  execFileSync(process.platform==='win32'?'python':'python3',['-c',"import zipfile,sys;z=zipfile.ZipFile(sys.argv[1]);bad=z.testzip();assert bad is None,repr(bad)",fullZip],{stdio:['ignore','ignore','pipe']});
  await run('cp',fullZip,hosts[1]+':/full-site.zip');
  const zipCheck=["import zipfile",
    "z=zipfile.ZipFile('/full-site.zip');bad=z.testzip();assert bad is None,repr(bad);names=z.namelist();p='site-files/site-a/site/'",
    "primary,linked=('asset.txt','asset-hardlink.txt') if p+'asset.txt' in names else ('asset-hardlink.txt','asset.txt')",
    "assert z.read(p+primary)==b'snapshot-asset',repr(names)",
    "assert p+linked not in names,repr(names)",
    "assert z.read(p+linked+'.docknest-link.txt').decode().startswith('Original Linux hard link to '+primary+'\\n'),repr(names)",
    "assert z.read(p+'asset-link.txt.docknest-link.txt').decode().startswith('Original Linux link: asset.txt\\n'),repr(names)",
    "assert p+'database.sqlite' in names,repr(names)",
    "assert 'recovery-originals/images.tar' in names and 'recovery-originals/manifest.json' in names,repr(names)",
    "print('full-zip-verified')"].join('\n');
  assert.equal(await run('exec',hosts[1],'python3','-c',zipCheck),'full-zip-verified');
  await rm(fullZip);assert.deepEqual((await readdir(process.env.DATA_DIR,{recursive:true})).filter(name=>/(^|[\\/])(export-[A-Za-z0-9]+|payload\.tar\.gz)([\\/]|$)/.test(name)),[],'No export files exist anywhere under the data directory');
  record('Full ZIP is prepared (verify only), then streamed from the encrypted SFTP backup with browsable database/files and original image archives, passes every ZIP CRC and never stores plaintext on the server');
  record('Clean second-host restore loads bundled images without pulling; original database rows, asset, mode and writable layer survive live-source edits; copy has network none');
  const chunks=[];for await(const chunk of await openRead(backup.path))chunks.push(chunk);
  const bytes = Buffer.concat(chunks); bytes[40] ^= 1;
  const corrupted=storageJoin(backup.path.slice(0,backup.path.lastIndexOf('/')),'corrupted.enc');
  const output=await openWrite(corrupted);await new Promise((resolve,reject)=>{output.once('error',reject);output.end(bytes,resolve);});
  await assert.rejects(verifyEncrypted(corrupted));
  await removeFile(corrupted);assert.equal((await statFile(backup.path)).size,backup.size);
  assert.ok(!(await readdir(directory,{recursive:true})).some(file=>/\.(enc|tar|gz)(\.partial)?$/.test(file)),'Restore streams without manager disk staging');
  record('Corrupted encrypted payload is rejected; replacement mode remains blocked');
  await run('exec',hosts[0],'docker','network','create','fixture-group');
  await run('exec',hosts[0],'python3','-c',"from pathlib import Path;Path('/group-bind.txt').write_text('shared-group-config')");
  await run('exec',hosts[0],'docker','run','-d','--name','group-db','--network','fixture-group','--network-alias','db','-v','group-db-data:/site','-v','/group-bind.txt:/config/runtime.txt:ro','docknest-fixture:local');
  await run('exec',hosts[0],'docker','run','-d','--name','group-web','--network','fixture-group','--network-alias','web','-e','PEER_HEALTH=http://db:8080/record','-p','127.0.0.1:8081:8080','-v','group-web-data:/site','-v','/group-bind.txt:/config/runtime.txt:ro','docknest-fixture:local');
  await run('exec',hosts[0],'docker','create','--name','group-stopped','--network','fixture-group','-v','group-stopped-data:/site','docknest-fixture:local');
  await until(async()=>(await run('exec',hosts[0],'docker','inspect','--format','{{.State.Health.Status}}','group-web'))==='healthy','Grouped app did not reach its database service');
  const groupId=randomUUID(),groupCfg={...cfg,containers:['group-web','group-db','group-stopped'],maintenance:{...cfg.maintenance,directory:`/var/lib/docknest/maintenance/${groupId}`,healthUrl:'http://127.0.0.1:8081/'}};
  const groupProxy=(await readFile('remote/maintenance-nginx.conf','utf8')).replaceAll('SITE_ID',groupId).replace('listen 80;','listen 8083;').replaceAll('127.0.0.1:8080','127.0.0.1:8081');
  groupCfg.maintenance.publicUrl='http://127.0.0.1:8083/';
  const groupProxyFile=join(directory,'group-nginx.conf');await writeFile(groupProxyFile,'events {}\nhttp {\n'+groupProxy+'\n}\n');
  await remote(servers[0],{operation:'deploy-maintenance',config:groupCfg,html:Buffer.from(await readFile('remote/maintenance.html')).toString('base64')});
  await run('cp',groupProxyFile,hosts[0]+':/etc/nginx/group.conf');await run('exec',hosts[0],'nginx','-t','-c','/etc/nginx/group.conf');await run('exec',hosts[0],'nginx','-c','/etc/nginx/group.conf','-g','pid /run/nginx-group.pid;');
  await run('exec',hosts[0],'touch',groupCfg.maintenance.directory+'/ready');
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(groupId,servers[0].id,'Grouped fixture',JSON.stringify(groupCfg),new Date().toISOString());
  const groupBackupQueued=enqueueBackup(groupId,'qa'),groupBackupJob=claimJob();assert.equal(groupBackupJob.id,groupBackupQueued.id);await executeJob(groupBackupJob);
  assert.equal(db.prepare('SELECT status FROM jobs WHERE id=?').get(groupBackupJob.id).status,'completed',db.prepare('SELECT error FROM jobs WHERE id=?').get(groupBackupJob.id).error);
  const groupBackup=db.prepare('SELECT * FROM backups WHERE job_id=?').get(groupBackupJob.id),groupPlan=await planRestore(groupBackup.id,{serverId:servers[1].id});
  assert.equal(groupPlan.executable,true,groupPlan.blockers.join(';'));assert.equal(groupPlan.networkMode,'isolated-internal');
  await run('exec',hosts[0],'docker','exec','group-db','python','-c',"import sqlite3;db=sqlite3.connect('/site/database.sqlite');db.execute(\"UPDATE records SET value='production-after-backup'\");db.commit()");
  const groupRestoreQueued=await enqueueRestore(groupBackup.id,groupPlan,'qa'),groupRestoreJob=claimJob();assert.equal(groupRestoreJob.id,groupRestoreQueued.id);await executeJob(groupRestoreJob);
  const groupFinished=db.prepare('SELECT * FROM jobs WHERE id=?').get(groupRestoreJob.id);assert.equal(groupFinished.status,'completed',groupFinished.error);
  const groupResult=JSON.parse(groupFinished.details).result;assert.equal(groupResult.containerIds.length,3);assert.equal(groupResult.networkMode,'isolated-internal');
  assert.equal(await run('exec',hosts[1],'docker','exec',groupResult.containerIds[0],'python','-c',"import urllib.request;print(urllib.request.urlopen('http://db:8080/record').read().decode())"),'snapshot-record');
  const copiedStates=JSON.parse(await run('exec',hosts[1],'docker','inspect',...groupResult.containerIds));assert.deepEqual(copiedStates.map(c=>c.State.Running),[true,true,false]);
  assert.ok(copiedStates.every(c=>!Object.values(c.NetworkSettings.Ports||{}).some(Boolean)),'No copy ports are published');
  assert.ok(copiedStates.every(c=>c.Config.Labels['com.docker.compose.project']==='docknest-restore-'+groupRestoreJob.id.slice(0,12)),'Copies belong to a separate project rather than the original app');
  assert.ok(copiedStates.every(c=>!c.Config.Labels['com.docker.compose.project.working_dir']&&!c.Config.Labels['com.docker.compose.project.config_files']),'Copies do not advertise live source configuration paths');
  assert.equal(copiedStates[0].Mounts.find(m=>m.Destination==='/config/runtime.txt').Source,copiedStates[1].Mounts.find(m=>m.Destination==='/config/runtime.txt').Source,'Shared source mounts stay shared');
  const copiedNetwork=JSON.parse(await run('exec',hosts[1],'docker','network','inspect',groupResult.networks[0]))[0];assert.equal(copiedNetwork.Internal,true);assert.equal(copiedNetwork.Options['com.docker.network.bridge.gateway_mode_ipv4'],'isolated');
  const routes=await run('exec',hosts[1],'docker','exec',groupResult.containerIds[0],'python','-c',"from pathlib import Path;print(Path('/proc/net/route').read_text())");assert.ok(!routes.split('\n').slice(1).some(line=>line.split(/\s+/)[1]==='00000000'),'Isolated copy has no default route');
  const bridgeAddresses=await run('exec',hosts[1],'ip','-4','addr','show','dev','br-'+copiedNetwork.Id.slice(0,12));assert.doesNotMatch(bridgeAddresses,/\binet /,'Isolated bridge has no host gateway address');
  const blocked="import socket,sys\nfor host,port in [('1.1.1.1',443),('172.17.0.1',22)]:\n try:\n  socket.create_connection((host,port),2);sys.exit('Outbound connection unexpectedly succeeded')\n except OSError:pass\nprint('isolated')";
  assert.equal(await run('exec',hosts[1],'docker','exec',groupResult.containerIds[0],'python','-c',blocked),'isolated');
  assert.equal(await run('exec',hosts[0],'docker','inspect','--format','{{.State.Running}}','group-stopped'),'false');
  record('Grouped restore preserves service DNS, snapshot database records, shared mounts and stopped state; fresh isolated networks publish no ports and reject external/host connections');
  const discovery=await remote(servers[0],{operation:'discover'});assert.ok(discovery.staticSites.some(site=>site.documentRoot===staticRoot));
  const staticId=randomUUID(),staticCfg={kind:'static',documentRoot:staticRoot,containers:[],configFiles:['/etc/nginx/conf.d/static.conf'],composeFiles:[],stagingRoot:'/var/lib/docknest',healthUrl:'http://127.0.0.1:8084/',domains:['static.example.invalid'],externalReferencesConfirmed:true,exclusiveSourcesConfirmed:true,maintenanceRequired:false};
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(staticId,servers[0].id,'Static QA website',JSON.stringify(staticCfg),new Date().toISOString());
  const staticReady=await checkReadiness(staticId);assert.equal(staticReady.ready,true);assert.ok(staticReady.checks.find(check=>check.name==='Key folders that are not copied')?.message.includes(staticRoot+'/.ssh'));enqueueBackup(staticId,'qa');const staticJob=claimJob();await executeJob(staticJob);
  assert.equal(db.prepare('SELECT status,error FROM jobs WHERE id=?').get(staticJob.id).status,'completed');const staticBackup=db.prepare('SELECT * FROM backups WHERE job_id=?').get(staticJob.id);
  assert.equal(await verifyEncrypted(staticBackup.path),staticBackup.checksum);assert.equal(JSON.parse(staticBackup.manifest).kind,'static');
  await run('exec',hosts[0],'sh','-c',"printf 'live-edit' > "+staticRoot+'/index.html');
  const staticPlan=await planRestore(staticBackup.id,{serverId:servers[1].id});assert.equal(staticPlan.executable,true);await enqueueRestore(staticBackup.id,staticPlan,'qa');const staticRestore=claimJob();await executeJob(staticRestore);
  const staticFinished=db.prepare('SELECT * FROM jobs WHERE id=?').get(staticRestore.id);assert.equal(staticFinished.status,'completed',staticFinished.error);const staticResult=JSON.parse(staticFinished.details).result;
  assert.equal(staticResult.hostingUnchanged,true);assert.equal(staticResult.filesVerified,true);assert.equal(await run('exec',hosts[1],'cat',staticResult.documentRoot+'/index.html'),'static-snapshot');
  assert.equal(await run('exec',hosts[1],'stat','-c','%a',staticResult.documentRoot+'/assets/logo.txt'),'640');assert.equal(await run('exec',hosts[0],'cat',staticRoot+'/index.html'),'live-edit');
  await assert.rejects(remote(servers[0],{operation:'readiness',config:{...staticCfg,documentRoot:'/etc'}}).then(result=>{if(!result.ready)throw new Error('blocked')}));
  const staticKept=['/.htaccess','/.well-known/security.txt','/assets/logo.txt','/index.html'],keyFoldersNamed=id=>assert.ok((JSON.parse(db.prepare('SELECT details FROM jobs WHERE id=?').get(id).details).warnings||[]).some(text=>text.includes(staticRoot+'/.ssh')&&text.includes(staticRoot+'/assets/.gnupg')));
  const restoredFiles=async folder=>(await run('exec',hosts[1],'find',folder,'-type','f')).split('\n').map(file=>file.trim().slice(folder.length)).sort();
  assert.deepEqual(await restoredFiles(staticResult.documentRoot),staticKept);keyFoldersNamed(staticJob.id);
  db.prepare('UPDATE sites SET config=? WHERE id=?').run(JSON.stringify({...staticCfg,deliveryMode:'direct'}),staticId);enqueueBackup(staticId,'qa');const staticDirectJob=claimJob();await executeJob(staticDirectJob);
  const staticDirect=db.prepare('SELECT * FROM backups WHERE job_id=?').get(staticDirectJob.id);assert.equal(JSON.parse(staticDirect.manifest).deliveryMode,'direct');keyFoldersNamed(staticDirectJob.id);
  await enqueueRestore(staticDirect.id,await planRestore(staticDirect.id,{serverId:servers[1].id}),'qa');const staticDirectRestore=claimJob();await executeJob(staticDirectRestore);
  const staticDirectDone=db.prepare('SELECT * FROM jobs WHERE id=?').get(staticDirectRestore.id);assert.equal(staticDirectDone.status,'completed',staticDirectDone.error);assert.deepEqual(await restoredFiles(JSON.parse(staticDirectDone.details).result.documentRoot),staticKept);
  db.prepare('UPDATE sites SET config=? WHERE id=?').run(JSON.stringify(staticCfg),staticId);
  record('Static websites, staged and direct: .ssh and .gnupg folders are left out and named on the job result, .htaccess and .well-known are restored');
  record('Native static discovery, real SFTP encrypted backup and second-host restore preserve original files and permissions; live nginx stays online, live edits survive and unsafe roots are blocked');
  const scenarios={
    'restore-check':async()=>{
      const {runRestoreCheckScenario}=await import('./integration-restore-check.js');
      await runRestoreCheckScenario({run,hosts,servers,db,record});
    },
    'stack-managers':async()=>{
      const {runStackManagersScenario}=await import('./integration-stack-managers.js');
      await runStackManagersScenario({run,hosts,servers,record});
    },
    'helper-runtime':async()=>{
      const {runHelperRuntimeScenario}=await import('./integration-helper-runtime.js');
      await runHelperRuntimeScenario({run,hosts,servers,record});
    },
    's3':async()=>{
      const {runS3Scenario}=await import('./integration-s3.js');
      await runS3Scenario({run,until,hosts,servers,db,record,siteId,sftpDestinationId:destinationId});
    },
    'copies':async()=>{
      const {runCopiesScenario}=await import('./integration-copies.js');
      await runCopiesScenario({run,until,hosts,servers,db,record,siteId});
    },
    'storage-limit':async()=>{
      const {runStorageLimitScenario}=await import('./integration-storage-limit.js');
      await runStorageLimitScenario({run,until,servers,db,record,siteId});
    },
    'hardened-restore':async()=>{
      const {runHardenedRestoreScenario}=await import('./integration-copies.js');
      await runHardenedRestoreScenario({run,until,hosts,servers,db,record});
    },
    'legacy':async()=>{
      const {runLegacyCompatibility}=await import('./integration-legacy.js');
      await runLegacyCompatibility({run,until,hosts,servers,db,remote,evidence,record});
    },
    'redis':async()=>{
      const {runRedisCompatibility}=await import('./integration-redis.js');
      await runRedisCompatibility({run,until,hosts,servers,db,directory,evidence,record});
    },
    'milestones':async()=>{
      const {runMilestones}=await import('./integration-milestones.js');
      await runMilestones({run,until,hosts,servers,db,remote,directory,evidence,record});
    },
    'online-dumps':async()=>{
      const {runOnlineDumpScenario}=await import('./integration-online-dumps.js');
      await runOnlineDumpScenario({run,until,hosts,servers,db,record});
    },
    'move':async()=>{
      const {runMoveScenario}=await import('./integration-move.js');
      await runMoveScenario({run,until,hosts,servers,db,record,directory});
    },
    'restore-test':async()=>{
      const {runRestoreTestScenario}=await import('./integration-restore-test.js');
      await runRestoreTestScenario({run,until,hosts,servers,db,record,evidence,staticSiteId:staticId});
    },
    'restore-test-owners':async()=>{
      const {runRestoreTestOwnersScenario}=await import('./integration-restore-test-owners.js');
      await runRestoreTestOwnersScenario({run,until,hosts,servers,db,record});
    },
    'keys-safe':async()=>{
      const {runKeysSafeScenario}=await import('./integration-keys-safe.js');
      await runKeysSafeScenario({run,until,hosts,servers,db,record});
    },
    'api-tokens':async()=>{
      const {runApiTokensScenario}=await import('./integration-api-tokens.js');
      await runApiTokensScenario({run,until,hosts,servers,db,record});
    },
    'parallel':async()=>{
      const {runParallelScenario}=await import('./integration-parallel.js');
      await runParallelScenario({run,until,hosts,servers,db,record});
    },
    'safe-edit':async()=>{
      const {runSafeEditScenario}=await import('./integration-safe-edit.js');
      await runSafeEditScenario({run,until,hosts,servers,db,record});
    },
    'incremental':async()=>{
      const {runIncrementalScenario}=await import('./integration-incremental.js');
      await runIncrementalScenario({run,until,hosts,servers,db,directory,record,evidence,sftpDestinationId:destinationId});
    },
    'emergency':async()=>{
      const {runEmergencyScenario}=await import('./integration-emergency.js');
      await runEmergencyScenario({run,hosts,db,record,directory});
    },
    'runbook':async()=>{
      const {runRunbookScenario}=await import('./integration-runbook.js');
      await runRunbookScenario({run,until,hosts,servers,db,record,directory,storagePassword});
    },
    'cleanup':async()=>{
      const {runCleanupScenario}=await import('./integration-cleanup.js');
      await runCleanupScenario({run,hosts,servers,db,record});
    },
    'domains':async()=>{
      const {runDomainsScenario}=await import('./integration-domains.js');
      await runDomainsScenario({run,until,hosts,servers,db,record});
    },
    'launch':async()=>{
      const {runLaunchScenario}=await import('./integration-launch.js');
      await runLaunchScenario({run,until,hosts,servers,db,record,evidence,directory});
    },
    'append-only':async()=>{
      const {runAppendOnlyScenario}=await import('./integration-append-only.js');
      await runAppendOnlyScenario({run,until,hosts,servers,db,record});
    },
    'shared-mounts':async()=>{
      const {runSharedMountsScenario}=await import('./integration-shared-mounts.js');
      await runSharedMountsScenario({run,until,hosts,servers,db,record,directory});
    },
    'mount-choices':async()=>{
      const {runMountChoicesScenario}=await import('./integration-mount-choices.js');
      await runMountChoicesScenario({run,until,hosts,servers,db,record,directory});
    },
    'sftp-layouts':async()=>{
      const {runSftpLayoutsScenario}=await import('./integration-sftp-layouts.js');
      await runSftpLayoutsScenario({run,until,hosts,servers,db,record});
    },
    'maintenance':async()=>{
      const {runMaintenanceScenario}=await import('./integration-maintenance.js');
      await runMaintenanceScenario({run,until,hosts,servers,db,record,directory});
    },
    'capture-failures':async()=>{
      const wrapper=join(directory,'tar-wrapper');
      await writeFile(wrapper,'#!/bin/sh\nif [ "$1" = "--xattrs" ] && [ -f /tmp/docknest-fail-copy ]; then rm /tmp/docknest-fail-copy; exit 42; fi\nif [ "$1" = "--xattrs" ] && [ -f /tmp/docknest-interrupt-copy ]; then rm /tmp/docknest-interrupt-copy; sleep 180; fi\nexec /bin/tar "$@"\n');
      await run('cp',wrapper,hosts[0]+':/usr/local/bin/tar');await run('exec',hosts[0],'chmod','755','/usr/local/bin/tar');
      await run('exec',hosts[0],'touch','/tmp/docknest-fail-copy');
      const backupsBefore=db.prepare('SELECT COUNT(*) AS n FROM backups WHERE site_id=?').get(siteId).n;
      enqueueBackup(siteId,'qa');const failedJob=claimJob();await executeJob(failedJob);
      assert.equal(db.prepare('SELECT status FROM jobs WHERE id=?').get(failedJob.id).status,'failed');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM backups WHERE site_id=?').get(siteId).n,backupsBefore);
      assert.equal(await run('exec',hosts[0],'docker','inspect','--format','{{.State.Running}}','site-a'),'true');
      assert.equal(await run('exec',hosts[0],'test','!','-e',cfg.maintenance.directory+'/enabled'),'');
      record('Copy failure restarts the original site, clears maintenance after health checks, publishes no incomplete package and preserves the previous good backup');
      cfg.stopTimeout=5;cfg.captureTimeout=1;
      db.prepare('UPDATE sites SET config=? WHERE id=?').run(JSON.stringify(cfg),siteId);
      await run('exec',hosts[0],'touch','/tmp/docknest-interrupt-copy');
      enqueueBackup(siteId,'qa');const interrupted=claimJob();
      console.log('Testing watchdog recovery after capture interruption (about two minutes).');
      await executeJob(interrupted);
      assert.equal(db.prepare('SELECT status FROM jobs WHERE id=?').get(interrupted.id).status,'recovery_required');
      await until(async()=>Boolean((await verifyRecovery({...interrupted,status:'recovery_required'})).healthVerified),'Watchdog did not restore health and maintenance state',30);
      assert.equal(await run('exec',hosts[0],'docker','inspect','--format','{{.State.Running}}','site-b'),'true');
      record('Detached Linux watchdog terminates a stuck capture, restarts the original site and clears maintenance after health; central job remains locked until verified recovery');
    },
    'self-heal':async()=>{
      const {runSelfHealScenario}=await import('./integration-self-heal.js');
      await runSelfHealScenario({run,until,hosts,servers,db,directory,record,evidence});
    },
  };
  const {LINUX_SCENARIO_ORDER,LINUX_SHARDS,shardOf}=await import('./ci-shards.js');
  const selected=shard?shardOf(LINUX_SHARDS,shard):LINUX_SCENARIO_ORDER;
  assert.deepEqual(Object.keys(scenarios),[...LINUX_SCENARIO_ORDER],'The scenario table and LINUX_SCENARIO_ORDER differ');
  evidence.coreChecks=evidence.checks.length;evidence.scenarios=[];evidence.scenarioChecks={};
  for(const id of LINUX_SCENARIO_ORDER){
    if(!selected.includes(id))continue;
    const before=evidence.checks.length;
    console.log('Scenario '+id+' started at '+new Date().toISOString());
    await scenarios[id]();
    evidence.scenarios.push(id);evidence.scenarioChecks[id]=evidence.checks.length-before;
  }
  }
  evidence.status = only || shard ? 'partial' : evidence.partial.length ? 'passed (partial)' : 'passed';
  if (only) evidence.onlyResult = 'passed';
  if (shard) evidence.shardResult = 'passed';
  if (evidence.partial.length) console.log('PASSED (PARTIAL): ' + evidence.partial.join('; '));
} catch (error) {
  evidence.status = 'failed';
  evidence.failure = error.message.startsWith('Command failed:') ? 'Docker fixture command failed; inspect the isolated test environment' : error.message;
  console.error(evidence.failure); process.exitCode = 1;
  for (const frame of String(error.stack || '').split('\n').filter(line => /^\s+at .*[\\/](src|scripts)[\\/][\w./-]+:\d+:\d+\)?$/.test(line)).slice(0, 8)) console.error(frame.replace(/^.*?[\\/]((?:src|scripts)[\\/][\w./-]+:\d+:\d+)\)?$/, '  at $1'));
} finally {
  for (const host of hosts) await run('rm', '-f', '-v', host).catch(() => {});
  db?.close();
  await mkdir('data/qa', { recursive: true });
  await writeFile('data/qa/linux-integration.json', JSON.stringify(evidence, null, 2) + '\n');
  await rm(directory, { recursive: true, force: true });
}
process.exit(process.exitCode ?? 0);
