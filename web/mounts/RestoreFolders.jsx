import React from 'react';
import {AlertPanel} from '../system.jsx';
import {attachValue,emptyFolders,hasLeftOut,placesText,reattachFolders} from './model.js';
import './mounts.css';

const RESTORE_ROOT='/var/lib/docker-backup-manager/external-restore';

export function RestoreFolders({plan,typed,onType,onCheck,busy,Field}){
 if(!hasLeftOut(plan))return null;
 const external=reattachFolders(plan),temporary=emptyFolders(plan);
 const blockers=(plan.blockers||[]).filter(text=>!String(text).startsWith('External storage is not connected:'));
 return <div className="mt-restore">
  {external.length>0&&<>
   <AlertPanel variant="warning" title="Reattach external storage">These files are not in this backup. Mount each folder read-only on the restore server under <code>{RESTORE_ROOT}</code>.</AlertPanel>
   {external.map(folder=>{const places=placesText(folder.destinations);return <React.Fragment key={folder.path}>
    <Field label={<>Folder for <bdi>{places||folder.path}</bdi></>} name={'external:'+folder.path} value={attachValue(plan,typed,folder.path)} onChange={event=>onType(folder.path,event.target.value)} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();onCheck();}}} spellCheck={false} autoComplete="off" help={<>Was <bdi>{folder.path}</bdi>{folder.filesystem?' ('+folder.filesystem+')':''}.</>}/>
    {folder.empty&&<AlertPanel variant="warning" title="Attached storage is empty">Check that the right storage is connected at <bdi>{folder.attachedFrom}</bdi>.</AlertPanel>}
   </React.Fragment>;})}
   <button type="button" className="link-action mt-check" disabled={busy} onClick={onCheck}>Check storage</button>
  </>}
  {temporary.length>0&&<p className="t-caption mt-starts">Starts empty: <bdi>{temporary.map(folder=>placesText(folder.destinations)||folder.path).join(', ')}</bdi></p>}
  {blockers.length>0&&<AlertPanel variant="error" title="Restore is blocked">{blockers.join(' ')}</AlertPanel>}
 </div>;
}
