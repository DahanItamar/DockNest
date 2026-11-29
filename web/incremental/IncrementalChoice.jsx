import React from 'react';
import {MIN_BACKUPS,MAX_BACKUPS,validBackups,intervalLine} from './model.js';
import './incremental.css';

// The incremental switch and "Full backup every N backups": each app's Incremental backups dialog, Backup defaults and
// the Add app wizard (issue #314) share it, so the control, copy and limits stay the same everywhere.
// `every` is the text in the field (backups, 2 to 31); the caller converts it with toIncrements for the API.
export function IncrementalChoice({id='inc',enabled,every,touched,disabled,onEnabled,onEvery,onTouched}){
 const bad=enabled&&!validBackups(every);
 return <>
  <div className="sb-switch-row">
   <span className="sb-switch-text"><span id={id+'-on'} className="sb-switch-label">Incremental backups</span><span id={id+'-on-help'} className="t-caption">{enabled?'Between full backups, only changed files are saved.':'Every backup is a complete package.'}</span></span>
   <button type="button" role="switch" className="switch" aria-checked={enabled} aria-labelledby={id+'-on'} aria-describedby={id+'-on-help'} disabled={disabled} onPointerDown={event=>event.preventDefault()} onClick={()=>onEnabled(!enabled)}></button>
  </div>
  <div className="inc-row">
   <div className="inc-row-text"><label className="inc-row-label" htmlFor={id+'-every'}>Full backup every</label><span className="t-caption" id={id+'-every-help'}>{validBackups(every)?intervalLine(Number(every)):'Enter 2 to 31.'}</span></div>
   <div className="inc-row-control"><input id={id+'-every'} type="number" inputMode="numeric" min={MIN_BACKUPS} max={MAX_BACKUPS} step="1" value={every} disabled={disabled||!enabled} aria-invalid={touched&&bad?'true':undefined} aria-describedby={id+'-every-help'} onChange={event=>onEvery(event.target.value)} onBlur={()=>onTouched?.()}/><span className="inc-unit">backups</span></div>
  </div>
 </>;
}
