import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';

const image=process.env.S3_SERVER_IMAGE||'pgsty/minio:RELEASE.2026-06-18T00-00-00Z@sha256:dacff8306a6e0a734518533992dbdcca26bc1ca47f77cf47cb9945725f92b29b';

export async function startS3Fixture({run,until,db,label='QA S3',objectLock=null}){
 const name='docknest-qa-s3-'+randomBytes(4).toString('hex'),accessKeyId='qa'+randomBytes(10).toString('hex'),secretAccessKey=randomBytes(24).toString('hex');
 const {seal}=await import('../src/crypto.js');
 const {s3Request}=await import('../src/storage/s3-client.js');
 const {testStorageTarget}=await import('../src/storage.js');
 const stop=()=>run('rm','-f','-v',name).catch(()=>{});
 try{
  await run('run','-d','--name',name,'-p','127.0.0.1::9000','-e','MINIO_ROOT_USER='+accessKeyId,'-e','MINIO_ROOT_PASSWORD='+secretAccessKey,image,'server','/data');
  const port=(await run('port',name,'9000/tcp')).split('\n')[0].split(':').pop();
  const settings={endpoint:'http://127.0.0.1:'+port,region:'us-east-1',bucket:'docknest-qa',pathStyle:true,objectLock};
  const options={mode:'s3',id:'qa-s3',name:label,...settings,root:'/qa',accessKeyId,secretAccessKey};
  await until(async()=>{try{await s3Request(options,{method:'PUT',headers:objectLock?{'x-amz-bucket-object-lock-enabled':'true'}:{}});return true;}catch(error){return error.s3Code==='BucketAlreadyOwnedByYou';}},'S3 fixture did not start');
  assert.equal((await testStorageTarget(options)).readVerified,true);
  const targetId=randomUUID(),now=new Date().toISOString();
  db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId,label,'127.0.0.1',Number(port),settings.bucket,'','s3-access-key',seal(JSON.stringify({accessKeyId,secretAccessKey})),options.root,0,'connected',now,now);
  db.prepare("INSERT INTO storage_target_settings VALUES(?,'s3',?)").run(targetId,JSON.stringify(settings));
  const restart=async()=>{await run('start',name);const next=(await run('port',name,'9000/tcp')).split('\n')[0].split(':').pop();const moved={...settings,endpoint:'http://127.0.0.1:'+next};db.prepare('UPDATE storage_targets SET port=? WHERE id=?').run(Number(next),targetId);db.prepare('UPDATE storage_target_settings SET settings=? WHERE target_id=?').run(JSON.stringify(moved),targetId);await until(async()=>{try{await s3Request({...options,...moved},{method:'PUT'});return true;}catch(error){return error.s3Code==='BucketAlreadyOwnedByYou';}},'S3 fixture did not restart');};
  return {targetId,stop,pause:()=>run('stop',name),restart,port,accessKeyId,secretAccessKey,settings};
 }catch(error){await stop();throw error;}
}

export async function runS3Scenario({run,until,hosts,servers,db,record,siteId,sftpDestinationId}){
 const {targetId,stop,port,accessKeyId,secretAccessKey,settings}=await startS3Fixture({run,until,db});
 const {enqueueBackup,claimJob,executeJob,planRestore,enqueueRestore,verifyEncrypted}=await import('../src/engine.js');
 try{
  db.prepare("UPDATE settings SET value=? WHERE key='backup_storage_target'").run(targetId);

  await run('exec',hosts[0],'docker','exec','site-a','python','-c',"from pathlib import Path;import sqlite3;Path('/site/asset.txt').write_text('s3-asset');db=sqlite3.connect('/site/database.sqlite');db.execute(\"UPDATE records SET value='s3-record'\");db.commit()");
  enqueueBackup(siteId,'qa');const job=claimJob();await executeJob(job);
  const finished=db.prepare('SELECT status,error FROM jobs WHERE id=?').get(job.id);assert.equal(finished.status,'completed',finished.error);
  const backup=db.prepare('SELECT * FROM backups WHERE job_id=?').get(job.id);
  assert.ok(backup.path.startsWith('s3:'+targetId+':'),'The backup is published to the S3 destination');
  assert.equal(await verifyEncrypted(backup.path),backup.checksum);
  assert.equal(await run('exec',hosts[0],'docker','inspect','--format','{{.State.Running}}','site-a'),'true');
  record('A real site backup is published to S3-compatible storage (MinIO-compatible server), authenticates, and the source keeps running');

  await run('exec',hosts[0],'docker','exec','site-a','python','-c',"import sqlite3;db=sqlite3.connect('/site/database.sqlite');db.execute(\"UPDATE records SET value='after-s3-backup'\");db.commit()");
  const plan=await planRestore(backup.id,{serverId:servers[1].id});assert.equal(plan.executable,true,JSON.stringify(plan.blockers));
  const queued=await enqueueRestore(backup.id,plan,'qa'),restoreJob=claimJob();assert.equal(restoreJob.id,queued.id);await executeJob(restoreJob);
  const restored=db.prepare('SELECT * FROM jobs WHERE id=?').get(restoreJob.id);assert.equal(restored.status,'completed',restored.error);
  const {containerId}=JSON.parse(restored.details).result;
  const values=JSON.parse(await run('exec',hosts[1],'docker','exec',containerId,'python','-c',"import sqlite3,json;from pathlib import Path;print(json.dumps({'record':sqlite3.connect('/site/database.sqlite').execute('SELECT value FROM records').fetchone()[0],'asset':Path('/site/asset.txt').read_text(),'layer':Path('/app/writable.txt').read_text()}))"));
  assert.deepEqual(values,{record:'s3-record',asset:'s3-asset',layer:'snapshot-layer'});
  assert.equal(await run('exec',hosts[1],'docker','inspect','--format','{{.HostConfig.NetworkMode}}',containerId),'none');
  record('Second-host restore from S3 brings back the database row, files and writable layer as captured, not later live edits; the copy has network none');

  const {seal}=await import('../src/crypto.js'),{s3Request}=await import('../src/storage/s3-client.js'),{testSaved}=await import('../src/storage-targets.js'),{protectionOf}=await import('../src/storage/protection.js');
  const protection=id=>protectionOf(db.prepare('SELECT id,auth_type FROM storage_targets WHERE id=?').get(id));
  const lost=id=>db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='storage.protection_lost' AND target=?").get(id).n;
  assert.deepEqual([protection(targetId).state,protection(targetId).reason],['not-protected','lock-off']);
  db.prepare("UPDATE storage_target_settings SET settings=? WHERE target_id=?").run(JSON.stringify({...settings,objectLock:{mode:'GOVERNANCE',days:1}}),targetId);
  await assert.rejects(testSaved(targetId,'qa'));
  assert.deepEqual([protection(targetId).state,protection(targetId).reason],['not-protected','bucket-lock-off'],'Object Lock set in DockNest but not on the bucket is never Protected');
  db.prepare("UPDATE storage_target_settings SET settings=? WHERE target_id=?").run(JSON.stringify(settings),targetId);

  const lockSettings={...settings,bucket:'docknest-qa-lock',objectLock:{mode:'GOVERNANCE',days:1}};
  await s3Request({mode:'s3',id:'qa-s3-lock',name:'QA S3 lock',...lockSettings,root:'/qa',accessKeyId,secretAccessKey},{method:'PUT',headers:{'x-amz-bucket-object-lock-enabled':'true'}});
  const lockedId=randomUUID(),at=new Date().toISOString();
  db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(lockedId,'QA S3 lock','127.0.0.1',Number(port),lockSettings.bucket,'','s3-access-key',seal(JSON.stringify({accessKeyId,secretAccessKey})),'/qa',0,'connected',at,at);
  db.prepare("INSERT INTO storage_target_settings VALUES(?,'s3',?)").run(lockedId,JSON.stringify(lockSettings));
  assert.deepEqual([protection(lockedId).state,protection(lockedId).reason],['unknown','not-checked']);
  await testSaved(lockedId,'qa');
  assert.deepEqual([protection(lockedId).state,protection(lockedId).reason],['unknown','no-backup'],'A bucket with Object Lock is not Protected until a stored backup proves it');
  db.prepare("UPDATE settings SET value=? WHERE key='backup_storage_target'").run(lockedId);
  enqueueBackup(siteId,'qa');const lockedJob=claimJob();await executeJob(lockedJob);
  const lockedRun=db.prepare('SELECT status,error FROM jobs WHERE id=?').get(lockedJob.id);assert.equal(lockedRun.status,'completed',lockedRun.error);
  const lockedBackup=db.prepare('SELECT * FROM backups WHERE job_id=?').get(lockedJob.id);
  assert.ok(lockedBackup.path.startsWith('s3:'+lockedId+':'));
  const proven=protection(lockedId);
  assert.deepEqual([proven.state,proven.reason,proven.mode,proven.days],['protected','governance','GOVERNANCE',1],'The retention read back from the published backup proves protection');
  const evidence=db.prepare('SELECT * FROM storage_lock_evidence WHERE target_id=?').get(lockedId);
  assert.ok(!JSON.stringify(evidence).includes(secretAccessKey)&&!JSON.stringify(evidence).includes(accessKeyId),'No credentials in the evidence');
  assert.equal(evidence.last_state,'protected');
  await testSaved(lockedId,'qa');
  assert.equal(protection(lockedId).state,'protected','A test re-reads the newest backup and keeps the proof');
  assert.equal(lost(lockedId),0);
  record('S3 delete protection: a bucket without Object Lock reads Not protected (also when only DockNest has the setting); a MinIO bucket with Object Lock reads Unknown until the first backup, then Protected (Governance, 1 day) from the retention on the published backup; no credentials are kept as evidence');
 }finally{
  db.prepare("UPDATE settings SET value=? WHERE key='backup_storage_target'").run(sftpDestinationId);
  await stop();
 }
}
