const newest=(rows,time)=>[...rows].sort((a,b)=>String(b[time]||'').localeCompare(String(a[time]||'')))[0];
const failed=job=>job&&['failed','recovery_required'].includes(job.status)?job:null;

export function withBackupStates(state){
 const backupStates=Object.fromEntries(state.sites.map(site=>{
  const backups=(state.backups||[]).filter(backup=>backup.siteId===site.id),jobs=(state.jobs||[]).filter(job=>job.siteId===site.id&&job.type!=='restore-test');
  const last=newest(backups,'capturedAt'),job=failed(newest(jobs.filter(item=>item.type==='backup'&&!['queued','running'].includes(item.status)),'createdAt'));
  return [site.id,{lastBackup:last?{id:last.id,capturedAt:last.capturedAt||last.createdAt,size:last.size,targetId:last.mainTarget?.id||null,downtimeSeconds:last.manifest?.downtimeSeconds??null}:null,hasCheckedBackup:backups.some(backup=>backup.verified||backup.verification?.integrity?.status==='passed'),failedBackupJob:job?{id:job.id,status:job.status,createdAt:job.createdAt}:null,attentionJob:failed(newest(jobs,'createdAt'))}];
 }));
 return {...state,backupStates:{...backupStates,...state.backupStates}};
}
