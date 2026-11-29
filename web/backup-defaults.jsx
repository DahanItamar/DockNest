import React,{useEffect,useState} from 'react';
import {IconCalendarTime} from '@tabler/icons-react';
import {Sheet} from './map/MoveFlow.jsx';
import './map/map.css';
import {SwitchRow} from './connections/parts.jsx';
import {ScheduleEditor,Field,policySummary} from './schedule-editor.jsx';
import {parseSchedule,scheduleCron} from './backup-defaults-schedule.js';
import {IncrementalChoice} from './incremental/IncrementalChoice.jsx';
import {incrementalForm,incrementalValue,incrementalValid,incrementalSummary} from './incremental/model.js';

// Settings > Backup defaults (issue #304): the schedule, time zone and retention new apps start with, and (issue #314)
// whether they start with incremental backups.
const retentionValue=text=>{const n=Number(text);return Number.isInteger(n)&&n>=1&&n<=1000?n:null;};

// Keep and the start switch, shared by this dialog and the Add app wizard.
export function KeepAndStart({retention,enabled,onRetention,onEnabled,disabled,switchLabel='Start the schedule for new apps',switchHelp='Off: each new app waits until you turn its schedule on.'}){
 return <>
  <Field label="Keep" className="bd-keep" type="number" min="1" max="1000" inputMode="numeric" value={retention} onChange={e=>onRetention(e.target.value)} help={retentionValue(retention)?'successful backups per app':'Enter a number from 1 to 1000.'}/>
  <SwitchRow id={'bd-start-'+switchLabel.length} label={switchLabel} help={switchHelp} checked={enabled} disabled={disabled} onChange={onEnabled}/>
 </>;
}

// Incremental backups for new apps, under the schedule: the same switch and field as each app's own setting.
export function IncrementalDefaults({value,onChange,disabled,id='bd-inc'}){
 const [touched,setTouched]=useState(false);
 return <div className="bd-incremental"><IncrementalChoice id={id} enabled={value.enabled} every={value.every} touched={touched} disabled={disabled} onEnabled={enabled=>onChange({...value,enabled})} onEvery={every=>onChange({...value,every})} onTouched={()=>setTouched(true)}/></div>;
}

function BackupDefaultsDialog({api,saved,onClose,onSaved}){
 const [schedule,setSchedule]=useState({schedule:saved.schedule,timezone:saved.timezone,valid:true});
 const [retention,setRetention]=useState(String(saved.retention)),[enabled,setEnabled]=useState(Boolean(saved.enabled));
 const [incremental,setIncremental]=useState(()=>incrementalForm(saved.incremental));
 const [error,setError]=useState(''),[busy,setBusy]=useState(false);
 const keep=retentionValue(retention),before=incrementalForm(saved.incremental);
 const incrementalDirty=incremental.enabled!==before.enabled||(incremental.enabled&&String(incremental.every).trim()!==before.every);
 const dirty=schedule.schedule!==scheduleCron(parseSchedule(saved.schedule))||schedule.timezone!==saved.timezone||keep!==saved.retention||enabled!==Boolean(saved.enabled)||incrementalDirty;
 const valid=schedule.valid&&keep!==null&&incrementalValid(incremental);
 async function save(event){
  event.preventDefault();if(busy||!dirty||!valid)return;
  setBusy(true);setError('');
  try{onSaved(await api('/settings/backup-defaults',{schedule:schedule.schedule,timezone:schedule.timezone,retention:keep,enabled,incremental:incrementalValue(incremental,saved.incremental)},'PUT'));onClose();}
  catch(e){setError(e.message||'Backup defaults could not be saved.');}
  finally{setBusy(false);}
 }
 return <div className="map-root"><Sheet title="Backup defaults" labelId="backup-defaults-title" className="bd-dialog dialog-edge map-fit" onClose={onClose} actions={<><button type="button" onClick={onClose} disabled={busy}>Cancel</button><button type="submit" form="backup-defaults-form" className="primary" disabled={busy||!dirty||!valid}>{busy?'Saving…':'Save defaults'}</button></>}><form id="backup-defaults-form" className="backup-defaults" onSubmit={save} noValidate>
  <p className="t-caption">New apps start with these settings. Existing apps keep their own.</p>
  <ScheduleEditor api={api} schedule={saved.schedule} timezone={saved.timezone} onChange={setSchedule}/>
  <KeepAndStart retention={retention} enabled={enabled} onRetention={setRetention} onEnabled={setEnabled} disabled={busy}/>
  <IncrementalDefaults value={incremental} onChange={setIncremental} disabled={busy}/>
  {error&&<p className="t-caption bad" role="alert">{error}</p>}
 </form></Sheet></div>;
}

export const validDefaults=r=>typeof r?.schedule==='string'&&typeof r?.timezone==='string'&&Number.isInteger(r?.retention);
// One load per mount; the dialog opens on the saved values. A malformed answer shows the error, never a crash.
export function useBackupDefaults(api){
 const [saved,setSaved]=useState(null),[error,setError]=useState('');
 useEffect(()=>{let live=true;api('/settings/backup-defaults').then(r=>{if(!live)return;if(validDefaults(r))setSaved(r);else setError('Backup defaults could not be loaded.')}).catch(()=>{if(live)setError('Backup defaults could not be loaded.')});return()=>{live=false}},[api]);
 return {saved,setSaved,error};
}
// Settings drawer: a one-line summary and Edit; the editor opens as a dialog.
export function BackupDefaultsSettings({api}){
 const {saved,setSaved,error}=useBackupDefaults(api),[open,setOpen]=useState(false);
 return <div className="bd-row">
  <div className="bd-row-text"><span className="sb-switch-label">New app schedule</span><span className="t-caption">{error||(saved?policySummary(saved)+(saved.enabled?'':' · starts off')+(saved.incremental?.enabled?' · '+incrementalSummary(saved.incremental):''):'Loading…')}</span></div>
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
