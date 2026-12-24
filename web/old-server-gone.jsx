import React from 'react';
import {AlertPanel} from './system.jsx';

export const goneServerOf=(site,state,user)=>user?.role==='admin'&&site&&state?.locked&&state.attentionJob?.type==='backup'&&!state.attentionJob.details?.moveId?site.serverId:null;

export function OldServerGone({app,server,confirm,connection}){
 return <><div className="old-server-notes"><AlertPanel variant="warning" title="Restore without the old server"><bdi>{app}</bdi> is locked because a backup stopped on <bdi>{server}</bdi>. Restore it to another server only if <bdi>{server}</bdi> is gone. The restored copy starts without public access. If <bdi>{server}</bdi> was only disconnected and comes back, <bdi>{app}</bdi> could run in two places. The old copy stays locked until Review recovery.</AlertPanel>
  {confirm&&connection!=='ok'&&<AlertPanel variant="warning" title="DockNest could not double-check its own connection">If the internet or VPN connection of DockNest is down, <bdi>{server}</bdi> can look gone while it still runs. Make sure in another way that <bdi>{server}</bdi> is gone, for example in the console of its provider.</AlertPanel>}</div>
  {confirm&&<label className="check"><input type="checkbox" name="oldServerGone" required/> <span>I confirm that <bdi>{server}</bdi> is gone</span></label>}
  {confirm&&connection==='confirm'&&<label className="check"><input type="checkbox" name="connectionUnproven" required/> <span>I checked in another way that <bdi>{server}</bdi> does not run, because DockNest could not double-check its own connection</span></label>}</>;
}

export const OldServerCheck=({server})=><p className="hint" role="status">Checking that <bdi>{server}</bdi> does not answer. This usually takes about 20 seconds.</p>;

export const NoOtherServer=()=><AlertPanel variant="info">There is no other server to restore to. Connect one on the Servers page first.</AlertPanel>;

export function RestoredCopy({server,at}){
 return <AlertPanel variant="warning" title="A copy was restored to another server">This app was restored to <bdi>{server}</bdi> on {at}. When you unlock it here, scheduled backups save the old copy again. If people now use the copy on <bdi>{server}</bdi>, keep this app locked.</AlertPanel>;
}
