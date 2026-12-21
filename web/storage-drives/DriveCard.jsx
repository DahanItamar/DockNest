import React from 'react';
import { AlertPanel, StatusLabel } from '../system.jsx';
import { formatBytes } from '../../shared/format-bytes.js';
import { driveFacts, labelOf, maskAccount, SENTENCE_LABELS } from './drive-model.js';
import { ProtectionNote, ProtectionRow } from '../storage-protection/ProtectionRow.jsx';

export const isDriveTarget = target => target.kind === 'rclone' || target.kind === 'local';
export const driveKindText = target => (target.kind === 'local' ? 'Local folder' : labelOf(target.backend));

function Usage({ used, capacity }) {
  if (used == null) return null;
  const percent = capacity > 0 ? Math.min(100, Math.max(used ? 1 : 0, Math.round((used / capacity) * 100))) : null;
  return <div className="storage-usage"><div className="storage-usage-text"><span>{percent == null ? 'Used by DockNest backups' : 'Capacity used'}</span><b>{percent == null ? formatBytes(used) : `${percent}% · ${formatBytes(used)} of ${formatBytes(capacity)}`}</b></div>
    {percent != null && <progress value={percent} max="100" aria-label="Capacity used" />}</div>;
}

export function DriveCardBody({ target, used, onConfirmFolder, locked }) {
  const facts = driveFacts(target), label = SENTENCE_LABELS[target.backend] || 'The destination', local = target.kind === 'local';
  const rightDisk = onConfirmFolder && <button type="button" disabled={locked} onClick={onConfirmFolder}>This is the right disk</button>;
  return <>
    <dl className="def-list">
      {local ? <div className="def-row"><dt>Folder</dt><dd><code>{target.path}</code></dd></div> : <>
        {target.account && <div className="def-row"><dt>Account</dt><dd>{maskAccount(target.account)}</dd></div>}
        {target.backend === 'webdav' && target.endpoint && <div className="def-row"><dt>Server</dt><dd><code>{target.endpoint}</code></dd></div>}
        <div className="def-row"><dt>Folder</dt><dd><code>{String(target.root || '/').replace(/^\//, '') || '/'}</code></dd></div></>}
      <ProtectionRow protection={target.protection} />
      {target.capacity_bytes > 0 ? <div className="def-row"><dt>Capacity</dt><dd>{formatBytes(target.capacity_bytes)} configured</dd></div> : <div className="def-row"><dt>Capacity</dt><dd>{facts.capacity}</dd></div>}
    </dl>
    {target.needsReconnect && <AlertPanel variant="error" title={`${label} needs you to sign in again`}>Backups to this destination are paused until you reconnect. Nothing stored here was changed.</AlertPanel>}
    {local && target.folderState === 'missing' && <AlertPanel variant="error" title="Folder not found">DockNest cannot find this folder. If it is on a separate disk, check that the disk is mounted, then select Test. Backups to this destination fail until the folder is back. Nothing stored here was changed or removed.</AlertPanel>}
    {local && target.folderState === 'not_responding' && <AlertPanel variant="error" title="Folder not responding">DockNest asked for this folder and got no answer. If it is on a network or USB disk, check the disk and its connection, then select Test. Backups to this destination fail until it answers. Nothing stored here was changed or removed.</AlertPanel>}
    {local && target.folderState === 'unmounted' && <AlertPanel variant="error" title="Folder looks unmounted" action={rightDisk}>None of the latest backups DockNest recorded in this folder are there. Check that the right disk is mounted at this folder, then select Test. If it is the right disk and those files were removed, select This is the right disk. Backups to this destination fail until then. Nothing stored here was changed or removed.</AlertPanel>}
    {local && target.folderState === 'other_disk' && <AlertPanel variant="error" title="A different disk looks mounted" action={rightDisk}>This folder belongs to another DockNest destination. Mount the right disk, then select Test. If both destinations really share this folder, select This is the right disk. Backups to this destination fail until then. Nothing stored here was changed or removed.</AlertPanel>}
    {local && target.folderState === 'unreachable' && <AlertPanel variant="error" title="Folder cannot be read">DockNest cannot open this folder. Check its permissions and that the disk is healthy, then select Test. Backups to this destination fail until it can be read. Nothing stored here was changed or removed.</AlertPanel>}
    {local && target.sameDisk && <AlertPanel variant="warning" title="Same disk as DockNest">A disk failure would lose these backups together with DockNest.</AlertPanel>}
    <ProtectionNote protection={target.protection} />
    {facts.trashNote && <p className="dr-trash t-caption">{facts.trashNote}</p>}
    <Usage used={used} capacity={target.capacity_bytes} />
  </>;
}

export const NeedsSignIn = () => <StatusLabel state="failed">Needs sign-in</StatusLabel>;
