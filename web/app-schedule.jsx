import React,{useEffect,useState} from 'react';
import {AlertPanel,StatusLabel} from './system.jsx';
import {validDefaults,BackupDefaultsDialog} from './backup-defaults.jsx';
import {ScheduleChoice,choiceOf,choiceValid,choiceSet,sameSet,withDefaults} from './schedule-choice.jsx';
import {DEFAULT_BACKUPS,saveError} from './incremental/model.js';
import './incremental/incremental.css';

// An app's Schedule dialog (issue #314): its backup type, that type's schedule, backups to keep and (Incremental) full-
// backup length. Settings only: Back up now makes the next backup of the app's plan, full or incremental. The app's current type shows its own values; the other type starts from
// the Backup defaults ("Change defaults" edits them while the shown type still matches them). Saving changes this app only. The type is an administrator change (with recent sign-in, as
// before); other roles change the schedule.
export function AppScheduleDialog({api,client,site,policy,canChooseType,onClose,onSaved,onSessionExpired}){
 const isStatic=site.config?.kind==='static';
 const [data,setData]=useState(null),[value,setValue]=useState(null),[defaults,setDefaults]=useState(null),[editDefaults,setEditDefaults]=useState(false),[loadError,setLoadError]=useState('');
 const [tries,setTries]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState(null);
 useEffect(()=>{
  let alive=true;setLoadError('');
  Promise.all([api('/settings/backup-defaults').catch(()=>null),isStatic?{enabled:false,interval:DEFAULT_BACKUPS-1}:client.get(site.id)]).then(([defaults,incremental])=>{
   if(!alive)return;
   const own={schedule:policy?.schedule||'0 2 * * *',timezone:policy?.timezone||'Asia/Jerusalem',retention:policy?.retention||7},type=incremental.enabled?'incremental':'full';
   const known=validDefaults(defaults),base=known?defaults:{full:own,incremental:{...own,interval:incremental.interval}};
   const mine={...own,interval:type==='incremental'?incremental.interval:base.incremental.interval};
   setData(incremental);setDefaults(known?defaults:null);setValue(choiceOf(type,{...base,[type]:mine},{enabled:Boolean(policy?.enabled),own:{[type]:!known||!sameSet(type,mine,defaults[type])}}));
  }).catch(failure=>{if(!alive)return;if(failure.status===401)onSessionExpired?.();else setLoadError(failure.message||'Settings could not be loaded.')});
  return()=>{alive=false};
 },[client,site.id,tries]);

 if(loadError)return <div className="modal-body"><AlertPanel variant="error" title="Could not load settings">{loadError}</AlertPanel><div className="modal-foot"><button className="link-action" type="button" onClick={onClose}>Close</button><button type="button" className="primary" onClick={()=>setTries(n=>n+1)}>Try again</button></div></div>;
 if(!value)return <div className="modal-body"><div className="inc-load" role="status" aria-live="polite"><StatusLabel state="running">Loading settings…</StatusLabel></div></div>;

 const failed=failure=>{if(failure.status===401){onSessionExpired?.();return}setError(saveError(failure))};
 const incremental=!isStatic&&value.type==='incremental',valid=choiceValid({...value,type:incremental?'incremental':'full'});
 async function save(event){
  event.preventDefault();if(busy||!valid)return;
  setBusy(true);setError(null);
  try{
   const set=choiceSet({...value,type:incremental?'incremental':'full'}),interval=set.interval??data.interval;
   if(canChooseType&&!isStatic&&(incremental!==data.enabled||interval!==data.interval))await client.save(site.id,{enabled:incremental,interval});
   await api('/sites/'+encodeURIComponent(site.id)+'/policy',{enabled:value.enabled,schedule:set.schedule,timezone:set.timezone,retention:set.retention},'POST');
   onSaved(data.enabled&&!incremental?'Schedule saved. The next backup will be full.':'Schedule saved.');
  }catch(failure){failed(failure)}finally{setBusy(false)}
 }
 return <form className="modal-body site-wizard inc-form" onSubmit={save} noValidate>
  <p className="t-caption app-schedule-intro">Schedule for <b>{site.name}</b>. Old backups are deleted only after a new backup succeeds and is verified.</p>
  <ScheduleChoice id="app-schedule" api={api} value={value} onChange={setValue} canChooseType={canChooseType} fullOnly={isStatic} disabled={busy} onChangeDefaults={canChooseType&&defaults?()=>setEditDefaults(true):undefined}/>
  {editDefaults&&<BackupDefaultsDialog api={api} saved={defaults} onClose={()=>setEditDefaults(false)} onSaved={next=>{setDefaults(next);setValue(previous=>withDefaults(previous,next));}}/>}
  {data.available===false&&<AlertPanel variant="info" title="Not available">Incremental backups need a Docker app on a server with the latest helper.</AlertPanel>}
  {incremental&&data.enabled&&data.fullNext&&data.fullNextMessage&&<AlertPanel variant="warning" title="Full backup planned">{data.fullNextMessage}</AlertPanel>}
  {!incremental&&data.enabled&&<AlertPanel variant="info" title="Existing chains stay">Switching to Full makes the next backup full. Older backups can still be restored.</AlertPanel>}
  {error&&<AlertPanel variant="error" title={error.reason}>{error.action}</AlertPanel>}
  <div className="modal-foot"><button className="link-action" type="button" onClick={onClose}>Cancel</button><button type="submit" className="primary" disabled={busy||!valid}>{busy?'Saving…':'Save schedule'}</button></div>
 </form>;
}
