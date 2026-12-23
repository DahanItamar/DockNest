import React,{useRef,useState} from 'react';
import {AlertPanel} from '../system.jsx';
import {useGuard} from '../map/MoveFlow.jsx';
import {formatBytes} from '../../shared/format-bytes.js';
import {count} from '../plural.js';
import {lastPackageLines,usageLines,removalAdvice} from './model.js';
import './copies.css';

export function useDestinationRemoval(client,{onDone,onSessionExpired}){
 const [removal,setRemoval]=useState(null),[busy,setBusy]=useState(false),guard=useGuard(client),pending=useRef(false);
 const fail=failure=>{
  if(failure.status===401){onSessionExpired?.();return}
  if(failure.status===409&&failure.code==='destination_in_use'){setRemoval(r=>({...r,phase:'in_use',usage:failure.data||{},error:''}));return}
  if(failure.status===409&&failure.code==='pinned_copies'){setRemoval(r=>({...r,phase:'pinned',error:''}));return}
  if(failure.status===409&&failure.code==='last_packages'){setRemoval(r=>({...r,phase:'last_packages',usage:{...r.usage,onlyPackageBackups:failure.data.lastPackages,unrestorableBackups:failure.data.unrestorableBackups},error:''}));return}
  setRemoval(r=>({...r,error:failure.message||'The destination could not be changed.'}));
 };
 async function run(task){
  if(pending.current)return;pending.current=true;setBusy(true);
  try{await guard.run(task,fail)}finally{pending.current=false;setBusy(false)}
 }
 return {
  removal,busy,prompt:guard.prompt,waiting:guard.waiting,
  ask:target=>{if(pending.current||guard.waiting)return;setRemoval({target,phase:'confirm',usage:null,error:''})},
  askForget:()=>{if(pending.current||guard.waiting)return;setRemoval(r=>({...r,phase:'forget',error:''}))},
  askConfirmFolder:target=>{if(pending.current||guard.waiting)return;setRemoval({target,phase:'right_disk',usage:null,error:''})},
  cancel:()=>setRemoval(null),
  remove:()=>run(async()=>{const target=removal.target;await client.removeDestination(target.id);setRemoval(null);await onDone('Destination removed. Files already stored there were not touched.')}),
  forget:()=>run(async()=>{const target=removal.target,result=await client.forgetLostFiles(target.id);setRemoval(null);await onDone('Removed the records of '+count(result.backupsRemoved,'backup')+', '+count(result.copiesRemoved,'copy','copies')+' and '+count(result.recoveryKitsRemoved,'recovery kit')+' on '+target.name+'.'+(result.backupsKeptByCopy?' '+count(result.backupsKeptByCopy,'backup')+(result.backupsKeptByCopy===1?' stays':' stay')+' available from a copy.':'')+(result.copiesKept||[]).map(item=>' '+item.message).join('')+' No files were touched.')}),
  confirmFolder:()=>run(async()=>{const target=removal.target;await client.confirmFolder(target.id);setRemoval(null);await onDone('DockNest uses the folder of '+target.name+' again. Select Test to check it.')}),
  deleteCopies:(includePinned,includeLastPackages)=>run(async()=>{const target=removal.target,keep=includePinned||removal.includePinned;setRemoval(r=>({...r,includePinned:keep}));const result=await client.deleteCopies(target.id,{includePinned:keep,includeLastPackages});setRemoval(null);await onDone('Deleting '+count(result?.deleting??0,'copy','copies')+' on '+target.name+'. Remove the destination again when it finishes.')})
 };
}

export const filesLost=target=>target.kind==='local'&&['missing','unmounted','other_disk'].includes(target.folderState);

export function RemovalPanel({state,target}){
 const {removal,busy,waiting}=state;
 if(!removal||removal.target.id!==target.id)return null;
 const off=busy||waiting;
 const advice=removal.usage?removalAdvice(removal.usage):null;
 const actions=(...buttons)=><div className="cp-actions">{buttons}</div>;
 const lost=!removal.usage?.unrestorableBackups||removal.usage.onlyPackageBackups>removal.usage.unrestorableBackups;
 const cancel=<button key="cancel" type="button" disabled={off} onClick={state.cancel}>Cancel</button>;
 return <div className="cp-removal" data-phase={removal.phase}>
  {removal.phase==='confirm'&&<AlertPanel variant="warning" title={'Remove '+target.name+'?'} action={actions(cancel,<button key="go" type="button" className="danger" disabled={off} onClick={state.remove}>Remove</button>)}>DockNest forgets this destination. Files already stored there stay.</AlertPanel>}
  {removal.phase==='in_use'&&<AlertPanel variant="error" title="This destination is still in use" action={actions(cancel,filesLost(target)?<button key="forget" type="button" className="danger" disabled={off} onClick={state.askForget}>Remove the records only</button>:advice?.canDeleteCopies&&<button key="go" type="button" className="danger" disabled={off} onClick={()=>state.deleteCopies(false)}>{advice.deleteLabel}</button>)}>
   <span className="cp-usage">{usageLines(removal.usage,formatBytes).map(line=><span key={line}>{line}</span>)}</span>
   {filesLost(target)?'DockNest cannot reach the files in this folder, so it cannot delete them. You can remove its records of them instead.':advice?.steps}
  </AlertPanel>}
  {removal.phase==='forget'&&<AlertPanel variant="error" title="Remove the records only?" action={actions(cancel,<button key="go" type="button" className="danger" disabled={off} onClick={state.forget}>Remove records</button>)}>DockNest forgets the backups, copies and recovery kits it stored in this folder. The files are not touched. Backups that also have a copy on another destination stay available from that copy. The others can no longer be restored from DockNest. This cannot be undone.</AlertPanel>}
  {removal.phase==='right_disk'&&<AlertPanel variant="warning" title="Is this the right disk?" action={actions(cancel,<button key="go" type="button" className="danger" disabled={off} onClick={state.confirmFolder}>Confirm right disk</button>)}>Confirm only after checking that the right disk is mounted at this folder. DockNest then marks the folder as this destination and uses it again. Backups whose files are missing stay listed but cannot be restored. Retention removes their records when they expire. New backups are written to this folder.</AlertPanel>}
  {removal.phase==='pinned'&&<AlertPanel variant="warning" title="Some backups are pinned" action={actions(cancel,<button key="go" type="button" className="danger" disabled={off} onClick={()=>state.deleteCopies(true)}>Delete pinned too</button>)}>Pinned backups keep their copies unless you include them.</AlertPanel>}
  {removal.phase==='last_packages'&&<AlertPanel variant="error" title={lost?'Backups would be lost':'Backups could no longer be restored'} action={actions(cancel,<button key="go" type="button" className="danger" disabled={off} onClick={()=>state.deleteCopies(false,true)}>Delete anyway</button>)}><span className="cp-usage">{lastPackageLines(removal.usage||{}).map(line=><span key={line}>{line}.</span>)}</span>This cannot be undone.</AlertPanel>}
  {removal.error&&<AlertPanel variant="error">{removal.error}</AlertPanel>}
  {state.prompt&&<div className="map-root">{state.prompt}</div>}
 </div>;
}
