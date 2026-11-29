import React,{useId,useState} from 'react';
import {MIN_BACKUPS,MAX_BACKUPS,validBackups} from './model.js';
import './incremental.css';

// Setting rows for backup types (issue #314), shared by Backup defaults, Add app and each app's Schedule dialog: the
// label and a one-line caption on the left, the control on the right, like the switch rows.
export const TYPES=[['full','Full'],['incremental','Incremental']];
export const TYPE_HELP={full:'Every backup is a complete copy on its own. Simplest to restore; uses the most space.',incremental:'One full copy, then backups that save only what changed. Much less space; a restore uses the full copy plus the changes after it.'};

// A whole-number field; its unit is in the label. `caption` explains it; `error` replaces it while out of range.
export function NumberRow({id,label,caption,error,valid,value,onChange,min,max,disabled}){
 const [touched,setTouched]=useState(false);
 return <div className="inc-row">
  <div className="inc-row-text"><label className="inc-row-label" htmlFor={id}>{label}</label><span className="t-caption" id={id+'-help'}>{valid?caption:error}</span></div>
  <div className="inc-row-control"><input id={id} type="number" inputMode="numeric" min={min} max={max} step="1" value={value} disabled={disabled} aria-invalid={touched&&!valid?'true':undefined} aria-describedby={id+'-help'} onChange={event=>onChange(event.target.value)} onBlur={()=>setTouched(true)}/></div>
 </div>;
}
// `every` is the text in the field (backups, 2 to 31); toIncrements converts it for the API.
export const FullEvery=({id,every,onEvery,disabled})=><NumberRow id={id+'-every'} label={'Full backup every '+(String(every).trim()||'…')+' backups'} valid={validBackups(every)} caption={'1 full backup, then '+(Number(every)-1)+' that save only changes.'} error="Enter 2 to 31." value={every} onChange={onEvery} min={MIN_BACKUPS} max={MAX_BACKUPS} disabled={disabled}/>;

// A choice of type, as the schedule editor's segmented control (radio inputs, so arrow keys move the choice).
// `fullOnly`: an app that cannot use incremental backups (a static website) shows Full alone, with the reason.
export function TypeSegment({id,label='Backup type',value,onChange,fullOnly=false,disabled}){
 const uid=useId(),current=fullOnly?'full':value;
 return <div className="inc-row inc-type">
  <div className="inc-row-text"><span id={id+'-label'} className="inc-row-label">{label}</span><span id={id+'-help'} className="t-caption">{fullOnly?'Incremental backups are not available for static websites.':TYPE_HELP[current]}</span></div>
  <div className={'bd-segment inc-segment'+(fullOnly?' inc-segment-one':'')} role="radiogroup" aria-labelledby={id+'-label'} aria-describedby={id+'-help'}>
   {(fullOnly?TYPES.slice(0,1):TYPES).map(([type,name])=><label key={type} className={current===type?'selected':''}><input type="radio" name={uid} value={type} checked={current===type} disabled={disabled} onChange={()=>onChange(type)}/><span>{name}</span></label>)}
  </div>
 </div>;
}
