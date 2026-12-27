import { currentPage } from './maintenance/current-page.js';
import { db, parse, id, audit, transaction } from './db.js';
import { bindNasGate, identityFor } from './nas/command.js';
import { nasEnabled } from './nas/gate.js';
bindNasGate(kind => nasEnabled(kind, db));
import { config } from './config.js';
import { helperSource } from './helper-bundle.js';
import { deploymentHeld, requireNoDeploymentHold as requireNoHold } from './deployment-hold.js';
import { recordVerification } from './recovery-evidence.js';
import { preparePublication,completePreparedMetadata,authenticatePublication,finalizePublication,claimDeletion,finishDeletion,deletionDeferred } from './artifact-journal.js';
import { key } from './crypto.js';
import { remote, remoteCaptureStream, download, uploadStream } from './ssh.js';
import { backupDirectory, storageJoin, makeDirectory, statFile, openRead, openWrite, renameFile, removeFile, storageCapacity, checkStorageReadiness, syncFile } from './storage.js';
import { backupFilename } from './backup-layout.js';
import { siteMainStorage, targetSummary, targetIdOfPath } from './site-storage.js';
import { retainCopies } from './backup-copies.js';
import { markLimitsDirty, limitsSet } from './storage-limit.js';
import { applyIntegrityOutcome,goodPath,mainRemoved,notYetFailed,onlyFileFails,packageGone,recordDamage,sizeReadTwice,verifiedCopies } from './artifact-journal.js';
import { storedProbeProblem } from './probe-url.js';
import { requestCheck, checkAfterJob, ensureState, heldByPerson, maintenanceActive, adoption, failureCode } from './maintenance/state.js';
import { restoreOutcome } from './restore-outcome.js';
import { CLAIMABLE_JOB_SQL, CLAIMABLE_HEAL_SQL } from './job-claim.js';
import { recordHardening, recordDiscoveredHardening } from './hardening.js';
import { recordDiscoveredLinks } from './server-links.js';
import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, stat, readFile, appendFile, rm, statfs } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform, Writable } from 'node:stream';
import { scheduleZone, nextRunAfter } from './next-run.js';
import { incrementalSettings,decideCapture,chainRecord,clearForceFull,setForceFull,FORCE,linkOf,loadChain,verifyChainLinks,inChain,ChainError,ChainIntegrityError,hasDependents,dependentsOf } from './incremental.js';
import { takeCertificates } from './alerts/certificates.js';
import { keysRequest, fingerprintKeyCheck } from './keys-safe/fingerprint.js';
import { recordScan, cleanScan } from './keys-safe/store.js';
import { takeRouting, withoutRouting } from './domains/check.js';
import { recordDockLocation } from './dock-location.js';
import { confirmOldServerGone, requireOldServerGone, recordServerAddresses, lockUsed, LOCK_NOT_USED } from './old-server-gone.js';
import { parseCapabilities } from './nas/command.js';
import { withRestoreDecisions } from './restore-decisions.js';
import { NOT_VISIBLE_MESSAGE, notVisibleOnProvider } from './storage/rclone-errors.js';
import { hiddenByClientChange } from './storage/rclone-state.js';
const now=()=>new Date().toISOString();
const nasStagingBase=server=>{const base=identityFor(server).nasKind?parseCapabilities(server)?.stagingBase:null;return typeof base==='string'&&/^\/[A-Za-z0-9_@. \/-]{1,200}$/.test(base)&&!base.includes('..')?base:null;};
export const testServer=async server=>{const stagingBase=nasStagingBase(server);const result=takeCertificates({serverId:server.id},await remote(server,{operation:'test',...(stagingBase?{stagingBase}:{})}));return {...result,engines:cleanEngines(result?.engines)};};
const recordKeyScan=(siteId,scan,options)=>{try{recordScan(siteId,scan,options);}catch(error){console.error(`Key scan of an app could not be recorded: ${error.code??error.name}`);}};
export function keyScanBusy(siteId){return Boolean(busy(siteId)||movingSite(siteId)||editingSite(siteId)||db.prepare("SELECT 1 FROM jobs WHERE site_id=? AND type IN ('site-move','restore-test') AND status IN ('move_queued','move_running','test_queued','test_running','test_waiting')").get(siteId));}
const keyApps=serverId=>db.prepare('SELECT id,config FROM sites WHERE server_id=? AND id NOT IN (SELECT site_id FROM site_archives)').all(serverId).map(parse).filter(site=>site.config?.kind!=='static'&&site.config?.containers?.length&&!hasForeignRuntime(site.config)&&!keyScanBusy(site.id)).map(site=>({id:site.id,config:{containers:site.config.containers,composeFiles:site.config.composeFiles||[],configFiles:site.config.configFiles||[],...(wholeChoices(site.config.mountExclusions).length?{mountExclusions:wholeChoices(site.config.mountExclusions)}:{})}}));
import { leftOutFolders, restoreFolders, wholeChoices } from './mount-choices.js';
import { cleanEngines, cleanEngineErrors, cleanDiscovered, hasForeignRuntime, FOREIGN_REFUSAL, manifestRuntime, restoreRuntimeProblem } from './runtime.js';
const foreignNames=serverId=>new Set(db.prepare('SELECT config FROM sites WHERE server_id=? AND id NOT IN (SELECT site_id FROM site_archives)').all(serverId).map(parse).filter(site=>hasForeignRuntime(site.config)).flatMap(site=>site.config?.containers??[]));
const refuseForeignNames=(server,names)=>{const foreign=foreignNames(server.id);if((names??[]).some(name=>foreign.has(name)))throw Object.assign(new Error(FOREIGN_REFUSAL),{status:409});};
export const discover=async(server,{record=false,scanKeys=false}={})=>{
  const apps=scanKeys?keyApps(server.id):[];
  let answer=await transport.remote(server,{operation:'discover',...(apps.length?{keys:keysRequest(server.id,{apps})}:{})}),scans=null;
  if(answer&&typeof answer==='object'&&!Array.isArray(answer)&&'keyScans' in answer)({keyScans:scans,...answer}=answer);
  const checked=takeCertificates({serverId:server.id},record?takeRouting({serverId:server.id},answer,'discover'):withoutRouting(answer));
  let capabilities={};try{capabilities=JSON.parse(server.capabilities||'{}')||{};}catch{capabilities={};}
  const result=checked&&Array.isArray(checked.containers)?{...checked,containers:cleanDiscovered(checked.containers,capabilities),engineErrors:cleanEngineErrors(checked.engineErrors,capabilities)}:checked;
  if(record){
    const rootful=result&&Array.isArray(result.containers)?{...result,containers:result.containers.filter(container=>!container?.runtime||(container.runtime.engine==='docker'&&container.runtime.rootless===false))}:result;
    try{recordDiscoveredHardening(server.id,rootful);}catch{ }
    try{recordDiscoveredLinks(server.id,rootful);}catch{ }
    try{recordDockLocation(server.id,result?.containers);}catch{ }
  }
  for(const app of apps)if(scans?.[app.id])recordKeyScan(app.id,scans[app.id]);
  return result;
};
export const browseProjectFiles=(server,containers,directory)=>{refuseForeignNames(server,containers);return remote(server,{operation:'list-project-files',containers,directory});};
export const describeContainers=(server,containers)=>{refuseForeignNames(server,containers);return transport.remote(server,{operation:'describe-containers',containers});};
export const listFolders=(server,containers,config)=>{if(!hasForeignRuntime(config))refuseForeignNames(server,containers);return transport.remote(server,{operation:'list-folders',containers,config});};
export const transport={remote,remoteCaptureStream,download,uploadStream};
export async function planBackup(siteId,{site,server}=siteInfo(siteId)){return transport.remote(server,{operation:'plan',config:site.config});}
const bootBundle=[helperSource(),await readFile(new URL('../remote/boot_recovery.py',import.meta.url))];
export const bootRecoveryBundle=Object.freeze({sha256:createHash('sha256').update(bootBundle[0]).update('\0').update(bootBundle[1]).digest('hex'),helperVersion:Number(/^VERSION=(\d+)$/m.exec(bootBundle[0].toString())?.[1]||0)});
export function bootRecoveryStatus(siteId){
 const none={installed:false,installedAt:null,helperVersion:null,outdated:false,unproven:false};
 const row=db.prepare('SELECT s.server_id,b.server_id AS installed_on,b.installed_at AS placed_at,i.bundle_sha256,i.helper_version,i.installed_at FROM sites s LEFT JOIN boot_recovery_servers b ON b.site_id=s.id LEFT JOIN boot_recovery_installs i ON i.site_id=s.id WHERE s.id=?').get(siteId);
 if(!row)return none;
 const proven=row.installed_on!==null&&(row.installed_at===null||row.installed_at===row.placed_at);
 if(proven?row.installed_on!==row.server_id:row.installed_at===null&&!db.prepare("SELECT 1 FROM audit_events WHERE action='boot_recovery.installed' AND target=?").get(siteId))return none;
 return {installed:proven||null,installedAt:row.installed_at,helperVersion:row.helper_version,outdated:!proven||row.bundle_sha256!==bootRecoveryBundle.sha256,unproven:!proven};
}
export async function installBootRecovery(siteId){
 const {site,server}=siteInfo(siteId);
 if(busy(siteId))throw new Error('Finish active work before installing boot recovery');
 const [helper,bootHelper]=bootBundle,result=await transport.remote(server,{operation:'install-boot-recovery',config:site.config,helper:helper.toString('base64'),bootHelper:bootHelper.toString('base64')}),installedAt=now();
 transaction(()=>{
  db.prepare('INSERT INTO boot_recovery_installs VALUES(?,?,?,?) ON CONFLICT(site_id) DO UPDATE SET bundle_sha256=excluded.bundle_sha256,helper_version=excluded.helper_version,installed_at=excluded.installed_at').run(siteId,bootRecoveryBundle.sha256,bootRecoveryBundle.helperVersion,installedAt);
  db.prepare('INSERT INTO boot_recovery_servers(site_id,server_id,installed_at) VALUES(?,?,?) ON CONFLICT(site_id) DO UPDATE SET server_id=excluded.server_id,installed_at=excluded.installed_at').run(siteId,server.id,installedAt);
  audit('administrator','boot_recovery.installed',siteId,{bundleSha256:bootRecoveryBundle.sha256});
 });
 return result;
}
export async function checkReadiness(siteId){
 const {site,server}=siteInfo(siteId);
 if(busy(siteId))throw Object.assign(new Error('Finish active work or resolve recovery before checking readiness.'),{status:409});
 const {keyScan,...result}=takeCertificates({serverId:server.id,siteId},takeRouting({serverId:server.id},await transport.remote(server,{operation:'readiness',config:site.config,...(site.config.kind!=='static'?{keys:keysRequest(server.id)}:{})}),'readiness'));
 if(keyScan)recordKeyScan(siteId,keyScan);
 const probe=storedProbeProblem(site.config);if(probe)result.checks.unshift({name:'Probe URL policy',ok:false,message:probe.message});
 try{await checkStorageReadiness(siteMainStorage(siteId));result.checks.push({name:'Backup storage connection',ok:true,message:'Storage is reachable with at least 1 GB available. This check reads directory metadata; verify write access when connecting storage.'});}catch{result.checks.push({name:'Backup storage connection',ok:false,message:'Connect a backup storage destination, verify its access and ensure at least 1 GB is available.'});}
 result.ready=result.checks.every(check=>check.ok||check.required===false);
 if(result.restoreGaps)result.restoreGaps=withRestoreDecisions(siteId,result.restoreGaps);
 return result;
}
export async function verifyRecovery(job){
 if(job.type==='restore'){
  const details=typeof job.details==='string'?JSON.parse(job.details):job.details;
  const server=db.prepare('SELECT * FROM servers WHERE id=?').get(details.targetServerId);
  if(!server)throw new Error('Restore target not found');
  return remote(server,{operation:'verify-restore-recovery',job:job.id});
 }
 const {site,server}=siteInfo(job.site_id);
 return transport.remote(server,{operation:'verify-recovery',job:job.id,config:site.config});
}
function siteInfo(siteId){const site=parse(db.prepare('SELECT * FROM sites WHERE id=?').get(siteId));if(!site)throw new Error('App not found');const server=db.prepare('SELECT * FROM servers WHERE id=?').get(site.server_id);if(!server)throw new Error('Server not found');site.config.maintenance={required:site.config.maintenanceRequired!==false,directory:'/var/lib/docker-backup-manager/maintenance/'+site.id,publicUrl:site.config.domains?.[0]?'https://'+site.config.domains[0]:'',healthUrl:site.config.healthUrl||'',...site.config.maintenance};return {site,server};}
function busy(siteId){return db.prepare("SELECT id FROM jobs WHERE site_id=? AND type NOT IN ('site-move','restore-test') AND status IN ('queued','running','recovery_required')").get(siteId);}
export const busySite=siteId=>Boolean(busy(siteId));
export const recoveryJobs=siteId=>db.prepare("SELECT type,CASE WHEN type='restore' AND json_valid(details) THEN json_extract(details,'$.targetServerId') END AS targetServerId,CASE WHEN json_valid(details) THEN json_extract(details,'$.moveId') END AS moveId FROM jobs WHERE site_id=? AND type NOT IN ('site-move','restore-test') AND status='recovery_required'").all(siteId);
export const lockedSite=siteId=>recoveryJobs(siteId).length>0;
export const restorableLocks=locks=>locks.length>0&&locks.every(lock=>lock.type==='backup'&&!lock.moveId);
export const needsRecovery=(name='This app')=>`${name} needs recovery. Choose Review recovery for it in Apps & Schedules, then try again.`;
export function requireNoRecovery(siteId){if(lockedSite(siteId))throw Object.assign(new Error(needsRecovery()),{status:409,code:'SITE_NEEDS_RECOVERY',publicCode:'SITE_NEEDS_RECOVERY'});}
const movesTable=()=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='site_moves'").get();
export function movingSite(siteId){if(!movesTable())return null;return db.prepare("SELECT id,state FROM site_moves WHERE site_id=? AND state NOT IN ('draft','rolled_back','cancelled','failed','switched_back','cleaned','completed','retention_expired')").get(siteId)||null;}
export function requireNotMoving(siteId,actor=''){const move=movingSite(siteId);if(move&&actor!=='move:'+move.id)throw Object.assign(new Error('This app is being moved. Wait for the move to finish or cancel it first.'),{status:409,code:'SITE_MOVING'});requireNotEditing(siteId,actor);}
const editsTable=()=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='site_edits'").get();
export function editingSite(siteId){if(!editsTable())return null;return db.prepare('SELECT id,state,server_id FROM site_edits WHERE site_id=? AND result IS NULL').get(siteId)||null;}
export function requireNotEditing(siteId,actor=''){const edit=editingSite(siteId);if(edit&&actor!=='edit:'+edit.id)throw Object.assign(new Error('This app is being changed by a Safe Edit. Wait for it to finish first.'),{status:409,code:'SITE_EDITING',publicCode:'SITE_EDITING'});}
const requireNoDeploymentHold=()=>requireNoHold(db);
export function enqueueBackup(siteId,actor='scheduler',extra={},{within=null}={}){
 requireNoDeploymentHold();requireNotMoving(siteId,actor);
 const probe=storedProbeProblem(siteInfo(siteId).site.config);
 requireNoRecovery(siteId);
 if(busy(siteId))throw new Error('App already has an active job or unresolved recovery');
 const job=id();db.exec('BEGIN IMMEDIATE');try{within?.();requireNoDeploymentHold();if(db.prepare('SELECT 1 FROM site_archives WHERE site_id=?').get(siteId))throw Object.assign(new Error('This app was removed from active apps.'),{status:409});if(busy(siteId))throw new Error('App already has active work');db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'backup','queued','queued',?,?)").run(job,siteId,now(),JSON.stringify({...(probe?{warnings:[probe.message]}:{}),...(extra.moveId?{moveId:extra.moveId,keepStopped:!!extra.keepStopped,...extra.servers}:{}),...(extra.editId?{editId:extra.editId}:{})}));audit(actor,'backup.enqueue',siteId,{job,...(probe?{probePolicy:probe.field}:{})});db.exec('COMMIT');return {id:job};}catch(e){db.exec('ROLLBACK');throw e;}
}
export function enqueueScrub(backupId,actor='administrator'){
 requireNoDeploymentHold();
 const backup=db.prepare('SELECT * FROM backups WHERE id=?').get(backupId);if(!backup)throw new Error('Backup not found');
 db.exec('BEGIN IMMEDIATE');
 try{requireNoDeploymentHold();if(db.prepare('SELECT 1 FROM retention_operations WHERE backup_id=?').get(backupId))throw new Error('Package retention is in progress');if(busy(backup.site_id))throw new Error('App already has active work');const job=id();db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'scrub','queued','queued',?,?)").run(job,backup.site_id,now(),JSON.stringify({backupId}));audit(actor,'backup.scrub.enqueue',backupId,{job});db.exec('COMMIT');return {id:job};}catch(error){db.exec('ROLLBACK');throw error;}
}
export const failInterruptedScrubs=()=>db.prepare("UPDATE jobs SET status='failed',stage='failed',error='DockNest stopped during this integrity check. Nothing was changed. Run it again, or select Check now on the Storage page.',finished_at=? WHERE type='scrub' AND status IN ('running','recovery_required')").run(now()).changes;
export const DAMAGED_ERROR=/unable to authenticate|Unsupported backup format|Truncated backup/;
const mainLost=state=>`The main file of this backup is ${state}. Its copy on another storage is good, and a restore uses that copy.`;
const partlyRead=state=>`A file that this backup needs is ${state}, and DockNest could not read another one. Check the storage destinations on the Storage page, then run the check again.`;
const FILE_UNREADABLE='DockNest could not read a file of this backup, although its storage can be reached. The backup keeps its earlier result. The disk may have a problem: check it, then run the check again.';
const STORAGE_AWAY='DockNest could not reach the storage of this backup, so it was not checked. Nothing was changed. Check the connection on the Storage page, then run the check again.';
async function failedRead(file,member,error){
 if(notVisibleOnProvider(error)&&hiddenByClientChange(file,member.created_at))return 'hidden';
 if(DAMAGED_ERROR.test(String(error?.message)))return 'damaged';
 if(await packageGone(file,error))return 'missing';
 return await onlyFileFails(file,error)?'unreadable':'away';
}
async function checkPackage(file,member){
 try{return await verifyEncrypted(file,undefined,{size:member.size})===member.checksum?'passed':'damaged';}
 catch(error){return failedRead(file,member,error);}
}
const UNREAD={hidden:{message:NOT_VISIBLE_MESSAGE,action:'backup.scrub.not_visible',detail:{notVisible:true}},away:{message:STORAGE_AWAY,action:'backup.scrub.storage_away',detail:{storageAway:true}},unreadable:{message:FILE_UNREADABLE,action:'backup.scrub.unreadable',detail:{unreadable:true}}};
async function executeScrub(job){
 const {backupId}=JSON.parse(job.details);const backup=db.prepare('SELECT * FROM backups WHERE id=?').get(backupId);
 let members=null,lost=null,chainError=null,dependentError=null,unread=null;const damaged=[],intact=[],brokenDependents=[];
 if(backup&&linkOf(backupId)){
  try{members=verifyChainLinks(loadChain(backupId));}catch(error){chainError=error;}
  for(const dependent of dependentsOf(backupId)){try{verifyChainLinks(loadChain(dependent));}catch(error){brokenDependents.push(dependent);dependentError??=error;}}
 }
 stage(job.id,'verifying');
 for(const member of !backup||chainError?[]:members??[backup]){
  const removed=mainRemoved(member.id),files=[...(removed?[]:[{target_id:targetIdOfPath(member.path),path:member.path,role:'main'}]),...verifiedCopies(member.id).map(copy=>({...copy,role:'copy'}))];
  let good=null;
  for(const file of files){
   const state=await checkPackage(file.path,member);
   if(state==='passed'){good=file;break;}
   if(state in UNREAD){unread=state;if(file.role==='main')break;}else damaged.push({member,file,state});
  }
  if(!good){if(!unread)lost=member;break;}
  unread=null;
  if(good.role==='main'||removed)intact.push(member);
 }
 const broken=!backup||chainError||lost,ownDamaged=damaged.find(({member,file})=>member.id===backupId&&file.role==='main');
 if(broken&&backup)for(const dependent of [...dependentsOf(backupId),...(lost?dependentsOf(lost.id):[])])if(dependent!==backupId&&!brokenDependents.includes(dependent))brokenDependents.push(dependent);
 const chained=Boolean(chainError||lost&&lost.id!==backupId),chainBroken=chained||brokenDependents.length>0;
 const message=broken?chained?(chainError??new ChainError(lost.id)).message:'Package integrity could not be verified; review storage and recovery evidence.'
  :unread?damaged.length?partlyRead(damaged.some(({state})=>state==='damaged')?'damaged':'missing'):UNREAD[unread].message:ownDamaged?mainLost(ownDamaged.state):dependentError?.message??null;
 const failed=broken||ownDamaged,unreadOnly=!broken&&unread;
 const details=JSON.stringify({backupId,...(unreadOnly?UNREAD[unread].detail:{}),...(!unreadOnly&&chainBroken?{chainBroken:true}:{}),...(!unreadOnly&&brokenDependents.length?{brokenDependents:brokenDependents.length}:{})});
 transaction(()=>{
  if(!(message?finishJob(job.id,"status='failed',stage='failed',finished_at=?,error=?,details=?",now(),message,details):finishJob(job.id,"status='completed',stage='completed',finished_at=?",now())))return;
  for(const {member,file,state} of damaged)if(file.role==='copy'||member.id!==backupId&&notYetFailed(member.id))recordDamage(member,{targetId:file.target_id,role:file.role,state,method:(state==='missing'?'the package was missing from storage':'full package authentication failed')+' during the chain check of '+backupId,runId:chainBroken?null:'scrub-'+job.id,origin:'the scrub of '+backupId,jobId:job.id});
  if(failed&&backup)applyIntegrityOutcome({failed:[{id:backupId,method:chained?'a package this backup depends on is missing or failed authentication':ownDamaged?.state==='missing'?'the package was missing from storage during the integrity check':'full package authentication unavailable or failed'}],jobId:job.id});
  if(unreadOnly){audit('worker',UNREAD[unread].action,backupId,{job:job.id});return;}
  if(!broken)applyIntegrityOutcome({passed:intact.map(member=>({id:member.id,method:member.id===backupId?'full AES-256-GCM authentication and SHA256':'full AES-256-GCM authentication and SHA256, as part of the chain of '+backupId})),jobId:job.id});
  applyIntegrityOutcome({dependents:brokenDependents,origin:'the scrub of '+backupId,jobId:job.id});
  if(message)audit('worker','backup.scrub.failed',backupId,{job:job.id,...(chained&&lost?{damaged:lost.id}:{}),...(chainBroken?{chainBroken:true}:{}),...(brokenDependents.length?{brokenDependents:brokenDependents.length}:{})});
  else audit('worker','backup.scrub.completed',backupId,{job:job.id,...(members?{chainLength:members.length}:{})});
 });
}
export function restoreSources(backup){
 const removed=db.prepare('SELECT original_path FROM backup_main_removed WHERE backup_id=?').get(backup.id);
 const mainPath=backup.path,mainId=targetIdOfPath(mainPath);
 const sources=[{targetId:mainId,name:targetSummary(mainId)?.name??'Removed destination',role:'main',status:removed?'missing':backup.verified?'verified':'failed',verifiedAt:removed?null:backup.created_at,path:removed?null:mainPath}];
 const copies=db.prepare("SELECT target_id,path,status,verified_at FROM backup_copies WHERE backup_id=? AND status<>'deleted' ORDER BY status<>'verified',verified_at DESC,target_id").all(backup.id);
 for(const copy of copies)sources.push({targetId:copy.target_id,name:targetSummary(copy.target_id)?.name??'Removed destination',role:'copy',status:copy.status,verifiedAt:copy.verified_at,path:copy.status==='verified'?copy.path:null});
 return sources;
}
const publicSource=({path:_path,...source})=>source;
export class BackupUnreadError extends Error{
 constructor(backupId,own){super(`DockNest could not read ${own?'this backup':`backup ${backupId}, which this backup builds on,`} from its storage. Check the storage destinations on the Storage page, then try again.`);this.status=409;this.code='backup_unread';}
}
const unusable=(member,own,error)=>!error.files?error:Object.assign(error.files.some(file=>file.state in UNREAD)?new BackupUnreadError(member.id,own):own?error:new ChainError(member.id),{backupId:member.id,own,files:error.files});
async function authenticatedSource(backup,sourceTargetId=null){
 const files=[],candidates=restoreSources(backup).filter(source=>source.path&&(sourceTargetId?source.targetId===sourceTargetId&&source.status==='verified':source.role==='main'||source.status==='verified'));
 for(const source of candidates){
  let state='damaged';
  try{const inspected=await inspectEncrypted(source.path,undefined,{size:backup.size});if(inspected.checksum===backup.checksum)return {...inspected,source};}catch(error){state=await failedRead(source.path,backup,error);}
  files.push({targetId:source.targetId,role:source.role,state});
 }
 throw Object.assign(new Error(sourceTargetId?'The chosen copy could not be read or did not authenticate':files.length&&files.every(file=>file.state==='missing')?'The file of this backup is missing from its storage.':'Encrypted backup checksum differs from stored checksum'),{status:409,files});
}
export class CopyUnavailableError extends Error{
 constructor(backupId,own){super(own?'The chosen copy could not be read or did not authenticate':`Backup ${backupId}, which this backup builds on, has no readable verified copy on the chosen storage`);this.code='copy_unavailable';this.backupId=backupId;this.own=own;}
}
async function authenticatedChain(backup,sourceTargetId=null,{strict=false}={}){
 const members=verifyChainLinks(loadChain(backup.id));
 const strictly=async member=>{
  const own=member.id===backup.id;let found;
  try{found=await authenticatedSource(member,sourceTargetId);}catch{throw new CopyUnavailableError(member.id,own);}
  if(inChain(members)&&found.size!==member.size)throw new CopyUnavailableError(member.id,own);
  return {member,...found};
 };
 if(strict&&sourceTargetId){const chain=[];for(const member of members)chain.push(await strictly(member));return chain;}
 const chain=[];
 for(const member of members){
  const own=member.id===backup.id;let found;
  try{found=own?await authenticatedSource(member,sourceTargetId):await authenticatedSource(member,sourceTargetId).catch(()=>authenticatedSource(member));}
  catch(error){throw unusable(member,own,error);}
  if(inChain(members)&&found.size!==member.size)throw unusable(member,own,Object.assign(new Error('Encrypted backup checksum differs from stored checksum'),{files:[{targetId:found.source.targetId,role:found.source.role,state:'damaged'}]}));
  chain.push({member,...found});
 }
 return chain;
}
const chainDescriptor=chain=>chain.map(item=>({plaintextChecksum:item.plaintextChecksum,backupId:item.member.id,sha256:item.member.checksum}));
function chainPaths(staging,length){
 const paths=staging?.remotePaths;
 if(!Array.isArray(paths)||paths.length!==length||paths.some(path=>typeof path!=='string'||!path.startsWith('/')))throw new Error('The server did not prepare room for every backup in the chain. Update the server helper and try again.');
 return paths;
}
async function sendPackage(server,item,remotePath,{signal,upload=transport.uploadStream,own=true}={}){
 const {size,header,tag,source}=item;
 const decipher=createDecipheriv('aes-256-gcm',key(),header.subarray(4));decipher.setAAD(header);decipher.setAuthTag(tag);
 const pass=new Transform({transform(chunk,_e,cb){cb(null,chunk);}});pass.on('error',()=>{});
 const stop=()=>pass.destroy(Object.assign(new Error('DockNest stopped this step.'),{aborted:true}));
 if(signal?.aborted)stop();else signal?.addEventListener('abort',stop,{once:true});
 let unread=false;
 const unreadable=()=>{unread||=!pass.destroyed;};
 const stored=await openRead(source.path,{start:16,end:size-17}).catch(()=>{throw new BackupUnreadError(item.member.id,own);});
 for(const stream of [stored,decipher])stream.once('error',unreadable);
 const decrypting=pipeline(stored,decipher,pass);decrypting.catch(error=>pass.destroy(error));
 try{await upload(server,pass,remotePath);await decrypting;}catch(error){pass.destroy(error);await decrypting.catch(()=>{});throw unread?new BackupUnreadError(item.member.id,own):error;}
 finally{signal?.removeEventListener('abort',stop);}
}
export const excludedFrom=manifest=>manifest?.excludedPaths||manifest?.backupPlan?.coverage?.excludedPaths||[];
export const needsExternalStorage=manifest=>{const excluded=excludedFrom(manifest);return !Array.isArray(excluded)||excluded.some(item=>!item||item.requiredForRestore);};
export async function planRestore(backupId,{serverId,mode='new-copy',mappings={},sourceTargetId=null,runtime}={}){
 if(db.prepare('SELECT 1 FROM retention_operations WHERE backup_id=?').get(backupId))throw new Error('Package retention is in progress');
 const backup=parse(db.prepare('SELECT * FROM backups WHERE id=?').get(backupId));
 if(!backup)throw new Error('Verified backup not found');
 const sources=restoreSources(backup);
 const mainVerified=sources[0].status==='verified';
 if(mainVerified&&!sourceTargetId&&sources.some(source=>source.role==='copy'&&source.status==='verified')){try{await statFile(sources[0].path);}catch{sources[0].status='missing';}}
 const chosen=sourceTargetId?sources.find(source=>source.targetId===sourceTargetId):sources.find(source=>source.status==='verified');
 if(sourceTargetId&&chosen?.status!=='verified')throw Object.assign(new Error('Choose a verified copy of this backup to restore from.'),{status:409,code:'source_unavailable'});
 if(!chosen)throw new Error('Verified backup not found');
 const configuredReferences=(backup.manifest.restoreReferences||[]).filter(reference=>reference.serverId===serverId).map(({capturedPath,source})=>({capturedPath,source}));
 if(!Object.keys(mappings||{}).length&&configuredReferences.length)mappings={externalReadOnly:configuredReferences};
 const target=db.prepare('SELECT * FROM servers WHERE id=?').get(serverId);if(!target)throw new Error('Target server not found');
 const capabilities=await testServer(target),blockers=[];
 let restoreBytes=backup.size,chainLength=1;
 try{
  const members=verifyChainLinks(loadChain(backupId));chainLength=members.length;restoreBytes=members.reduce((sum,member)=>sum+Number(member.size||0),0);
  const unusable=members.slice(0,-1).find(member=>!goodPath(member));
  if(unusable)throw new ChainError(unusable.id);
 }catch(error){blockers.push(error.message);}
 if(mode!=='new-copy')blockers.push('Replacement restore requires a safety backup and rollback adapter; unavailable');
 const staticSite=backup.manifest.kind==='static';
 if(!staticSite&&!backup.manifest.runtime&&capabilities.docker==null)blockers.push('This server has no rootful Docker, which this backup needs');
 const targetRuntime=backup.manifest.runtime?(runtime??backup.manifest.runtime):undefined;
 {const problem=restoreRuntimeProblem(backup.manifest.runtime,runtime,capabilities,{containers:backup.manifest.containers?.length??0,chainLength});if(problem)blockers.push(problem);}
 if(!staticSite&&capabilities.architecture!==backup.manifest.architecture)blockers.push('Target architecture does not match backup');
 const grouped=(backup.manifest.containers?.length||0)>1;
 if(!staticSite&&(!backup.manifest.containers?.length||backup.manifest.containers.length>30))blockers.push('Restore requires 1 to 30 containers');
 if(grouped&&!(Number.parseInt(capabilities.docker,10)>=28))blockers.push('Grouped isolated restores require Docker 28 or newer');
 if(capabilities.uid!==0)blockers.push('Root SSH required to restore ownership');
 const externalOnly=Object.keys(mappings||{}).every(name=>name==='externalReadOnly')&&(!mappings.externalReadOnly||Array.isArray(mappings.externalReadOnly));
 if(!externalOnly)blockers.push('Custom port and writable host directory maps require reviewed offline restore');
 if(capabilities.freeBytes<restoreBytes*3+1024**3)blockers.push('Insufficient estimated target capacity');
 const excludedPaths=excludedFrom(backup.manifest);
 let externalReferences;
 if(externalOnly&&(mappings.externalReadOnly?.length||needsExternalStorage(backup.manifest))){
  try{externalReferences=await transport.remote(target,{operation:'plan-external-restore',manifest:backup.manifest,externalReadOnly:mappings.externalReadOnly||[]});}
  catch(error){blockers.push(error?.remoteReported&&leftOutFolders(backup.manifest).length?error.message:'Required external storage is unavailable or not a reviewed read-only mount on the restore target.');}
 }
 const folders=restoreFolders(backup.manifest,externalReferences);
 const externalWarnings=excludedPaths.length?['This backup excludes external or redundant data paths. Review the backup scope and reattach required external storage separately after validating the isolated copy. Never replace external storage with empty restored directories.',...folders.externalFolders.filter(folder=>folder.empty).map(folder=>`The storage attached for ${folder.path} is empty. Check that the right storage is connected at ${folder.attachedFrom} before you restore.`)]:[];
 return {backupId,serverId,mode,mappings,capabilities,...(targetRuntime?{runtime:targetRuntime}:{}),...(chainLength>1?{chainLength}:{}),externalReferences,...folders,sources:sources.map(publicSource),source:{targetId:chosen.targetId,role:chosen.role},sourceTargetId:sourceTargetId||null,blockers,executable:blockers.length===0,isolated:true,networkMode:grouped?'isolated-internal':'none',warnings:staticSite?['Static files restore into a new private directory. The live website and nginx configuration stay unchanged.','File contents and ownership are verified. Review the restored website before planning a separate production cutover.']:[...externalWarnings,'No published ports or external network: grouped services communicate only on fresh isolated networks. Use docker exec for validation, then explicitly plan production routing.','Static IP assignments, shared container network namespaces, overlapping mount paths, escaping links/device files and privileged host configuration require offline review.','Application-specific data validation is required after container health succeeds. Original stopped containers stay stopped.'],plannedAt:now()};
}
export const freshPlanOptions=plan=>({serverId:plan?.serverId,mode:plan?.mode,mappings:plan?.mappings,sourceTargetId:plan?.sourceTargetId||null,...(plan?.runtime!==undefined?{runtime:plan.runtime}:{})});
export async function enqueueRestore(backupId,plan,actor='administrator',{oldServerGone=false,connectionUnproven=false}={}){
 requireNoDeploymentHold();{const row=db.prepare('SELECT site_id FROM backups WHERE id=?').get(backupId);if(row)requireNotMoving(row.site_id,actor);}
 const fresh=await planRestore(backupId,freshPlanOptions(plan));
 if(!fresh.executable)throw new Error(fresh.blockers.join('; '));
 const backup=db.prepare('SELECT * FROM backups WHERE id=?').get(backupId);
 const gone=oldServerGone?await confirmOldServerGone(backup.site_id,fresh.serverId,actor,connectionUnproven):null;
 const restoreId=id(),jobId=id();
 db.exec('BEGIN IMMEDIATE');
 try{
  if(gone)gone.requireUnchanged();else if(busy(backup.site_id))throw new Error('App already has active work or unresolved recovery');
  requireNoDeploymentHold();
  if(db.prepare('SELECT 1 FROM retention_operations WHERE backup_id=?').get(backupId))throw new Error('Package retention is in progress');
  db.prepare("INSERT INTO restores(id,backup_id,server_id,mode,plan,status,created_at) VALUES(?,?,?,?,?,'queued',?)").run(restoreId,backupId,fresh.serverId,fresh.mode,JSON.stringify(fresh),now());
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'restore','queued','queued',?,?)").run(jobId,backup.site_id,now(),JSON.stringify({restoreId,backupId,targetServerId:fresh.serverId,...(gone?{oldServerGone:gone.details}:{}),...(fresh.sourceTargetId?{sourceTargetId:fresh.sourceTargetId}:{})}));
  if(gone)audit(actor,'restore.old_server_gone',backup.site_id,{job:jobId,serverId:gone.details.serverId,targetServerId:fresh.serverId,...(connectionUnproven?{connectionUnproven}:{})});
  audit(actor,'restore.enqueue',backupId,{job:jobId,restoreId,...(fresh.sourceTargetId?{sourceTargetId:fresh.sourceTargetId}:{})});db.exec('COMMIT');
 }catch(e){db.exec('ROLLBACK');throw e;}
 return {id:jobId,restoreId};
}
async function publishMaintenance(siteId){requireNotMoving(siteId);const {site,server}=siteInfo(siteId);if(site.config.kind==='static')throw Object.assign(new Error('Static backups keep the website online and do not need a maintenance proxy.'),{status:400});const page=await currentPage(siteId);if(!page)throw Object.assign(new Error('The maintenance page could not be created. Use a smaller logo or a shorter message, then try again.'),{status:409});await transport.remote(server,{operation:'deploy-maintenance',config:site.config,html:page.html.toString('base64')});}
export function setupFailure(message){
 if(/^nginx is not running/.test(message))return 'no_host_nginx';
 if(/domains were not found|^Add the app's domain/.test(message))return 'domain_not_found';
 if(/requires root/.test(message))return 'needs_root';
 return /^Visitors did not get|^The app did not come back|^nginx rejected/.test(message)?'test_failed':'other';
}
export async function setupMaintenance(siteId,actor){
 if(maintenanceActive(siteId)||heldByPerson(siteId))throw Object.assign(new Error('Turn maintenance off first.'),{status:409});
 const {site,server}=siteInfo(siteId);let result;ensureState(siteId);
 try{await publishMaintenance(siteId);result=await transport.remote(server,{operation:'setup-maintenance',siteId,config:site.config});}
 catch(error){
  if(error.status)throw error;
  const reached=failureCode(error)!=='unreachable',code=reached?setupFailure(error.message):'other';
  db.prepare('UPDATE maintenance_state SET setup_error=? WHERE site_id=?').run(code,siteId);audit(actor,'maintenance.setup_failed',siteId,{code});requestCheck(siteId,actor);
  throw new Error(!reached?'The server did not answer.':error.message.includes('/')?"The setup did not finish. Check the server's nginx settings.":error.message);
 }
 db.prepare('UPDATE maintenance_state SET setup_error=NULL WHERE site_id=?').run(siteId);
 audit(actor,'maintenance.setup',siteId,{files:result?.files?.length||0,alreadySetUp:!!result?.alreadySetUp});requestCheck(siteId,actor);
 return {configured:true,alreadySetUp:!!result?.alreadySetUp};
}
export async function encryptStream(input,output,secret=key()){
 const header=Buffer.concat([Buffer.from('DBM1'),randomBytes(12)]);
 const cipher=createCipheriv('aes-256-gcm',secret,header.subarray(4));cipher.setAAD(header);
 output.write(header);
 await pipeline(input,cipher,output,{end:false});
 await new Promise((resolve,reject)=>{output.once('finish',resolve);output.once('error',reject);output.end(cipher.getAuthTag());});
}
export async function verifyEncrypted(file,secret=key(),options){
 return (await inspectEncrypted(file,secret,options)).checksum;
}
async function inspectEncrypted(file,secret=key(),{signal,size:saved}={}){
 const size=(await statFile(file)).size;
 if(saved!==undefined&&size!==Number(saved)&&!await sizeReadTwice(file,size))throw new Error('The storage did not report the same file size twice');
 if(size<32)throw new Error('Truncated backup');
 const readRange=async(start,end)=>{const parts=[];for await(const chunk of await openRead(file,{start,end}))parts.push(chunk);return Buffer.concat(parts);};
 const header=await readRange(0,15),tag=await readRange(size-16,size-1);
 if(header.subarray(0,4).toString()!=='DBM1')throw new Error('Unsupported backup format');
 const decipher=createDecipheriv('aes-256-gcm',secret,header.subarray(4));decipher.setAAD(header);decipher.setAuthTag(tag);
 const hash=createHash('sha256'),plaintext=createHash('sha256');hash.update(header);
 await pipeline(await openRead(file,{start:16,end:size-17}),new Transform({transform(chunk,_e,cb){hash.update(chunk);cb(null,chunk);}}),decipher,new Writable({write(chunk,_e,cb){plaintext.update(chunk);cb();}}),...(signal?[{signal}]:[]));
 hash.update(tag);return {checksum:hash.digest('hex'),plaintextChecksum:plaintext.digest('hex'),size,header,tag};
}
function stage(job,value){db.prepare("UPDATE jobs SET stage=? WHERE id=? AND status='running'").run(value,job);}
function finishJob(jobId,set,...values){
 if(db.prepare(`UPDATE jobs SET ${set} WHERE id=? AND status='running'`).run(...values,jobId).changes===1)return true;
 console.error(`Job ${jobId} is no longer running (another worker marked it for recovery); its final status was not written.`);
 audit('worker','job.superseded',jobId,{});return false;
}
const transferWrites=new Map();
function recordTransferProgress(job,value){
 const done=Number(value?.done),total=value?.total==null?null:Number(value.total);if(!Number.isFinite(done))return;
 const at=Date.now(),last=transferWrites.get(job)||0;if(!value.final&&at-last<2000&&!(total&&done>=total))return;transferWrites.set(job,at);
 const row=db.prepare('SELECT details FROM jobs WHERE id=?').get(job);if(!row)return;
 let details;try{details=JSON.parse(row.details||'{}');}catch{return;}
 const previous=details.transfer||{};
 details.transfer={done,total:Number.isFinite(total)?total:null,startedAt:previous.startedAt||now(),updatedAt:now()};
 db.prepare("UPDATE jobs SET details=? WHERE id=? AND status='running'").run(JSON.stringify(details),job);
}
function notCopiedList(items,key){
 const all=(Array.isArray(items)?items:[]).filter(item=>item&&typeof item[key]==='string');
 const list=all.slice(0,20).map(item=>`${item[key].slice(0,512)}${typeof item.container==='string'&&item.container?` (mounted into ${item.container.slice(0,128)})`:''}`);
 return list.length?`Not copied: ${list.join('; ')}${all.length>list.length?` and ${all.length-list.length} more`:''}.`:null;
}
export function protectedMountWarning(items){
 const list=notCopiedList(items,'source');
 return list&&`${list} These mounts hold passwords, sudo rules or SSH or GPG keys, which DockNest never copies; recover them separately before using a restored copy.`;
}
export function runtimeDependencyWarning(items){
 const list=notCopiedList(items,'source');
 return list&&`${list} This is the container engine socket, which DockNest never copies. An isolated restore copy runs without it; a move or a restore by hand mounts the target server's own socket.`;
}
export function protectedPathWarning(items){
 const list=notCopiedList(items,'path');
 return list&&`${list} These folders hold SSH or GPG keys, which DockNest never copies; recover them separately before using a restored copy.`;
}
export function onlineDumpWarnings(config,{incremental=false,move=false,fallbacks=[]}={}){
 if(config?.onlineDumps!==true||config.kind==='static'||move)return [];
 if(incremental)return ['Online dumps: incremental backups are on, so every database stopped for a file copy.'];
 return (Array.isArray(fallbacks)?fallbacks:[]).filter(item=>item&&typeof item.container==='string'&&typeof item.reason==='string').map(item=>`Online dumps: ${item.container} stopped for a file copy because ${item.reason}.`);
}
function probeWarnings(job,skipped=[]){
 let details={};try{details=JSON.parse(db.prepare('SELECT details FROM jobs WHERE id=?').get(job)?.details||'{}');}catch{}
 const warnings=[...(details.warnings||[])];
 if(skipped.length&&!warnings.some(warning=>warning.startsWith('Probe URL policy')))warnings.push(`Probe URL policy: the ${skipped.map(probe=>probe==='health'?'health':'public maintenance').join(' and ')} probe was skipped because its URL is refused; health was checked with container state only. Edit the site to use its domain or a loopback port such as http://127.0.0.1:8080/.`);
 return warnings;
}
function recordBackupDiagnostic(job,value){
 const row=db.prepare('SELECT details FROM jobs WHERE id=?').get(job);if(!row)return;
 let details;try{details=JSON.parse(row.details||'{}');}catch{return;}
 const item={at:now()};
 for(const key of ['command','phase','outcome','elapsedMs','timeoutSeconds','exitCode','exceptionType'])if(['string','number'].includes(typeof value?.[key]))item[key]=value[key];
 details.diagnostics=[...(details.diagnostics||[]),item].slice(-200);
 db.prepare("UPDATE jobs SET details=? WHERE id=? AND status='running'").run(JSON.stringify(details),job);
}
export async function retain(siteId){
 const policy=db.prepare('SELECT retention FROM policies WHERE site_id=?').get(siteId);const count=policy?.retention||7;
 const stale=db.prepare("SELECT * FROM backups WHERE site_id=? AND verified=1 AND pinned=0 AND id NOT IN (SELECT backup_id FROM backup_main_removed) ORDER BY captured_at DESC").all(siteId).slice(count);
 let pending=stale;
 for(let pass=0;pass<=31&&pending.length;pass++){
  const blocked=[];let progressed=false;
  for(const backup of pending){
   if(deletionDeferred(backup.id))continue;
   if(hasDependents(backup.id)){blocked.push(backup);continue;}
   if(claimDeletion(backup.id)){await finishDeletion(backup.id);progressed=true;}
  }
  if(!progressed)break;pending=blocked;
 }

 await retainCopies(siteId);
 if(limitsSet())markLimitsDirty();
}

export {siteInfo};
export async function discardIncrementalState(siteId,{server=null}={}){
 let target=server;
 try{target??=siteInfo(siteId).server;await transport.remote(target,{operation:'incremental-discard',siteKey:siteId});audit('worker','site.incremental_discarded',siteId,{serverId:target.id});return true;}
 catch{audit('worker','site.incremental_discard_failed',siteId,{serverId:target?.id??null});return false;}
}
export async function uploadBackupTo(server,backupId,jobId,{prepare,signal,sourceTargetId=null}={}){
 const backup=db.prepare('SELECT * FROM backups WHERE id=?').get(backupId);
 if(!backup||!(backup.verified||db.prepare("SELECT 1 FROM backup_copies WHERE backup_id=? AND status='verified'").get(backupId)))throw Object.assign(new Error('Verified backup not found'),{status:409});
 const chain=await authenticatedChain(backup,sourceTargetId,{strict:Boolean(sourceTargetId)}),last=chain.at(-1);
 if(!inChain(chain.map(item=>item.member))){
  const staging=prepare?await prepare():await transport.remote(server,{operation:'prepare-restore',job:jobId});
  await sendPackage(server,last,staging.remotePath,{signal});
  return {plaintextChecksum:last.plaintextChecksum,source:publicSource(last.source)};
 }
 const staging=prepare?await prepare({chainLength:chain.length}):await transport.remote(server,{operation:'prepare-restore',job:jobId,chainLength:chain.length});
 const paths=chainPaths(staging,chain.length);
 for(const [index,item] of chain.entries())await sendPackage(server,item,paths[index],{signal,own:item===last});
 return {plaintextChecksum:last.plaintextChecksum,chain:chainDescriptor(chain),source:publicSource(last.source)};
}
async function executeRestoreJob(job){
 const details=typeof job.details==='string'?JSON.parse(job.details):job.details;
 const restore=parse(db.prepare('SELECT * FROM restores WHERE id=?').get(details.restoreId));
 const backup=parse(db.prepare('SELECT * FROM backups WHERE id=?').get(details.backupId));
 const server=db.prepare('SELECT * FROM servers WHERE id=?').get(restore.server_id);
 try{
  db.prepare("UPDATE restores SET status='running' WHERE id=?").run(restore.id);
  if(details.oldServerGone&&lockedSite(job.site_id))await requireOldServerGone(job.site_id,server.id,details.oldServerGone.connectionUnproven);
  stage(job.id,'verifying');
  const chain=await authenticatedChain(backup,details.sourceTargetId||null),chained=inChain(chain.map(item=>item.member));
  const {plaintextChecksum,source}=chain.at(-1);
  if(source.role==='copy'){
   const used={targetId:source.targetId,name:source.name,role:'copy',chosen:Boolean(details.sourceTargetId)};
   db.prepare("UPDATE jobs SET details=? WHERE id=? AND status='running'").run(JSON.stringify({...details,source:used}),job.id);details.source=used;
   audit('worker',details.sourceTargetId?'restore.source_chosen':'restore.source_fallback',backup.id,{job:job.id,targetId:source.targetId,targetName:source.name});
  }
  let result;
  const restoreRequest={operation:'restore',job:job.id,plaintextChecksum,externalReadOnly:restore.plan.mappings?.externalReadOnly||[],externalFingerprint:restore.plan.externalReferences?.fingerprint,...(restore.plan.runtime?{runtime:restore.plan.runtime}:{})};
  if(!chained){
   const staging=await transport.remote(server,{operation:'prepare-restore',job:job.id});
   stage(job.id,'transferring');
   await sendPackage(server,chain[0],staging.remotePath,{upload:transport.uploadStream});
   stage(job.id,'restoring');result=await transport.remote(server,restoreRequest);
  }else{
   const staging=await transport.remote(server,{operation:'prepare-restore',job:job.id,chainLength:chain.length});
   const paths=chainPaths(staging,chain.length);
   stage(job.id,'transferring');
   for(const [index,item] of chain.entries())await sendPackage(server,item,paths[index],{upload:transport.uploadStream,own:item===chain.at(-1)});
   stage(job.id,'restoring');result=await transport.remote(server,{...restoreRequest,chain:chainDescriptor(chain)});
  }
  if(identityFor(server).nasKind==='unraid'){
   try{const put=await transport.remote(server,{operation:'nas-template-restore',job:job.id});const templates=Array.isArray(put?.templates)?put.templates.slice(0,20).map(item=>({status:String(item?.status??'').slice(0,20)})):[];result={...result,nasTemplates:templates};audit('worker','restore.nas_template',backup.id,{job:job.id,statuses:templates.map(item=>item.status)});}
   catch{result={...result,nasTemplates:[{status:'failed'}]};}
  }
  if(!transaction(()=>{if(!finishJob(job.id,"status='completed',stage='completed',finished_at=?,details=?",now(),JSON.stringify({...details,result})))return false;
   recordVerification(backup.id,'integrity',{status:'passed',method:'full AES-256-GCM authentication and stored SHA256'},job.id);
   for(const kind of ['isolatedRestore','application'])recordVerification(backup.id,kind,result.verification?.[kind]||{status:'not-tested'},job.id);
   db.prepare("UPDATE restores SET status='completed',plan=? WHERE id=?").run(JSON.stringify({...restore.plan,result}),restore.id);
   audit('worker','restore.completed',backup.id,{job:job.id,containerIds:result.containerIds,networkMode:result.networkMode});return true;}))supersedeRestore(restore.id);
 }catch(error){
  if(restore?.plan?.runtime&&error.code!=='server_not_gone'){try{await transport.remote(server,{operation:'runtime-restore-cleanup',job:job.id,runtime:restore.plan.runtime});}catch{console.error('Cleanup of a failed Podman or rootless restore did not finish.');}}
  if(!transaction(()=>{if(!finishJob(job.id,"status='failed',stage='failed',finished_at=?,error=?",now(),String(error.message).slice(0,1000)))return false;
   if(!['backup_unread','server_not_gone'].includes(error.code))for(const kind of ['isolatedRestore','application'])recordVerification(backup.id,kind,{status:'failed',method:'isolated recovery attempt did not complete'},job.id);
   db.prepare("UPDATE restores SET status='failed' WHERE id=?").run(restore.id);
   audit('worker','restore.failed',backup.id,{job:job.id});return true;}))supersedeRestore(restore.id);
 }
}
function supersedeRestore(restoreId){db.prepare("UPDATE restores SET status='recovery_required' WHERE id=? AND status IN ('queued','running')").run(restoreId);}

export const STAGING_SAFE_AGE_SECONDS=6*3600;
const jobFolder=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function stagingRemovable(item,currentJob){
 if(!item||!jobFolder.test(item.job)||item.job===currentJob||item.finished!==true)return false;
 const row=db.prepare('SELECT status FROM jobs WHERE id=?').get(item.job);
 return row?row.status==='completed':Number(item.ageSeconds)>=STAGING_SAFE_AGE_SECONDS;
}
export async function sweepStaging(server,site,currentJob){
 const listing=await transport.remote(server,{operation:'list-staging',config:site.config});
 if(typeof listing?.root!=='string'||!listing.root.startsWith('/'))return {removed:0,freedBytes:0};
 let removed=0,freedBytes=0;
 for(const item of (Array.isArray(listing.jobs)?listing.jobs:[]).filter(item=>stagingRemovable(item,currentJob)).slice(0,50)){
  try{await transport.remote(server,{operation:'cleanup',root:listing.root.replace(/\/+$/,'')+'/'+item.job});removed++;freedBytes+=Number.isSafeInteger(item.bytes)?item.bytes:0;}catch{ }
 }
 if(removed)audit('worker','staging.swept',server.id,{removed,freedBytes});
 return {removed,freedBytes};
}
export async function finishReconciledBackup(jobId){
 const job=db.prepare("SELECT id,site_id FROM jobs WHERE id=? AND type='backup' AND status='completed'").get(jobId);if(!job)return;
 if(db.prepare('SELECT 1 FROM backup_chain_links l JOIN backups b ON b.id=l.backup_id WHERE b.job_id=?').get(jobId))setForceFull(job.site_id,FORCE.uncommitted);
 const {site,server}=siteInfo(job.site_id);
 await transport.remote(server,{operation:'cleanup',root:(site.config.stagingRoot||'/var/lib/docknest').replace(/\/+$/,'')+'/'+job.id}).catch(()=>{});
 await sweepStaging(server,site,job.id).catch(()=>{});
 await retain(site.id).catch(()=>audit('worker','retention.failed',site.id,{job:job.id}));
}
export function trustedCaptureTime(reported,startedMs,nowMs=Date.now(),skewMs=10*60*1000){
 const ms=typeof reported==='number'?reported*1000:NaN;
 return Number.isFinite(ms)&&ms>=startedMs-skewMs&&ms<=nowMs+skewMs?{ms,adjusted:false}:{ms:nowMs,adjusted:true};
}
export const jobRunners={};
export const captureHooks={};
export async function executeJob(job){
 if(jobRunners[job.type])return jobRunners[job.type](job);
 if(job.type==='scrub')return executeScrub(job);
 if(job.type==='restore')return executeRestoreJob(job);
 const startedMs=Date.now();
 let remoteStage='preflight',contacted=false,artifactTemporary=null,publishedBackup=false;
 const {site,server}=siteInfo(job.site_id);
 try{
  server.onAddress=recordServerAddresses(job.id,server);server.onAddress(null);
  stage(job.id,'preflight');
  const plan=await planBackup(site.id,{site,server});
  const mainStorage=siteMainStorage(site.id);
  const capacity=await storageCapacity({options:mainStorage});
  if(capacity.available===null&&!capacity.unbounded)throw new Error('Backup storage available space could not be verified');
  if(capacity.available!==null&&capacity.available<1024**3)throw new Error('Backup storage has less than 1 GiB free');
  const backupId=id(),directory=backupDirectory(server,site,mainStorage);
  await makeDirectory(directory);
  const direct=site.config.deliveryMode==='direct';
  let result,published,temporary,captured;
  let jobDetails={};try{jobDetails=JSON.parse(job.details||'{}');}catch{}
  const decision=decideCapture({site,plan,directory,jobDetails});
  const onlineDumps=site.config.kind!=='static'&&site.config.onlineDumps===true&&!jobDetails.moveId&&!decision;
  const request={operation:'capture',job:job.id,config:site.config,planFingerprint:plan.fingerprint,diagnostics:process.env.DOCKNEST_CAPTURE_DIAGNOSTICS==='1',...(jobDetails.keepStopped?{keepStopped:true}:{}),...adoption(site.id),...(decision?{incremental:decision.request}:{}),...(onlineDumps?{onlineDumps:true}:{}),...(site.config.kind!=='static'?{keys:keysRequest(server.id)}:{})};
  const onStage=value=>{remoteStage=value;stage(job.id,value);};
  const onDiagnostic=value=>recordBackupDiagnostic(job.id,value);
  const onProgress=value=>recordTransferProgress(job.id,value);
  if(jobDetails.keepStopped)await captureHooks.beforeStop(jobDetails);
  if(direct){
   published=storageJoin(directory,backupFilename(backupId,new Date()));temporary=published+'.partial';artifactTemporary=temporary;
   preparePublication({backupId,jobId:job.id,siteId:site.id,temporary,published,manifest:{complete:false,deliveryMode:'direct'},capturedAt:now()});
   const pass=new Transform({transform(c,e,cb){cb(null,c);}});pass.on('error',()=>{});
   const writing=encryptStream(pass,await openWrite(temporary));writing.catch(error=>pass.destroy(error));
   contacted=true;
   try{result=await transport.remoteCaptureStream(server,request,pass,onStage,onDiagnostic,onProgress);await writing;}
   catch(error){pass.destroy(error);await writing.catch(()=>{});throw error;}
  }else{
   contacted=true;result=await transport.remote(server,request,onStage,onDiagnostic);
   captured=trustedCaptureTime(result.manifest.capturedAt,startedMs);
   published=storageJoin(directory,backupFilename(backupId,new Date(captured.ms)));temporary=published+'.partial';artifactTemporary=temporary;
  }
  captured||=trustedCaptureTime(result.manifest.capturedAt,startedMs);
  result=takeCertificates({serverId:site.server_id,siteId:site.id},takeRouting({serverId:site.server_id},result,'backup'));
  const keyProof=cleanScan(result.keys);
  try{recordHardening(site.id,result.hardening);}catch{ }
  const leftOutModes=new Map(leftOutFolders(result.manifest).map(folder=>[folder.path,folder.mode]));
  const manifest={formatVersion:1,kind:result.manifest.kind||'docker',...(result.manifest.kind==='static'?{documentRoot:result.manifest.documentRoot,staticFiles:result.manifest.staticFiles}:{}),complete:result.manifest.complete,capturedAt:captured.ms/1000,downtimeSeconds:result.manifest.downtimeSeconds,containerDowntimeSeconds:result.manifest.containerDowntimeSeconds,visitorDowntimeSeconds:result.manifest.visitorDowntimeSeconds,shutdownEvidence:result.manifest.shutdownEvidence,originalImages:result.manifest.originalImages.map(image=>({id:image.Id,digests:image.RepoDigests||[]})),architecture:result.manifest.architecture,restoreTested:false,containers:result.manifest.containers.map(c=>({id:c.Id,name:c.Name,image:c.Config.Image,mounts:c.Mounts.map(m=>({type:m.Type,destination:m.Destination,...(leftOutModes.has(m.Source)?{leftOut:leftOutModes.get(m.Source)}:{})}))}))};
  manifest.deliveryMode=direct?'direct':'staged';
  {const recorded=manifestRuntime(result.manifest,site.config?.runtime);if(recorded.error)throw new Error(recorded.error);Object.assign(manifest,recorded);}
  manifest.consistency=result.manifest.consistency;manifest.backupPlan=plan;
  {const automaticRestore=restoreOutcome(result.manifest.automaticRestore);if(automaticRestore)manifest.automaticRestore=automaticRestore;}
  if(result.manifest.backupScope)manifest.backupScope=result.manifest.backupScope;
  if(result.manifest.excludedPaths)manifest.excludedPaths=result.manifest.excludedPaths;
  if(result.manifest.restoreReferences)manifest.restoreReferences=result.manifest.restoreReferences;
  if(result.manifest.probePolicyFallback)manifest.probePolicyFallback=result.manifest.probePolicyFallback;
  if(result.manifest.onlineDumpFallbacks)manifest.onlineDumpFallbacks=result.manifest.onlineDumpFallbacks;
  if(Array.isArray(result.manifest.runtimeDependencies)&&result.manifest.runtimeDependencies.length)manifest.runtimeDependencies=result.manifest.runtimeDependencies.slice(0,90).filter(item=>item&&typeof item.source==='string'&&typeof item.destination==='string').map(item=>({container:String(item.container??'').slice(0,128),source:item.source.slice(0,512),destination:item.destination.slice(0,4096),readOnly:item.readOnly===true}));
  if(keyProof){manifest.keys=keyProof.keys;manifest.keysServerId=server.id;manifest.keysCheck=fingerprintKeyCheck(server.id);}
  if(captured.adjusted)manifest.sourceClock={reportedCapturedAt:Number.isFinite(result.manifest.capturedAt)?result.manifest.capturedAt:null,adjusted:true};
  const chain=chainRecord(decision,result.manifest,{serverId:site.server_id,mainTargetId:targetIdOfPath(directory),plan});
  if(chain)Object.assign(manifest,chain);
  const incrementalDetails=decision?{incremental:chain?{backupKind:chain.backupKind,chainPosition:chain.chain.position,...(chain.incremental.fullReason?{fullReason:chain.incremental.fullReason}:{})}:{backupKind:'full',standardPackage:true}}:{};
  const capturedAt=new Date(captured.ms).toISOString();
  if(direct)completePreparedMetadata(backupId,manifest,capturedAt);
  else{
   preparePublication({backupId,jobId:job.id,siteId:site.id,temporary,published,manifest,capturedAt});
   stage(job.id,'transferring');
   const pass=new Transform({transform(c,e,cb){cb(null,c);}});pass.on('error',()=>{});
   const writing=encryptStream(pass,await openWrite(temporary));writing.catch(error=>pass.destroy(error));
   try{await transport.download(server,result.remotePath,pass,onProgress);await writing;}catch(error){pass.destroy(error);await writing.catch(()=>{});throw error;}
  }
  stage(job.id,'verifying');await syncFile(temporary);const checksum=await verifyEncrypted(temporary);
  const size=(await statFile(temporary)).size;authenticatePublication(backupId,checksum,size);
  const warnings=probeWarnings(job.id,manifest.probePolicyFallback);
  const notCopied=protectedMountWarning(result.manifest.protectedMounts);if(notCopied)warnings.push(notCopied);
  const keysNotCopied=protectedPathWarning(result.manifest.protectedPaths);if(keysNotCopied)warnings.push(keysNotCopied);
  const socketNotCopied=runtimeDependencyWarning(manifest.runtimeDependencies);if(socketNotCopied)warnings.push(socketNotCopied);
  if(captured.adjusted)warnings.push('Source server clock: the reported capture time was outside this job\'s run, so the DockNest server time was recorded. Check the source server clock (NTP).');
  if(decision&&!chain)warnings.push('Incremental backups: the server made a standard full backup. Check that the app server can run the current helper.');
  warnings.push(...onlineDumpWarnings(site.config,{incremental:!!decision,move:!!jobDetails.moveId,fallbacks:manifest.onlineDumpFallbacks}));
  await renameFile(temporary,published);
  const owned=finalizePublication(backupId,{ownedDetails:{backupId,downtimeSeconds:manifest.downtimeSeconds,...(warnings.length?{warnings}:{}),...incrementalDetails,...(jobDetails.moveId?{moveId:jobDetails.moveId}:{}),...(jobDetails.editId?{editId:jobDetails.editId}:{})}});
  publishedBackup=true;
  if(!owned){if(chain)setForceFull(site.id,FORCE.uncommitted);console.error(`Job ${job.id} is no longer running (another worker marked it for recovery); its final status was not written.`);audit('worker','job.superseded',job.id,{});return;}
  audit('worker','backup.completed',site.id,{job:job.id,backupId,size,...(chain?{backupKind:chain.backupKind}:{})});
  if(keyProof)recordKeyScan(site.id,keyProof,{backup:{id:backupId,backupKind:chain?.backupKind??'full',chainId:chain?.chain?.id??null}});
  if(chain){
   if(chain.incremental.fallback)audit('worker','backup.incremental_fallback',site.id,{job:job.id,backupId,reason:chain.incremental.fallback});
   clearForceFull(site.id,decision.force);
   try{await transport.remote(server,{operation:'incremental-commit',job:job.id,siteKey:site.id,config:site.config});}
   catch{setForceFull(site.id,FORCE.uncommitted);audit('worker','backup.incremental_commit_failed',site.id,{job:job.id,backupId});}
   if(!incrementalSettings(site.id).enabled)await discardIncrementalState(site.id,{server});
  }
  await transport.remote(server,{operation:'cleanup',root:result.root}).catch(()=>{});
  await sweepStaging(server,site,job.id).catch(()=>{});
  await retain(site.id).catch(()=>audit('worker','retention.failed',site.id,{job:job.id}));
  checkAfterJob(site.id,false);
 }catch(error){
  const journal=db.prepare('SELECT state FROM artifact_operations WHERE job_id=?').get(job.id);
  if(artifactTemporary&&!publishedBackup&&journal?.state!=='authenticated')await removeFile(artifactTemporary).catch(()=>{});
  const recovery=site.config.kind!=='static' && contacted && !['source_ready','packing'].includes(remoteStage) && !(remoteStage==='preflight'&&error.remoteReported);
  const row=db.prepare('SELECT details FROM jobs WHERE id=?').get(job.id);let details={},damaged;try{details=JSON.parse(row?.details||'{}');}catch{damaged=row.details;}
  if(!recovery)delete details.serverAddresses;
  details.failure={at:now(),lastStage:remoteStage,errorType:error.name||'Error',remoteReported:!!error.remoteReported};
  if(error instanceof ChainIntegrityError){details.failure.code='chain_inconsistent';details.failure.chainCheck=error.reason;setForceFull(site.id,FORCE.inconsistent);audit('worker','backup.incremental_inconsistent',site.id,{job:job.id,reason:error.reason});}
  const cause=error.cause;if(cause&&typeof cause==='object')details.failure.cause={type:String(cause.name||'Error').slice(0,60),...(cause.code!=null?{code:String(cause.code).slice(0,40)}:{}),...(cause.level?{level:String(cause.level).slice(0,40)}:{}),message:String(cause.message||'').replace(/\/[^\s'"]+/g,'[path]').slice(0,240)};
  if(finishJob(job.id,'status=?,stage=?,finished_at=?,error=?,details=?',recovery?'recovery_required':'failed',recovery?'recovery_required':'failed',now(),String(error.message).slice(0,1000),damaged??JSON.stringify(details))){audit('worker','backup.failed',job.site_id,{job:job.id,recoveryRequired:recovery});checkAfterJob(job.site_id,true);}
 }
}
export const MISSED_GRACE_MS=Object.freeze({min:15*60_000,max:60*60_000});
export function missedGraceMs(policy,occurrence){
 const after=nextRunAfter(policy.schedule,policy.timezone,occurrence).getTime();
 return Math.min(MISSED_GRACE_MS.max,Math.max(MISSED_GRACE_MS.min,after-occurrence.getTime()));
}
const missedChecked=new Map();
function noteMissed(policy,occurrence,currentDate){
 try{
  const due=occurrence.toISOString();
  if(missedChecked.get(policy.site_id)===due||currentDate.getTime()-occurrence.getTime()<=missedGraceMs(policy,occurrence))return;
  const recovering=db.prepare("SELECT 1 FROM jobs WHERE site_id=? AND status='recovery_required'").get(policy.site_id);
  const open=recovering||db.prepare("SELECT 1 FROM audit_events WHERE action='backup.missed' AND target=? AND created_at>COALESCE((SELECT MAX(finished_at) FROM jobs WHERE site_id=? AND type='backup' AND status='completed'),'')").get(policy.site_id,policy.site_id);
  if(!open)audit('scheduler','backup.missed',policy.site_id,{scheduledFor:due});
  missedChecked.set(policy.site_id,due);
 }catch{ }
}
const rechecking=new Set();
export function recheckLockedSite(siteId,due){
 const job=db.prepare("SELECT * FROM jobs WHERE site_id=? AND type='backup' AND status='recovery_required' ORDER BY created_at DESC LIMIT 1").get(siteId);
 if(!job||lockUsed(job.id)||rechecking.has(job.id)||movingSite(siteId)||editingSite(siteId))return null;
 let details;try{details=JSON.parse(job.details);}catch{return null;}
 if(details.recoveryCheck?.due===due)return null;
 rechecking.add(job.id);
 const record=check=>db.prepare("UPDATE jobs SET details=json_set(details,'$.recoveryCheck',json(?)) WHERE id=? AND status='recovery_required' AND json_valid(details)").run(JSON.stringify(check),job.id);
 return verifyRecovery(job).then(()=>{
  record({due,at:now(),passed:true});
  if(db.prepare("UPDATE jobs SET status='failed',stage='failed',error='Remote recovery verified automatically' WHERE id=? AND status='recovery_required' AND "+LOCK_NOT_USED).run(job.id).changes===1)audit('worker','job.recovery_verified_automatically',job.id,{site:siteId});
  return true;
 },error=>{record({due,at:now(),passed:false,reason:error?.level==='client-socket'?`DockNest could not connect to the server (${error.code}).`:String(error?.message||error).slice(0,500)});return false;}).finally(()=>rechecking.delete(job.id));
}
const pausedSchedules=new Map();
const pausedBefore=(siteId,reason)=>Boolean(db.prepare("SELECT 1 FROM audit_events WHERE action='schedule.invalid' AND target=? AND json_extract(detail,'$.reason')=? AND created_at>=COALESCE((SELECT MAX(created_at) FROM audit_events WHERE action='policy.update' AND target=?),'')").get(siteId,reason,siteId));
function pauseSchedule(policy,reason){
 db.prepare('UPDATE policies SET next_run=NULL WHERE site_id=? AND next_run IS NOT NULL').run(policy.site_id);
 const state=`${reason}\n${policy.schedule}\n${policy.timezone}`,known=pausedSchedules.get(policy.site_id);
 if(known===state)return;
 pausedSchedules.set(policy.site_id,state);
 if(known===undefined&&pausedBefore(policy.site_id,reason))return;
 audit('scheduler','schedule.invalid',policy.site_id,{reason});
}
const scheduleResumed=policy=>{if(pausedSchedules.get(policy.site_id))pausedSchedules.set(policy.site_id,null);};
export function tickScheduler(currentDate=new Date()){
 if(deploymentHeld(db))return;
 const policies=db.prepare('SELECT * FROM policies WHERE enabled=1 AND site_id NOT IN (SELECT site_id FROM site_archives)').all();
 for(const policy of policies){
  if(!scheduleZone(policy.timezone)){pauseSchedule(policy,'unknown_zone');continue;}
  const next=policy.next_run?new Date(policy.next_run):null;
  if(next&&next>currentDate){scheduleResumed(policy);continue;}
  let upcoming;
  try{upcoming=nextRunAfter(policy.schedule,policy.timezone,currentDate).toISOString();}catch{pauseSchedule(policy,'invalid_schedule');continue;}
  scheduleResumed(policy);
  try{
   if(next){noteMissed(policy,next,currentDate);if(busy(policy.site_id)||movingSite(policy.site_id)||editingSite(policy.site_id)){recheckLockedSite(policy.site_id,next.toISOString());continue;}enqueueBackup(policy.site_id);}
   db.prepare('UPDATE policies SET next_run=? WHERE site_id=?').run(upcoming,policy.site_id);
  }catch(error){console.error(`Scheduler: the backup of app ${policy.site_id} was not queued (${error.message}).`);}
 }
}
export const claimHooks={};
export function claimJob({healOnly=false}={}){
 for(let attempt=0;attempt<20;attempt++){
 db.exec('BEGIN IMMEDIATE');
 try{
  const job=db.prepare(healOnly?CLAIMABLE_HEAL_SQL:CLAIMABLE_JOB_SQL).get();
  if(job?.status==='heal_queued'){
   const reason=claimHooks.heal?claimHooks.heal.check(job):'unavailable';
   if(reason){if(claimHooks.heal)claimHooks.heal.skip(job,reason);else db.prepare("UPDATE jobs SET status='completed',stage='skipped',finished_at=? WHERE id=? AND status='heal_queued'").run(now(),job.id);db.exec('COMMIT');continue;}
  }
  if(job&&db.prepare("UPDATE jobs SET status=CASE status WHEN 'move_queued' THEN 'move_running' WHEN 'test_queued' THEN 'test_running' WHEN 'edit_queued' THEN 'edit_running' WHEN 'heal_queued' THEN 'heal_running' WHEN 'domain_queued' THEN 'domain_running' ELSE 'running' END,stage=CASE WHEN status IN ('test_queued','edit_queued') THEN stage WHEN status='heal_queued' THEN 'restarting' WHEN status='domain_queued' THEN 'checking' ELSE 'preflight' END,started_at=? WHERE id=? AND status=?").run(now(),job.id,job.status).changes!==1){db.exec('COMMIT');return null;}
  db.exec('COMMIT');return job;
 }catch(e){db.exec('ROLLBACK');throw e;}
 }
 return null;
}
