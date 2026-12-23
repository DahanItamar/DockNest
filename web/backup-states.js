import {levelEvidence} from './verification-core.js';

export const RECOVERY_FIRST='Review the recovery first.';
const newestFirst=(rows,time)=>[...rows].sort((a,b)=>String(b[time]||'').localeCompare(String(a[time]||'')));
const failed=job=>job&&['failed','recovery_required'].includes(job.status)?job:null;
const integrityOf=backup=>levelEvidence(backup,'integrity').status;

export function backupStatesFromLists({sites=[],backups=[],jobs=[]}){
 return Object.fromEntries(sites.map(site=>{
  const own=newestFirst(backups.filter(backup=>backup.siteId===site.id),'capturedAt'),appJobs=newestFirst(jobs.filter(job=>job.siteId===site.id&&job.type!=='restore-test'),'createdAt');
  const last=own[0],good=own.find(backup=>integrityOf(backup)==='passed'),lock=appJobs.find(item=>item.status==='recovery_required'&&item.type!=='site-move'),job=failed(appJobs.find(item=>item.type==='backup'&&!['queued','running'].includes(item.status)));
  return [site.id,{
   lastBackup:last?{id:last.id,capturedAt:last.capturedAt||last.createdAt,size:last.size,targetId:last.mainTarget?.id||null,integrity:integrityOf(last),downtimeSeconds:last.manifest?.downtimeSeconds??null}:null,
   lastGoodBackup:good?{id:good.id,capturedAt:good.capturedAt||good.createdAt}:null,
   hasCheckedBackup:!!good,
   locked:!!lock,
   failedBackupJob:job?{id:job.id,status:job.status,createdAt:job.createdAt}:null,
   attentionJob:lock||failed(appJobs[0]),
  }];
 }));
}
export const withBackupStates=state=>state.backupStates?state:{...state,backupStates:backupStatesFromLists(state)};
