import {count} from '../plural.js';
export const MAX_COPIES=3;

export const STORAGE_ERRORS={
 too_many_copies:{reason:'An app can keep up to 3 extra copies.',action:'Remove one copy, then save.'},
 duplicate_copy:{reason:'The same destination is listed twice.',action:'Keep each destination once.'},
 copy_equals_main:{reason:'A copy cannot use the main destination.',action:'Pick a different destination for the copy.'},
 unknown_destination:{reason:'A chosen destination no longer exists.',action:'Choose another destination.'},
 invalid_request:{reason:'The storage choices were not understood.',action:'Reload the page and try again.'},
 site_removed:{reason:'This app was removed.',action:'Close this dialog and reload the page.'},
 invalid_retention:{reason:'Keep must be a whole number from 1 to 365.',action:'Enter a number in that range.'}
};
export function storageError(error){
 const {copyName,mainName,otherName}=error?.data||{};
 if(error?.code==='copy_equals_main'&&copyName&&mainName)return {reason:`"${copyName}" and the main destination "${mainName}" use the same folder.`,action:`Remove the copy on "${copyName}" from this app, or choose a destination on another folder.`};
 if(error?.code==='duplicate_copy'&&copyName&&otherName)return {reason:`"${otherName}" and "${copyName}" use the same folder.`,action:'Keep only one of them as a copy, or choose a destination on another folder.'};
 const known=STORAGE_ERRORS[error?.code];
 return known||{reason:error?.message||'Storage could not be saved.',action:'Check the choices and try again.'};
}

const COPY_STATES={
 verified:{state:'success',word:'Verified'},
 copying:{state:'running',word:'Copying'},
 pending:{state:'queued',word:'Waiting'},
 failed:{state:'needs-review',word:'Missing, retrying'},
 gave_up:{state:'failed',word:'Missing, gave up'}
};
export const copyLabel=copy=>COPY_STATES[copy.status]||{state:'queued',word:'Waiting'};
export const canRetry=copy=>copy.status==='failed'||copy.status==='gave_up';

export function copyLines(backup){
 const copies=Array.isArray(backup.copies)?backup.copies:[];
 if(!copies.length)return [];
 const lines=[];
 if(backup.mainTarget)lines.push(backup.mainRemoved?{key:'main:'+backup.mainTarget.id,name:backup.mainTarget.name+(backup.mainTarget.mode===null?' (removed)':''),state:'queued',word:'Main removed'}:{key:'main:'+backup.mainTarget.id,name:backup.mainTarget.name+(backup.mainTarget.mode===null?' (removed)':''),state:'success',word:'Main'});
 for(const copy of copies)lines.push({key:copy.targetId,name:copy.mode===null?copy.name+' (removed)':copy.name,copy,...copyLabel(copy)});
 return lines;
}

export function siteStorageSummary(site){
 const storage=site.storage;
 if(!storage)return null;
 const extra=Array.isArray(storage.copyTargetIds)?storage.copyTargetIds.length:0;
 return {main:storage.mainTargetId?'Own destination':'Default destination',copies:extra?count(extra,'extra copy','extra copies'):'No extra copies',missing:!!storage.copyMissing};
}

export function lastPackageLines({onlyPackageBackups=0,unrestorableBackups=0}){
 const deleted=onlyPackageBackups-unrestorableBackups,lines=[];
 if(deleted>0)lines.push(count(deleted,'backup')+(deleted===1?' exists':' exist')+' only here and will be lost');
 if(unrestorableBackups>0)lines.push(count(unrestorableBackups,'backup')+' can no longer be restored without the copies here');
 return lines;
}

export function usageLines(usage,size){
 const lines=[];
 if(usage.copies>0)lines.push(count(usage.copies,'copy','copies')+' of '+count(usage.copyBackups,'backup')+' ('+size(usage.bytes)+')');
 if(usage.copiesNotDeleted>0)lines.push(count(usage.copiesNotDeleted,'copy','copies')+' could not be deleted yet');
 else if(usage.copiesDeleting>0)lines.push(count(usage.copiesDeleting,'copy','copies')+' being deleted now');
 const names=list=>(list||[]).map(site=>site.name).join(', ');
 if(usage.copyForSites?.length)lines.push('Extra copy destination for '+count(usage.copyForSites.length,'app')+': '+names(usage.copyForSites));
 lines.push(...lastPackageLines(usage));
 if(usage.isDefault)lines.push('This is the default destination.');
 if(usage.mainBackups>0)lines.push(usage.mainBackups===1?'1 backup keeps its main copy here':count(usage.mainBackups,'backup')+' keep their main copy here');
 if(usage.recoveryKits>0)lines.push(count(usage.recoveryKits,'recovery kit')+' stored here');
 if(usage.mainForSites?.length)lines.push('Main destination for '+count(usage.mainForSites.length,'app')+': '+names(usage.mainForSites));
 return lines;
}

export function removalAdvice(usage){
 const stuck=usage.copiesNotDeleted>0,waiting=(usage.copiesDeleting||0)-(usage.copiesNotDeleted||0);
 const fresh=usage.copies-(usage.copiesDeleting||0)>0||usage.copyForSites?.length>0;
 const main=usage.isDefault||usage.mainBackups>0||usage.mainForSites?.length>0,copies=fresh||stuck;
 const steps=[];
 if(usage.isDefault)steps.push('Choose another default destination first (Use for backups).');
 if(usage.mainForSites?.length)steps.push('Change those apps to another main destination.');
 if(usage.mainBackups>0)steps.push('Backups with their main copy here are removed by retention; they are not touched.');
 const unavailable=usage.copiesDestinationUnavailable||0,held=usage.copiesWaitingForOther||0,failed=(usage.copiesNotDeleted||0)-unavailable-held;
 if(held>0)steps.push('DockNest keeps '+count(held,'copy','copies')+' here until it can reach '+(usage.waitingFor||[]).map(other=>'"'+other.name+'"').join(', ')+', which may hold the main backups in the same place. '+(usage.waitingFor||[]).map(other=>'Reconnect "'+other.name+'", or if it is gone for good '+(other.folder?'select Remove the records only on "'+other.name+'".':'delete those copy files on this storage yourself.')).join(' '));
 if(unavailable>0)steps.push('DockNest cannot delete '+count(unavailable,'copy','copies')+' here because the connection settings of this destination are missing. Edit the destination and connect it again, then select Try deleting again.');
 if(failed>0)steps.push('DockNest could not delete '+count(failed,'copy','copies')+' here. Select Test to check that DockNest can still reach this destination and delete files on it, or delete those files on the storage yourself. DockNest tries again every 15 minutes, or select Try deleting again.');
 if(!stuck&&waiting>0&&!fresh)steps.push('Remove the destination again when the copies are deleted.');
 if(fresh)steps.push('Deleting copies keeps each backup’s main copy.');
 return {steps:steps.join(' '),canDeleteCopies:copies,deleteLabel:fresh?'Delete copies':stuck?'Try deleting again':null,main};
}

export const sourceText=source=>source.name+(source.role==='main'?' (main)':' (copy)')+(source.status&&source.status!=='verified'?', '+String(source.status).replace(/_/g,' '):'');
export const sourceUsable=source=>source.status==='verified'||source.role==='main';
