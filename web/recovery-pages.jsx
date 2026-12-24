import React,{useRef,useState} from 'react';
import {Paginated} from './pagination.jsx';
import {ZipDialog} from './zip-export.jsx';
import {count} from './plural.js';
import {ChevronDown} from './icons.jsx';
import {BrandIcon} from './brand.jsx';
import {StatusLabel,RowOpen,OverflowMenu,AlertPanel} from './system.jsx';
import {IconPin,IconPinnedOff,IconDownload} from '@tabler/icons-react';
import './sites.css';
import {describeSchedule} from './schedule.js';
import {recoveryStatus} from './verification.jsx';
import {CopyLines} from './copies/CopyLines.jsx';
import {RuntimeBadge} from './runtime-ui.jsx';
import {isRootful,UNSUPPORTED_NOW} from './runtime-ui.js';
import {siteStorageSummary} from './copies/model.js';
import {ChainLine} from './incremental/ChainLine.jsx';
import {isIncremental,toBackups} from './incremental/model.js';
import {chainDownloadUrl} from './incremental/incremental-client.js';
import {Download} from './icons.jsx';
import {HardeningRow} from './hardening.jsx';
import {KeysRow} from './keys/keys.jsx';
import {RECOVERY_FIRST} from './backup-states.js';

const SiteIcon=props=><BrandIcon name="sites" {...props}/>;
const BackupIcon=props=><BrandIcon name="backups" {...props}/>;
const BackupRowIcon=props=><BrandIcon name="backups" {...props}/>;
const SiteHeadIcon=props=><BrandIcon name="sites" {...props}/>;
const SiteIcons=Object.fromEntries(['edit','readiness','schedule','restore','remove'].map(n=>[n,({size})=><BrandIcon name={n} size={size}/>]));
const download=url=>{const link=document.createElement('a');link.href=url;link.rel='noopener';document.body.append(link);link.click();link.remove();};
function RecoveryActions({backup,busy,onPin,onRestore,onRecovery,onRestoreElsewhere}){
 const [zip,setZip]=useState(false),box=useRef(null),id=backup.id,incremental=isIncremental(backup);
 const items=[
  ...(onRestoreElsewhere?[{label:'Restore to another server',name:`Restore backup ${id} to another server`,icon:SiteIcons.restore,disabled:busy,onSelect:()=>onRestoreElsewhere(backup)}]:[]),
  ...(incremental?[{label:'Download chain',name:`Download chain ${id}`,icon:IconDownload,onSelect:()=>download(chainDownloadUrl(id))}]
   :[{label:'Download full ZIP',name:`Download full ZIP ${id}`,icon:IconDownload,onSelect:()=>setZip(true)},{label:'Download encrypted original',name:`Download encrypted backup ${id}`,icon:IconDownload,onSelect:()=>download(`/api/backups/${id}/download`)}]),
  {label:backup.pinned?'Unpin':'Pin',name:`${backup.pinned?'Unpin':'Pin'} backup ${id}`,icon:backup.pinned?IconPinnedOff:IconPin,disabled:busy,onSelect:()=>onPin(backup)}];
 return <div className="recovery-actions" ref={box}>{onRecovery?<button type="button" className="small" onClick={onRecovery}>Review recovery</button>:<button type="button" className="small" aria-label={`Restore backup ${id}`} onClick={()=>onRestore(backup)}>Restore</button>}<OverflowMenu floating label={'More actions for backup '+id} items={items}/>{zip&&<ZipDialog backupId={id} onClose={()=>{setZip(false);requestAnimationFrame(()=>box.current?.querySelector('[aria-haspopup=menu]')?.focus())}}/>}</div>;
}

export function Sites({sites,allSites,policies,user,busy,name,Empty,onClearFilter,onEdit,onTests,onReady,onSchedule,onStorage,onIncremental,onSafeEdit,onEditHistory,onRemove,onBackup,onRecovery,states={},query,checking,onCheckHardening}){
 if(!allSites.length)return <section className="panel"><Empty icon={SiteIcon} title="Choose the apps to protect">Connect a server, discover Docker containers, and group the containers that make up each app.</Empty></section>;
 if(!sites.length)return <section className="panel"><Empty icon={SiteIcon} title="No matching apps" action={<button onClick={onClearFilter}>Clear filter</button>}>Try another app name, server or container.</Empty></section>;
 return <Paginated rows={sites} label="Apps" pageSize={4} stableHeight resetKey={query}>{visible=><div className="card-grid site-grid" aria-label="Apps and schedules">{visible.map(site=>{
  const policy=policies.find(p=>p.siteId===site.id)||{},state=states[site.id],refused=state?.locked?RECOVERY_FIRST:undefined;
  return <article className="card site-card" key={site.id} aria-labelledby={`site-title-${site.id}`}>
   <div className="card-body site-card-body">
    <header className="site-card-head"><h2 className="card-title" title={site.name}><RowOpen chip icon={SiteHeadIcon} label={'Edit configuration for '+site.name} onClick={()=>onEdit(site)}><span className="row-title" id={`site-title-${site.id}`}>{site.name}</span></RowOpen></h2></header>
    {state?.locked?<StatusLabel state="needs-review">Needs recovery</StatusLabel>:policy.enabled&&policy.zoneUnknown?<StatusLabel state="needs-review">Paused</StatusLabel>:policy.enabled?<StatusLabel state="success">Enabled</StatusLabel>:<StatusLabel state="queued">{policy.schedule?'Paused':'Not scheduled'}</StatusLabel>}
    {policy.zoneUnknown&&<AlertPanel variant="warning" title="Time zone unknown" action={<button type="button" className="cp-link" onClick={()=>onSchedule(site,policy)}>Choose a time zone</button>}>This server does not know the schedule time zone <bdi dir="auto">{policy.timezone}</bdi>, so backups of this app do not run. Choose a time zone to restart them.</AlertPanel>}
    <dl className="def-list site-metadata">
     <div className="def-row"><dt>Server</dt><dd>{name(site.serverId,'servers')}</dd></div>
     <div className="def-row"><dt>{site.config?.kind==='static'?'Website files':'Containers'}</dt><dd className="container-labels">{site.config?.kind==='static'?<code>{site.config.documentRoot}</code>:site.config?.containers?.length?site.config.containers.map(container=><code key={container}>{container}</code>):<span>No containers configured</span>}</dd></div>
     <div className="def-row"><dt>Schedule</dt><dd>{describeSchedule(policy.schedule)}<span className="t-caption" dir="auto">{policy.zoneUnknown?'Time zone unknown':policy.timezone||'UTC'}</span></dd></div>
     {site.config?.runtime&&!isRootful(site.config.runtime)&&<div className="def-row"><dt>Engine</dt><dd><RuntimeBadge runtime={site.config.runtime}/><span className="t-caption runtime-row-note">{UNSUPPORTED_NOW}</span></dd></div>}
     <KeysRow site={site}/>
     <div className="def-row"><dt>Retention</dt><dd>{policy.retention!=null?`${count(policy.retention,'successful backup')}`:'Not configured'}</dd></div>
     {(summary=>summary&&<div className="def-row"><dt>Storage</dt><dd>{summary.main}<span className="t-caption">{summary.copies}</span>{summary.missing&&<StatusLabel state="needs-review">Copy missing</StatusLabel>}{user?.role==='admin'&&onStorage&&<button type="button" className="cp-link" aria-label={`Change storage for ${site.name}`} onClick={()=>onStorage(site)}>Change</button>}</dd></div>)(siteStorageSummary(site))}
     <HardeningRow site={site} checking={checking?.has(site.id)} onCheck={onCheckHardening}/>
     {site.config?.kind!=='static'&&site.incremental&&<div className="def-row"><dt>Backup type</dt><dd>{site.incremental.enabled?'Incremental':'Full'}{site.incremental.enabled&&<span className="t-caption">Full every {toBackups(site.incremental.interval)} backups</span>}{onIncremental&&<button type="button" className="cp-link" aria-label={`Change backup type for ${site.name}`} onClick={()=>onIncremental(site)}>Change</button>}</dd></div>}
     {onEditHistory&&<div className="def-row"><dt>Changes</dt><dd>{user?.role==='admin'&&site.config?.kind!=='static'&&onSafeEdit?'Safe Edit':'History'}<span className="t-caption">{site.config?.kind==='static'?'Static sites have nothing to edit':refused||'Backup first, rollback if unhealthy'}</span>{!refused&&user?.role==='admin'&&site.config?.kind!=='static'&&onSafeEdit&&<button type="button" className="cp-link" aria-label={`Edit ${site.name} with Safe Edit`} onClick={()=>onSafeEdit(site)}>Edit</button>}<button type="button" className="cp-link" aria-label={`Edit history for ${site.name}`} onClick={()=>onEditHistory(site)}>History</button></dd></div>}
    </dl>
   </div>
   <footer className="card-footer site-card-actions">
    <OverflowMenu label={'More actions for '+site.name} items={[
     {label:'Check readiness',icon:SiteIcons.readiness,disabled:busy||!!refused,hint:refused,onSelect:()=>onReady(site)},
     {label:'Schedule',icon:SiteIcons.schedule,onSelect:()=>onSchedule(site,policy)},
     {label:'Restore tests',icon:SiteIcons.restore,onSelect:()=>onTests(site)},
     ...(user?.role==='admin'?[{label:'Remove app',icon:SiteIcons.remove,disabled:!!refused,hint:refused,onSelect:()=>onRemove(site)}]:[])]}/>
    {state?.locked?<button className="primary" disabled={busy} onClick={()=>onRecovery(state.attentionJob)}>Review recovery</button>:<button className="primary" disabled={busy} onClick={()=>onBackup(site)}>Back up now</button>}
   </footer>
  </article>;
 })}</div>}</Paginated>;
}

export const NoMatches=({Empty,onClearFilter})=><section className="panel"><Empty icon={BackupIcon} title="No matching recovery points" action={<button onClick={onClearFilter}>Clear filter</button>}>Try another recovery point, timestamp or app name.</Empty></section>;
export function BackupGroup({siteId,listed,total,size,latest,name,date,bytes,onToggle,children}){
 return <details className="backup-group" onToggle={onToggle}>
   <summary><span className="backup-site-name"><BrandIcon name="sites" size={28}/><span><b>{name(siteId)}</b><small>Recovery history</small></span></span><span className="backup-group-count"><b>{listed<total?listed.toLocaleString()+' of ':''}{total.toLocaleString()} recovery {total===1?'point':'points'}</b><small>{bytes(size)} stored</small></span><span className="backup-latest"><small>Latest capture</small><b>{date(latest)}</b></span><ChevronDown size={20}/></summary>
   <div className="backup-group-content">{children}</div>
  </details>;
}
export function RecoveryRow({backup,busy,date,bytes,Badge,onPin,onRestore,onDetails,onRetryCopy,retrying,onChain,recoveryOf=()=>undefined,elsewhereOf=()=>undefined}){
 return <div className="recovery-row">
    <RowOpen className="recovery-point" icon={BackupRowIcon} label={`Backup details ${backup.id}`} onClick={()=>onDetails(backup)}><b>{date(backup.capturedAt||backup.createdAt)}</b><code>{backup.id}</code></RowOpen>
    <div className="recovery-status">{(s=>[<Badge key="badge" value={s.badge}/>,<small key="level" title={s.title}>{s.line}{backup.pinned?', pinned':''}</small>])(recoveryStatus(backup))}</div>
    <div className="recovery-size"><b>{bytes(backup.size||backup.sizeBytes)}</b><small>{backup.downtimeMs!=null?(backup.downtimeMs/1000).toFixed(1)+' s offline':'Downtime not reported'}</small></div>
    <RecoveryActions backup={backup} busy={busy} onPin={onPin} onRestore={onRestore} onRecovery={recoveryOf(backup.siteId)} onRestoreElsewhere={elsewhereOf(backup.siteId)}/>
    <ChainLine backup={backup} date={date} onChain={onChain}/>
    <CopyLines backup={backup} busy={busy} retrying={retrying} onRetry={onRetryCopy}/>
   </div>;
}
export function Backups({backups,allBackups,name,Empty,onClearFilter,query,row}){
 if(!allBackups.length)return <section className="panel"><Empty icon={BackupIcon} title="No recovery points yet">Run a backup from Apps &amp; Schedules. A recovery point appears only after the job is verified.</Empty></section>;
 if(!backups.length)return <NoMatches Empty={Empty} onClearFilter={onClearFilter}/>;
 const groups=new Map();
 for(const backup of backups){const group=groups.get(backup.siteId)||[];group.push(backup);groups.set(backup.siteId,group);}
 return <Paginated rows={[...groups]} label="Backup apps" fitViewport stableHeight resetKey={query}>{visible=><section className="backup-library" aria-label="Recovery points by app">{visible.map(([siteId,rows])=>{
  const history=[...rows].sort((a,b)=>new Date(b.capturedAt||b.createdAt)-new Date(a.capturedAt||a.createdAt));
  return <BackupGroup key={siteId} siteId={siteId} total={history.length} size={history.reduce((sum,b)=>sum+(b.size||b.sizeBytes||0),0)} latest={history[0].capturedAt||history[0].createdAt} name={name} date={row.date} bytes={row.bytes}>
   <Paginated rows={history} label={"Recovery points for "+name(siteId)} pageSize={3} stableHeight resetKey={query}>{points=>points.map(backup=><RecoveryRow key={backup.id} backup={backup} {...row}/>)}</Paginated>
  </BackupGroup>;
 })}</section>}</Paginated>;
}
