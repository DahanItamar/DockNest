export const serverReason=server=>server.status&&server.status!=='connected'&&server.status!=='unchecked'?'Needs attention':'';
export const appProblems=({connected,locked,failed,checkFailed,never,testFailed})=>[!connected&&'Not connected',locked?'Needs recovery':failed&&'Last backup failed',checkFailed&&'Backup check failed',never&&'Not backed up yet',testFailed&&'Restore test failed'].filter(Boolean);
export const appReasons=facts=>[...appProblems(facts),facts.reviewDue&&'Needs review',facts.key==='red'&&'A key is missing from the last backup'].filter(Boolean);
export const appFacts=(site,{connected,state,key})=>({connected,locked:!!state?.locked,failed:state?.failedBackupJob?.status==='failed',checkFailed:state?.lastBackup?.integrity==='failed',never:!state?.lastBackup,testFailed:!!site.restoreTestFailed,reviewDue:!!site.reviewDue,key});
export const storageReason=target=>target.needsReconnect?'Needs sign-in':target.lastTestFailedAt?'Last test failed':target.status&&target.status!=='connected'&&target.status!=='unchecked'?'Needs attention':'';
export const domainReason=status=>status==='failed'?'Failed':status==='needs-review'?'Needs review':'';
export const alertReason=node=>node.needsConnection?'Needs a connection':node.lastSend==='failed'?'Last message failed':'';

export function attentionList({groups,storage=[],domains=[],alerts=[],appFacts,domainStatus}){
 const item=(type,id,name,line,reasons)=>({type,id,name,line,reasons:reasons.filter(Boolean)});
 return [
  ...groups.filter(g=>g.server).map(g=>item('server',g.server.id,g.server.name,'Server',[serverReason(g.server)])),
  ...groups.flatMap(g=>g.sites.map(site=>item('app',site.id,site.name,g.server?'App on '+g.server.name:'App, not on a server',appReasons(appFacts(site))))),
  ...storage.map(t=>item('storage',t.id,t.name,'Backup storage',[storageReason(t)])),
  ...domains.map(n=>item('domain',n.id,n.id,'Domain',[domainReason(domainStatus(n.id))])),
  ...alerts.map(n=>item('alert',n.id,n.name,'Alert channel',[alertReason(n)])),
 ].filter(x=>x.reasons.length);
}
