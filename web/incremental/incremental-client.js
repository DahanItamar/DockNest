export function createIncrementalClient(api){
 const id=encodeURIComponent;
 return {
  get:siteId=>api('/sites/'+id(siteId)+'/incremental'),
  save:(siteId,body)=>api('/sites/'+id(siteId)+'/incremental',body,'PUT')
 };
}
export const chainDownloadUrl=backupId=>'/api/backups/'+encodeURIComponent(backupId)+'/chain-download';
