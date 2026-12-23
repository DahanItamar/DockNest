export function createAlertsClient(api){
 const id=x=>encodeURIComponent(x);
 return {
  load:()=>api('/alerts'),
  createNode:body=>api('/alerts/nodes',body),
  updateNode:(nodeId,body)=>api('/alerts/nodes/'+id(nodeId),body,'PATCH'),
  deleteNode:nodeId=>api('/alerts/nodes/'+id(nodeId),undefined,'DELETE'),
  testNode:nodeId=>api('/alerts/nodes/'+id(nodeId)+'/test',{}),
  createRule:body=>api('/alerts/rules',body),
  updateRule:(ruleId,body)=>api('/alerts/rules/'+id(ruleId),body,'PATCH'),
  deleteRule:ruleId=>api('/alerts/rules/'+id(ruleId),undefined,'DELETE'),
  reauth:(password,code)=>api('/auth/reauth',{password,code})
 };
}
export const EVENT_LABEL={'backup.failed':'Backup failed','backup.succeeded':'Backup succeeded','move.finished':'Move finished','move.needs_you':'Move needs you','server.unreachable':'Server unreachable','server.disk_low':'Disk almost full','update.available':'Update available','restore_test.failed':'Restore test failed','restore_test.couldnt_run':'Restore test couldn’t run','restore_test.recovered':'Restore test passed again','restore_test.needs_you':'Restore test needs clean-up','backup.copy_failed':'Backup copy failed','backup.copy_recovered':'Backup copy recovered','backup.copy_gave_up':'Backup copy gave up','certificate.expiring':'Certificate expiring','certificate.renewal_failed':'Certificate renewal failed','edit.rolled_back':'Change undone','edit.needs_you':'Change needs you','self_heal.restarted':'Container restarted','self_heal.gave_up':'Self-heal stopped','config.changed':'Configuration changed','maintenance.needs_you':'Maintenance did not end','maintenance.recovered':'Maintenance ended','backup.damaged':'Backup damaged','storage.check_couldnt_run':'Storage check couldn’t run','storage.limit_unmet':'Space limit not met','storage.protection_lost':'Delete protection lost'};
const SITE=['backup.failed','backup.succeeded','backup.copy_failed','backup.copy_recovered','backup.copy_gave_up','move.finished','move.needs_you','restore_test.failed','restore_test.couldnt_run','restore_test.recovered','restore_test.needs_you','certificate.expiring','certificate.renewal_failed','edit.rolled_back','edit.needs_you','self_heal.restarted','self_heal.gave_up','config.changed','backup.damaged','maintenance.needs_you','maintenance.recovered'];
export const EVENTS_FOR={site:SITE,server:[...SITE,'server.unreachable','server.disk_low'],docknest:[...SITE,'server.unreachable','server.disk_low','update.available','storage.check_couldnt_run','storage.limit_unmet','storage.protection_lost']};
export const DEFAULT_EVENTS={site:['backup.failed','restore_test.failed'],server:['backup.failed','restore_test.failed','server.unreachable','server.disk_low'],docknest:['backup.failed','restore_test.failed','server.unreachable','server.disk_low','update.available']};
export const words=events=>(events||[]).filter(e=>EVENT_LABEL[e]).map(e=>EVENT_LABEL[e]).join(', ');
export function lineLabel(events){const list=(events||[]).filter(e=>EVENT_LABEL[e]);return list.length<=2?words(list):list.slice(0,2).map(e=>EVENT_LABEL[e]).join(', ')+` and ${list.length-2} more`}
export const nodeOf=rule=>rule.nodeId||rule.channelId;
export const sameSource=(rule,source)=>rule.sourceKind===source.kind&&(rule.sourceId||null)===(source.id||null);
export const sourcesOf=(rules,nodeId)=>new Set(rules.filter(r=>nodeOf(r)===nodeId).map(r=>r.sourceKind+':'+(r.sourceId||''))).size;
