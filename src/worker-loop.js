export async function runWorkerLoop({active,maintain,tick,claimSelfBackup,executeSelfBackup,claimKitCheck,executeKitCheck,claimJob,executeJob,idle,claimInstall,executeInstall,claimLaunch,executeLaunch,claimCopy,executeCopy,claimStorageCheck,executeStorageCheck}){
 while(active()){
  await maintain();
  if(!active())break;
  tick();
  if(!active())break;
  const managerJob=claimSelfBackup();
  if(managerJob){await executeSelfBackup(managerJob);continue;}
  if(!active())break;
  const kitCheck=claimKitCheck?.();
  if(kitCheck){await executeKitCheck(kitCheck);continue;}
  const install=claimInstall?.();
  if(install){await executeInstall(install);continue;}
  const launchStep=active()?claimLaunch?.():null;
  if(launchStep){await executeLaunch(launchStep);continue;}
  const job=claimJob();
  if(job){await executeJob(job);continue;}
  const copy=active()?claimCopy?.():null;
  if(copy){await executeCopy(copy);continue;}
  const check=active()?claimStorageCheck?.():null;
  if(check)await executeStorageCheck(check);else await idle();
 }
}
