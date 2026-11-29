import React,{useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {IconCalendarTime} from '@tabler/icons-react';
import {Sheet} from './map/MoveFlow.jsx';
import './map/map.css';
import {parseSchedule,scheduleCron} from './backup-defaults-schedule.js';
import {TYPES,TypeSegment} from './incremental/IncrementalChoice.jsx';
import {SetEditor,formOf,setOf,formValid,typeSummary,TYPE_NAMES} from './schedule-choice.jsx';

// Settings > Backup defaults (issues #304, #314): one set per backup type (schedule, time zone, backups to keep;
// Incremental adds its full-backup length) and the type new apps use. The tabs (the system's underline tabs) only show
// a type's set; both sets are edited and saved together. New apps' schedules start on. Existing apps keep their own.
function TypeTabs({value,onChange,invalid}){
 const tabs=useRef([]);
 const key=event=>{const step={ArrowRight:1,ArrowLeft:-1}[event.key];if(!step)return;event.preventDefault();const next=TYPES[(TYPES.findIndex(([type])=>type===value)+step+TYPES.length)%TYPES.length][0];onChange(next);tabs.current[next]?.focus();};
 return <div className="tabs bd-tabs" role="tablist" aria-label="Backup type">
  {TYPES.map(([type,name])=><button key={type} ref={element=>{tabs.current[type]=element}} type="button" role="tab" id={'bd-tab-'+type} aria-selected={value===type} aria-controls="bd-panel" tabIndex={value===type?0:-1} className={invalid[type]?'bad':undefined} onClick={()=>onChange(type)} onKeyDown={key}>{name}{invalid[type]&&<span className="sr-only"> (check the settings)</span>}</button>)}
 </div>;
}

export function BackupDefaultsDialog({api,saved,onClose,onSaved}){
 const [tab,setTab]=useState(saved.startAs),[startAs,setStartAs]=useState(saved.startAs);
 const [forms,setForms]=useState(()=>({full:formOf(saved.full),incremental:formOf(saved.incremental)}));
 const [error,setError]=useState(''),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false);
 const invalid={full:!formValid('full',forms.full),incremental:!formValid('incremental',forms.incremental)};
 const wrong=invalid.full?'full':invalid.incremental?'incremental':null,value=wrong?null:{startAs,full:setOf('full',forms.full),incremental:setOf('incremental',forms.incremental)};
 const normal=set=>({...set,schedule:scheduleCron(parseSchedule(set.schedule))});
 const dirty=!value||JSON.stringify(value)!==JSON.stringify({startAs:saved.startAs,full:normal(saved.full),incremental:normal(saved.incremental)});
 async function save(event){
  event.preventDefault();event.stopPropagation();if(busy||!dirty)return; // React passes events up through the portal.
  if(!value){setChecked(true);setTab(invalid[tab]?tab:wrong);return;}
  setBusy(true);setError('');
  try{onSaved(await api('/settings/backup-defaults',value,'PUT'));onClose();}
  catch(e){setError(e.message||'Backup defaults could not be saved.');}
  finally{setBusy(false);}
 }
 const edit=update=>setForms(previous=>({...previous,[tab]:update(previous[tab])}));
 // A portal: Add app and an app's Schedule dialog open it from inside their own form.
 return createPortal(<div className="map-root"><Sheet title="Backup defaults" labelId="backup-defaults-title" className="bd-dialog dialog-edge map-fit" onClose={onClose} actions={<><button type="button" onClick={onClose} disabled={busy}>Cancel</button><button type="submit" form="backup-defaults-form" className="primary" disabled={busy||!dirty}>{busy?'Saving…':'Save defaults'}</button></>}><form id="backup-defaults-form" className="backup-defaults" onSubmit={save} noValidate>
  <p className="t-caption">New apps start with these settings. Existing apps keep their own.</p>
  <TypeTabs value={tab} onChange={setTab} invalid={invalid}/>
  <div role="tabpanel" id="bd-panel" aria-labelledby={'bd-tab-'+tab}><SetEditor id="bd" api={api} type={tab} form={forms[tab]} onChange={edit} disabled={busy}/></div>
  <TypeSegment id="bd-use" label="New apps use" value={startAs} onChange={setStartAs} disabled={busy}/>
  {checked&&wrong&&<p className="t-caption bad" role="alert">Check the {TYPE_NAMES[wrong]} settings.</p>}
  {error&&<p className="t-caption bad" role="alert">{error}</p>}
 </form></Sheet></div>,document.body);
}

const validSet=set=>typeof set?.schedule==='string'&&typeof set?.timezone==='string'&&Number.isInteger(set?.retention);
export const validDefaults=r=>['full','incremental'].includes(r?.startAs)&&validSet(r.full)&&validSet(r.incremental)&&Number.isInteger(r.incremental.interval);
// One load per mount; the dialog opens on the saved values. A malformed answer shows the error, never a crash.
export function useBackupDefaults(api){
 const [saved,setSaved]=useState(null),[error,setError]=useState('');
 useEffect(()=>{let live=true;api('/settings/backup-defaults').then(r=>{if(!live)return;if(validDefaults(r))setSaved(r);else setError('Backup defaults could not be loaded.')}).catch(()=>{if(live)setError('Backup defaults could not be loaded.')});return()=>{live=false}},[api]);
 return {saved,setSaved,error};
}
// "Full · Every day at 02:00 · Jerusalem · keep 7"
export const defaultsSummary=saved=>TYPE_NAMES[saved.startAs]+' · '+typeSummary(saved.startAs,saved[saved.startAs]);
// Settings drawer: a one-line summary and Edit; the editor opens as a dialog.
export function BackupDefaultsSettings({api}){
 const {saved,setSaved,error}=useBackupDefaults(api),[open,setOpen]=useState(false);
 return <div className="bd-row">
  <div className="bd-row-text"><span className="sb-switch-label">New apps</span><span className="t-caption">{error||(saved?defaultsSummary(saved):'Loading…')}</span></div>
  <button type="button" onClick={()=>setOpen(true)} disabled={!saved}>Edit</button>
  {open&&saved&&<BackupDefaultsDialog api={api} saved={saved} onClose={()=>setOpen(false)} onSaved={setSaved}/>}
 </div>;
}
// Apps & Schedules header: the same editor, where schedules are managed.
export function BackupDefaultsLink({api}){
 const {saved,setSaved}=useBackupDefaults(api),[open,setOpen]=useState(false);
 return <><button type="button" className="text-link" onClick={()=>setOpen(true)} disabled={!saved}><IconCalendarTime size={16} aria-hidden="true"/> Backup defaults</button>
  {open&&saved&&<BackupDefaultsDialog api={api} saved={saved} onClose={()=>setOpen(false)} onSaved={setSaved}/>}</>;
}
