import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startS3Fixture } from './integration-s3.js';

export async function runCopiesScenario({run,until,hosts,servers,db,record,siteId}){
 const {targetId:copyTargetId,stop,pause,restart}=await startS3Fixture({run,until,db,label:'QA copy S3'});
 const {enqueueBackup,claimJob,executeJob,planRestore,enqueueRestore,verifyEncrypted}=await import('../src/engine.js');
 const {updateSiteStorage,siteStorageView}=await import('../src/site-storage.js');
 const {claimCopy}=await import('../src/artifact-journal.js');
 const {executeCopy}=await import('../src/backup-copies.js');
 const {removeFile,openRead,openWrite}=await import('../src/storage.js');
 const copyRow=backupId=>db.prepare('SELECT * FROM backup_copies WHERE backup_id=? AND target_id=?').get(backupId,copyTargetId);
 const restoreAndRead=async(backupId,options)=>{
  const plan=await planRestore(backupId,{serverId:servers[1].id,...options});
  assert.equal(plan.executable,true,JSON.stringify(plan.blockers));
  const queued=await enqueueRestore(backupId,plan,'qa'),job=claimJob();assert.equal(job.id,queued.id);await executeJob(job);
  const row=db.prepare('SELECT * FROM jobs WHERE id=?').get(job.id);
  return {plan,row};
 };
 let testBackupId=null,nextBackupId=null;
 try{
  const view=updateSiteStorage(siteId,{mainTargetId:null,copies:[{targetId:copyTargetId,retention:null}]},'qa');
  assert.equal(view.copies.length,1);assert.equal(view.copies[0].targetId,copyTargetId);assert.equal(view.copies[0].mode,'s3');
  await run('exec',hosts[0],'docker','exec','site-a','python','-c',"from pathlib import Path;import sqlite3;Path('/site/asset.txt').write_text('copy-asset');db=sqlite3.connect('/site/database.sqlite');db.execute(\"UPDATE records SET value='copy-record'\");db.commit()");
  enqueueBackup(siteId,'qa');const job=claimJob();await executeJob(job);
  const finished=db.prepare('SELECT status,error FROM jobs WHERE id=?').get(job.id);assert.equal(finished.status,'completed',finished.error);
  const backup=db.prepare('SELECT * FROM backups WHERE job_id=?').get(job.id);
  testBackupId=backup.id;
  assert.ok(backup.path.startsWith('sftp:'),'The main package is on the SFTP destination');
  assert.ok(copyRow(backup.id),'A copy row was queued when the main package was published');
  assert.equal(await run('exec',hosts[0],'docker','inspect','--format','{{.State.Running}}','site-a'),'true');
  const deadline=Date.now()+120000;
  for(;;){
   const status=copyRow(backup.id).status;
   if(status==='verified')break;
   if(status==='failed'||status==='gave_up')assert.fail('The S3 copy ended with status '+status+' (see the stored copy error code in the test database)');
   assert.ok(Date.now()<deadline,'The S3 copy did not reach verified before the deadline (status '+status+')');
   const next=claimCopy();if(next)await executeCopy(next,verifyEncrypted);else await new Promise(resolve=>setTimeout(resolve,1000));
  }
  const copy=copyRow(backup.id);
  assert.ok(copy.path.startsWith('s3:'+copyTargetId+':'));
  assert.equal(await verifyEncrypted(copy.path),backup.checksum,'The copy is the same encrypted package (same SHA-256)');
  assert.equal(siteStorageView(siteId).copyMissing,false);
  record('Backup copies: a real site backs up to SFTP and the S3 copy is made after publication, authenticates with the same SHA-256 and the source keeps running');

  const check=await import('../src/storage-check/engine.js'),{retryCopy,COPY_ERRORS}=await import('../src/artifact-journal.js');
  const readAll=async file=>{const parts=[];for await(const chunk of await openRead(file))parts.push(chunk);return Buffer.concat(parts);};
  const replace=async(file,data)=>{await removeFile(file);const output=await openWrite(file);await new Promise((resolve,reject)=>{output.once('error',reject);output.end(data,error=>error?reject(error):resolve());});};
  const checked=[backup.id];
  const runCheck=async()=>{const started=check.startRun('manual','qa');db.prepare('DELETE FROM storage_check_items WHERE run_id=? AND backup_id NOT IN (SELECT value FROM json_each(?))').run(started.id,JSON.stringify(checked));for(let item;(item=check.claimStorageCheckItem());)await check.executeStorageCheckItem(item);check.tickStorageCheck();return Object.fromEntries(db.prepare('SELECT backup_id,role,state FROM storage_check_items WHERE run_id=?').all(started.id).map(item=>[(item.backup_id===backup.id?'':'next.')+item.role,item.state]));};
  const verifiedNow=()=>db.prepare('SELECT verified FROM backups WHERE id=?').get(backup.id).verified;
  assert.deepEqual(await runCheck(),{main:'passed',copy:'passed'});assert.equal(verifiedNow(),1);
  const mainBytes=await readAll(backup.path),damagedMain=Buffer.from(mainBytes);damagedMain[damagedMain.length>>1]^=1;
  await replace(backup.path,damagedMain);
  assert.deepEqual(await runCheck(),{main:'damaged',copy:'passed'});
  assert.equal(verifiedNow(),0,'A damaged main package on SFTP is no longer counted as verified');
  assert.ok(db.prepare("SELECT 1 FROM audit_events WHERE action='backup.damaged' AND json_extract(detail,'$.siteId')=? AND json_extract(detail,'$.role')='main'").get(siteId),'The damage is audited for alerts');
  await replace(backup.path,mainBytes);
  assert.deepEqual(await runCheck(),{main:'passed',copy:'passed'});assert.equal(verifiedNow(),1,'A repaired main package passes the next check');
  const couldntRun=(reason=null)=>db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='storage_check.couldnt_run' AND target=? AND (? IS NULL OR json_extract(detail,'$.reason')=?)").get(copyTargetId,reason,reason).n;
  const emptyBefore=couldntRun('empty');
  await removeFile(copy.path);
  assert.deepEqual(await runCheck(),{main:'passed',copy:'unreachable'},'With its only package gone, the S3 destination may be the wrong bucket, so nothing is called missing');
  assert.equal(copyRow(backup.id).status,'verified');
  assert.equal(couldntRun('empty')-emptyBefore,1,'One could-not-run alert for the destination that looks empty');
  record('Storage check with the only package on the S3 copy destination deleted: the destination is treated as not reached, the copy is left as it was and one could-not-run alert is raised');

  enqueueBackup(siteId,'qa');const nextJob=claimJob();await executeJob(nextJob);
  const nextDone=db.prepare('SELECT status,error FROM jobs WHERE id=?').get(nextJob.id);assert.equal(nextDone.status,'completed',nextDone.error);
  const next=db.prepare('SELECT * FROM backups WHERE job_id=?').get(nextJob.id);nextBackupId=next.id;
  for(let queued;(queued=claimCopy());)await executeCopy(queued,verifyEncrypted);
  assert.equal(copyRow(next.id)?.status,'verified');
  checked.push(next.id);
  assert.deepEqual(await runCheck(),{main:'passed',copy:'missing','next.main':'passed','next.copy':'passed'});
  assert.equal(copyRow(backup.id).status,'gave_up');assert.equal(copyRow(backup.id).last_error,COPY_ERRORS.missing);
  assert.equal(retryCopy(backup.id,copyTargetId).found,true);
  for(let queued;(queued=claimCopy());)await executeCopy(queued,verifyEncrypted);
  assert.equal(copyRow(backup.id).status,'verified','Retry copies the missing package again');
  assert.equal(await verifyEncrypted(copyRow(backup.id).path),backup.checksum);
  record('Storage check: a byte flipped in the SFTP main package is found damaged and unverified, then passes once repaired; a copy deleted from S3 while another package there still reads is reported missing, gives up and is copied again on retry');

  const before=couldntRun(),damagedBefore=db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='backup.damaged'").get().n;
  await pause();
  try{
   assert.deepEqual(await runCheck(),{main:'passed',copy:'unreachable','next.main':'passed','next.copy':'unreachable'});
   assert.deepEqual([copyRow(backup.id).status,copyRow(next.id).status],['verified','verified'],'A stopped S3 server changes nothing about the copies');
   assert.equal(verifiedNow(),1);
   assert.equal(couldntRun()-before,1,'One could-not-run alert for the stopped destination');
   assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='backup.damaged'").get().n,damagedBefore,'Nothing is reported damaged or missing');
  }finally{await restart();}
  assert.deepEqual(await runCheck(),{main:'passed',copy:'passed','next.main':'passed','next.copy':'passed'});
  record('Storage check with the S3 copy server stopped: the copy is not reached, nothing is marked damaged or missing, the copy stays verified and one could-not-run alert is raised; after the server is back the copy passes');

  await removeFile(backup.path);
  await run('exec',hosts[0],'docker','exec','site-a','python','-c',"import sqlite3;db=sqlite3.connect('/site/database.sqlite');db.execute(\"UPDATE records SET value='after-copy-backup'\");db.commit()");
  const {plan,row}=await restoreAndRead(backup.id);
  assert.equal(row.status,'completed',row.error);
  assert.equal(plan.source.role,'copy','Restore falls back to the copy once the main package is gone');
  assert.equal(plan.source.targetId,copyTargetId);
  assert.ok(plan.sources.some(source=>source.role==='copy'&&source.status==='verified'),'The copy is offered as a source');
  const {containerId}=JSON.parse(row.details).result;
  const values=JSON.parse(await run('exec',hosts[1],'docker','exec',containerId,'python','-c',"import sqlite3,json;from pathlib import Path;print(json.dumps({'record':sqlite3.connect('/site/database.sqlite').execute('SELECT value FROM records').fetchone()[0],'asset':Path('/site/asset.txt').read_text(),'layer':Path('/app/writable.txt').read_text()}))"));
  assert.deepEqual(values,{record:'copy-record',asset:'copy-asset',layer:'snapshot-layer'});
  assert.equal(await run('exec',hosts[1],'docker','inspect','--format','{{.HostConfig.NetworkMode}}',containerId),'none');
  assert.ok(db.prepare("SELECT 1 FROM audit_events WHERE action='restore.source_fallback'").get(),'The fallback to the copy is audited');
  record('With the main package deleted from SFTP, restore uses the S3 copy and brings back the database row, files and writable layer as captured; the copy has network none');

  const chunks=[];for await(const chunk of await openRead(copy.path))chunks.push(chunk);
  const original=Buffer.concat(chunks),bytes=Buffer.from(original);bytes[bytes.length>>1]^=1;
  const put=async data=>{await removeFile(copy.path);const output=await openWrite(copy.path);await new Promise((resolve,reject)=>{output.once('error',reject);output.end(data,error=>error?reject(error):resolve());});};
  await put(bytes);
  await assert.rejects(verifyEncrypted(copy.path),'The tampered copy fails authentication');
  let refused=false;
  try{
   const attempt=await restoreAndRead(backup.id,{sourceTargetId:copyTargetId});
   refused=attempt.row.status!=='completed';
  }catch(error){refused=/did not authenticate|authenticat/i.test(String(error?.message));if(!refused)throw error;}
  assert.ok(refused,'A tampered copy is never restored');
  await put(original);
  record('A tampered S3 copy fails authentication and is refused for restore');
 }finally{
  const cleanupFailures=[];
  try{updateSiteStorage(siteId,{mainTargetId:null,copies:[]},'qa');}catch{cleanupFailures.push('site storage reset');}
  try{if(testBackupId){db.prepare('DELETE FROM backup_copies WHERE backup_id=?').run(testBackupId);db.prepare('DELETE FROM backups WHERE id=?').run(testBackupId);}}catch{cleanupFailures.push('test backup removal');}
  try{if(nextBackupId){await removeFile(db.prepare('SELECT path FROM backups WHERE id=?').get(nextBackupId).path);db.prepare('DELETE FROM backup_copies WHERE backup_id=?').run(nextBackupId);db.prepare('DELETE FROM backups WHERE id=?').run(nextBackupId);}}catch{cleanupFailures.push('second backup removal');}
  await stop();
  if(cleanupFailures.length)console.warn('Copies scenario cleanup incomplete: '+cleanupFailures.join(', '));
 }
}

export const HARDENED_FLAGS=['--read-only','--tmpfs','/tmp:size=16m,mode=1777','--cap-drop','ALL','--cap-add','CHOWN','--cap-add','FOWNER','--cap-add','DAC_OVERRIDE','--security-opt','no-new-privileges'];
export async function buildHardenedImage(run,host,base){
 await run('exec',host,'sh','-c',`printf 'FROM ${base}\\nRUN printf hardened-layer > /app/writable.txt\\n' | docker build -q -t docknest-hardened:local -`);
 return 'docknest-hardened:local';
}
export async function hardeningOf(run,host,id){
 const [c]=JSON.parse(await run('exec',host,'docker','inspect',id)),h=c.HostConfig;
 const caps=list=>(list||[]).map(cap=>cap.toUpperCase().replace(/^CAP_/,'')).sort();
 const option=value=>/^no-new-privileges([:=]true)?$/.test(value)?'no-new-privileges=true':value.replace(/^([a-z-]+):/,'$1=');
 const kernel=(await run('exec',host,'docker','exec',id,'sh','-c',"grep -E '^(CapEff|CapBnd|NoNewPrivs|Seccomp):' /proc/1/status")).split('\n').map(line=>line.replace(/\s+/g,' ').trim()).sort();
 return {readonly:h.ReadonlyRootfs,drop:caps(h.CapDrop),add:caps(h.CapAdd),securityOpt:(h.SecurityOpt||[]).map(option).sort(),tmpfs:Object.keys(h.Tmpfs||{}).sort(),privileged:h.Privileged,kernel};
}
export async function assertReadOnlyRoot(run,host,id){
 await assert.rejects(run('exec',host,'docker','exec',id,'sh','-c','touch /app/escape'),'the copy cannot write its root filesystem');
}

export async function runHardenedRestoreScenario({run,until,hosts,servers,db,record}){
 const {enqueueBackup,claimJob,executeJob,planRestore,enqueueRestore}=await import('../src/engine.js');
 const image=await buildHardenedImage(run,hosts[0],'docknest-fixture:local');
 await run('exec',hosts[0],'docker','run','-d','--name','hard-site',...HARDENED_FLAGS,'-v','hard-site-data:/site',image);
 let copyId=null;
 try{
  await until(async()=>(await run('exec',hosts[0],'docker','inspect','--format','{{.State.Health.Status}}','hard-site'))==='healthy','Hardened fixture is not healthy');
  const original=await hardeningOf(run,hosts[0],'hard-site');
  assert.equal(original.readonly,true);assert.deepEqual(original.drop,['ALL']);assert.deepEqual(original.securityOpt,['no-new-privileges=true']);
  const siteId=randomUUID(),cfg={containers:['hard-site'],stagingRoot:'/var/lib/docknest',exclusiveSourcesConfirmed:true,externalReferencesConfirmed:true,cleanShutdownConfirmed:true,shutdownProfile:'generic',maintenanceRequired:false,maintenance:{required:false}};
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId,servers[0].id,'hard-site',JSON.stringify(cfg),new Date().toISOString());
  const queued=enqueueBackup(siteId,'qa'),job=claimJob();assert.equal(job.id,queued.id);await executeJob(job);
  const done=db.prepare('SELECT status,error FROM jobs WHERE id=?').get(job.id);assert.equal(done.status,'completed',done.error);
  const backup=db.prepare('SELECT * FROM backups WHERE job_id=?').get(job.id);
  const plan=await planRestore(backup.id,{serverId:servers[1].id});assert.equal(plan.executable,true,JSON.stringify(plan.blockers));
  const restoreQueued=await enqueueRestore(backup.id,plan,'qa'),restoreJob=claimJob();assert.equal(restoreJob.id,restoreQueued.id);await executeJob(restoreJob);
  const row=db.prepare('SELECT * FROM jobs WHERE id=?').get(restoreJob.id);assert.equal(row.status,'completed',row.error);
  copyId=JSON.parse(row.details).result.containerId;
  assert.deepEqual(await hardeningOf(run,hosts[1],copyId),original,'the restored copy has the same read-only root, capabilities, security options and RAM folder');
  await assertReadOnlyRoot(run,hosts[1],copyId);
  assert.equal(await run('exec',hosts[1],'docker','exec',copyId,'cat','/app/writable.txt'),'hardened-layer');
  record('Hardened site restore: a container with a read-only root, a RAM folder, CapDrop ALL plus default capabilities and no-new-privileges restores to a copy whose docker inspect and /proc/1/status (CapEff, CapBnd, NoNewPrivs, Seccomp) match the original');
 }finally{
  if(copyId)await run('exec',hosts[1],'docker','rm','-f',copyId).catch(()=>{});
  await run('exec',hosts[0],'docker','rm','-f','hard-site').catch(()=>{});
 }
}
