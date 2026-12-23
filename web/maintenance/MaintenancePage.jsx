import React,{useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {Box,Palette,Type,RefreshCw,AlertTriangle,Wrench} from '../icons.jsx';
import {AlertPanel,EmptyState} from '../system.jsx';
import {createMaintenanceClient} from './client.js';
import {createMaintenanceFeed} from './feed.js';
import {appsSummary,compareRows,rowOf} from './model.js';
import {designOfApp} from './designs.js';
import {AppList} from './AppList.jsx';
import {AppPanel} from './AppPanel.jsx';
import {PublishDialog} from './PublishDialog.jsx';
import {Gallery} from './Gallery.jsx';
import {Editor} from './Editor.jsx';
import {TextBrand} from './TextBrand.jsx';
import './maintenance.css';

const TABS=[['apps','Apps',Box],['designs','Designs',Palette],['text','Text and brand',Type]];
const NARROW='(max-width: 699px)';
function useNarrow(){
 const [narrow,setNarrow]=useState(()=>matchMedia(NARROW).matches);
 useEffect(()=>{const media=matchMedia(NARROW),change=()=>setNarrow(media.matches);media.addEventListener('change',change);return()=>media.removeEventListener('change',change)},[]);
 return narrow;
}
function Loading(){
 return <div className="panel mt-window" aria-busy="true"><aside className="mt-list"><span className="mt-skeleton line"/>{[0,1,2,3,4,5,6].map(row=><span key={row} className="mt-skeleton row"/>)}</aside><section className="mt-view"><header><p role="status">Loading apps</p></header><div className="mt-glass"><span className="mt-skeleton screen"/></div></section></div>;
}
const activeJob=(jobs,siteId)=>jobs.find(job=>(job.siteId??job.site_id)===siteId&&job.type!=='maintenance'&&!['completed','failed','cancelled','skipped','queued'].includes(job.status));

export function MaintenancePage({api,sites,jobs,user,Modal,leaveRef,onAddApp,onSessionExpired}){
 const client=useMemo(()=>createMaintenanceClient(api),[]),canAct=user?.role==='admin'||user?.role==='operator',admin=user?.role==='admin';
 const [feed]=useState(()=>createMaintenanceFeed(client,{canAct,onSessionExpired}));
 const state=useSyncExternalStore(feed.subscribe,feed.snapshot);
 useEffect(()=>{feed.start();return()=>feed.stop()},[feed]);
 const [tab,setTab]=useState('apps'),[selected,setSelected]=useState(null),[publishing,setPublishing]=useState(false),narrow=useNarrow();
 const {apps,designs,clients,custom,failures}=state;
 const [editing,setEditing]=useState(null),[designFor,setDesignFor]=useState(null),[leaving,setLeaving]=useState(null),dirty=useRef(false);
 const leave=go=>dirty.current?setLeaving(()=>go):go();
 const onDirty=value=>{dirty.current=value};
 useEffect(()=>{if(!leaveRef)return;leaveRef.current=leave;return()=>{leaveRef.current=null}});
 useEffect(()=>{
  const warn=event=>{if(dirty.current)event.preventDefault()};
  addEventListener('beforeunload',warn);
  return()=>removeEventListener('beforeunload',warn);
 },[]);
 const open=(next,appId=null)=>leave(()=>{dirty.current=false;setEditing(null);setDesignFor(appId);setTab(next)});
 const domainOf=siteIds=>sites.find(site=>siteIds.includes(site.id)&&site.config?.domains?.[0])?.config.domains[0]??sites.find(site=>site.config?.domains?.[0])?.config.domains[0]??'';
 const publish=async siteIds=>{await feed.publish(siteIds);setPublishing('results')};
 const data=designs&&apps?{apps,designs,clients,custom}:null;
 const entries=useMemo(()=>(apps??[]).map(app=>{
  const site=sites.find(item=>item.id===app.siteId),failure=failures.find(item=>item.siteId===app.siteId);
  return {app,siteId:app.siteId,name:app.name,domain:site?.config?.domains?.[0]??'',serverId:site?.serverId,failure,row:rowOf(app,{canAct,failure,jobKind:activeJob(jobs,app.siteId)?.type})};
 }).sort(compareRows),[apps,sites,jobs,failures,canAct]);
 const current=entries.find(entry=>entry.siteId===selected)??(narrow?null:entries[0]);
 const view=current?designOfApp(current.siteId,{designs,custom,clients}):null;
 const move=event=>{
  const step={ArrowRight:1,ArrowLeft:-1}[event.key];
  if(!step)return;
  event.preventDefault();
  const next=TABS[(TABS.findIndex(([key])=>key===tab)+step+TABS.length)%TABS.length][0];
  open(next);event.currentTarget.querySelector('#mt-tab-'+next).focus();
 };
 const designsFailed=state.designsError&&<AlertPanel title="The designs could not be loaded" action={<button type="button" className="mt-main" onClick={()=>feed.reloadDesigns()}>Try again</button>}>{state.designsError}</AlertPanel>;
 const summary=appsSummary(apps??[]);
 let body;
 if(!apps)body=state.error?<section className="panel mt-state-panel"><AlertPanel title="Maintenance could not be loaded" action={<button type="button" className="mt-main" onClick={()=>feed.reload()}>Try again</button>}>{state.error}</AlertPanel></section>:<Loading/>;
 else if(!apps.length)body=<section className="panel mt-state-panel"><EmptyState icon={Wrench} title="No apps yet" action={admin?<button type="button" className="primary mt-main" onClick={onAddApp}>Add an app</button>:null}>Add an app, then you can show visitors a maintenance page while you work on it.</EmptyState></section>;
 else body=<>
  <div className="mt-summary"><div><h2>{summary.title}</h2>{summary.note&&<small>{summary.note}</small>}</div>
   <div className="mt-summary-side">{summary.older>0&&<span className="mt-older"><AlertTriangle size={16} aria-hidden="true"/>{summary.older===1?'1 app shows':summary.older+' apps show'} an older page</span>}{canAct&&<button type="button" className="mt-publish" onClick={()=>setPublishing(true)}><RefreshCw size={16} aria-hidden="true"/>Publish to all apps</button>}</div></div>
  {state.error&&<AlertPanel action={<button type="button" onClick={()=>feed.reload()}>Try again</button>}>{state.error}</AlertPanel>}
  <div className={'panel mt-window'+(narrow?' stacked':'')}>
   {(!narrow||!current)&&<AppList entries={entries} current={current?.siteId} onPick={setSelected}/>}
   {current&&<AppPanel key={current.siteId} entry={current} view={view} designsFailed={designsFailed} admin={admin} serverId={current.serverId} feed={feed} client={client} Modal={Modal} onBack={narrow?()=>setSelected(null):null} onDesign={siteId=>open('designs',siteId)} failure={current.failure} onDismiss={()=>feed.dismiss(current.siteId)}/>}
  </div>
 </>;
 const waiting=data?null:designsFailed?<></>:state.error&&!apps?<AlertPanel action={<button type="button" onClick={()=>feed.reload()}>Try again</button>}>{state.error}</AlertPanel>:<EmptyState tone="loading" title="Loading designs"/>;
 let panel=body;
 if(tab==='designs')panel=<>{designsFailed}{waiting??<Gallery data={data} client={client} Modal={Modal} admin={admin} appId={designFor} domain={domainOf([])} onEdit={setEditing} onChanged={feed.reload}/>}</>;
 if(tab==='text')panel=<>{designsFailed}{waiting??<TextBrand data={data} client={client} narrow={narrow} domainOf={domainOf} onDirty={onDirty} leave={leave} onChanged={feed.reload} onPublish={publish}/>}</>;
 return <div className="mt">
  {editing&&data?<Editor key={editing.id??editing.name} start={editing} shared={data.designs.shared} list={custom} client={client} domainOf={domainOf} narrow={narrow} onDirty={onDirty} onBack={()=>open('designs')} onSaved={feed.reload} onPublish={publish}/>:<>
   <div className="tabs" role="tablist" aria-label="Maintenance" onKeyDown={move}>{TABS.map(([key,title,Icon])=><button type="button" key={key} id={'mt-tab-'+key} role="tab" aria-selected={tab===key} aria-controls="mt-panel" tabIndex={tab===key?0:-1} onClick={()=>open(key)}><Icon size={16} aria-hidden="true"/>{title}</button>)}</div>
   <div role="tabpanel" id="mt-panel" aria-labelledby={'mt-tab-'+tab}>{panel}</div></>}
  {publishing&&apps&&<PublishDialog Modal={Modal} feed={feed} state={state} started={publishing==='results'} onClose={()=>setPublishing(false)}/>}
  {leaving&&<Modal title="Leave without saving?" onClose={()=>setLeaving(null)}><div className="modal-body mt-dialog"><p className="mt-lead">Your changes are not saved.</p><div className="modal-foot"><button type="button" data-autofocus onClick={()=>setLeaving(null)}>Keep editing</button><button type="button" className="danger" onClick={()=>{dirty.current=false;setLeaving(null);leaving()}}>Leave</button></div></div></Modal>}
 </div>;
}
