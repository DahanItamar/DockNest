import React,{useEffect,useMemo,useRef,useState} from 'react';
import {X} from '../icons.jsx';
import {AlertPanel} from '../system.jsx';
import {useReauth} from '../connections/ConnectionDialog.jsx';
import {formatBytes} from '../../shared/format-bytes.js';
import './storage-limit.css';

export const NEAR_LIMIT_PERCENT=85;
const GB=1e9,MIN_GB=1.1,PREVIEW_MS=400;
const backupsText=count=>count===1?'1 backup':count.toLocaleString()+' backups';
export const limitTone=percent=>percent>100?'is-over':percent>=NEAR_LIMIT_PERCENT?'is-near':'is-ok';
const roundUpGb=bytes=>Math.ceil(bytes/GB*10)/10;
const UNMET={
 protected:limit=>`The newest backup of each app already uses ${limit.protectedBytes!=null?formatBytes(limit.protectedBytes):'more than the limit'}. DockNest will not delete them, so new backups keep going and this storage stays over the limit.`,
 unreachable:()=>'DockNest could not reach this storage, so it removed nothing. It tries again after the next backup.',
 refused:()=>'The storage refused a delete, so DockNest stopped removing backups here. Test the connection, then check the storage server.',
 mismatch:()=>'A backup here does not match its copy, so DockNest removed nothing. Run a storage check to find it.'
};

export function LimitUsage({limit,onRaise}){
 if(!limit)return null;
 const percent=limit.percent,shown=Math.min(100,Math.max(limit.usageBytes?1:0,percent)),tone=limitTone(percent);
 return <div className="sl-usage">
  <div className="storage-usage-text"><span>Space limit</span><b>{formatBytes(limit.limitBytes)}</b></div>
  <progress className={'sl-bar '+tone} value={shown} max="100" aria-label="Space limit used" aria-valuetext={percent+'% of the limit'}/>
  <div className="storage-usage-text"><span>{percent}% of the limit</span><b>{formatBytes(limit.usageBytes)} used</b></div>
  {limit.state==='unmet'?<AlertPanel variant="warning" title="Can't stay under the limit safely" action={limit.reason==='protected'&&onRaise?<div className="sl-actions"><button type="button" onClick={onRaise}>Raise the limit</button></div>:undefined}>{(UNMET[limit.reason]||UNMET.protected)(limit)}</AlertPanel>:percent>=NEAR_LIMIT_PERCENT&&<AlertPanel variant="warning" title={percent>100?'Over the limit':'Close to the limit'}>{percent>100?'The oldest backups DockNest no longer needs are removed shortly.':'The oldest backups are removed when a new backup goes over the limit.'}</AlertPanel>}
  {limit.protectedBytes!=null&&<dl className="def-list"><div className="def-row"><dt>Newest backups kept</dt><dd>{formatBytes(limit.protectedBytes)}</dd></div></dl>}
 </div>;
}

export function LimitDialog({api,target,Field,onClose,onSaved,onSessionExpired}){
 const ref=useRef(null),guard=useReauth(useMemo(()=>({reauth:(password,code)=>api('/auth/reauth',{password,code})}),[api]));
 const current=target.limit?.limitBytes,[text,setText]=useState(current?String(Math.round(current/GB*10)/10):''),[preview,setPreview]=useState(null),[checking,setChecking]=useState(false),[confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const plain=/^\d+([.,]\d+)?$/.test(text.trim()),gb=plain?Number(text.trim().replace(',','.')):NaN,empty=text.trim()==='',tooBig=plain&&gb*GB>Number.MAX_SAFE_INTEGER,valid=empty||(Number.isFinite(gb)&&gb>=MIN_GB&&!tooBig),bytes=empty||!valid?null:Math.round(gb*GB);
 useEffect(()=>{const d=ref.current;if(d&&!d.open)d.showModal();setTimeout(()=>d?.querySelector('input[name="limitGb"]')?.focus(),0);return()=>{if(d?.open)d.close();};},[]);
 useEffect(()=>{
  setConfirm(false);setPreview(null);setError('');
  if(bytes==null){setChecking(false);return;}
  let live=true;setChecking(true);
  const timer=setTimeout(()=>api('/storage-targets/'+target.id+'/limit?bytes='+bytes).then(result=>{if(live)setPreview(result);}).catch(failure=>{if(!live)return;if(failure.status===401)onSessionExpired();else setError(failure.message);}).finally(()=>{if(live)setChecking(false);}),PREVIEW_MS);
  return()=>{live=false;clearTimeout(timer);};
 },[bytes]);
 const tooLow=preview&&!preview.canBeMet,kept=preview?.keptByStorage,deletes=preview?.wouldDelete?.backups>0;
 const fieldError=tooBig?'That limit is larger than DockNest can store. Enter a smaller number of GB.':!valid?`Enter a plain number of GB, at least ${MIN_GB} GB, or leave this empty.`:tooLow?`The newest backups of your apps already need ${formatBytes(preview.protectedBytes)}. Choose ${roundUpGb(preview.protectedBytes)} GB or more, or leave this empty.`:kept?'This storage is append-only and refuses deletes, so DockNest cannot keep it under a limit.':'';
 const blocked=busy||guard.waiting||!valid||(bytes!=null&&(checking||!preview||tooLow||kept))||(empty&&!current);
 async function save(event){
  event.preventDefault();if(blocked)return;
  if(deletes&&!confirm){setConfirm(true);return;}
  setBusy(true);setError('');
  try{
   await new Promise((resolve,reject)=>guard.run(async()=>resolve(await api('/storage-targets/'+target.id+'/limit',{limitBytes:bytes,confirmDeletes:deletes?preview.wouldDelete:null},'PUT')),reject));
   await onSaved(bytes==null?'Space limit removed from '+target.name+'.':deletes?'Space limit saved. DockNest removes '+backupsText(preview.wouldDelete.backups)+' from '+target.name+' shortly.':'Space limit saved for '+target.name+'.');
  }catch(failure){
   if(failure.status===401)onSessionExpired();
   else if(failure.code==='confirm_deletes'){setPreview(failure.data);setConfirm(true);setError(failure.message);}
   else setError(failure.message||'The space limit could not be saved.');
   setBusy(false);
  }
 }
 return <dialog ref={ref} className="site-wizard storage-dialog sl-dialog" aria-labelledby="sl-dialog-title" onCancel={event=>{event.preventDefault();if(!busy)onClose();}}>
  <div className="modal-head"><h2 id="sl-dialog-title">Space limit</h2><button type="button" className="icon" aria-label="Close dialog" aria-disabled={busy||undefined} onClick={()=>{if(!busy)onClose();}}><X size={20}/></button></div>
  <form className="storage-form" onSubmit={save} noValidate>
   <div className="modal-body storage-scroll">
    <p className="t-caption">For <b dir="auto">{target.name}</b>. DockNest removes the oldest backups it no longer needs to stay under this size. It never removes pinned backups or the newest backup of an app on this storage, and it never stops a backup.</p>
    <Field label="Space limit in GB (optional)" name="limitGb" type="text" inputMode="decimal" autoComplete="off" placeholder="No limit" value={text} onChange={event=>setText(event.target.value)} error={fieldError||undefined} help={fieldError?undefined:checking?'Checking what this limit would remove…':'Leave empty for no limit.'}/>
    {preview&&!tooLow&&!kept&&<dl className="def-list"><div className="def-row"><dt>Used now</dt><dd>{formatBytes(preview.usageBytes)}</dd></div><div className="def-row"><dt>Newest backups kept</dt><dd>{formatBytes(preview.protectedBytes)}</dd></div><div className="def-row"><dt>Removed to fit</dt><dd>{deletes?backupsText(preview.wouldDelete.backups)+', '+formatBytes(preview.wouldDelete.bytes):'Nothing'}</dd></div></dl>}
    {confirm&&deletes&&<AlertPanel variant="warning" title={'Remove '+backupsText(preview.wouldDelete.backups)+'?'}>Saving removes the {preview.wouldDelete.backups===1?'oldest backup':'oldest '+backupsText(preview.wouldDelete.backups)} ({formatBytes(preview.wouldDelete.bytes)}) from {target.name}. A backup with a copy on other storage keeps that copy. This cannot be undone.</AlertPanel>}
    {error&&<AlertPanel variant="error" title="Could not save.">{error}</AlertPanel>}
    {guard.box}
   </div>
   <div className="modal-foot storage-foot"><button className="link-action" type="button" aria-disabled={busy||undefined} onClick={()=>{if(!busy)onClose();}}>Cancel</button><button className={confirm&&deletes?'danger':'primary'} aria-disabled={blocked||undefined}>{busy?'Saving…':empty&&current?'Remove limit':confirm&&deletes?'Remove and save':'Save'}</button></div>
  </form>
 </dialog>;
}
