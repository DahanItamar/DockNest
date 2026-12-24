const ACTIONS={
 'auth.login':'Signed in','auth.login_failed':'Sign-in failed','auth.logout':'Signed out','auth.reauth':'Re-authenticated','auth.setup':'Administrator set up','auth.enrolled':'Account enrolled',
 'updater.requested':'Update requested','updater.refused':'Update refused','updater.finished':'Update finished','updater.acknowledged':'Updater acknowledged','updater.resolved':'Update resolved',
 'update.consent':'Update check choice saved','update.settings':'Update settings changed',
 'job.superseded':'Job superseded','job.recovery_acknowledged':'Recovery acknowledged',
 'backup.enqueue':'Backup queued','backup.completed':'Backup completed','backup.failed':'Backup failed','site.storage_update':'App storage changed','backup.pin':'Backup pin changed','backup.download':'Backup downloaded','backup.download_zip':'Backup downloaded as zip',
 'backup.scrub.enqueue':'Integrity check queued','backup.scrub.completed':'Integrity check completed','backup.scrub.failed':'Integrity check failed',
 'restore.enqueue':'Restore queued','restore.old_server_gone':'Old server confirmed gone','restore.completed':'Restore completed','restore.failed':'Restore failed',
 'server.create':'Server added','server.update':'Server updated','server.details_updated':'Server details updated','server.test':'Server tested','server.connected':'Server connected','server.key_prepared':'Server key prepared','server.cleanup':'Server cleanup','coverage.skip':'Item skipped in coverage','coverage.unskip':'Item unskipped in coverage',
 'site.create':'App added','site.update':'App updated','site.removed':'App removed','site.restore_decision':'Restore check answer saved','site.restore_decision_removed':'Restore check answer removed','policy.update':'Schedule updated','settings.backup_defaults':'Backup defaults changed',
 'storage.connected':'Storage connected','storage.folder_confirmed':'Storage folder confirmed as the right disk','storage.lost_files_forgotten':'Records of unreachable folder files removed','storage.selected':'Storage selected','storage.test':'Storage tested',
 'storage.write_mode':'Storage write mode detected','storage.protection_lost':'Storage delete protection lost','storage.write_mode_unverified':'Append-only not verified','storage.delete_refused':'Storage refused a delete','storage.leftovers_kept':'Storage kept leftover files','storage.kept_released':'Kept backups released for retention','storage.probe_kept':'Storage kept test files','retention.kept_by_storage':'Backup kept by append-only storage','backup.copy_kept_by_storage':'Copy kept by append-only storage',
 'map_group.created':'Map group created','map_group.renamed':'Map group renamed','map_group.members':'Map group apps changed','map_group.removed':'Map group removed','site.note_changed':'App note changed',
 'maintenance.design':'Maintenance page designed','maintenance.set':'Maintenance mode changed',
 'api_token.created':'API token created','api_token.revoked':'API token revoked','api_token.removed':'API token removed','api_token.used':'API token used','api_token.denied':'API token refused',
 'access.invitation_created':'Invitation created','access.invitation_revoked':'Invitation revoked','access.account_revoked':'Account revoked','access.universal_password_changed':'Shared password changed',
 'retention.deferred':'Retention deferred','retention.failed':'Retention failed','retention.reconciliation_pending':'Retention check pending','retention.copy_record_forgotten':'Copy record forgotten','backup.copy_delete_failed':'Copy not deleted','schedule.invalid':'Schedule paused',
 'boot_recovery.installed':'Boot recovery installed','publication.reconciled':'Publication reconciled','publication.reconciliation_pending':'Publication check pending','publication.completed_package_review_required':'Publication needs review',
};
const MORE={
 'auth.recovery_login':'Signed in with a recovery code',
 'alert.channel.create':'Alert channel added','alert.channel.update':'Alert channel changed','alert.channel.delete':'Alert channel removed','alert.channel.test':'Alert channel tested',
 'alert.credential.create':'Alert sign-in saved','alert.credential.update':'Alert sign-in changed','alert.credential.delete':'Alert sign-in removed','alert.credential.test':'Alert sign-in tested',
 'alert.node.create':'Alert contact added','alert.node.update':'Alert contact changed','alert.node.delete':'Alert contact removed','alert.node.test':'Alert contact tested',
 'alert.rule.create':'Alert rule added','alert.rule.update':'Alert rule changed','alert.rule.delete':'Alert rule removed',
 'alerts.certificate_days':'Certificate warning days changed','alerts.operators_manage':'Who can manage alerts changed','alerts.private_network':'Alerts to private addresses changed',
 'backup.copy_verified':'Backup copy checked','backup.copy_failed':'Backup copy failed','backup.copy_gave_up':'Backup copy given up','backup.copy_recovered':'Backup copy recovered','backup.copy_resumed':'Backup copy resumed','backup.copy_retry':'Backup copy retried','backup.copy_retry_requested':'Backup copy retry requested','backup.copy_skipped':'Backup copy skipped','backup.copy_yielded':'Backup copy paused for another job','backup.copy_orphan_removed':'Unused backup copy removed','backup.copy_deletion_deferred':'Backup copy deletion postponed',
 'backup.damaged':'Backup found damaged','backup.main_removed':'Main backup removed','backup.removed':'Backup removed','backup.missed':'Scheduled backup missed','backup.full_now':'Full backup requested','backup.integrity_failed':'Backup integrity check failed','backup.verification_restored':'Backup verified again',
 'backup.download_chain':'Backup chain downloaded','backup.download_chain_failed':'Backup chain download failed','backup.zip_prepare':'Backup download prepared','backup.zip_cancel':'Backup download cancelled','backup.zip_download_failed':'Backup download failed','backup.scrub.not_visible':'Backup not found during integrity check','backup.scrub.storage_away':'Integrity check could not reach the storage','backup.scrub.unreadable':'Integrity check could not read a file',
 'backup.incremental_commit_failed':'Incremental backup could not be saved','backup.incremental_fallback':'Incremental backup replaced by a full backup','backup.incremental_inconsistent':'Incremental backup chain needs a full backup',
 'site.incremental_update':'Incremental backup setting changed','site.incremental_discarded':'Incremental backup history discarded','site.incremental_discard_failed':'Incremental backup history could not be discarded',
 'client.create':'Client added','client.update':'Client changed','client.delete':'Client removed','client.report':'Client report created','client.report.sent':'Client report sent','client.report.failed':'Client report failed','client.report.send_test':'Test client report sent',
 'config.changed':'Configuration changed','config.known_good':'Configuration saved as known good',
 'connection.create':'Connection added','connection.update':'Connection changed','connection.delete':'Connection removed','connection.test':'Connection tested',
 'deploy_key.created':'Deploy key created','deploy_key.deleted':'Deploy key removed','deploy_key.pinned':'Deploy key pinned',
 'dns.connect':'DNS provider connected','dns.disconnect':'DNS provider disconnected','domain.check':'Domain checked',
 'emergency.split':'Emergency kit split','emergency.resplit':'Emergency kit split again','emergency.retired':'Emergency key retired','emergency.kit_written':'Emergency kit saved','emergency.kit_failed':'Emergency kit could not be saved','emergency.old_kits_deleted':'Old emergency kits removed',
 'job.recovery_verified_automatically':'Recovery verified automatically',
 'keys.rebaselined':'App fingerprints re-checked after a key change',
 'launch.requested':'App launch requested','launch.saved':'App launch saved','launch.retry':'App launch retried','launch.cancel':'App launch cancel requested','launch.cancelled':'App launch cancelled','launch.remove':'App launch removed','launch.check_dns':'App launch DNS checked','launch.needs_attention':'App launch needs attention',
 'maintenance.design_removed':'Maintenance design removed','maintenance.logo_added':'Maintenance logo added','maintenance.picture_added':'Maintenance picture added','maintenance.custom_added':'Own maintenance design added','maintenance.custom_changed':'Own maintenance design changed','maintenance.custom_removed':'Own maintenance design deleted',
 'maintenance.setup':'Maintenance page set up','maintenance.setup_failed':'Maintenance page setup failed','maintenance.publish':'Maintenance pages publish requested','maintenance.published':'Maintenance page published','maintenance.publish_failed':'Maintenance page not published','maintenance.opened_anyway':'App opened without its checks','maintenance.limit':'Maintenance time limit changed','maintenance.ended':'Maintenance ended at its time limit','maintenance.end_failed':'Maintenance did not end at its time limit',
 'move.start':'App move started','move.preview':'App move previewed','move.continue':'App move continued','move.resolve':'App move resolved','move.cancel':'App move cancel requested','move.complete':'App move completed','move.cleanup':'App move cleanup','move.cleanup.start':'App move cleanup started','move.disable_old.start':'Old app copy switch-off started','move.switch_back':'App move switched back','move.switch_back.start':'App move switch-back started','move.step.switch_dns':'App move DNS switched','move.forget_old':'Old app copy forgotten','move.keep_new':'New app copy kept after a stopped switch back',
 'restore.nas_template':'NAS restore template used','restore.source_chosen':'Restore source chosen','restore.source_fallback':'Restore used another source',
 'restore_test.enqueue':'Restore test queued','restore_test.started':'Restore test started','restore_test.settings':'Restore test settings changed','restore_test.skipped':'Restore test skipped','restore_test.cancel_requested':'Restore test cancel requested','restore_test.cleaned':'Restore test cleaned up','restore_test.cleanup_failed':'Restore test cleanup failed','restore_test.cleanup_retry':'Restore test cleanup retried','restore_test.recovery_acknowledged':'Restore test recovery acknowledged','restore_test.passed':'Restore test passed','restore_test.failed':'Restore test failed','restore_test.cancelled':'Restore test cancelled','restore_test.couldnt_run':'Restore test could not run',
 'runbook.copy_written':'Recovery guide copy saved','runbook.copy_failed':'Recovery guide copy failed','runbook.login_note':'Recovery guide sign-in note changed','runbook.notes':'Recovery guide notes changed','runbook.pdf':'Recovery guide PDF created',
 'self_heal.enabled':'Self-heal turned on','self_heal.disabled':'Self-heal turned off','self_heal.changed':'Self-heal settings changed','self_heal.restarted':'Self-heal restarted a container','self_heal.unconfirmed':'Self-heal restart, result unknown','self_heal.gave_up':'Self-heal gave up',
 'server.install.requested':'Server install requested','server.install.completed':'Server install completed','server.install.failed':'Server install failed',
 'settings.parallel_jobs':'Backups at the same time changed',
 'site.edit.requested':'App change requested','site.edit.retry':'App change retried','site.edit.cancel_requested':'App change cancel requested','site.edit.needs_attention':'App change needs attention','site.edit.restore_backup':'App change restored from a backup','site.edit.done':'App change completed','site.edit.rolled_back':'App change rolled back','site.edit.failed':'App change failed','site.edit.cancelled':'App change cancelled',
 'staging.swept':'Leftover staging files removed',
 'storage.authorize_started':'Storage sign-in started','storage.reconnect_needed':'Storage needs to be reconnected','storage.reconnected':'Storage reconnected','storage.removed':'Storage removed','storage.copies_delete':'Backup copies deleted from storage',
 'storage.limit_set':'Space limit set','storage.limit_removed':'Space limit removed','storage.limit_pruned':'Backups removed to stay under the space limit','storage.limit_unmet':'Space limit could not be kept',
 'storage_check.started':'Storage check started','storage_check.settings':'Storage check schedule changed','storage_check.completed':'Storage check completed','storage_check.stopped':'Storage check stopped','storage_check.failed':'Storage check failed','storage_check.couldnt_run':'Storage check could not run',
 'manager-backup.settings':'Self Backup settings changed','manager-backup.queued':'Self Backup queued','manager-backup.completed':'Self Backup completed','manager-backup.failed':'Self Backup failed','manager-backup.copied':'Self Backup copied','manager-backup.copy_failed':'Self Backup copy failed','manager-backup.download':'Self Backup downloaded','manager-backup.kit_check_queued':'Recovery kit check queued','manager-backup.kit_check':'Recovery kit checked',
 'settings.synology_on':'Synology support turned on','settings.synology_off':'Synology support turned off','settings.unraid_on':'Unraid support turned on','settings.unraid_off':'Unraid support turned off',
 'nas.sudo-run':'Administrator command run on a NAS',
};
const FAMILIES=[
 ['launch.step.','App launch step'],['launch.','App launch'],['move.step.','App move step'],['move.undo.','App move step undone'],['move.','App move'],['site.edit.','App change'],['restore_test.','Restore test'],['storage_check.','Storage check'],['settings.','Setting changed']
];
const LABELS={...ACTIONS,...MORE};
const stepWords=text=>text.replace(/[._-]+/g,' ').trim();
function familyLabel(code){
 for(const [prefix,label] of FAMILIES){
  if(!code.startsWith(prefix)||code.length===prefix.length)continue;
  const rest=code.slice(prefix.length),failed=rest.endsWith('.failed'),name=stepWords(failed?rest.slice(0,-7):rest);
  return label+(name?' ('+name+(failed?', failed':'')+')':failed?' failed':'');
 }
 return '';
}
export const hasAuditLabel=code=>typeof code==='string'&&Boolean(LABELS[code]||familyLabel(code));
export function auditActionLabel(code){
 if(typeof code!=='string'||!code)return 'Unknown action';
 if(LABELS[code])return LABELS[code];
 const family=familyLabel(code);
 if(family)return family;
 const words=code.replace(/[._-]+/g,' ').trim();
 return words?words.charAt(0).toUpperCase()+words.slice(1):'Unknown action';
}
const SYSTEM={system:'System',worker:'Worker',scheduler:'Scheduler',administrator:'Administrator',anonymous:'Not signed in'};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function auditActorLabel(actor,actors={}){
 if(!actor)return 'System';
 if(actors&&actors[actor])return /^token:/.test(actor)?'API token '+actors[actor]:actors[actor];
 if(SYSTEM[String(actor).toLowerCase()])return SYSTEM[String(actor).toLowerCase()];
 if(/^token:[0-9a-f]{16}$/.test(actor))return 'API token';
 return UUID.test(actor)||actor.length>40?'Unknown user':actor;
}
