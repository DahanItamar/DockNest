import React,{useEffect,useRef,useState} from 'react';
import {HelpCircle,RefreshCw,TriangleAlert,Box,Server} from '../../icons.jsx';
import {StatusLabel,AlertPanel,RowOpen,EmptyState} from '../../system.jsx';
import {age} from '../../age.js';
import {SidePanel} from '../Panels.jsx';
import {AppDomains} from '../Domains.jsx';
import {linesOf,countLine,noticeOf,orderNotes,removedLine,unsureLine,failureOf} from './down-model.js';
import './down.css';

const RESULT={lost:['failed','Lost'],atRisk:['needs-review','At risk'],unknown:['queued','Unknown'],recoverable:['success','Recoverable']};
const Again=({children,...rest})=><button type="button" {...rest}><RefreshCw size={18} stroke={1.75} aria-hidden="true"/>{children}</button>;

export function DownEntry({onOpen}){
 return <section className="map-sec"><h3 className="map-group-title">If this goes down</h3><span className="link-row"><button type="button" className="link-action" onClick={onOpen}>See what you would lose</button></span></section>;
}

function AppList({title,rows,serverName,ownId,context,onOpenApp}){
 return <section className="map-sec"><h3 className="map-group-title">{title}</h3><ul className="map-down-list">{rows.map(row=>{
  const [state,word]=RESULT[row.result],where=row.serverId!==ownId&&serverName(row.serverId);
  return <li key={row.siteId}><RowOpen onClick={()=>onOpenApp(row.siteId,row.name)}><b className="map-name" dir="auto">{row.name}</b>{where&&<span className="map-caption">On <bdi>{where}</bdi></span>}<StatusLabel state={state} icon={row.result==='unknown'?HelpCircle:undefined}>{word}</StatusLabel>{linesOf(row,context).map(line=><span key={line} className="map-caption">{line}</span>)}</RowOpen></li>;
 })}</ul></section>;
}

const NEED={lost:()=>', which would be lost.',refused:()=>', which DockNest cannot restore right now.',doubtful:()=>', which may not work after a restore.',unknown:name=><>, and DockNest does not know whether {name} can be restored.</>};
function RestoreOrder({order,rows,admin}){
 const names=new Map(rows.map(row=>[row.siteId,row.name])),name=id=><bdi>{names.get(id)}</bdi>;
 return <section className="map-sec"><h3 className="map-group-title">Suggested restore order</h3>
  {orderNotes(order.links,admin).map(note=><p key={note} className="map-caption map-down-text">{note}</p>)}
  <ol className="map-down-steps">{order.steps.map(step=><li key={step[0]}>
   {step.length>1&&<span className="map-caption">Restore together</span>}
   {step.map(id=><span key={id}>{name(id)}{order.needs.filter(need=>need.siteId===id).map(need=><span key={need.needsId} className="map-caption warn">Needs {name(need.needsId)}{NEED[need.state](name(need.needsId))}</span>)}</span>)}
  </li>)}</ol>
  {order.blocked.length>0&&<><p className="map-caption map-down-text">Cannot be restored</p><ul className="map-plain">{order.blocked.map(id=><li key={id}>{name(id)}</li>)}</ul></>}
 </section>;
}

export function DownPanel({scope,name,api,admin,narrow,servers,domains,statusOf,unsaved,onOpenApp,onDomain,onServer,onClose}){
 const [state,setState]=useState({}),[run,setRun]=useState(0),[now,setNow]=useState(Date.now),storage=scope.kind==='storage',body=useRef(null);
 useEffect(()=>{let live=true;setState({});api('/impact?kind='+scope.kind+'&id='+encodeURIComponent(scope.id)).then(data=>{if(live){setNow(Date.now());setState({data})}},error=>{if(live)setState({error})});return()=>{live=false}},[api,scope.kind,scope.id,run]);
 useEffect(()=>{if(!state.data)return;const timer=setInterval(()=>setNow(Date.now()),60000);return()=>clearInterval(timer)},[state.data]);
 const again=()=>{body.current?.focus();setRun(n=>n+1)};
 const serverName=id=>servers.find(server=>server.id===id)?.name||'';
 const {data,error}=state,failure=error&&failureOf(error),notice=data&&noticeOf(data),any=data&&data.apps.length+data.others.length>0;
 const context={storage,admin,scanShown:data?.dockNest==='unknown'&&data.dockNestWhy==='scan',now},rows={context,serverName,ownId:storage?null:scope.id,onOpenApp};
 const footer=data?<><span className="map-caption">Checked {age(data.computedAt,now)}</span><Again className="link-action" onClick={again}>Check again</Again></>:undefined;
 return <SidePanel narrow={narrow} labelId="map-panel-title" title={'If '+name+' goes down'} onClose={onClose} footer={footer}
  sub={<p className="map-caption map-down-text" ref={body} tabIndex={-1}>{storage?'Losing this storage does not stop your apps. This shows which would still have a backup.':'What DockNest knows now. This runs nothing.'}</p>}>
  {unsaved&&<AlertPanel variant="info">You have an unsaved move. This view shows the saved setup.</AlertPanel>}
  {!data&&!failure&&<EmptyState tone="loading" title="Checking backups…"/>}
  {failure&&<EmptyState tone="error" icon={TriangleAlert} title={failure.title} action={failure.again&&<Again onClick={again}>Try again</Again>}/>}
  {data&&!any&&<EmptyState icon={storage?Box:Server} title={storage?'No app keeps backups here.':'No apps on this server.'}/>}
  {any&&<p className="map-down-count" role="status">{countLine(data.counts,storage)}</p>}
  {notice&&<AlertPanel variant="warning" title={notice.title}>{notice.lines.map(line=><span key={line} className="map-down-line">{line}</span>)}</AlertPanel>}
  {data?.apps.length>0&&<AppList title="Apps" rows={data.apps} {...rows}/>}
  {data?.others.length>0&&<AppList title="Apps on other servers with backups here" rows={data.others} {...rows}/>}
  {data?.unsureOthers>0&&<p className="map-caption map-down-text">{unsureLine(data.unsureOthers)}</p>}
  {data&&<AppDomains title="Domains that point here" list={domains} statusOf={statusOf} onOpen={onDomain}/>}
  {data?.order&&data.apps.length>0&&<RestoreOrder order={data.order} rows={data.apps} admin={admin}/>}
  {data?.onServerId&&serverName(data.onServerId)&&<div><p className="map-down-text">This storage is on <bdi>{serverName(data.onServerId)}</bdi>.</p><button type="button" className="link-action" onClick={()=>onServer(data.onServerId)}>See what losing that server means</button></div>}
  {data&&!storage&&<p className="map-caption map-down-text">Only apps in DockNest are listed. A virtual machine added as its own server counts as elsewhere, even if it runs on this one. DockNest does not check whether another server has room for these apps or can run them.{removedLine(data.removedApps)}</p>}
 </SidePanel>;
}
