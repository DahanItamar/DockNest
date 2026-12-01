import {CATALOGUE} from './catalogue-data.js';
export {CATALOGUE};
const LEGACY=Object.freeze([
 "Site already has active work or unresolved recovery",
 "Site already has active work",
 "Site already has an active job or unresolved recovery",
 "This site was removed from active sites.",
 "A DockNest backup is already queued or running.",
 "DockNest backup requires the selected SFTP destination",
 "No successful DockNest backup is available yet.",
 "Set up DockNest self-backup first.",
 "Unable to read the saved DockNest backup. Check storage access and file integrity.",
 "Wait for the current DockNest backup before changing its settings.",
 "Wait for the current DockNest backup before changing the split.",
]);
export const EXPLAIN=Object.freeze({
 plan:'The capture plan no longer matched the plan checked before capture.',
 redis:'The helper could not confirm a graceful Redis shutdown for this attempt.',
 sqlite:'The database health check took longer than this app allows.',
 generic:'The worker reported this error for the attempt.',
 server:'The server connection test failed.',
 storage:'The storage connection test failed.',
 selfBackup:'The Self Backup failed.',
});
export const EXPLANATIONS=Object.freeze(Object.values(EXPLAIN));
export const catalogued=message=>(typeof message==='string'?CATALOGUE.find(entry=>entry===message)||LEGACY.find(entry=>entry===message)||null:null);
export function whatHappened(message,explanation){
 const entry=catalogued(message);
 if(!entry)return null;
 const sentence=EXPLANATIONS.find(item=>item===explanation);
 return sentence?sentence+' '+entry:entry;
}
export const whatHappenedOk=value=>typeof value==='string'&&[...CATALOGUE,...LEGACY].some(entry=>value===entry||EXPLANATIONS.some(sentence=>value===sentence+' '+entry));
