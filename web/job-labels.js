const TYPES={backup:'Backup',restore:'Restore','restore-test':'Restore test','site-move':'Move','site-edit':'Edit','domain-check':'Domain check',scrub:'Integrity check','self-heal':'Self-heal'};
const STAGES={queued:'Queued',preflight:'Checking',preparing:'Preparing',connecting:'Connecting',staging:'Preparing files',packing:'Packing',copying:'Copying files',dumping:'Saving databases',uploading:'Uploading',transferring:'Transferring',verifying:'Verifying',restoring:'Restoring',completed:'Completed',failed:'Failed',cancelled:'Cancelled',skipped:'Skipped',recovery_required:'Needs recovery',backup:'Backing up'};
const plain=value=>{const text=String(value).replace(/[_-]+/g,' ').trim();return text.charAt(0).toUpperCase()+text.slice(1);};
export const jobTypeLabel=type=>type?TYPES[type]||plain(type):'Backup';
export const jobStageLabel=stage=>stage?STAGES[stage]||plain(stage):'—';
