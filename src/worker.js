import { db } from './db.js';
import { config } from './config.js';
import { mkdir, access } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { tickScheduler,verifyEncrypted,finishReconciledBackup,failInterruptedScrubs } from './engine.js';
import { reconcileArtifacts,claimCopy,recoverInterruptedCopies } from './artifact-journal.js';
import { executeCopy,maintainCopies } from './backup-copies.js';
import { tickSelfBackup,selfBackupDue,claimSelfBackup,executeSelfBackup,recoverInterruptedSelfBackups,pruneSelfBackups } from './self-backup.js';
import { claimKitCheck,executeKitCheck,queueKitCheckAfterBackup,requeueInterruptedKitChecks } from './kit-check.js';
import { acquireLease,renewLease,releaseLease,LEASE_TTL_MS } from './worker-lease.js';
import { runWorkerLoop, MAINTENANCE_OVERDUE_MS } from './worker-loop.js';
import { tickUpdateCheck } from './updates/check.js';
import { tickMoves } from './moves/engine.js';
import { tickRestoreTests, recoverInterruptedRestoreTests } from './restore-tests/engine.js';
import { tickRestoreTestSchedule } from './restore-tests/scheduler.js';
import { tickClientReports } from './reports/send.js';
import { tickSiteEdits, recoverInterruptedSiteEdits } from './site-edits/engine.js';
import { failInterruptedInstalls } from './installs.js';
import { tickAlerts, tickReachability } from './alerts/detect.js';
import { purge as purgeNotifications } from './notifications/store.js';
import { interruptLaunchSteps } from './launches/claim.js';
import { tickLaunches } from './launches/engine.js';
import { tickSelfHeal, recoverInterruptedHeals, purgeSelfHealEvents, healRunner, cancelRechecks, haltSelfHeal } from './self-heal/engine.js';
import { syncStreams, stopStreams } from './self-heal/streams.js';
import { recoverInterruptedDomainChecks } from './domains/jobs.js';
import { maintenanceRunner, queueDueEnds, recoverInterruptedMaintenance, runMaintenanceJobs } from './maintenance/control.js';
import { maintenanceChecks, tickChecks } from './maintenance/checks.js';
import { settleAllProtection } from './storage/protection.js';
import { tickApiTokenReminders } from './api-tokens/reminders.js';
import { enforceLimits, limitsDirty, limitsSet, recoverLimitOperations } from './storage-limit.js';
import { tickStorageCheck, claimStorageCheckItem, executeStorageCheckItem, recoverInterruptedStorageChecks } from './storage-check/engine.js';
import { claimVerificationRepair, executeVerificationRepair } from './storage-check/repair.js';
import { parallelJobs } from './parallel-jobs.js';
import { clearLaneHolds } from './lane-holds.js';
import { laneWork } from './worker-lanes.js';
if(config.storage.mode==='local')await mkdir(config.backupDir,{recursive:true,mode:0o700});
try{await access(join(config.dataDir,'worker.lock'));console.warn('Ignoring legacy worker.lock: single-worker exclusion now uses the SQLite worker lease. Delete it once no pre-lease worker or migration runs.');}catch{ }
const holder=randomUUID();
let lease,waiting=false;
while(!(lease=acquireLease(db,holder)).acquired){if(!waiting){console.log(`Worker lease held by another process until ${new Date(lease.lease.expires_at).toISOString()}; waiting.`);waiting=true;}await new Promise(r=>setTimeout(r,5000));}
if(lease.takeover)console.warn(`Took over expired worker lease (last renewed ${lease.previous.renewed_at}); interrupted jobs become recovery_required.`);
db.prepare("UPDATE jobs SET status='failed',stage='failed',error='Worker interrupted; the move resumes from its journal.',finished_at=? WHERE status='move_running'").run(new Date().toISOString());
clearLaneHolds();
recoverInterruptedRestoreTests();
recoverInterruptedSiteEdits();
failInterruptedInstalls();
interruptLaunchSteps();
recoverInterruptedHeals();
recoverInterruptedDomainChecks();
recoverInterruptedMaintenance();
try{settleAllProtection();}catch{console.error('Delete protection states could not be recorded at start; they are recorded at the next storage test.');}
recoverInterruptedStorageChecks();
failInterruptedScrubs();
db.prepare("UPDATE jobs SET status='recovery_required',stage='recovery_required',error='Worker interrupted. Inspect remote recovery.json and health before clearing recovery.',finished_at=? WHERE status='running'").run(new Date().toISOString());
let stopping=false,lost=false;
await recoverInterruptedSelfBackups();
requeueInterruptedKitChecks();
try{await recoverLimitOperations();}catch{console.error('Space limit recovery is pending; it is retried by maintenance.');}
try{await recoverInterruptedCopies(verifyEncrypted);}catch{console.error('Backup copy recovery is pending; it is retried by the copy step.');}
healRunner.active=()=>!stopping&&!lost;
maintenanceRunner.active=maintenanceChecks.active=healRunner.active;
function tickMaintenance(){try{queueDueEnds();runMaintenanceJobs();tickChecks();}catch{console.error('Maintenance work could not be started; it is tried again.');}}
function heartbeat(running=true){db.prepare("INSERT INTO settings VALUES ('worker_heartbeat',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({running,lastSeen:new Date().toISOString()}));}
function renew(){if(lost)return false;if(renewLease(db,holder))return true;lost=stopping=true;console.error('Worker lease lost to another process; no further jobs will be claimed.');try{haltSelfHeal();stopStreams();}catch{ }return false;}
heartbeat();
const heartbeatTimer=setInterval(()=>{try{if(!renew())return;heartbeat();}catch{console.error('The worker lease could not be renewed; it is tried again.');return;}if(!stopping)try{syncStreams();tickSelfHeal();tickMaintenance();tickClientReports();}catch{ }},LEASE_TTL_MS/4);
let signals=0;
for(const event of ['SIGINT','SIGTERM'])process.on(event,()=>{if(++signals>1){console.error(`${event} received again; exiting without draining. The lease expires in ${LEASE_TTL_MS/1000}s and interrupted jobs become recovery_required on next start.`);process.exit(1);}stopping=true;console.log(`${event} received; draining: no new jobs will be claimed, waiting for the running jobs to finish.`);});
try{
 let reconcileAt=0;
 const maintain=async()=>{if(Date.now()<reconcileAt){if(limitsDirty()&&!stopping)try{await enforceLimits();}catch{ }return;}const reconciliation=await reconcileArtifacts(verifyEncrypted,{checkCompleted:true,onJobCompleted:finishReconciledBackup});db.prepare("INSERT INTO settings VALUES('artifact_reconciliation',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({...reconciliation,checkedAt:new Date().toISOString()}));if(!stopping)try{await pruneSelfBackups();}catch{ }if(!stopping)try{await maintainCopies(Date.now(),verifyEncrypted);}catch{ }if(!stopping)try{await recoverLimitOperations();await enforceLimits();}catch{ }try{purgeSelfHealEvents();}catch{ }try{purgeNotifications();}catch{ }reconcileAt=Date.now()+300000;};
 await runWorkerLoop({active:()=>!stopping&&renew(),maxJobs:()=>parallelJobs(db),maintain,maintenanceOverdue:()=>Date.now()>=reconcileAt+MAINTENANCE_OVERDUE_MS||limitsDirty()&&limitsSet(),selfBackupDue,tick:()=>{tickScheduler();tickSelfBackup();tickUpdateCheck({db});tickMoves();tickRestoreTestSchedule();tickRestoreTests();tickSiteEdits();tickLaunches();tickAlerts();tickReachability();syncStreams();tickSelfHeal();tickStorageCheck();tickMaintenance();tickApiTokenReminders();},claimSelfBackup,executeSelfBackup:async run=>{if(await executeSelfBackup(run))queueKitCheckAfterBackup();},claimKitCheck,executeKitCheck,...laneWork(holder),claimCopy:()=>claimCopy(),executeCopy:copy=>executeCopy(copy,verifyEncrypted),claimStorageCheck:()=>claimStorageCheckItem(),executeStorageCheck:executeStorageCheckItem,claimRepair:()=>claimVerificationRepair(),executeRepair:backup=>executeVerificationRepair(backup,{active:()=>!stopping&&!lost}),idle:()=>new Promise(r=>setTimeout(r,3000))});
}finally{clearInterval(heartbeatTimer);stopStreams();cancelRechecks();await healRunner.running;await Promise.all([...maintenanceRunner.running.values(),maintenanceChecks.running]);if(!lost){heartbeat(false);releaseLease(db,holder);console.log('Worker drained; lease released.');}}
process.exit(lost?1:0);
