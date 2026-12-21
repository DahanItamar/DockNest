import React,{useEffect,useId,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {IconCalendarTime} from '@tabler/icons-react';
import {Sheet} from './map/MoveFlow.jsx';
import './map/map.css';
import {parseSchedule,scheduleCron} from './backup-defaults-schedule.js';
import {TYPES,TypeSegment} from './incremental/IncrementalChoice.jsx';
import {SetEditor,formOf,setOf,formValid,typeSummary,TYPE_NAMES} from './schedule-choice.jsx';
import {useParallelJobs} from './jobs-lanes.jsx';
import {AlertPanel} from './system.jsx';

const LANES=[1,2,3,4];
function LanesSegment({value,onChange,disabled}){
 const uid=useId();
 return <div className="inc-row inc-type">
  <div className="inc-row-text"><span id="bd-lanes-label" className="inc-row-label">Backups at the same time</span><span id="bd-lanes-help" className="t-caption">How many servers can back up at once. Each server runs one backup at a time.{value>1&&' Stopping DockNest waits for every running backup.'}</span></div>
  <div className="bd-segment inc-segment bd-lanes" role="radiogroup" aria-labelledby="bd-lanes-label" aria-describedby="bd-lanes-help">
   {LANES.map(count=><label key={count} className={value===count?'selected':''}><input type="radio" name={uid} value={count} checked={value===count} disabled={disabled||value===null} onChange={()=>onChange(count)}/><span>{count}</span></label>)}
  </div>
 </div>;
}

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
 const [savedLanes,setSavedLanes]=useParallelJobs(api),[lanes,setLanes]=useState(null),chosenLanes=lanes??savedLanes;
 const invalid={full:!formValid('full',forms.full),incremental:!formValid('incremental',forms.incremental)};
 const wrong=invalid.full?'full':invalid.incremental?'incremental':null,value=wrong?null:{startAs,full:setOf('full',forms.full),incremental:setOf('incremental',forms.incremental)};
 const normal=set=>({...set,schedule:scheduleCron(parseSchedule(set.schedule))});
 const defaultsDirty=saved.zoneUnknown===true||!value||JSON.stringify(value)!==JSON.stringify({startAs:saved.startAs,full:normal(saved.full),incremental:normal(saved.incremental)});
 const lanesDirty=chosenLanes!==null&&chosenLanes!==savedLanes,dirty=defaultsDirty||lanesDirty;
 async function save(event){
  event.preventDefault();event.stopPropagation();if(busy||!dirty)return;
  if(!value){setChecked(true);setTab(invalid[tab]?tab:wrong);return;}
  setBusy(true);setError('');
  try{
   if(lanesDirty)setSavedLanes((await api('/settings/parallel-jobs',{maxJobs:chosenLanes},'PUT')).maxJobs);
   if(defaultsDirty)onSaved(await api('/settings/backup-defaults',value,'PUT'));
   onClose();
  }
  catch(e){setError(e.message||'Backup defaults could not be saved.');}
  finally{setBusy(false);}
 }
 const edit=update=>setForms(previous=>({...previous,[tab]:update(previous[tab])}));
 return createPortal(<div className="map-root"><Sheet title="Backup defaults" labelId="backup-defaults-title" className="bd-dialog dialog-edge map-fit" onClose={onClose} actions={<><button type="button" onClick={onClose} disabled={busy}>Cancel</button><button type="submit" form="backup-defaults-form" className="primary" disabled={busy||!dirty}>{busy?'Saving…':'Save defaults'}</button></>}><form id="backup-defaults-form" className="backup-defaults" onSubmit={save} noValidate>
  <p className="t-caption">New apps start with these settings. Existing apps keep their own.</p>
  {saved.zoneUnknown===true&&<AlertPanel variant="warning" title="Choose a default time zone">Your saved default time zone is not known on this server. New apps cannot be added and launches use the server's time zone until you choose one.</AlertPanel>}
  <TypeTabs value={tab} onChange={setTab} invalid={invalid}/>
  <div role="tabpanel" id="bd-panel" aria-labelledby={'bd-tab-'+tab}><SetEditor id="bd" api={api} type={tab} form={forms[tab]} onChange={edit} disabled={busy}/></div>
  <TypeSegment id="bd-use" label="New apps use" value={startAs} onChange={setStartAs} disabled={busy}/>
  <LanesSegment value={chosenLanes} onChange={setLanes} disabled={busy}/>
  {checked&&wrong&&<p className="t-caption bad" role="alert">Check the {TYPE_NAMES[wrong]} settings.</p>}
  {error&&<p className="t-caption bad" role="alert">{error}</p>}
 </form></Sheet></div>,document.body);
}

const validSet=set=>typeof set?.schedule==='string'&&typeof set?.timezone==='string'&&Number.isInteger(set?.retention);
export const validDefaults=r=>['full','incremental'].includes(r?.startAs)&&validSet(r.full)&&validSet(r.incremental)&&Number.isInteger(r.incremental.interval);
export function useBackupDefaults(api){
 const [saved,setSaved]=useState(null),[error,setError]=useState('');
 useEffect(()=>{let live=true;api('/settings/backup-defaults').then(r=>{if(!live)return;if(validDefaults(r))setSaved(r);else setError('Backup defaults could not be loaded.')}).catch(()=>{if(live)setError('Backup defaults could not be loaded.')});return()=>{live=false}},[api]);
 return {saved,setSaved,error};
}
export const defaultsSummary=saved=>TYPE_NAMES[saved.startAs]+' · '+typeSummary(saved.startAs,saved[saved.startAs]);
export function BackupDefaultsSettings({api}){
 const {saved,setSaved,error}=useBackupDefaults(api),[open,setOpen]=useState(false);
 return <div className="bd-row">
  <div className="bd-row-text"><span className="sb-switch-label">New apps</span><span className="t-caption">{error||(saved?defaultsSummary(saved):'Loading…')}</span></div>
  <button type="button" onClick={()=>setOpen(true)} disabled={!saved}>Edit</button>
  {open&&saved&&<BackupDefaultsDialog api={api} saved={saved} onClose={()=>setOpen(false)} onSaved={setSaved}/>}
 </div>;
}
export function BackupDefaultsLink({api}){
 const {saved,setSaved}=useBackupDefaults(api),[open,setOpen]=useState(false);
 return <><button type="button" className="text-link" onClick={()=>setOpen(true)} disabled={!saved}><IconCalendarTime size={16} aria-hidden="true"/> Backup defaults</button>
  {open&&saved&&<BackupDefaultsDialog api={api} saved={saved} onClose={()=>setOpen(false)} onSaved={setSaved}/>}</>;
}
