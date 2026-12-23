export const MAINTENANCE_OVERDUE_MS=3600000;
const FAILED_TRIES=3,TRY_AGAIN=Symbol('try again');
export async function runWorkerLoop({active,maintain,maintenanceOverdue=()=>true,tick,selfBackupDue=()=>false,claimSelfBackup,executeSelfBackup,claimKitCheck,executeKitCheck,claimJob,executeJob,idle,claimInstall,executeInstall,claimLaunch,executeLaunch,claimCopy,executeCopy,claimStorageCheck,executeStorageCheck,claimRepair,executeRepair,maxJobs=()=>1,tickMs=3000}){
 const lanes=new Set();let failure=null,failed=0;
 const start=work=>{const lane=(async()=>work())().catch(error=>{failure??={error};}).finally(()=>lanes.delete(lane));lanes.add(lane);};
 const failedTry=error=>{if(++failed>=FAILED_TRIES)failure={error};else console.error('The worker lease or the schedule could not be checked; it is tried again.');};
 const holding=()=>{try{return active();}catch(error){failedTry(error);throw TRY_AGAIN;}};
 const tryTick=()=>{
  try{if(active())tick();failed=0;return true;}
  catch(error){failedTry(error);return false;}
 };
 const ticking=async work=>{
  const timer=setInterval(()=>{if(!failure)tryTick();},tickMs);
  try{await work();}finally{clearInterval(timer);}
 };
 const claimLane=()=>{
  const install=claimInstall?.();
  if(install)return()=>executeInstall(install);
  const launchStep=holding()?claimLaunch?.():null;
  if(launchStep)return()=>executeLaunch(launchStep);
  const job=claimJob();
  return job?()=>executeJob(job):null;
 };
 const round=async()=>{
  if(!holding())return false;
  if(lanes.size&&(maintenanceOverdue()||selfBackupDue())){await ticking(()=>Promise.all(lanes));return true;}
  if(!lanes.size){await maintain();if(!holding())return false;}
  if(!tryTick())throw TRY_AGAIN;
  if(!holding())return false;
  if(!lanes.size){
   const managerJob=claimSelfBackup();
   if(managerJob){await ticking(()=>executeSelfBackup(managerJob));return true;}
   if(!holding())return false;
   const kitCheck=claimKitCheck?.();
   if(kitCheck){await ticking(()=>executeKitCheck(kitCheck));return true;}
  }
  const work=lanes.size<maxJobs()?claimLane():null;
  if(work){start(work);if(lanes.size>=maxJobs())await ticking(()=>Promise.race(lanes));return true;}
  if(lanes.size){await Promise.race([...lanes,idle()]);return true;}
  const copy=holding()?claimCopy?.():null;
  if(copy){await ticking(()=>executeCopy(copy));return true;}
  const check=holding()?claimStorageCheck?.():null;
  if(check){await ticking(()=>executeStorageCheck(check));return true;}
  const repair=holding()?claimRepair?.():null;
  if(repair)await ticking(()=>executeRepair(repair));else await idle();
  return true;
 };
 try{
  for(let running=true;running&&!failure;){
   try{running=await round();}
   catch(error){if(error!==TRY_AGAIN)throw error;if(!failure)await new Promise(done=>setTimeout(done,tickMs));}
  }
 }finally{await Promise.all(lanes);}
 if(failure)throw failure.error;
}
