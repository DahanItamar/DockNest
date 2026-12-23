import React,{useState} from 'react';
import {AlertPanel} from '../system.jsx';

export function RemoveApp({site,api,onCancel,onRemoved,onSessionExpired}){
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[unreachable,setUnreachable]=useState(false),[understood,setUnderstood]=useState(false);
 const domain=site.config?.domains?.[0];
 const remove=async()=>{
  setBusy(true);setError('');
  try{await api('/sites/'+encodeURIComponent(site.id),unreachable?{maintenancePageMayStay:true}:null,'DELETE');await onRemoved();return}
  catch(problem){
   if(problem.status===401){onSessionExpired();return}
   if(problem.code==='maintenance_on'&&problem.data?.serverUnreachable)setUnreachable(true);
   else{setUnreachable(false);setUnderstood(false);setError(problem.message);}
  }
  setBusy(false);
 };
 return <div className="modal-body">
  {error&&<AlertPanel>{error}</AlertPanel>}
  {unreachable?<>
   <AlertPanel variant="warning" title="The server cannot be reached">The maintenance page may still be showing{domain?<> at <bdi dir="ltr">{domain}</bdi></>:null}. DockNest cannot take it down after the app is removed.</AlertPanel>
   <label className="checkbox"><input type="checkbox" checked={understood} onChange={event=>setUnderstood(event.target.checked)}/>I understand the page may still be there</label>
  </>:<p>Remove <b><bdi>{site.name}</bdi></b> from active apps and disable its scheduled backups? Existing backup files and history will be kept.</p>}
  <div className="modal-foot"><button type="button" className="link-action" onClick={onCancel} disabled={busy}>Cancel</button><button type="button" className="danger" disabled={busy||unreachable&&!understood} onClick={remove}>Remove app</button></div>
 </div>;
}
