import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
const directory=await mkdtemp(join(tmpdir(),'docknest-boot-drift-'));
Object.assign(process.env,{DATA_DIR:directory,BACKUP_DIR:join(directory,'backups'),BACKUP_STORAGE:'local',NODE_ENV:'test',MASTER_KEY_FILE:join(directory,'master.key')});
await writeFile(process.env.MASTER_KEY_FILE,randomBytes(32).toString('base64'));
const {db,audit}=await import('../src/db.js');
const {bootRecoveryBundle,bootRecoveryStatus,installBootRecovery,transport}=await import('../src/engine.js');
test.after(async()=>{db.close();await rm(directory,{recursive:true,force:true});});

test('boot recovery copies are flagged when the installed helper bundle differs from this release',async()=>{
 const {helperSource}=await import('../src/helper-bundle.js');
 const [helper,boot]=[helperSource(),await readFile(new URL('../remote/boot_recovery.py',import.meta.url))];
 assert.equal(bootRecoveryBundle.sha256,createHash('sha256').update(helper).update('\0').update(boot).digest('hex'));
 assert.ok(bootRecoveryBundle.helperVersion>=1);
 db.exec("INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES('server','fixture','host.example.invalid',22,'root','sealed','fixture','2026-01-01')");
 for(const site of ['never','legacy','current','stale'])db.prepare("INSERT INTO sites VALUES(?,'server',?,'{}','2026-01-01')").run(site,site);
 assert.deepEqual(bootRecoveryStatus('never'),{installed:false,installedAt:null,helperVersion:null,outdated:false,unproven:false});
 const place=db.prepare('INSERT INTO boot_recovery_servers VALUES(?,?,?)');
 place.run('legacy','server','2026-01-01T00:00:00.000Z');
 assert.deepEqual(bootRecoveryStatus('legacy'),{installed:true,installedAt:null,helperVersion:null,outdated:true,unproven:false},'installs recorded only by an older release need reinstalling');
 const record=db.prepare('INSERT INTO boot_recovery_installs VALUES(?,?,?,?)');
 record.run('current',bootRecoveryBundle.sha256,bootRecoveryBundle.helperVersion,'2026-10-21T00:00:00.000Z');
 record.run('stale','0'.repeat(64),1,'2026-01-01T00:00:00.000Z');
 place.run('current','server','2026-10-21T00:00:00.000Z');place.run('stale','server','2026-01-01T00:00:00.000Z');
 assert.deepEqual(bootRecoveryStatus('current'),{installed:true,installedAt:'2026-10-21T00:00:00.000Z',helperVersion:bootRecoveryBundle.helperVersion,outdated:false,unproven:false});
 assert.equal(bootRecoveryStatus('stale').outdated,true);
 db.prepare("DELETE FROM boot_recovery_servers WHERE site_id='current'").run();
 assert.deepEqual(bootRecoveryStatus('current'),{installed:null,installedAt:'2026-10-21T00:00:00.000Z',helperVersion:bootRecoveryBundle.helperVersion,outdated:true,unproven:true},'an install without a proven server keeps its outdated notice');
});

test('boot recovery counts as installed only on the server it was installed on',async()=>{
 db.exec("INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES('second','second','second.example.invalid',22,'root','sealed','fixture','2026-01-01')");
 db.prepare("INSERT INTO sites VALUES('moving','server','moving','{}','2026-01-01')").run();
 const calls=[],original=transport.remote,none={installed:false,installedAt:null,helperVersion:null,outdated:false,unproven:false};
 const moveTo=server=>db.prepare("UPDATE sites SET server_id=? WHERE id='moving'").run(server);
 let during=()=>{};
 transport.remote=async(server,request)=>{calls.push([server.id,request.operation]);during();return {installed:true};};
 try{
  await installBootRecovery('moving');
  const first=bootRecoveryStatus('moving');assert.equal(first.installed,true);assert.equal(first.outdated,false);
  moveTo('second');assert.deepEqual(bootRecoveryStatus('moving'),none,'the new server has no boot recovery');
  moveTo('server');assert.deepEqual(bootRecoveryStatus('moving'),first,'switching the move back finds it again');
  moveTo('second');await installBootRecovery('moving');
  assert.equal(bootRecoveryStatus('moving').installed,true);
  moveTo('server');assert.deepEqual(bootRecoveryStatus('moving'),none);
  during=()=>moveTo('second');await installBootRecovery('moving');
  assert.deepEqual(bootRecoveryStatus('moving'),none,'an install that finishes after the app moved belongs to the old server');
  assert.deepEqual(calls,[['server','install-boot-recovery'],['second','install-boot-recovery'],['server','install-boot-recovery']]);
  moveTo('server');assert.equal(bootRecoveryStatus('moving').installed,true);
  db.prepare("UPDATE boot_recovery_installs SET installed_at='2099-01-01T00:00:00.000Z' WHERE site_id='moving'").run();
  assert.deepEqual(bootRecoveryStatus('moving'),{installed:null,installedAt:'2099-01-01T00:00:00.000Z',helperVersion:bootRecoveryBundle.helperVersion,outdated:true,unproven:true},'an install an older release recorded has no known server');
  during=()=>{};await installBootRecovery('moving');assert.equal(bootRecoveryStatus('moving').installed,true,'installing again settles it');
  db.prepare("INSERT INTO sites VALUES('audited','server','audited','{}','2026-01-01')").run();audit('administrator','boot_recovery.installed','audited',{});
  assert.deepEqual(bootRecoveryStatus('audited'),{installed:null,installedAt:null,helperVersion:null,outdated:true,unproven:true});
 }finally{transport.remote=original;}
});
