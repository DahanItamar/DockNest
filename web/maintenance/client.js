export function createMaintenanceClient(api){
 const id=value=>encodeURIComponent(value),path=scope=>'/maintenance/designs/'+scope.split('/').map(id).join('/');
 const ids=siteIds=>siteIds?{siteIds}:{};
 return {
  apps:async()=>(await api('/maintenance/apps')).apps,
  designs:()=>api('/maintenance/designs'),
  clients:async()=>(await api('/clients')).clients,
  alerts:()=>api('/alerts'),
  custom:()=>api('/maintenance/custom'),
  addCustom:async design=>(await api('/maintenance/custom',design,'POST')).design,
  changeCustom:async(designId,design)=>(await api('/maintenance/custom/'+id(designId),design,'PUT')).design,
  readCustom:async designId=>(await api('/maintenance/custom/'+id(designId))).design,
  checkHtml:page=>api('/maintenance/html/check',page,'POST'),
  addHtml:design=>api('/maintenance/html',design,'POST'),
  changeHtml:(designId,design)=>api('/maintenance/html/'+id(designId),design,'PUT'),
  removeCustom:designId=>api('/maintenance/custom/'+id(designId),undefined,'DELETE'),
  addPicture:file=>api('/maintenance/pictures',file,'POST'),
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
