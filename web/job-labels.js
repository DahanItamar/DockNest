const TYPES={backup:'Backup',restore:'Restore','restore-test':'Restore test','site-move':'Move','site-edit':'Edit','domain-check':'Domain check',scrub:'Integrity check','self-heal':'Self-heal',maintenance:'Maintenance'};
const STAGES={
 queued:'Queued',checking:'Checking domain',preflight:'Checking',stopping:'Stopping containers',copying:'Copying files',source_ready:'Copy ready',restarting:'Restarting containers',packing:'Packing',transferring:'Transferring',verifying:'Verifying',restoring:'Restoring',
 completed:'Completed',failed:'Failed',cancelled:'Cancelled',skipped:'Skipped',recovery_required:'Needs recovery',backup:'Backing up first',
 prepare:'Preparing',apply:'Applying changes',check_health:'Checking health',roll_back:'Rolling back',rollback_health:'Checking after rollback',finish:'Finishing',recover:'Recovering',
 check_space:'Checking space',copy_backup:'Copying backup',restore_copy:'Restoring copy',start_containers:'Starting containers',clean_up:'Cleaning up',
 turning_on:'Turning on',turning_off:'Turning off'
};
const plain=value=>{const text=String(value).replace(/[_-]+/g,' ').trim();return text.charAt(0).toUpperCase()+text.slice(1);};
export const KNOWN_STAGES=Object.freeze(Object.keys(STAGES));
export const jobTypeLabel=type=>type?TYPES[type]||plain(type):'Job';
export const jobStageLabel=stage=>stage?STAGES[stage]||plain(stage):'—';
