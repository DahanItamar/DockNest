import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, stat } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
const root=await mkdtemp(join(tmpdir(),'dbm-supersede-'));
Object.assign(process.env,{DATA_DIR:join(root,'data'),BACKUP_DIR:join(root,'backups'),MASTER_KEY_FILE:join(root,'master.key'),BACKUP_STORAGE:'local',NODE_ENV:'test'});
await writeFile(process.env.MASTER_KEY_FILE,randomBytes(32).toString('base64'));
const {db}=await import('../src/db.js');
const {enqueueBackup,enqueueScrub,claimJob,executeJob,failInterruptedScrubs}=await import('../src/engine.js');
const {executeSelfBackup}=await import('../src/self-backup.js');
const at=new Date().toISOString(),takeover="UPDATE jobs SET status='recovery_required',stage='recovery_required',error='Worker interrupted.' WHERE id=?";
db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run('server-x','x','127.0.0.1',1,'root','not-a-sealed-key','a'.repeat(64),'unchecked',at);
for(const site of ['site-x','site-y','site-z'])db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(site,'server-x',site,'{}',at);
const status=job=>db.prepare('SELECT status,stage,error FROM jobs WHERE id=?').get(job);
test('a superseded backup job keeps recovery_required instead of being overwritten as failed',async()=>{
 const queued=enqueueBackup('site-x','test'),job=claimJob();assert.equal(job.id,queued.id);
 db.prepare(takeover).run(job.id);
 await executeJob(job);
 assert.deepEqual({...status(job.id)},{status:'recovery_required',stage:'recovery_required',error:'Worker interrupted.'});
 assert.ok(db.prepare("SELECT 1 FROM audit_events WHERE action='job.superseded' AND target=?").get(job.id));
 db.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(job.id);
});
test('a job still owned by this worker records its own failure',async()=>{
 enqueueBackup('site-y','test');const job=claimJob();await executeJob(job);
 assert.equal(status(job.id).status,'failed');
});
test('an interrupted scrub ends as failed at the next worker start and the superseded worker cannot overwrite it',async()=>{
 db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES('job-origin','site-z','backup','completed','completed',?)").run(at);
 db.prepare("INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,created_at) VALUES('backup-z','site-z','job-origin',?,?,1,?,'{}',?)").run(at,join(root,'missing.enc'),'b'.repeat(64),at);
 const scrub=enqueueScrub('backup-z','test'),job=claimJob();assert.equal(job.id,scrub.id);
 failInterruptedScrubs();await executeJob(job);
 assert.equal(status(job.id).status,'failed');assert.match(status(job.id).error,/^DockNest stopped during this integrity check\. Nothing was changed\./);
 assert.ok(db.prepare('SELECT finished_at FROM jobs WHERE id=?').get(job.id).finished_at);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM backup_verifications WHERE backup_id='backup-z'").get().n,0);
});
test('worker start releases scrubs stuck in recovery review, and only scrubs',async()=>{
 const older=enqueueScrub('backup-z','test');db.prepare(takeover).run(older.id);
 const other=enqueueBackup('site-y','test');assert.ok(!claimJob(),'an older release left every app on this server blocked');
 const insert=db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES(?,?,?,?,?,?)");
 insert.run('stuck-backup','site-x','backup','recovery_required','recovery_required',at);insert.run('running-restore','site-x','restore','running','restoring',at);
 const worker=spawn(process.execPath,['--no-addons','src/worker.js'],{cwd:fileURLToPath(new URL('..',import.meta.url)),env:process.env,stdio:'ignore',windowsHide:true});
 try{for(let round=0;round<300&&(status(older.id).status!=='failed'||status('running-restore').status==='running');round++)await new Promise(done=>setTimeout(done,50));}
 finally{const closed=new Promise(done=>worker.once('close',done));worker.kill();await closed;}
 assert.equal(status(older.id).status,'failed');
 assert.deepEqual([status('stuck-backup').status,status('running-restore').status],['recovery_required','recovery_required']);
 db.prepare("UPDATE jobs SET status='failed' WHERE id IN ('stuck-backup','running-restore',?)").run(other.id);
});
test('a database lock of a few seconds does not end the worker, not from its loop and not from its lease timer',async()=>{
 const lease=()=>db.prepare("SELECT renewed_at FROM worker_lease WHERE name='worker'").get()?.renewed_at,wait=ms=>new Promise(done=>setTimeout(done,ms));
 db.exec('DELETE FROM worker_lease');
 const worker=spawn(process.execPath,['--no-addons','src/worker.js'],{cwd:fileURLToPath(new URL('..',import.meta.url)),env:process.env,stdio:'ignore',windowsHide:true});
 try{
  for(let round=0;round<300&&!lease();round++)await wait(50);
  await wait(11_000);db.exec('BEGIN IMMEDIATE');
  try{await wait(14_000);}finally{db.exec('COMMIT');}
  const locked=lease();
  for(let round=0;round<200&&worker.exitCode===null&&lease()===locked;round++)await wait(50);
  assert.equal(worker.exitCode,null,'the worker still runs');assert.notEqual(lease(),locked,'and renews its lease again');
 }finally{const closed=new Promise(done=>worker.exitCode===null?worker.once('close',done):done());worker.kill();await closed;}
});
test('a superseded restore records no verification evidence and leaves the restore for recovery review',async()=>{
 db.prepare("INSERT INTO restores(id,backup_id,server_id,mode,plan,status,created_at) VALUES('restore-z','backup-z','server-x','new-copy','{}','queued',?)").run(at);
 const job={id:'job-restore',site_id:'site-z',type:'restore',status:'running',details:JSON.stringify({restoreId:'restore-z',backupId:'backup-z'})};
 db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,?,?,?,?,?)").run(job.id,job.site_id,'restore','running','preflight',at,job.details);
 db.prepare(takeover).run(job.id);await executeJob(job);
 assert.equal(status(job.id).status,'recovery_required');
 assert.equal(db.prepare("SELECT status FROM restores WHERE id='restore-z'").get().status,'recovery_required');
 assert.equal(db.prepare("SELECT COUNT(*) n FROM backup_verifications WHERE backup_id='backup-z'").get().n,0);
});
test('a superseded Self Backup keeps the outcome recorded by the new holder',async()=>{
 const insert=db.prepare("INSERT INTO manager_backups(id,status,created_at,error) VALUES(?,?,?,?)");
 insert.run('kit-old','failed',at,'Worker interrupted. Previous successful Self Backup is kept.');
 await executeSelfBackup({id:'kit-old',created_at:at,target_id:null});
 assert.equal(db.prepare("SELECT error FROM manager_backups WHERE id='kit-old'").get().error,'Worker interrupted. Previous successful Self Backup is kept.');
 insert.run('kit-own','running',at,null);
 await executeSelfBackup({id:'kit-own',created_at:at,target_id:null});
 assert.match(db.prepare("SELECT status,error FROM manager_backups WHERE id='kit-own'").get().error,/Self Backup failed/);
});
test('the real worker verifies a backup again that an older release cleared',async()=>{
 const {encryptStream,verifyEncrypted}=await import('../src/engine.js'),{recordVerification}=await import('../src/recovery-evidence.js');
 await mkdir(process.env.BACKUP_DIR,{recursive:true});const file=join(process.env.BACKUP_DIR,'cleared.enc');
 await encryptStream(Readable.from([randomBytes(4000)]),createWriteStream(file));
 db.prepare("INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,verified,created_at) VALUES('cleared','site-z','job-origin',?,?,?,?,'{}',0,?)").run(at,file,(await stat(file)).size,await verifyEncrypted(file),at);
 recordVerification('cleared','integrity',{status:'failed',method:'startup published package existence and size check unavailable or failed'});
 db.exec('DELETE FROM worker_lease');
 const verified=()=>db.prepare("SELECT verified FROM backups WHERE id='cleared'").get().verified;
 const worker=spawn(process.execPath,['--no-addons','src/worker.js'],{cwd:fileURLToPath(new URL('..',import.meta.url)),env:process.env,stdio:'ignore',windowsHide:true});
 try{for(let round=0;round<200&&!verified();round++)await new Promise(done=>setTimeout(done,100));}
 finally{const closed=new Promise(done=>worker.once('close',done));worker.kill();await closed;}
 assert.equal(verified(),1);
});
