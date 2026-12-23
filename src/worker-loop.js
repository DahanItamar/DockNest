export const MAINTENANCE_OVERDUE_MS=3600000;
export async function runWorkerLoop({active,maintain,maintenanceOverdue=()=>true,tick,selfBackupDue=()=>false,claimSelfBackup,executeSelfBackup,claimKitCheck,executeKitCheck,claimJob,executeJob,idle,claimInstall,executeInstall,claimLaunch,executeLaunch,claimCopy,executeCopy,claimStorageCheck,executeStorageCheck,claimRepair,executeRepair,maxJobs=()=>1,tickMs=3000}){
 const lanes=new Set();let failure=null;
 const start=work=>{const lane=(async()=>work())().catch(error=>{failure??={error};}).finally(()=>lanes.delete(lane));lanes.add(lane);};
 const ticking=async work=>{
  const timer=setInterval(()=>{try{if(!failure&&active())tick();}catch(error){failure??={error};}},tickMs);
  try{await work();}finally{clearInterval(timer);}
 };
 const claimLane=()=>{
  const install=claimInstall?.();
  if(install)return()=>executeInstall(install);
  const launchStep=active()?claimLaunch?.():null;
  if(launchStep)return()=>executeLaunch(launchStep);
  const job=claimJob();
  return job?()=>executeJob(job):null;
 };
 try{
  while(active()&&!failure){
   if(lanes.size&&(maintenanceOverdue()||selfBackupDue())){await Promise.all(lanes);continue;}
   if(!lanes.size){await maintain();if(!active())break;}
   tick();
   if(!active())break;
   if(!lanes.size){
    const managerJob=claimSelfBackup();
    if(managerJob){await executeSelfBackup(managerJob);continue;}
    if(!active())break;
    const kitCheck=claimKitCheck?.();
    if(kitCheck){await executeKitCheck(kitCheck);continue;}
   }
   const work=lanes.size<maxJobs()?claimLane():null;
   if(work){start(work);if(lanes.size>=maxJobs())await Promise.race(lanes);continue;}
   if(lanes.size){await Promise.race([...lanes,idle()]);continue;}
   const copy=active()?claimCopy?.():null;
   if(copy){await ticking(()=>executeCopy(copy));continue;}
   const check=active()?claimStorageCheck?.():null;
   if(check){await ticking(()=>executeStorageCheck(check));continue;}
   const repair=active()?claimRepair?.():null;
   if(repair)await ticking(()=>executeRepair(repair));else await idle();
  }
 }finally{await Promise.all(lanes);}
 if(failure)throw failure.error;
}
