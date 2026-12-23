import React,{useCallback,useEffect,useRef,useState} from 'react';
import {ShieldCheck,TriangleAlert,InfoCircle,X} from '../icons.jsx';
import {AlertPanel,StatusLabel} from '../system.jsx';
import {DataTable} from '../data-table.jsx';
import {formatBytes} from '../../shared/format-bytes.js';
import {formatDate} from '../date-format.js';
import {age} from '../age.js';
import '../self-backup.css';
import './storage-check.css';

export const DAYS=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const plural=(count,word)=>count.toLocaleString()+' '+word+(count===1?'':'s');
const ordinal=day=>day+(day%10===1&&day!==11?'st':day%10===2&&day!==12?'nd':day%10===3&&day!==13?'rd':'th');
export const scheduleText=settings=>!settings?.enabled?'Off':(settings.cadence==='monthly'?'Monthly, the '+ordinal(settings.day):'Weekly, '+DAYS[settings.day])+' '+settings.time+' UTC';
const problemsOf=counts=>(counts.damaged||0)+(counts.missing||0);
export function resultText(counts){
 const bad=[counts.damaged?counts.damaged+' damaged':'',counts.missing?counts.missing+' missing':'',counts.unreachable?counts.unreachable+' not reached':'',counts.skipped?counts.skipped+' skipped':''].filter(Boolean);
 return bad.length?[...bad,(counts.passed||0)+' OK'].join(', '):plural(counts.passed||0,'backup')+' OK';
}

const readAny=counts=>['passed','damaged','missing','unreachable','skipped'].some(key=>counts[key]>0);
const lastText=last=>!last?'Never':last.state==='stopped'&&!readAny(last)?'Stopped '+age(last.finishedAt)+' before any backup was read':(last.state==='stopped'?'Stopped ':'')+age(last.finishedAt)+' · '+resultText(last);

export function useStorageCheck(api,onSessionExpired=()=>{},pulse=null){
 const [view,setView]=useState(null),[error,setError]=useState('');
 const load=useCallback(()=>api('/storage-checks').then(next=>{setView(next);setError('');return next;}).catch(failure=>{if(failure.status===401)onSessionExpired();else setError('The storage check status is not available right now.');return null;}),[api]);
 const moved=pulse?[pulse.runId,pulse.state,pulse.done,pulse.total].join(':'):'';
 useEffect(()=>{load();},[load,moved]);
 return {view,error,reload:load};
}

export function CardCheck({result}){
 if(!result)return <div className="sc-last"><ShieldCheck size={20} stroke={1.75} aria-hidden="true"/><span><b>Never checked</b><small>Run a check to read every backup and compare it with its saved fingerprint.</small></span></div>;
 const bad=problemsOf(result)>0,partial=!bad&&(result.unreachable||result.skipped);
 const Icon=bad||partial?TriangleAlert:ShieldCheck;
 return <div className={'sc-last'+(bad?' is-bad':partial?' is-partial':'')}><Icon size={20} stroke={1.75} aria-hidden="true"/><span><b>Last checked {age(result.checkedAt)}</b><small>{readAny(result)?resultText(result):'No backups stored here now'}</small></span></div>;
}

export function CheckNotice({attention,targetId,running,onCheck,named=false}){
 const [busy,setBusy]=useState(false),[failure,setFailure]=useState(''),entry=attention?.targets?.[targetId];
 if(!entry)return null;
 const title=text=>named?entry.name+': '+text.charAt(0).toLowerCase()+text.slice(1):text,count=entry.unverified,one=count===1;
 const why=entry.odd?'DockNest cannot tell whether '+(one?'it is good: its':'they are good: their')+' storage was away or reports a different file size each time.':(one?'Its':'Their')+' storage was away for a while, so '+(one?'it is':'they are')+' not counted as verified.';
 if(entry.gone)return <AlertPanel variant="warning" title={title('No backups found')}>DockNest expects {plural(entry.gone,'backup')} here but finds none. Check that the right disk, folder or bucket is connected. If the files were deleted, back up the apps again.</AlertPanel>;
 async function start(){if(busy)return;setBusy(true);setFailure('');try{await onCheck();}catch(error){setFailure(error.message);}finally{setBusy(false);}}
 return <><AlertPanel variant="warning" title={title(plural(count,'backup')+(one?' needs':' need')+' a check')} action={running?undefined:<button type="button" className="link-action sc-show" aria-disabled={busy||undefined} onClick={start}>Check now</button>}>{why} {running?'A storage check is running now.':'Check now reads every backup and copy on all your storage and verifies '+(one?'it':'them')+' again.'+(attention.costs?' Your cloud provider may charge for downloads.':'')}</AlertPanel>{failure&&<AlertPanel variant="error">{failure}</AlertPanel>}</>;
}

function ScheduleDialog({api,settings,onClose,onSaved,onSessionExpired}){
 const ref=useRef(null),[form,setForm]=useState({enabled:settings.enabled,cadence:settings.cadence,day:settings.day,time:settings.time}),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{const d=ref.current;if(d&&!d.open)d.showModal();return()=>{if(d?.open)d.close();};},[]);
 const set=changes=>setForm(previous=>({...previous,...changes}));
 const pickCadence=cadence=>set({cadence,day:cadence==='monthly'?Math.min(28,Math.max(1,form.cadence==='monthly'?form.day:1)):form.cadence==='weekly'?form.day:0});
 async function save(event){
  event.preventDefault();if(busy)return;
  if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(form.time)){setError('Enter the time as HH:MM.');return;}
  setBusy(true);setError('');
  try{await api('/storage-checks/settings',{enabled:form.enabled,cadence:form.cadence,day:Number(form.day),time:form.time},'PUT');await onSaved(form.enabled?'Storage check scheduled.':'Scheduled storage check turned off.');}
  catch(failure){if(failure.status===401)onSessionExpired();else setError(failure.message);setBusy(false);}
 }
 const off=!form.enabled;
 return <dialog ref={ref} className="site-wizard storage-dialog sc-dialog" aria-labelledby="sc-dialog-title" onCancel={event=>{event.preventDefault();if(!busy)onClose();}}>
  <div className="modal-head"><h2 id="sc-dialog-title">Scheduled storage check</h2><button type="button" className="icon" aria-label="Close dialog" aria-disabled={busy||undefined} onClick={()=>{if(!busy)onClose();}}><X size={20}/></button></div>
  <form className="storage-form" onSubmit={save} noValidate>
   <div className="modal-body storage-scroll">
    <p className="t-caption">Reads each backup and copy on your storage and compares it with its saved fingerprint. Nothing is restored, moved or changed.</p>
    <div className="sb-switch-row"><span className="sb-switch-text"><span id="sc-auto" className="sb-switch-label">Check automatically</span><span id="sc-auto-help" className="t-caption">{off?'Off. Backups are only checked when you press Check now.':'On'}</span></span><button type="button" role="switch" className="switch" aria-checked={form.enabled} aria-labelledby="sc-auto" aria-describedby="sc-auto-help" onPointerDown={event=>event.preventDefault()} onClick={()=>set({enabled:!form.enabled})}></button></div>
    <div className="sc-when">
     <label className="field"><span>How often</span><select value={form.cadence} disabled={off} onChange={event=>pickCadence(event.target.value)}><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></label>
     <label className="field"><span>Day</span><select value={String(form.day)} disabled={off} onChange={event=>set({day:Number(event.target.value)})}>{form.cadence==='monthly'?Array.from({length:28},(_,index)=><option key={index+1} value={String(index+1)}>{ordinal(index+1)}</option>):DAYS.map((name,index)=><option key={name} value={String(index)}>{name}</option>)}</select></label>
     <label className="field"><span>Time</span><input type="time" value={form.time} disabled={off} required onChange={event=>set({time:event.target.value})} aria-describedby="sc-zone"/><small id="sc-zone">Server time zone: UTC</small></label>
    </div>
    <p className="t-caption sc-note"><InfoCircle size={16} stroke={1.75} aria-hidden="true"/>A check waits while a backup or other work is running, then continues.</p>
    {error&&<AlertPanel variant="error" title="Could not save.">{error}</AlertPanel>}
   </div>
   <div className="modal-foot storage-foot"><button className="link-action" type="button" aria-disabled={busy||undefined} onClick={()=>{if(!busy)onClose();}}>Cancel</button><button className="primary" aria-disabled={busy||undefined}>{busy?'Saving…':'Save'}</button></div>
  </form>
 </dialog>;
}

function DamagedTable({items,count,busy,recoveryOf,onBackup,onRetry}){
 return <section className="card sc-damaged" id="sc-damaged" tabIndex={-1} aria-labelledby="sc-damaged-title"><div className="card-body"><h2 className="card-title" id="sc-damaged-title">Damaged backups</h2>
  <DataTable headers={['Backup','Taken','Storage','Result','Size','Action']} columns={[null,'17%','18%','22%','10%','15%']} numeric={[4]}>{items.map(item=><tr key={item.backupId+item.targetId}>
   <td><b title={item.siteName}>{item.siteName}</b><small>{item.serverName}</small></td>
   <td>{formatDate(item.capturedAt,{dateOnly:true})}<small>{new Date(item.capturedAt).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'})}</small></td>
   <td><span title={item.targetName}>{item.targetName}</span><small>{item.role==='copy'?'Copy':'Main backup'}</small></td>
   <td><StatusLabel state="failed">{item.state==='missing'?'Missing':'Damaged'}</StatusLabel><small>{item.state==='missing'?'The file is gone from the storage.':'It no longer matches its fingerprint.'}{item.role==='copy'?'':' It stays until a new backup replaces it and retention removes it.'}</small></td>
   <td className="num">{formatBytes(item.size)}</td>
   <td>{item.role==='copy'?<button type="button" aria-disabled={busy||undefined} aria-label={'Retry copy: '+item.siteName+' to '+item.targetName} onClick={()=>onRetry(item)}>Retry copy</button>:recoveryOf(item.siteId)?<button type="button" aria-label={'Review recovery: '+item.siteName} onClick={recoveryOf(item.siteId)}>Review recovery</button>:<button type="button" aria-disabled={busy||undefined} aria-label={'Back up again: '+item.siteName} onClick={()=>onBackup(item)}>Back up again</button>}</td>
  </tr>)}</DataTable>
  {count>items.length&&<p className="t-caption">Showing the newest {items.length.toLocaleString()} of {count.toLocaleString()}.</p>}
 </div></section>;
}

export function StorageCheck({api,check,onCheck,onSessionExpired,recoveryOf}){
 const {view,error,reload}=check,[editing,setEditing]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[failure,setFailure]=useState('');
 async function act(fn,message){
  if(busy)return;setBusy(true);setFailure('');setNotice('');
  try{await fn();setNotice(message);await reload();}
  catch(e){if(e.status===401)onSessionExpired();else{setFailure(e.message);await reload();}}
  finally{setBusy(false);}
 }
 if(error)return <p className="t-caption sr-status" role="status">{error}</p>;
 if(!view)return <p className="t-caption sr-status" role="status">Loading the storage check…</p>;
 const {settings,estimate,active,last,problems}=view,count=problems.count;
 const showDamaged=()=>{const table=document.getElementById('sc-damaged');table?.scrollIntoView?.({block:'start'});table?.focus();};
 const percent=active&&active.total?Math.round(active.done/active.total*100):0;
 return <>
  {count>0&&<AlertPanel variant="error" title={count===1?'1 backup is damaged':count+' backups are damaged'} action={<button type="button" className="link-action sc-show" onClick={showDamaged}>{count===1?'Show damaged backup':'Show damaged backups'}</button>}>{count===1?'It no longer matches its saved fingerprint or is missing, so it may not restore.':'They no longer match their saved fingerprints or are missing, so they may not restore.'} Back up the app again or retry the copy to replace it.</AlertPanel>}
  <CheckNotice attention={view.attention} targetId="env" running={!!active} onCheck={onCheck} named/>
  <section className="card sc-panel" aria-labelledby="sc-title"><div className="card-body">
   <div className="sc-head"><span className="icon-chip"><ShieldCheck size={20} stroke={1.75} aria-hidden="true"/></span><div><h2 className="card-title" id="sc-title">Storage check</h2><p className="t-caption">Reads every backup and copy and compares it with its saved fingerprint, so damage is found before you need a restore.</p></div></div>
   <dl className="def-list sc-facts">
    <div className="def-row"><dt>Schedule</dt><dd>{scheduleText(settings)}</dd></div>
    {settings.enabled&&<div className="def-row"><dt>Next check</dt><dd>{formatDate(settings.nextDueAt,{shortTime:true})}</dd></div>}
    <div className="def-row"><dt>Last check</dt><dd>{lastText(last)}</dd></div>
    <div className="def-row"><dt>A full check reads</dt><dd>{formatBytes(estimate.bytes)} in {plural(estimate.items,'file')}</dd></div>
   </dl>
   {active&&<div className="sc-progress" role="group" aria-label="Storage check progress"><div className="storage-usage-text"><span>Checking {active.done.toLocaleString()} of {active.total.toLocaleString()}</span><b>{formatBytes(active.bytesDone)} of {formatBytes(active.bytes)} read</b></div><progress value={percent} max="100" aria-label="Storage check progress"/>{problemsOf(active)>0&&<small className="sc-found">{resultText(active)}</small>}</div>}
   {failure&&<AlertPanel variant="error">{failure}</AlertPanel>}
   {notice&&<AlertPanel variant="info">{notice}</AlertPanel>}
  </div>
  <div className="card-footer storage-card-actions"><button type="button" className="link-action" aria-disabled={busy||undefined} onClick={()=>{if(!busy)setEditing(true);}}>Schedule check</button>{active?<button type="button" aria-disabled={busy||undefined} onClick={()=>act(()=>api('/storage-checks/runs/'+active.id+'/stop',{}),'Storage check stopped.')}>Stop check</button>:<button type="button" aria-disabled={busy||!estimate.items||undefined} onClick={()=>{if(estimate.items)act(()=>api('/storage-checks/runs',{}),'Storage check started.');}}>Check now</button>}</div>
  </section>
  {count>0&&<DamagedTable recoveryOf={recoveryOf} items={problems.items} count={count} busy={busy} onBackup={item=>act(()=>api('/sites/'+item.siteId+'/backup',{}),'Backup queued for '+item.siteName+'.')} onRetry={item=>act(()=>api('/backups/'+encodeURIComponent(item.backupId)+'/copies/'+encodeURIComponent(item.targetId)+'/retry',{}),'Copy of '+item.siteName+' to '+item.targetName+' queued again.')}/>}
  {editing&&<ScheduleDialog api={api} settings={settings} onSessionExpired={onSessionExpired} onClose={()=>setEditing(false)} onSaved={async message=>{setEditing(false);setNotice(message);await reload();}}/>}
 </>;
}
