const ACTIONS={
 'auth.login':'Signed in','auth.login_failed':'Sign-in failed','auth.logout':'Signed out','auth.reauth':'Re-authenticated','auth.setup':'Administrator set up','auth.enrolled':'Account enrolled',
 'updater.requested':'Update requested','updater.refused':'Update refused','updater.finished':'Update finished','updater.acknowledged':'Updater acknowledged','updater.resolved':'Update resolved',
 'update.consent':'Update check choice saved','update.settings':'Update settings changed',
 'job.superseded':'Job superseded','job.recovery_acknowledged':'Recovery acknowledged',
 'backup.enqueue':'Backup queued','backup.completed':'Backup completed','backup.failed':'Backup failed','site.storage_update':'App storage changed','backup.pin':'Backup pin changed','backup.download':'Backup downloaded','backup.download_zip':'Backup downloaded as zip',
 'backup.scrub.enqueue':'Integrity check queued','backup.scrub.completed':'Integrity check completed','backup.scrub.failed':'Integrity check failed',
 'restore.enqueue':'Restore queued','restore.completed':'Restore completed','restore.failed':'Restore failed',
 'server.create':'Server added','server.update':'Server updated','server.details_updated':'Server details updated','server.test':'Server tested','server.connected':'Server connected','server.key_prepared':'Server key prepared','server.cleanup':'Server cleaned up','coverage.skip':'Item skipped in coverage','coverage.unskip':'Item unskipped in coverage',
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
export function auditActionLabel(code){
 if(typeof code!=='string'||!code)return 'Unknown action';
 if(ACTIONS[code])return ACTIONS[code];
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
