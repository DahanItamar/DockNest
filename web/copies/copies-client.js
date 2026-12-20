export function createCopiesClient(api){
 const id=encodeURIComponent;
 return {
  siteStorage:siteId=>api('/sites/'+id(siteId)+'/storage'),
  saveSiteStorage:(siteId,body)=>api('/sites/'+id(siteId)+'/storage',body,'PUT'),
  destinations:()=>api('/storage-targets'),
  retryCopy:(backupId,targetId)=>api('/backups/'+id(backupId)+'/copies/'+id(targetId)+'/retry',{}),
  removeDestination:targetId=>api('/storage-targets/'+id(targetId),null,'DELETE'),
  forgetLostFiles:targetId=>api('/storage-targets/'+id(targetId)+'/lost-files/forget',{confirm:true}),
  confirmFolder:targetId=>api('/storage-targets/'+id(targetId)+'/folder/confirm',{confirm:true}),
  deleteCopies:(targetId,{includePinned,includeLastPackages}={})=>api('/storage-targets/'+id(targetId)+'/copies/delete',{...(includePinned?{includePinned:true}:{}),...(includeLastPackages?{includeLastPackages:true}:{})}),
  reauth:(password,code)=>api('/auth/reauth',{password,code})
 };
}
