import React from 'react';
import {LinkedImpact} from './LinkedWarning.jsx';
import './linked.css';

export function BackupConfirm({site,impact,busy,onCancel,onConfirm,onOpenApp,onShow}){
 return <div className="modal-body lw-confirm">
  <p>DockNest backs up the files and databases of <b>{site.name}</b>. The app stays online.</p>
  <LinkedImpact impact={impact} onOpenApp={onOpenApp} onShow={onShow}/>
  <div className="modal-foot"><button className="link-action" type="button" onClick={onCancel}>Cancel</button><button type="button" className="primary" disabled={busy} onClick={onConfirm}>Back up now</button></div>
 </div>;
}
