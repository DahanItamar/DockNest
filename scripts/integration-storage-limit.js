import assert from 'node:assert/strict';
import { startS3Fixture } from './integration-s3.js';

const GiB=1024**3;

export async function runStorageLimitScenario({run,until,servers,db,record,siteId}){
 const {enqueueBackup,claimJob,executeJob,verifyEncrypted,planRestore}=await import('../src/engine.js');
 const {updateSiteStorage}=await import('../src/site-storage.js');
 const journal=await import('../src/artifact-journal.js');
 const {executeCopy,maintainCopies}=await import('../src/backup-copies.js');
 const {removeFile}=await import('../src/storage.js');
 const limits=await import('../src/storage-limit.js');
 const policy=db.prepare('SELECT * FROM policies WHERE site_id=?').get(siteId);
 const fixtures=[],made=[];
 const fixture=async(label,extra)=>{const started=await startS3Fixture({run,until,db,label,...extra});fixtures.push(started);return started;};
 const backup=async()=>{enqueueBackup(siteId,'qa');const job=claimJob();await executeJob(job);const done=db.prepare('SELECT status,error FROM jobs WHERE id=?').get(job.id);assert.equal(done.status,'completed',done.error);const row=db.prepare('SELECT * FROM backups WHERE job_id=?').get(job.id);made.push(row.id);return row;};
 const runCopies=async()=>{for(let copy;(copy=journal.claimCopy());)await executeCopy(copy,verifyEncrypted);};
 const copyOf=(backupId,targetId)=>db.prepare('SELECT * FROM backup_copies WHERE backup_id=? AND target_id=?').get(backupId,targetId);
 const exists=backupId=>Boolean(db.prepare('SELECT 1 FROM backups WHERE id=?').get(backupId));
 const setLimit=(targetId,bytes)=>db.prepare("INSERT INTO storage_target_limits(target_id,limit_bytes,state,updated_at) VALUES(?,?,'ok',?) ON CONFLICT(target_id) DO UPDATE SET limit_bytes=excluded.limit_bytes").run(targetId,bytes,new Date().toISOString());
 try{
  db.prepare("INSERT INTO policies(site_id,enabled,schedule,timezone,retention) VALUES(?,0,'0 3 * * *','UTC',50) ON CONFLICT(site_id) DO UPDATE SET retention=50").run(siteId);
  const main=await fixture('QA limit main'),spare=await fixture('QA limit copies');
  updateSiteStorage(siteId,{mainTargetId:main.targetId,copies:[{targetId:spare.targetId,retention:null}]},'qa');
  const old=await backup();await runCopies();
  const middle=await backup();await runCopies();
  const pinned=await backup();await runCopies();
  const newestCopied=await backup();await runCopies();
  const newest=await backup();
  db.prepare('DELETE FROM backup_copies WHERE backup_id=?').run(newest.id);
  for(const row of [old,middle,pinned,newestCopied])assert.equal(copyOf(row.id,spare.targetId)?.status,'verified');
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM backup_chain_links WHERE backup_id IN (${made.map(()=>'?').join(',')})`).get(...made).n,0,'This scenario uses full backups only');
  db.prepare('UPDATE backups SET pinned=1 WHERE id=?').run(pinned.id);
  db.prepare(`UPDATE backups SET size=? WHERE id IN (${made.map(()=>'?').join(',')})`).run(2*GiB,...made);

  const lowest=limits.planLimit(spare.targetId,GiB);
  assert.equal(lowest.canBeMet,false);
  assert.deepEqual(lowest.units.flatMap(unit=>unit.steps.map(step=>step.backupId)).sort(),[old.id,middle.id].sort(),'The pinned backup and the newest backup on this storage are never planned for removal');
  setLimit(spare.targetId,6*GiB);
  const spared=await limits.enforceLimit(spare.targetId);
  assert.deepEqual([spared.state,spared.removed],['ok',1]);
  assert.equal(copyOf(old.id,spare.targetId)?.status??'deleted','deleted');
  for(const row of [middle,pinned,newestCopied])assert.equal(await verifyEncrypted(copyOf(row.id,spare.targetId).path),row.checksum);
  assert.equal(exists(old.id),true,'Removing a copy keeps the main package');
  assert.equal(await verifyEncrypted(old.path),old.checksum);
  record('Space limit on S3 copy storage: the pinned backup and the newest backup with a copy on that storage are never planned, even though a newer backup has no copy there; the oldest copy is removed and verified-deleted while its main package stays');

  db.prepare('INSERT INTO storage_limit_operations VALUES(?,?,?,?)').run(newestCopied.id,main.targetId,spare.targetId,new Date().toISOString());
  await removeFile(newestCopied.path);
  db.prepare('INSERT INTO storage_limit_operations VALUES(?,?,?,?)').run(pinned.id,main.targetId,spare.targetId,new Date().toISOString());
  assert.deepEqual(await limits.recoverLimitOperations(),{completed:1,aborted:1});
  assert.equal(journal.mainRemoved(newestCopied.id),true,'A main removal interrupted after the file was deleted is completed on recovery');
  assert.equal(journal.packagePath(newestCopied),copyOf(newestCopied.id,spare.targetId).path);
  assert.equal(await verifyEncrypted(journal.packagePath(newestCopied)),newestCopied.checksum);
  const plan=await planRestore(newestCopied.id,{serverId:servers[1].id});
  assert.equal(plan.executable,true,JSON.stringify(plan.blockers));assert.equal(plan.source.role,'copy');
  assert.equal(journal.mainRemoved(pinned.id),false,'A main removal interrupted before the file was deleted is dropped');
  assert.equal(await verifyEncrypted(pinned.path),pinned.checksum);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM storage_limit_operations').get().n,0);
  record('Interrupted space limit main removals: one whose file was already gone is completed and restores from the S3 copy; one whose file is still there is dropped and the package stays');

  setLimit(main.targetId,4*GiB);
  const mained=await limits.enforceLimit(main.targetId);
  assert.deepEqual([mained.state,mained.removed],['ok',2]);
  assert.equal(exists(old.id),false,'The oldest backup, with no copy left, is removed in full');
  assert.equal(await journal.fileExists(old.path),false);
  assert.equal(journal.mainRemoved(middle.id),true,'A backup with a verified copy elsewhere only loses its main package');
  assert.equal(await journal.fileExists(middle.path),false);
  assert.equal(await verifyEncrypted(copyOf(middle.id,spare.targetId).path),middle.checksum);
  for(const row of [pinned,newest])assert.equal(await verifyEncrypted(row.path),row.checksum);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM retention_deferrals WHERE backup_id IN (${made.map(()=>'?').join(',')})`).get(...made).n,0);
  record('Space limit on S3 main storage: the oldest backup with no copy is deleted in full, the next one keeps only its verified S3 copy, and the pinned and newest packages stay intact');

  db.prepare('DELETE FROM storage_target_limits').run();
  const locked=await fixture('QA limit locked',{objectLock:{mode:'GOVERNANCE',days:1}});
  updateSiteStorage(siteId,{mainTargetId:locked.targetId,copies:[]},'qa');
  const kept=await backup(),later=await backup();
  db.prepare('UPDATE backups SET size=? WHERE id IN (?,?)').run(2*GiB,kept.id,later.id);
  setLimit(locked.targetId,3*GiB);
  assert.equal(limits.planLimit(locked.targetId).canBeMet,true);
  const refused=await limits.enforceLimit(locked.targetId);
  assert.deepEqual([refused.state,refused.reason,refused.removed],['unmet','refused',0]);
  db.prepare('DELETE FROM storage_target_limits WHERE target_id=?').run(locked.targetId);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM retention_deferrals WHERE backup_id=?').get(kept.id).n,0,'A refused limit delete leaves nothing to retry later');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM retention_operations WHERE backup_id=?').get(kept.id).n,0);
  await journal.reconcileArtifacts(verifyEncrypted);
  await maintainCopies(Date.now()+30*86400000,verifyEncrypted);
  assert.equal(exists(kept.id),true,'Nothing deletes the backup later once the limit is removed');
  assert.equal(await verifyEncrypted(kept.path),kept.checksum);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='storage.limit_unmet' AND target=?").get(locked.targetId).n,1);
  record('Space limit on an S3 bucket with Object Lock: the storage refuses the delete, the limit is marked not met once, and after the limit is removed no later maintenance deletes the backup');
 }finally{
  db.prepare('DELETE FROM storage_target_limits').run();
  try{updateSiteStorage(siteId,{mainTargetId:null,copies:[]},'qa');}catch{}
  for(const backupId of made){db.prepare('DELETE FROM backup_copies WHERE backup_id=?').run(backupId);db.prepare('DELETE FROM backup_main_removed WHERE backup_id=?').run(backupId);db.prepare('DELETE FROM backups WHERE id=?').run(backupId);}
  if(policy)db.prepare('UPDATE policies SET retention=? WHERE site_id=?').run(policy.retention,siteId);else db.prepare('DELETE FROM policies WHERE site_id=?').run(siteId);
  for(const started of fixtures)await started.stop();
 }
}
