import { db,transaction,audit } from './db.js';
import path from 'node:path';
import { statFile,renameFile,removeFile,syncFile,keptByStorage,KEPT_UNTIL_RETEST,targetOptions,isRemoteFile,parseRemote,managedRootReachable } from './storage.js';
import { notVisibleOnProvider } from './storage/rclone-errors.js';
import { hiddenByClientChange } from './storage/rclone-state.js';
import { COPY_DAMAGED_ERROR,PACKAGE_CHECK_METHOD } from './migrations.js';
import { recordVerification } from './recovery-evidence.js';
import { deploymentHeld } from './deployment-hold.js';
import { siteCopyTargets,effectiveRetention,sameLocation,copyPathFor,targetIdOfPath,targetSummary,locationOf,diskAliases } from './site-storage.js';
import { recordChainLink,hasDependents,dependentsOf } from './incremental.js';
const now=()=>new Date().toISOString();
const missing=error=>error.code==='ENOENT'||error.code===2;
export async function fileExists(file){try{await statFile(file);return true;}catch(error){if(missing(error))return false;throw error;}}
export function preparePublication({backupId,jobId,siteId,temporary,published,manifest,capturedAt}){
 db.prepare("INSERT INTO artifact_operations VALUES(?,?,?,?,?,'prepared',?,NULL,NULL,?,?)").run(backupId,jobId,siteId,temporary,published,JSON.stringify({manifest,capturedAt}),now(),now());
}
export function completePreparedMetadata(backupId,manifest,capturedAt){
 if(!manifest?.complete)throw new Error('Complete capture metadata required');
 const changed=db.prepare("UPDATE artifact_operations SET metadata=?,updated_at=? WHERE backup_id=? AND state='prepared'").run(JSON.stringify({manifest,capturedAt}),now(),backupId);
 if(changed.changes!==1)throw new Error('Prepared publication journal required');
}
export function authenticatePublication(backupId,checksum,size){
 if(!/^[a-f0-9]{64}$/.test(checksum)||!Number.isSafeInteger(size)||size<32)throw new Error('Invalid authenticated artifact evidence');
 const operation=db.prepare('SELECT metadata FROM artifact_operations WHERE backup_id=?').get(backupId);
 const manifest=operation&&JSON.parse(operation.metadata).manifest;
 if(manifest?.deliveryMode==='direct'&&!manifest.complete)throw new Error('Direct capture must complete and recover before publication');
 const row=db.prepare("UPDATE artifact_operations SET state='authenticated',checksum=?,size=?,updated_at=? WHERE backup_id=? AND state='prepared'").run(checksum,size,now(),backupId);
 if(!row.changes)throw new Error('Publication journal does not match capture');
}
export function finalizePublication(backupId,{ownedDetails}={}){
 return transaction(()=>{
  const operation=db.prepare('SELECT * FROM artifact_operations WHERE backup_id=?').get(backupId);
  if(!operation||!['authenticated','completed'].includes(operation.state))throw new Error('Authenticated publication journal required');
  if(operation.state==='completed')return false;
  const metadata=JSON.parse(operation.metadata);
  if(metadata.manifest?.deliveryMode==='direct'&&!metadata.manifest.complete)throw new Error('Incomplete direct capture cannot be published');
  db.prepare('INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,pinned,verified,created_at) VALUES(?,?,?,?,?,?,?,?,0,1,?)').run(backupId,operation.site_id,operation.job_id,metadata.capturedAt,operation.published,operation.size,operation.checksum,JSON.stringify(metadata.manifest),now());
  recordChainLink(backupId,metadata.manifest);
  recordVerification(backupId,'integrity',{status:'passed',method:'full AES-256-GCM authentication and SHA256'},operation.job_id);
  recordVerification(backupId,'consistency',metadata.manifest.consistency||{status:'not-tested'},operation.job_id);
  db.prepare("UPDATE artifact_operations SET state='completed',updated_at=? WHERE backup_id=?").run(now(),backupId);
  scheduleCopies(backupId,operation.site_id,operation.published);
  return db.prepare("UPDATE jobs SET status='completed',stage='completed',finished_at=?,error=NULL,details=? WHERE id=? AND status='running'").run(now(),JSON.stringify(ownedDetails||{backupId,downtimeSeconds:metadata.manifest.downtimeSeconds}),operation.job_id).changes===1;
 });
}
const storageCheckReading=backupId=>Boolean(db.prepare("SELECT 1 FROM storage_check_items WHERE backup_id=? AND state='checking'").get(backupId));
export function deletionBlocked(backupId,{ignoreDependents=false}={}){
 return Boolean(db.prepare('SELECT id FROM backups WHERE id=? AND pinned=1').get(backupId)
  ||(!ignoreDependents&&hasDependents(backupId))
  ||db.prepare("SELECT id FROM restores WHERE backup_id=? AND status IN ('queued','running','recovery_required')").get(backupId)
  ||db.prepare('SELECT id FROM downloads WHERE backup_id=? AND expires_at>?').get(backupId,Date.now())
  ||db.prepare("SELECT id FROM jobs WHERE type='scrub' AND status IN ('queued','running','recovery_required') AND json_extract(details,'$.backupId')=?").get(backupId)
  ||db.prepare("SELECT 1 FROM backup_copies WHERE backup_id=? AND status='copying'").get(backupId)
  ||storageCheckReading(backupId)
  ||db.prepare("SELECT id FROM restore_tests WHERE backup_id=? AND (result IS NULL OR cleanup IN ('pending','failed'))").get(backupId)
  ||db.prepare("SELECT b.id FROM backups b WHERE b.verified=1 AND b.site_id=(SELECT site_id FROM backups WHERE id=?) AND EXISTS(SELECT 1 FROM backup_verification_history v WHERE v.backup_id=b.id AND v.kind='application' AND v.status='passed') ORDER BY b.captured_at DESC,b.id DESC LIMIT 1").get(backupId)?.id===backupId
  ||db.prepare("SELECT b.id FROM backups b WHERE b.verified=1 AND b.site_id=(SELECT site_id FROM backups WHERE id=?) AND EXISTS(SELECT 1 FROM backup_verifications v WHERE v.backup_id=b.id AND v.kind='application' AND v.status='passed') ORDER BY b.captured_at DESC,b.id DESC LIMIT 1").get(backupId)?.id===backupId);
}
export function readLeaseHeld(backupId){
 return Boolean(db.prepare("SELECT id FROM restores WHERE backup_id=? AND status IN ('queued','running','recovery_required')").get(backupId)
  ||db.prepare('SELECT id FROM downloads WHERE backup_id=? AND expires_at>?').get(backupId,Date.now())
  ||db.prepare("SELECT id FROM jobs WHERE type='scrub' AND status IN ('queued','running','recovery_required') AND json_extract(details,'$.backupId')=?").get(backupId)
  ||db.prepare("SELECT id FROM restore_tests WHERE backup_id=? AND (result IS NULL OR cleanup IN ('pending','failed'))").get(backupId)
  ||db.prepare("SELECT 1 FROM backup_copies WHERE backup_id=? AND status='copying'").get(backupId)
  ||storageCheckReading(backupId));
}
export function claimDeletion(backupId){
 return transaction(()=>{if(deletionBlocked(backupId))return false;return db.prepare("INSERT OR IGNORE INTO retention_operations VALUES(?,'pending',?)").run(backupId,now()).changes===1;});
}
export function deferDeletion(backupId,retainUntil=null,at=Date.now()){
 const until=Date.parse(retainUntil),retryAfter=Number.isFinite(until)&&until>at?until:at+86400000;
 transaction(()=>{
  const previous=db.prepare('SELECT retain_until FROM retention_deferrals WHERE backup_id=?').get(backupId);
  db.prepare('DELETE FROM retention_operations WHERE backup_id=?').run(backupId);
  db.prepare('INSERT INTO retention_deferrals VALUES(?,?,?,?) ON CONFLICT(backup_id) DO UPDATE SET retry_after=excluded.retry_after,retain_until=excluded.retain_until').run(backupId,retryAfter,retainUntil||null,at);
  if(!previous||previous.retain_until!==(retainUntil||null))audit('worker','retention.deferred',backupId,{retainUntil:retainUntil||null});
 });
}
export function keepForStorage(backupId,at=Date.now()){
 transaction(()=>{
  db.prepare('DELETE FROM retention_operations WHERE backup_id=?').run(backupId);
  const changed=db.prepare('INSERT INTO retention_deferrals VALUES(?,?,NULL,?) ON CONFLICT(backup_id) DO UPDATE SET retry_after=excluded.retry_after,retain_until=NULL WHERE retry_after<>excluded.retry_after').run(backupId,KEPT_UNTIL_RETEST,at).changes;
  if(changed)audit('worker','retention.kept_by_storage',backupId,{});
 });
}
export function abandonDeletion(backupId){
 transaction(()=>{db.prepare('DELETE FROM retention_operations WHERE backup_id=?').run(backupId);db.prepare('DELETE FROM retention_deferrals WHERE backup_id=?').run(backupId);});
}
export const deletionDeferred=(backupId,at=Date.now())=>Boolean(db.prepare('SELECT 1 FROM retention_deferrals WHERE backup_id=? AND retry_after>?').get(backupId,at));
export async function finishDeletion(backupId){
 const backup=db.prepare('SELECT * FROM backups WHERE id=?').get(backupId);if(!backup)return;
 if(deletionBlocked(backupId)){db.prepare('DELETE FROM retention_operations WHERE backup_id=?').run(backupId);return;}
 const keptRows=keptCopies(backupId),kept=new Set(keptRows.map(copy=>copy.target_id));
 try{if(await fileExists(backup.path)&&!await sharesMainFile(keptRows,backup.path))await removeFile(backup.path);}
 catch(error){
  if(keptByStorage(error)){keepForStorage(backupId);return {deferred:true,kept:true};}
  if(error?.code!=='EOBJECTLOCKED')throw error;deferDeletion(backupId,error.retainUntil);return {deferred:true};
 }
 const verified=db.prepare("SELECT target_id FROM backup_copies WHERE backup_id=? AND status='verified' AND (delete_state IS NULL OR delete_state='deferred') ORDER BY delete_state IS NOT NULL,verified_at DESC,target_id LIMIT 1").get(backupId);
 if(verified)markMainRemoved(backup,verified.target_id);
 for(const copy of liveCopies(backupId)){
  if(kept.has(copy.target_id))continue;
  if(!(await deleteCopyFiles(copy)).deferred)markCopyDeleted(copy);
 }
 if(db.prepare("SELECT 1 FROM backup_copies WHERE backup_id=? AND status='verified'").get(backupId))return {mainRemoved:true};
 transaction(()=>dropBackupRow(backupId));
}
function dropBackupRow(backupId){
 db.prepare('DELETE FROM downloads WHERE backup_id=? AND expires_at<=?').run(backupId,Date.now());
 db.prepare('DELETE FROM backups WHERE id=?').run(backupId);
 db.prepare('DELETE FROM backup_main_removed WHERE backup_id=?').run(backupId);
 db.prepare("UPDATE backup_copies SET status='deleted',delete_state=NULL,next_attempt_at=NULL,file_owned=0,delete_problem=NULL,delete_retry_at=NULL,updated_at=? WHERE backup_id=? AND status<>'deleted'").run(now(),backupId);
}
const lostFilesBusy=()=>Object.assign(new Error('A restore, download or job is using files on this destination. Try again when it finishes.'),{status:409,publicCode:'lost_files_busy'});
export function forgetLostFiles(targetId,prefix,actor){
 return transaction(()=>{
  const main=db.prepare('SELECT * FROM backups WHERE path LIKE ? AND id NOT IN (SELECT backup_id FROM backup_main_removed)').all(prefix+'%');
  const copies=db.prepare("SELECT backup_id FROM backup_copies WHERE target_id=? AND status<>'deleted'").all(targetId).map(row=>row.backup_id);
  const kits=db.prepare('SELECT id,status FROM manager_backups WHERE target_id=?').all(targetId);
  if([...main.map(backup=>backup.id),...copies].some(readLeaseHeld)||kits.some(kit=>['queued','running'].includes(kit.status))||db.prepare('SELECT 1 FROM manager_backup_downloads d JOIN manager_backups m ON m.id=d.backup_id WHERE m.target_id=? AND d.expires_at>?').get(targetId,Date.now()))throw lostFilesBusy();
  const elsewhere=db.prepare("SELECT target_id FROM backup_copies WHERE backup_id=? AND target_id<>? AND status='verified' ORDER BY verified_at DESC,target_id LIMIT 1");
  const onLost=new Set(main.map(backup=>backup.id)),parentOf=db.prepare('SELECT parent_id FROM backup_chain_links WHERE backup_id=?'),decided=new Map();
  const usable=backupId=>{
   if(decided.has(backupId))return decided.get(backupId);
   decided.set(backupId,false);
   const reachable=Boolean(elsewhere.get(backupId,targetId))||(!onLost.has(backupId)&&Boolean(db.prepare('SELECT 1 FROM backups WHERE id=? AND id NOT IN (SELECT backup_id FROM backup_main_removed)').get(backupId)));
   const parent=parentOf.get(backupId)?.parent_id,value=reachable&&(!parent||usable(parent));
   decided.set(backupId,value);
   return value;
  };
  const keep=new Set(main.filter(backup=>usable(backup.id)).map(backup=>backup.id));
  let kept=0,dropped=0;
  for(const backup of main){
   if(keep.has(backup.id)){
    db.prepare('INSERT INTO backup_main_removed(backup_id,original_path,removed_at) VALUES(?,?,?) ON CONFLICT(backup_id) DO NOTHING').run(backup.id,backup.path,now());
    db.prepare('DELETE FROM retention_operations WHERE backup_id=?').run(backup.id);
    db.prepare('DELETE FROM retention_deferrals WHERE backup_id=?').run(backup.id);
    kept++;
   }else{dropBackupRow(backup.id);dropped++;}
  }
  const cancelled=new Map();
  for(const backupId of keep)for(const copy of db.prepare("SELECT target_id FROM backup_copies WHERE backup_id=? AND target_id<>? AND status='verified' AND delete_state IS NOT NULL").all(backupId,targetId)){
   db.prepare('UPDATE backup_copies SET delete_state=NULL,delete_after=NULL,delete_problem=NULL,delete_waiting_for=NULL,delete_retry_at=NULL,updated_at=? WHERE backup_id=? AND target_id=?').run(now(),backupId,copy.target_id);
   cancelled.set(copy.target_id,(cancelled.get(copy.target_id)??0)+1);
  }
  const copiesKept=[...cancelled].map(([id,backups])=>{const name=targetSummary(id)?.name??'Removed destination',one=backups===1;return {targetId:id,targetName:name,backups,message:`Kept ${one?'the copy':backups+' copies'} on "${name}" that ${one?'was':'were'} being deleted, because ${one?'its main backup is':'their main backups are'} gone and ${one?'it':'they'} can only be restored from copies now.`};});
  const forgottenAt=now(),forgottenCopies=db.prepare("UPDATE backup_copies SET status='deleted',delete_state=NULL,next_attempt_at=NULL,file_owned=0,delete_problem=NULL,delete_retry_at=NULL,updated_at=? WHERE target_id=? AND status<>'deleted'").run(forgottenAt,targetId).changes;
  for(const backupId of copies)failStranded(backupId,{runId:'copies-'+forgottenAt,origin:'the removal of a copy'});
  for(const backupId of copies)if(db.prepare("SELECT 1 FROM backups WHERE id=? AND id IN (SELECT backup_id FROM backup_main_removed) AND NOT EXISTS(SELECT 1 FROM backup_copies WHERE backup_id=backups.id AND status='verified')").get(backupId)){dropBackupRow(backupId);dropped++;}
  const recoveryKits=db.prepare('DELETE FROM manager_backup_copies WHERE target_id=?').run(targetId).changes+db.prepare("DELETE FROM manager_backups WHERE target_id=? AND status IN ('completed','failed')").run(targetId).changes;
  const result={backupsRemoved:dropped,backupsKeptByCopy:kept,copiesRemoved:forgottenCopies,recoveryKitsRemoved:recoveryKits,...(copiesKept.length?{copiesKept}:{})};
  audit(actor,'storage.lost_files_forgotten',targetId,result);
  return result;
 });
}
function markMainRemoved(backup,keptOn){
 transaction(()=>{
  db.prepare('INSERT INTO backup_main_removed(backup_id,original_path,removed_at) VALUES(?,?,?) ON CONFLICT(backup_id) DO NOTHING').run(backup.id,backup.path,now());
  db.prepare('DELETE FROM retention_operations WHERE backup_id=?').run(backup.id);
  db.prepare('DELETE FROM retention_deferrals WHERE backup_id=?').run(backup.id);
  audit('worker','backup.main_removed',backup.id,{keptOn});
 });
}
export async function removeMainPackage(backupId,keptOn){
 const backup=db.prepare('SELECT * FROM backups WHERE id=?').get(backupId),kept=db.prepare("SELECT path FROM backup_copies WHERE backup_id=? AND target_id=? AND status='verified' AND delete_state IS NULL").get(backupId,keptOn);
 if(!backup||mainRemoved(backupId)||!kept)return {removed:false};
 const sizes=[];
 for(const file of [backup.path,kept.path]){try{sizes.push(Number((await statFile(file)).size));}catch(error){return missing(error)?{removed:false,mismatch:true}:{removed:false};}}
 if(sizes[0]!==sizes[1]||await sharesMainFile([{backup_id:backupId,target_id:keptOn,path:kept.path}],backup.path))return {removed:false,mismatch:true};
 if(db.prepare('INSERT OR IGNORE INTO storage_limit_operations VALUES(?,?,?,?)').run(backupId,targetIdOfPath(backup.path),keptOn,now()).changes!==1)return {removed:false};
 try{if(await fileExists(backup.path))await removeFile(backup.path);}
 catch(error){db.prepare('DELETE FROM storage_limit_operations WHERE backup_id=?').run(backupId);if(keptByStorage(error)||error?.code==='EOBJECTLOCKED')return {removed:false,refused:true};throw error;}
 markMainRemoved(backup,keptOn);
 db.prepare('DELETE FROM storage_limit_operations WHERE backup_id=?').run(backupId);
 return {removed:true};
}
export async function recoverMainRemovals(){
 const result={completed:0,aborted:0};
 for(const operation of db.prepare('SELECT * FROM storage_limit_operations').all()){
  const backup=db.prepare('SELECT * FROM backups WHERE id=?').get(operation.backup_id);
  if(backup&&!mainRemoved(backup.id)&&!await fileExists(backup.path)){markMainRemoved(backup,operation.kept_on);result.completed++;}else result.aborted++;
  db.prepare('DELETE FROM storage_limit_operations WHERE backup_id=?').run(operation.backup_id);
 }
 return result;
}
export const mainRemoved=backupId=>Boolean(db.prepare('SELECT 1 FROM backup_main_removed WHERE backup_id=?').get(backupId));
export function packagePath(backup){
 if(!mainRemoved(backup.id))return backup.path;
 const copy=db.prepare("SELECT path FROM backup_copies WHERE backup_id=? AND status='verified' AND (delete_state IS NULL OR delete_state='deferred') ORDER BY delete_state IS NOT NULL,verified_at DESC,target_id LIMIT 1").get(backup.id);
 return copy?.path??backup.path;
}
export const verifiedCopies=backupId=>db.prepare("SELECT target_id,path,delete_state FROM backup_copies WHERE backup_id=? AND status='verified' ORDER BY delete_state IS NOT NULL,verified_at DESC,target_id").all(backupId);
export const goodPath=backup=>backup.verified===1&&!mainRemoved(backup.id)?backup.path:verifiedCopies(backup.id)[0]?.path??null;

export const COPY_RETRY_MS=Object.freeze([5*60_000,30*60_000,2*3600_000]),COPY_RETRY_EVERY_MS=6*3600_000,COPY_GIVE_UP_MS=7*86400_000;
export const COPY_ERRORS=Object.freeze({
 unreachable:'Could not reach the copy destination or write to it.',
 space:'Not enough free space on the copy destination.',
 conflict:'A different file already exists where the copy goes. DockNest never overwrites it.',
 checksum:'The copied file did not match the backup and was discarded.',
 source:'The main copy could not be read.',
 destination_missing:'The copy destination was removed.',
 same_destination:'The copy destination is the same place as the main copy.',
 damaged:COPY_DAMAGED_ERROR,
 missing:'The storage check could not find this copy on the destination. Retry copies it again.',
});
export function copyRetryPlan(attempts,firstFailedAt,at=Date.now()){
 if(at-firstFailedAt>=COPY_GIVE_UP_MS)return {status:'gave_up',nextAttemptAt:null};
 const delay=COPY_RETRY_MS[attempts-1]??COPY_RETRY_EVERY_MS;
 return {status:'failed',nextAttemptAt:Math.min(at+delay,firstFailedAt+COPY_GIVE_UP_MS)};
}
export function scheduleCopies(backupId,siteId,mainPath){
 const site=db.prepare('SELECT id,name,server_id FROM sites WHERE id=?').get(siteId),server=site&&db.prepare('SELECT id,name FROM servers WHERE id=?').get(site.server_id);
 if(!server)return 0;
 const mainTarget=targetIdOfPath(mainPath);let count=0;
 for(const {target_id:targetId} of siteCopyTargets(siteId)){
  let copyPath=null,reason=null;
  if(sameLocation(targetId,mainTarget))reason='same_destination';
  else try{copyPath=copyPathFor(targetId,server,site,mainPath);}catch{reason='destination_missing';}
  if(reason){audit('worker','backup.copy_skipped',backupId,{targetId,reason});continue;}
  count+=db.prepare("INSERT OR IGNORE INTO backup_copies(backup_id,target_id,path,status,attempts,created_at,updated_at) VALUES(?,?,?,'pending',0,?,?)").run(backupId,targetId,copyPath,now(),now()).changes;
  count+=scheduleAncestorCopies(backupId,targetId,server,site);
 }
 return count;
}
function scheduleAncestorCopies(backupId,targetId,server,site){
 let count=0;
 for(let link=db.prepare('SELECT parent_id FROM backup_chain_links WHERE backup_id=?').get(backupId),steps=0;link?.parent_id&&steps<31;steps++){
  const parent=db.prepare('SELECT id,path FROM backups WHERE id=?').get(link.parent_id);if(!parent)break;
  let copyPath;try{copyPath=copyPathFor(targetId,server,site,parent.path);}catch{break;}
  count+=db.prepare("INSERT OR IGNORE INTO backup_copies(backup_id,target_id,path,status,attempts,created_at,updated_at) VALUES(?,?,?,'pending',0,?,?)").run(parent.id,targetId,copyPath,now(),now()).changes;
  count+=db.prepare("UPDATE backup_copies SET status='pending',attempts=0,first_failed_at=NULL,next_attempt_at=NULL,delete_state=NULL,delete_after=NULL,delete_problem=NULL,delete_retry_at=NULL,updated_at=? WHERE backup_id=? AND target_id=? AND status IN ('deleted','gave_up')").run(now(),parent.id,targetId).changes;
  link=db.prepare('SELECT parent_id FROM backup_chain_links WHERE backup_id=?').get(parent.id);
 }
 return count;
}
export function claimCopy(at=Date.now()){
 return transaction(()=>{
  if(deploymentHeld(db))return null;
  const copy=db.prepare(`SELECT c.*,b.checksum,b.size,b.path AS source,b.site_id FROM backup_copies c JOIN backups b ON b.id=c.backup_id
   WHERE c.status IN ('pending','failed') AND c.delete_state IS NULL AND (c.next_attempt_at IS NULL OR c.next_attempt_at<=?)
   AND NOT EXISTS(SELECT 1 FROM retention_operations r WHERE r.backup_id=c.backup_id)
   AND EXISTS(SELECT 1 FROM site_storage_copies l WHERE l.site_id=b.site_id AND l.target_id=c.target_id)
   AND NOT EXISTS(SELECT 1 FROM backup_chain_links k WHERE k.backup_id=c.backup_id AND k.parent_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM backup_copies p WHERE p.backup_id=k.parent_id AND p.target_id=c.target_id AND p.status='verified'))
   ORDER BY b.captured_at,b.id,c.created_at,c.target_id LIMIT 1`).get(at);
  if(!copy)return null;
  if(db.prepare("UPDATE backup_copies SET status='copying',updated_at=? WHERE backup_id=? AND target_id=? AND status=?").run(now(),copy.backup_id,copy.target_id,copy.status).changes!==1)return null;
  return {...copy,source:packagePath({id:copy.backup_id,path:copy.source}),status:'copying'};
 });
}
const targetNameOf=targetId=>targetSummary(targetId)?.name??'Removed destination';
export function completeCopy(copy,{adopted=false}={}){
 return transaction(()=>{
  const row=db.prepare("SELECT c.alerted,b.site_id FROM backup_copies c JOIN backups b ON b.id=c.backup_id WHERE c.backup_id=? AND c.target_id=? AND c.status='copying'").get(copy.backup_id,copy.target_id);
  if(!row)return false;
  db.prepare("UPDATE backup_copies SET status='verified',verified_at=?,last_error=NULL,next_attempt_at=NULL,alerted=0,file_owned=1,damaged_file=0,updated_at=? WHERE backup_id=? AND target_id=?").run(now(),now(),copy.backup_id,copy.target_id);
  const detail={siteId:row.site_id,targetId:copy.target_id,targetName:targetNameOf(copy.target_id)};
  audit('worker','backup.copy_verified',copy.backup_id,{...detail,...(adopted?{adopted:true}:{})});
  if(row.alerted)audit('worker','backup.copy_recovered',copy.backup_id,detail);
  return true;
 });
}
export function failCopy(copy,code,at=Date.now()){
 const reason=Object.hasOwn(COPY_ERRORS,code)?code:'unreachable';
 return transaction(()=>{
  const row=db.prepare("SELECT c.*,b.site_id FROM backup_copies c JOIN backups b ON b.id=c.backup_id WHERE c.backup_id=? AND c.target_id=? AND c.status='copying'").get(copy.backup_id,copy.target_id);
  if(!row)return null;
  const attempts=row.attempts+1,first=row.first_failed_at??at,plan=copyRetryPlan(attempts,first,at),losesFile=['conflict','same_destination'].includes(reason)?1:0;
  db.prepare("UPDATE backup_copies SET status=?,attempts=?,first_failed_at=?,next_attempt_at=?,last_error=?,alerted=1,file_owned=CASE WHEN ? THEN 0 ELSE file_owned END,damaged_file=CASE WHEN ? THEN 0 ELSE damaged_file END,updated_at=? WHERE backup_id=? AND target_id=?").run(plan.status,attempts,first,plan.nextAttemptAt,COPY_ERRORS[reason],losesFile,losesFile,now(),copy.backup_id,copy.target_id);
  const detail={siteId:row.site_id,targetId:copy.target_id,targetName:targetNameOf(copy.target_id),reason,attempts};
  if(!row.alerted)audit('worker','backup.copy_failed',copy.backup_id,detail);
  if(plan.status==='gave_up')audit('worker','backup.copy_gave_up',copy.backup_id,detail);
  return plan;
 });
}
export function yieldCopy(copy,at=Date.now()){
 const changed=db.prepare("UPDATE backup_copies SET status=CASE WHEN attempts>0 THEN 'failed' ELSE 'pending' END,next_attempt_at=?,updated_at=? WHERE backup_id=? AND target_id=? AND status='copying'").run(at,now(),copy.backup_id,copy.target_id).changes;
 if(changed)audit('worker','backup.copy_yielded',copy.backup_id,{targetId:copy.target_id});
 return changed===1;
}
export function retryCopy(backupId,targetId,at=Date.now()){
 return transaction(()=>{
  const row=db.prepare('SELECT status,delete_state FROM backup_copies WHERE backup_id=? AND target_id=?').get(backupId,targetId);
  if(!row||row.status==='deleted')return {found:false};
  if(['verified','copying'].includes(row.status)||row.delete_state)return {found:true,refused:row.delete_state?'deleting':row.status};
  db.prepare("UPDATE backup_copies SET status='pending',attempts=0,first_failed_at=NULL,next_attempt_at=?,updated_at=? WHERE backup_id=? AND target_id=?").run(at,now(),backupId,targetId);
  for(let link=db.prepare('SELECT parent_id FROM backup_chain_links WHERE backup_id=?').get(backupId),steps=0;link?.parent_id&&steps<31;steps++){
   db.prepare("UPDATE backup_copies SET status='pending',attempts=0,first_failed_at=NULL,next_attempt_at=?,updated_at=? WHERE backup_id=? AND target_id=? AND status IN ('failed','gave_up') AND delete_state IS NULL").run(at,now(),link.parent_id,targetId);
   link=db.prepare('SELECT parent_id FROM backup_chain_links WHERE backup_id=?').get(link.parent_id);
  }
  audit('worker','backup.copy_retry',backupId,{targetId});
  return {found:true,nextAttemptAt:at};
 });
}
export async function authenticateCopyFile(file,copy,verify){
 if((await statFile(file)).size!==copy.size)return false;
 try{return await verify(file)===copy.checksum;}catch{return false;}
}
export async function recoverInterruptedCopies(verify){
 const result={adopted:0,retried:0,failed:0};
 if(deploymentHeld(db))return {...result,held:true};
 for(const copy of db.prepare("SELECT c.*,b.checksum,b.size,b.site_id FROM backup_copies c JOIN backups b ON b.id=c.backup_id WHERE c.status='copying'").all()){
  try{
   const temporary=copy.path+'.partial';
   if(copyPathProblem(copy)){failCopy(copy,'conflict');result.failed++;continue;}
   if(renames(copy.path)&&await settleDeleting(copy)){failCopy(copy,'same_destination');result.failed++;continue;}
   if(await fileExists(copy.path)){
    if(await copyIsMainFile(copy)){failCopy(copy,'same_destination');result.failed++;continue;}
    if(!await authenticateCopyFile(copy.path,copy,verify)){failCopy(copy,'conflict');result.failed++;continue;}
    await removeCopyFiles(copy,{partialOnly:true});
    completeCopy(copy,{adopted:true});result.adopted++;continue;
   }
   if(await fileExists(temporary)){
    if(await authenticateCopyFile(temporary,copy,verify)){await renameFile(temporary,copy.path);await syncFile(copy.path);completeCopy(copy,{adopted:true});result.adopted++;continue;}
    await removeFile(temporary).catch(error=>{if(!keptByStorage(error))throw error;});
   }
   db.prepare("UPDATE backup_copies SET status='pending',next_attempt_at=?,updated_at=? WHERE backup_id=? AND target_id=? AND status='copying'").run(Date.now(),now(),copy.backup_id,copy.target_id);
   audit('worker','backup.copy_resumed',copy.backup_id,{targetId:copy.target_id});result.retried++;
  }catch{failCopy(copy,'unreachable');result.failed++;}
 }
 return result;
}
export function keptCopies(backupId){
 const backup=db.prepare('SELECT id,site_id,captured_at FROM backups WHERE id=?').get(backupId);if(!backup)return [];
 const counts=new Map(siteCopyTargets(backup.site_id).map(row=>[row.target_id,effectiveRetention(backup.site_id,row.retention)]));
 return db.prepare("SELECT * FROM backup_copies WHERE backup_id=? AND status='verified' AND delete_state IS NULL ORDER BY verified_at DESC,target_id").all(backupId).filter(copy=>{
  const count=counts.get(copy.target_id)??effectiveRetention(backup.site_id,null);
  const newer=db.prepare("SELECT COUNT(*) AS n FROM backup_copies c JOIN backups b ON b.id=c.backup_id WHERE c.target_id=? AND c.status='verified' AND c.delete_state IS NULL AND b.site_id=? AND b.pinned=0 AND (b.captured_at>? OR (b.captured_at=? AND b.id>?))").get(copy.target_id,backup.site_id,backup.captured_at,backup.captured_at,backup.id).n;
  return newer<count;
 });
}
export const liveCopies=backupId=>db.prepare("SELECT * FROM backup_copies WHERE backup_id=? AND status<>'deleted' ORDER BY target_id").all(backupId);
async function removeIfPresent(file){try{await removeFile(file);}catch(error){if(!missing(error))throw error;}}
const STORED_PATH=/^([a-z0-9]+):[^:/]*:(.*)$/s;
const storedValue=file=>{const match=STORED_PATH.exec(String(file??''));return match?{mode:match[1],raw:match[2],value:path.posix.resolve('/',match[2])}:null;};
const samePlace=(first,second)=>{if(first===second)return true;const a=locationOf(first),b=locationOf(second);return Boolean(a&&b&&a.kind!=='disk'&&a.kind===b.kind&&a.place===b.place);};
function mainBackupAt(targetId,stored){
 const find=db.prepare('SELECT 1 FROM backups WHERE path=?');
 if(stored.mode==='folder'&&diskAliases(targetId,stored.value).some(file=>find.get(file)))return true;
 const places=['env',...db.prepare('SELECT id FROM storage_targets').all().map(row=>row.id)].filter(id=>samePlace(id,targetId));
 return places.some(id=>find.get(`${stored.mode}:${id}:${stored.value}`));
}
export function copyPathProblem(copy){
 const stored=storedValue(copy.path);
 if(db.prepare('SELECT 1 FROM backups WHERE path=?').get(String(copy.path))||(stored&&mainBackupAt(copy.target_id,stored)))return 'main_path';
 if(!stored||targetIdOfPath(copy.path)!==copy.target_id)return 'other_destination';
 let options;
 try{options=targetOptions(copy.target_id);}catch{throw Object.assign(new Error('The copy destination settings are missing.'),{code:'DESTINATION_UNAVAILABLE'});}
 if(stored.mode!==options.mode)return 'other_destination';
 const root=options.root==='/'?'':String(options.root??'').replace(/\/+$/,'');
 if(/[\u0000-\u001f\u007f\\]/.test(stored.raw)||!stored.value.startsWith(root+'/'))return 'outside_destination';
 return null;
}
export const copyFileOwned=copy=>copy.status==='verified'||(copy.file_owned===1&&copy.last_error!==COPY_ERRORS.conflict);
const onDisk=file=>!isRemoteFile(String(file))||String(file).startsWith('folder:');
export const copyFileHooks={stat:statFile,rename:renameFile};
async function diskStat(file){try{return await copyFileHooks.stat(file,{bigint:true});}catch(error){if(missing(error))return null;throw error;}}
const identityKnown=attrs=>typeof attrs?.ino==='bigint'&&attrs.ino!==0n&&typeof attrs.dev==='bigint';
const sameFile=(a,b)=>a.dev===b.dev&&a.ino===b.ino;
const DELETING='.deleting';
function renames(file){
 if(!/^(folder|sftp|rclone):/.test(String(file)))return false;
 try{return !parseRemote(String(file)).options.keepsFiles;}catch{return false;}
}
function siblingFiles(copy){
 const main=mainRemoved(copy.backup_id)?null:db.prepare('SELECT path FROM backups WHERE id=?').get(copy.backup_id)?.path;
 const others=db.prepare("SELECT path FROM backup_copies WHERE backup_id=? AND target_id<>? AND status='verified'").all(copy.backup_id,copy.target_id).map(row=>row.path);
 return [...new Set([main,...others].filter(file=>file&&targetSummary(targetIdOfPath(file))))];
}
const otherUnreachable=targetId=>Object.assign(new Error('A destination that may share this storage could not be reached.'),{code:'OTHER_DESTINATION_UNREACHABLE',waitingFor:targetId});
async function siblingState(copy){
 const present=[],gone=[];
 for(const file of siblingFiles(copy)){
  let found;
  try{found=await fileExists(file);}
  catch{const other=targetIdOfPath(file);if(sameLocation(copy.target_id,other)||samePlace(copy.target_id,other))throw otherUnreachable(other);continue;}
  (found?present:gone).push(file);
 }
 return {present,gone};
}
async function allPresent(files){for(const file of files)if(!await fileExists(file))return false;return true;}
async function settleDeleting(copy){
 const temporary=copy.path+DELETING;
 if(!await fileExists(temporary))return null;
 if(!(await siblingState(copy)).gone.length){await removeFile(temporary);return null;}
 if(!await fileExists(copy.path))await copyFileHooks.rename(temporary,copy.path);
 return 'shared_file';
}
async function removeOwnedFile(copy){
 if(!await fileExists(copy.path))return null;
 const expected=(await siblingState(copy)).present,temporary=copy.path+DELETING;
 await copyFileHooks.rename(copy.path,temporary);
 let intact;
 try{intact=await allPresent(expected);}catch(error){await copyFileHooks.rename(temporary,copy.path);throw error;}
 if(!intact){await copyFileHooks.rename(temporary,copy.path);return 'shared_file';}
 await removeFile(temporary);
 return null;
}
async function sharesMainFile(copies,mainPath){
 for(const copy of copies){
  try{if(await copyIsMainFile(copy))return true;}catch{if(sameLocation(copy.target_id,targetIdOfPath(mainPath)))return true;}
 }
 return false;
}
export async function copyIsMainFile(copy){
 if(!onDisk(copy.path))return false;
 const candidate=await diskStat(copy.path);if(!candidate)return false;
 const main=db.prepare('SELECT path FROM backups WHERE id=?').get(copy.backup_id)?.path,removed=db.prepare('SELECT original_path FROM backup_main_removed WHERE backup_id=?').get(copy.backup_id)?.original_path;
 const others=db.prepare("SELECT path FROM backup_copies WHERE backup_id=? AND target_id<>? AND status<>'deleted'").all(copy.backup_id,copy.target_id).map(row=>row.path);
 for(const file of new Set([main,removed,...others].filter(Boolean))){
  if(!onDisk(file))continue;
  const overlap=sameLocation(copy.target_id,targetIdOfPath(file));
  let other;
  try{other=await diskStat(file);}catch{if(overlap&&file!==removed)throw otherUnreachable(targetIdOfPath(file));continue;}
  if(!other)continue;
  if(!identityKnown(candidate)||!identityKnown(other)){if(overlap)return true;continue;}
  if(sameFile(candidate,other))return true;
 }
 return false;
}
export const releaseCopyFile=copy=>db.prepare('UPDATE backup_copies SET file_owned=0,damaged_file=0,updated_at=? WHERE backup_id=? AND target_id=?').run(now(),copy.backup_id,copy.target_id);
export async function removeCopyFiles(copy,{partialOnly=false}={}){
 const whole=!partialOnly&&copyFileOwned(copy);
 let problem;
 try{problem=copyPathProblem(copy)??(await copyIsMainFile(copy)?'main_path':null);}catch(error){if(whole)throw error;return null;}
 if(problem)return problem;
 await removeIfPresent(copy.path+'.partial').catch(()=>{});
 if(!whole)return null;
 if(!renames(copy.path)){await removeIfPresent(copy.path);return null;}
 return await settleDeleting(copy)??removeOwnedFile(copy);
}
export async function deleteCopyFiles(copy,at=Date.now()){
 try{
  const problem=await removeCopyFiles(copy);
  if(!problem)return {deleted:true};
  audit('worker','retention.copy_record_forgotten',copy.backup_id,{targetId:copy.target_id,reason:problem});
  return {deleted:true,forgotten:problem};
 }
 catch(error){
  if(keptByStorage(error)){
   const changed=db.prepare("UPDATE backup_copies SET delete_state='deferred',delete_after=?,retain_until=NULL,updated_at=? WHERE backup_id=? AND target_id=? AND (delete_after IS NULL OR delete_after<>?)").run(KEPT_UNTIL_RETEST,now(),copy.backup_id,copy.target_id,KEPT_UNTIL_RETEST).changes;
   if(changed)audit('worker','backup.copy_kept_by_storage',copy.backup_id,{targetId:copy.target_id});
   return {deferred:true,kept:true};
  }
  if(error?.code!=='EOBJECTLOCKED')throw error;
  const until=Date.parse(error.retainUntil),retry=Number.isFinite(until)&&until>at?until:at+86400000;
  db.prepare("UPDATE backup_copies SET delete_state='deferred',delete_after=?,retain_until=?,updated_at=? WHERE backup_id=? AND target_id=?").run(retry,error.retainUntil||null,now(),copy.backup_id,copy.target_id);
  audit('worker','backup.copy_deletion_deferred',copy.backup_id,{targetId:copy.target_id,retainUntil:error.retainUntil||null});
  return {deferred:true};
 }
}
export function restoreCopyDeletion(copy){
 db.prepare('UPDATE backup_copies SET delete_state=?,delete_after=?,retain_until=?,updated_at=? WHERE backup_id=? AND target_id=?').run(copy.delete_state??null,copy.delete_after??null,copy.retain_until??null,now(),copy.backup_id,copy.target_id);
}
export function markCopyDeleted(copy){
 db.prepare("UPDATE backup_copies SET status='deleted',delete_state=NULL,delete_after=NULL,next_attempt_at=NULL,file_owned=0,delete_problem=NULL,delete_retry_at=NULL,updated_at=? WHERE backup_id=? AND target_id=?").run(now(),copy.backup_id,copy.target_id);
}
export function settleAfterCopyRemoval(copy){
 return transaction(()=>{
  markCopyDeleted(copy);
  failStranded(copy.backup_id,{runId:'copies-'+now(),origin:'the removal of a copy'});
  if(!db.prepare('SELECT 1 FROM backups WHERE id=?').get(copy.backup_id)||!mainRemoved(copy.backup_id))return 'kept';
  if(db.prepare("SELECT 1 FROM backup_copies WHERE backup_id=? AND status='verified'").get(copy.backup_id))return 'kept';
  dropBackupRow(copy.backup_id);audit('worker','backup.removed',copy.backup_id,{lastCopyOn:copy.target_id});return 'removed';
 });
}
const WITNESSES=10;
const publishedFile=operation=>mainRemoved(operation.backup_id)?packagePath({id:operation.backup_id,path:operation.published}):operation.published;
const storagePlace=file=>(isRemoteFile(file)?file.slice(0,file.indexOf(':')):'local')+':'+targetIdOfPath(file);
async function rootState(file){
 try{await managedRootReachable(isRemoteFile(file)?targetOptions(targetIdOfPath(file)):{mode:'local'});return 'ready';}catch(error){return missing(error)?'gone':'away';}
}
const rootWithoutFile=file=>file.startsWith('rclone:')?'ready':rootState(file);
async function provenMissing(file,witness){
 if(!witness)return false;
 try{return !await fileExists(file)&&await fileExists(witness);}catch{return false;}
}
export const onlyFileFails=async(file,error)=>!missing(error)&&await rootState(file)==='ready';
export async function packageGone(file,error){
 if(!missing(error)||await rootWithoutFile(file)!=='ready')return false;
 const place=storagePlace(file),others=db.prepare("SELECT a.* FROM artifact_operations a JOIN backups b ON b.id=a.backup_id WHERE a.state='completed' ORDER BY b.captured_at DESC").all().map(publishedFile).filter(other=>other!==file&&storagePlace(other)===place).slice(0,WITNESSES);
 try{for(const other of others)if(await fileExists(other))return true;}catch{return false;}
 return !others.length;
}
const sizeNow=async file=>(await statFile(file).catch(()=>null))?.size;
export const sizeReadTwice=async(file,size)=>await sizeNow(file)===size;
const lastReconciliation=()=>JSON.parse(db.prepare("SELECT value FROM settings WHERE key='artifact_reconciliation'").get()?.value||'{}');
const SIZE_METHOD='the stored package has another size than the backup that was saved';
export function applyIntegrityOutcome({passed=[],failed=[],dependents=[],origin='',jobId=null}){
 for(const {id:backupId,method} of passed){recordVerification(backupId,'integrity',{status:'passed',method},jobId);db.prepare('UPDATE backups SET verified=1 WHERE id=?').run(backupId);}
 for(const {id:backupId,method} of failed){recordVerification(backupId,'integrity',{status:'failed',method},jobId);db.prepare('UPDATE backups SET verified=0 WHERE id=?').run(backupId);}
 for(const dependent of dependents){recordVerification(dependent,'integrity',{status:'failed',method:'a chain link it depends on is missing or does not match, found during '+origin},jobId);db.prepare('UPDATE backups SET verified=0 WHERE id=?').run(dependent);}
}
export const failCopyFile=(backupId,targetId,state,at)=>db.prepare("UPDATE backup_copies SET status='gave_up',last_error=?,next_attempt_at=NULL,alerted=1,file_owned=CASE WHEN ?='missing' THEN 0 ELSE file_owned END,damaged_file=CASE WHEN ?='damaged' THEN file_owned ELSE 0 END,updated_at=? WHERE backup_id=? AND target_id=? AND status='verified'").run(COPY_ERRORS[state],state,state,new Date(at).toISOString(),backupId,targetId);
export const notYetFailed=backupId=>Boolean(db.prepare("SELECT 1 FROM backups b LEFT JOIN backup_verifications v ON v.backup_id=b.id AND v.kind='integrity' WHERE b.id=? AND (b.verified=1 OR v.status='failed' AND json_extract(v.evidence,'$.method')=?)").get(backupId,PACKAGE_CHECK_METHOD));
export function failStranded(backupId,{runId,origin,jobId=null}){
 const backup=db.prepare('SELECT * FROM backups WHERE id=?').get(backupId);if(!backup||goodPath(backup))return;
 const dependents=dependentsOf(backupId).filter(notYetFailed);if(!dependents.length)return;
 applyIntegrityOutcome({dependents,origin,jobId});
 if(runId)audit('worker','backup.damaged',backupId,{runId,siteId:backup.site_id,targetId:targetIdOfPath(backup.path),code:'chain_broken',dependents:dependents.length});
}
export function recordDamage(backup,{targetId,role,state='damaged',method,runId,origin,jobId=null}){
 if(role==='copy')failCopyFile(backup.id,targetId,state,Date.now());
 if(runId)audit('worker','backup.damaged',backup.id,{runId,siteId:backup.site_id,targetId,role,code:state});
 if(role==='main'||mainRemoved(backup.id)&&!goodPath(backup))applyIntegrityOutcome({failed:[{id:backup.id,method}],jobId});
 failStranded(backup.id,{runId,origin,jobId});
}
function failResized(operation,file,runId){
 transaction(()=>{
  const backup=db.prepare('SELECT * FROM backups WHERE id=? AND id NOT IN (SELECT backup_id FROM retention_operations) AND id NOT IN (SELECT backup_id FROM storage_limit_operations)').get(operation.backup_id);
  if(!backup||!notYetFailed(backup.id)||publishedFile(operation)!==file)return;
  recordDamage(backup,{targetId:targetIdOfPath(file),role:mainRemoved(backup.id)?'copy':'main',method:SIZE_METHOD,runId,origin:'the package check',jobId:operation.job_id});
 });
}
function clearVerified(operation,file){
 transaction(()=>{
  const open=db.prepare('SELECT 1 FROM backups WHERE id=? AND verified=1 AND id NOT IN (SELECT backup_id FROM retention_operations) AND id NOT IN (SELECT backup_id FROM storage_limit_operations)').get(operation.backup_id);
  if(!open||publishedFile(operation)!==file)return;
  const clear=backupId=>{db.prepare('UPDATE backups SET verified=0 WHERE id=?').run(backupId);recordVerification(backupId,'integrity',{status:'failed',method:PACKAGE_CHECK_METHOD},operation.job_id);};
  clear(operation.backup_id);
  if(!goodPath(db.prepare('SELECT * FROM backups WHERE id=?').get(operation.backup_id)))for(const dependent of dependentsOf(operation.backup_id))if(db.prepare('SELECT 1 FROM backups WHERE id=? AND verified=1').get(dependent))clear(dependent);
  audit('worker','publication.completed_package_review_required',operation.backup_id,{});
 });
}
async function emptiedDestinations(absent,witnesses,unsure){
 const found=new Map(),emptied={},before=lastReconciliation().emptied??{},away=new Set([...unsure].map(place=>place.slice(place.indexOf(':')+1)));
 for(const {file,place} of absent)if(!witnesses.has(place)&&!unsure.has(place))found.set(place,{file,count:(found.get(place)?.count??0)+1});
 for(const {file,count} of found.values()){
  const targetId=targetIdOfPath(file);
  if(await rootWithoutFile(file)==='away')away.add(targetId);
  else emptied[targetId]=count;
 }
 for(const targetId of Object.keys(emptied))if(!(targetId in before))audit('worker','storage_check.couldnt_run',targetId,{runId:'packages-'+new Date().toISOString(),targetId,targetName:targetSummary(targetId)?.name??'Removed destination',reason:'empty'});
 for(const [targetId,count] of Object.entries(before))if(away.has(targetId))emptied[targetId]??=count;
 return emptied;
}
async function checkCompletedPackages(){
 const runId='packages-'+now(),witnesses=new Map(),unreachable=new Set(),unsure=new Set(),absent=[],oddBefore=lastReconciliation().oddSizes??{},oddSizes={};let pending=0;
 const keepOdd=backupId=>{if(oddBefore[backupId])oddSizes[backupId]=oddBefore[backupId];};
 for(const operation of db.prepare("SELECT a.*,b.verified,b.created_at AS backup_created_at FROM artifact_operations a JOIN backups b ON b.id=a.backup_id WHERE a.state='completed'").all()){
  const file=publishedFile(operation),place=storagePlace(file);
  if(unreachable.has(place)||file===operation.published&&mainRemoved(operation.backup_id)){pending++;keepOdd(operation.backup_id);continue;}
  try{
   const {size}=await statFile(file);witnesses.set(place,file);
   if(size===operation.size)continue;
   pending++;const again=await sizeNow(file);
   if(again===size)failResized(operation,file,runId);
   else if(again===undefined)keepOdd(operation.backup_id);
   else if(again!==operation.size)oddSizes[operation.backup_id]=(oddBefore[operation.backup_id]??0)+1;
  }catch(error){
   pending++;
   if(missing(error)&&!(notVisibleOnProvider(error)&&hiddenByClientChange(file,operation.backup_created_at)))absent.push({operation,file,place});
   else{unsure.add(place);keepOdd(operation.backup_id);if(!missing(error)&&await rootState(file)!=='ready')unreachable.add(place);}
  }
 }
 for(const {operation,file,place} of absent)if(operation.verified&&!unreachable.has(place)&&await provenMissing(file,witnesses.get(place)))clearVerified(operation,file);
 return {pending,emptied:await emptiedDestinations(absent,witnesses,unsure),oddSizes};
}
export async function reconcileArtifacts(verify,{checkCompleted=false,onJobCompleted=async()=>{}}={}){
 const result={published:0,deleted:0,pending:0};
 if(checkCompleted){const {pending,emptied,oddSizes}=await checkCompletedPackages();result.pending+=pending;if(Object.keys(emptied).length)result.emptied=emptied;if(Object.keys(oddSizes).length)result.oddSizes=oddSizes;}
 for(const operation of db.prepare("SELECT * FROM artifact_operations WHERE state IN ('prepared','authenticated')").all()){
  try{
   if(operation.state==='prepared'){
    if(await fileExists(operation.published))throw new Error('Unexpected published package requires review');
    if(await fileExists(operation.temporary))await removeFile(operation.temporary).catch(error=>{if(!keptByStorage(error))throw error;});
    db.prepare("UPDATE artifact_operations SET state='aborted',updated_at=? WHERE backup_id=?").run(now(),operation.backup_id);continue;
   }
   const exists=await fileExists(operation.published),file=exists?operation.published:operation.temporary;
   if(await verify(file)!==operation.checksum||(await statFile(file)).size!==operation.size)throw new Error('Journal authentication does not match package');
   if(!exists)await renameFile(operation.temporary,operation.published);
   await syncFile(operation.published);
   const completed=finalizePublication(operation.backup_id);result.published++;audit('worker','publication.reconciled',operation.backup_id,{});
   if(completed)await onJobCompleted(operation.job_id).catch(()=>{});
  }catch{result.pending++;audit('worker','publication.reconciliation_pending',operation.backup_id,{});}
 }
 for(const operation of db.prepare('SELECT * FROM retention_operations').all()){
  try{if(!(await finishDeletion(operation.backup_id))?.deferred)result.deleted++;}catch{result.pending++;audit('worker','retention.reconciliation_pending',operation.backup_id,{});}
 }
 for(const deferral of db.prepare('SELECT backup_id FROM retention_deferrals WHERE retry_after<=?').all(Date.now())){
  try{
   if(!claimDeletion(deferral.backup_id)){db.prepare('DELETE FROM retention_deferrals WHERE backup_id=?').run(deferral.backup_id);continue;}
   if(!(await finishDeletion(deferral.backup_id))?.deferred)result.deleted++;
  }catch{result.pending++;audit('worker','retention.reconciliation_pending',deferral.backup_id,{});}
 }
 return result;
}
