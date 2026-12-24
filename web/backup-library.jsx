import React,{useEffect,useRef,useState} from 'react';
import {Paginated} from './pagination.jsx';
import {AlertPanel} from './system.jsx';
import {plural} from './plural.js';
import {BackupGroup,NoMatches,RecoveryRow} from './recovery-pages.jsx';

const PAGE=100,MOST=200,SEARCH_DELAY=300;
async function readBackups(api,filter,{items=[],cursor=null,target}){
 do{
  const page=await api('/backups?'+filter+'&limit='+Math.min(MOST,target-items.length)+(cursor?'&cursor='+encodeURIComponent(cursor):''));
  items=[...items,...page.items];cursor=page.nextCursor;
 }while(cursor&&items.length<target);
 return {items,cursor};
}
function useBackups({api,filter,version,onSessionExpired}){
 const [list,setList]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),run=useRef(0),loaded=useRef(0);
 async function read(from){
  const current=++run.current;setBusy(true);
  try{const next=await readBackups(api,filter,from);if(current!==run.current)return;loaded.current=next.items.length;setList(next);setError('')}
  catch(e){if(current!==run.current)return;if(e.status===401)onSessionExpired();else setError(e.message)}
  finally{if(current===run.current)setBusy(false)}
 }
 useEffect(()=>{read({target:Math.max(PAGE,loaded.current)});return()=>{run.current++}},[api,filter,version]);
 return {list,error,busy,retry:()=>read({target:Math.max(PAGE,loaded.current)}),more:()=>read({...list,target:list.items.length+PAGE})};
}
const ZONE=Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';
const records=(total,more='')=>total.toLocaleString()+more+' '+plural(total,'record');
const LoadError=({children,onRetry})=><AlertPanel variant="error" title="Recovery points could not be loaded" action={<button type="button" onClick={onRetry}>Try again</button>}>{children}</AlertPanel>;
const More=({text,busy,onMore})=><div className="library-more"><p className="t-caption" role="status">{text}</p><button type="button" disabled={busy} onClick={onMore}>Show more</button></div>;

function AppHistory({siteId,total,name,row,...source}){
 const {list,error,busy,retry,more}=useBackups({...source,filter:'siteId='+encodeURIComponent(siteId)});
 return <>
  {error&&<LoadError onRetry={retry}>{error}</LoadError>}
  {list?<Paginated rows={list.items} label={'Recovery points for '+name(siteId)} pageSize={3} stableHeight>{points=>points.map(backup=><RecoveryRow key={backup.id} backup={backup} {...row}/>)}</Paginated>:!error&&<p role="status">Loading recovery points…</p>}
  {list?.cursor&&<More text={`Listing the newest ${list.items.length.toLocaleString()} of ${Math.max(total,list.items.length).toLocaleString()}.`} busy={busy} onMore={more}/>}
 </>;
}
function AppGroup({app,...props}){
 const [open,setOpen]=useState(false);
 return <BackupGroup siteId={app.siteId} total={app.count} size={app.bytes} latest={app.latestCapturedAt} name={props.name} date={props.row.date} bytes={props.row.bytes} onToggle={event=>setOpen(event.currentTarget.open)}>{open&&<AppHistory siteId={app.siteId} total={app.count} {...props}/>}</BackupGroup>;
}
function Found({search,apps,name,row,Empty,onClearFilter,onCount,...source}){
 const {list,error,busy,retry,more}=useBackups({...source,filter:'search='+encodeURIComponent(search)+'&timeZone='+encodeURIComponent(ZONE)});
 useEffect(()=>{onCount(list?records(list.items.length,list.cursor?'+':''):'')},[list]);
 if(!list)return error?<LoadError onRetry={retry}>{error}</LoadError>:<p role="status">Searching all recovery points…</p>;
 if(!list.items.length)return <NoMatches Empty={Empty} onClearFilter={onClearFilter}/>;
 const groups=new Map();
 for(const backup of list.items)groups.set(backup.siteId,[...(groups.get(backup.siteId)||[]),backup]);
 return <>
  {error&&<LoadError onRetry={retry}>{error}</LoadError>}
  {list.cursor&&<More text={`Showing the newest ${list.items.length.toLocaleString()} matches. There are older ones.`} busy={busy} onMore={more}/>}
  <Paginated rows={[...groups]} label="Backup apps" fitViewport stableHeight>{visible=><section className="backup-library" aria-label="Recovery points by app">{visible.map(([siteId,rows])=>{const app=apps?.find(item=>item.siteId===siteId)||{count:rows.length,bytes:rows.reduce((sum,backup)=>sum+backup.size,0),latestCapturedAt:rows[0].capturedAt};return <BackupGroup key={siteId} siteId={siteId} listed={rows.length} total={app.count} size={app.bytes} latest={app.latestCapturedAt} name={name} date={row.date} bytes={row.bytes}>
   <Paginated rows={rows} label={'Recovery points for '+name(siteId)} pageSize={3} stableHeight>{points=>points.map(backup=><RecoveryRow key={backup.id} backup={backup} {...row}/>)}</Paginated>
  </BackupGroup>;})}</section>}</Paginated>
 </>;
}
export function BackupLibrary({query,Empty,onClearFilter,onCount,...props}){
 const {api,version,onSessionExpired}=props,wanted=query.trim(),[search,setSearch]=useState(wanted),[apps,setApps]=useState(null),[error,setError]=useState(''),[tries,setTries]=useState(0);
 useEffect(()=>{const timer=setTimeout(()=>setSearch(wanted),wanted?SEARCH_DELAY:0);return()=>clearTimeout(timer)},[wanted]);
 useEffect(()=>{let live=true;api('/backups/apps').then(result=>{if(live){setApps(result.apps);setError('')}}).catch(e=>{if(!live)return;if(e.status===401)onSessionExpired();else setError(e.message)});return()=>{live=false}},[api,version,tries]);
 useEffect(()=>{if(!search)onCount(apps?records(apps.reduce((sum,app)=>sum+app.count,0)):'')},[apps,search]);
 if(search)return <Found key={search} search={search} apps={apps} Empty={Empty} onClearFilter={onClearFilter} onCount={onCount} {...props}/>;
 return <>
  {error&&<LoadError onRetry={()=>setTries(value=>value+1)}>{error}</LoadError>}
  {apps?<Paginated rows={apps} label="Backup apps" fitViewport stableHeight>{visible=><section className="backup-library" aria-label="Recovery points by app">{visible.map(app=><AppGroup key={app.siteId} app={app} {...props}/>)}</section>}</Paginated>:!error&&<p role="status">Loading recovery points…</p>}
 </>;
}
