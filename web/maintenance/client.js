export function createMaintenanceClient(api){
 const id=value=>encodeURIComponent(value),path=scope=>'/maintenance/designs/'+scope.split('/').map(id).join('/');
 const ids=siteIds=>siteIds?{siteIds}:{};
 return {
  apps:async()=>(await api('/maintenance/apps')).apps,
  designs:()=>api('/maintenance/designs'),
  clients:async()=>(await api('/clients')).clients,
  alerts:()=>api('/alerts'),
  custom:()=>api('/maintenance/custom'),
  job:jobId=>api('/jobs/'+id(jobId)),
  check:siteIds=>api('/maintenance/check',ids(siteIds),'POST'),
  publish:siteIds=>api('/maintenance/publish',ids(siteIds),'POST'),
  turn:(siteId,body)=>api('/sites/'+id(siteId)+'/maintenance',body,'POST'),
  limit:(siteId,limitMinutes)=>api('/sites/'+id(siteId)+'/maintenance/limit',{limitMinutes},'PATCH'),
  setUp:siteId=>api('/sites/'+id(siteId)+'/maintenance/setup',{},'POST'),
  save:(scope,design)=>api(path(scope),design,'PUT'),
  remove:scope=>api(path(scope),undefined,'DELETE'),
  addLogo:file=>api('/maintenance/logos',file,'POST'),
 };
}
