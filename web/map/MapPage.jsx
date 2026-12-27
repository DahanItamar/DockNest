import React,{useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {formatBytes} from '../../shared/format-bytes.js';
import {backupStorageOf} from './backup-storage.js';
import {IconServer,IconBox,IconAppWindow,IconDatabaseExport,IconPlus,IconMinus,IconArrowsMaximize,IconMap2,IconAlertTriangle,IconCircleCheck,IconClock,IconInfoCircle,IconCopy,IconCheck,IconRocket,IconShieldCheck,IconLink,IconSearch} from '@tabler/icons-react';
import {Apps as IconApps,Folders,Photo as IconPhoto,VectorTriangle as IconVectorTriangle} from '../icons.jsx';
import {StatusLabel,IconButton,RowOpen,OverflowMenu,AlertPanel as Message} from '../system.jsx';
import {IconTrash,IconBell,IconWorld,IconWorldOff,IconArrowBackUp,IconArrowForwardUp,IconLayoutGrid} from '@tabler/icons-react';
import {useDomains} from './domains-client.js';
import {NasLabel,NasReadiness} from '../nas/NasReadiness.jsx';
import {dropVerdict,moveState} from './domain-moves.js';
import {ownersOf,domainStatus,groupDomains,groupStatus,layoutDomains,lineState,WORD as DOMAIN_WORD} from './domains-model.js';
import {DomainPanel,AppDomains,DomainRows} from './Domains.jsx';
import {createConnectionsClient} from '../connections/client.js';
import {count} from '../plural.js';
import {layoutMap,groupForList,databasesOf,domainsOf,edgePath,METRICS,snapToGrid,homeOffset,keepServerInView,serverInView,clippedIn} from './layout.js';
import {loadLayout,saveLayout,convertLegacy,offsetOf,layerOf,prunePositions} from './saved-layout.js';
import {createMovesClient,blocked,why,friendly,ackNotes} from './moves-client.js';
import {createLaunchClient,stateText} from './launch-client.js';
import {createSelfHealClient} from '../self-heal/self-heal-client.js';
import {SelfHealSheet} from '../self-heal/SelfHealSheet.jsx';
import {Sheet,ReviewDialog,ProgressDialog,TargetDialog,InstallConfirmDialog,InstallProgressDialog,CommandDialog} from './MoveFlow.jsx';
import {formatDate} from '../date-format.js';
import {HardeningSection} from '../hardening.jsx';
import {KeysSection,Padlock,keyState} from '../keys/keys.jsx';
import {LaunchFlow,LaunchOffer,RemoveLaunchDialog,OpenLaunch,offerOpen} from './LaunchFlow.jsx';
import {RecoveryLine,RecoveryBar,MayBeLow} from '../recovery/parts.jsx';
import {StorageGlyph} from '../storage-drives/StorageGlyph.jsx';
import {NeedsSignIn} from '../storage-drives/DriveCard.jsx';
import {RECOVERY_FIRST} from '../backup-states.js';
import {labelOf} from '../storage-drives/drive-model.js';
import {ProtectionBadge,protectionLabel} from '../storage-protection/MapShield.jsx';
import {SidePanel,AddToMap,AddToServer,DiscoverFooter,useDiscovery,Defs} from './Panels.jsx';
import {createAlertsClient,sourcesOf,sameSource} from './alerts-client.js';
import {AlertPanel,PickSheet,DeleteNodeSheet,SourceAlerts,AlertsList,NodeIcon,DockNestIcon,srcKey,providerOf} from './Alerts.jsx';
import {appNameOf,linkPairs,linksOf,warningsFor,appLinksOf,linkSummary,impactFor} from '../linked/linked.js';
import {LinkedSection} from '../linked/LinkedSection.jsx';
import {useCoverage} from '../backup-coverage/use-coverage.js';
import {MapCoverage,CoverageLine} from '../backup-coverage/MapCoverage.jsx';
import {mapScene,exportScope,renderSvg,renderPng,readColors,iconUrl,fileName,download} from './export.js';
import {LAYERS,loadLayer,saveLayer,availableLayers,effectiveLayer,layerInputs,backupLine,layerNoteText} from './layers.js';
import {GroupFrames,CollapsedGroup,GroupFilter,SelectionBar,GroupDialog,GroupField,ListGroupHead,GroupUndo} from './GroupFrames.jsx';
import {siteGroupOf,cleanGroups,cleanView,loadView,saveView,toggleCollapsed,showsSite,listRows,collapseSites,isCollapsedId,groupIdOf,createGroupsClient,ALL,NONE,MAX_GROUPS} from './map-groups.js';
import {AppNote} from '../notes/AppNote.jsx';
import './map.css';
import {serverReason,appProblems,appFacts,storageReason,domainReason,alertReason,attentionList,KEY_MISSING} from './attention.js';
import {peekFor,openPeek,changesView,movedPeek,detailsPeek,ownChoice,peekedLayer,peekedView,peekSentences,peekLine,peekReturn,nodeKey} from './peek.js';
import {buildIndex,slashOpens} from './find/find-model.js';
import {DownPanel,DownEntry} from './down/DownPanel.jsx';
import {FindBox,FindField,AttentionStep,AttentionButton,AttentionList} from './find/FindBox.jsx';

const bytes=v=>v?formatBytes(v):'';
const MIN=0.2,MAX=2,FIT_MIN=0.8,FIT_FLOOR=0.65,FIT_PAD=16;
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const short=(v,n=40)=>typeof v==='string'&&v.length>n?v.slice(0,Math.ceil((n-1)/2))+'…'+v.slice(-Math.floor((n-1)/2)):v;
const HIT=16;
const NO_STATES=Object.freeze({}),NO_ALERTS=Object.freeze({nodes:[],rules:[],connections:[],providers:[],role:null}),listOf=v=>Array.isArray(v)?v:[];

function serverStatus(server){
 if(serverReason(server))return <StatusLabel state="failed">{serverReason(server)}</StatusLabel>;
 if(server.status==='connected')return <StatusLabel state="success">Connected</StatusLabel>;
 return <StatusLabel state="queued">Not checked yet</StatusLabel>;
}
function serverFacts(server,sites){
 const free=bytes(server.capabilities?.freeBytes);
 return count(sites,'app')+(free?' · '+free+' free':'');
}
const siteFacts=site=>Array.isArray(site.config?.containers)?count(site.config.containers.length,'container'):'Docker app';
const SiteIcon=({site,size})=>{const I=!site.config?.containers?.length&&site.config?.documentRoot?IconAppWindow:IconBox;return <I size={size} stroke={1.5} aria-hidden="true"/>};
const storageMark=t=>{const reason=storageReason(t);return !reason?null:t.needsReconnect?<NeedsSignIn/>:<StatusLabel state="failed">{reason}</StatusLabel>},storageWord=t=>{const reason=storageReason(t);return !reason?'':(reason==='Last test failed'?'The last test failed':reason)+'. '};
function storageFacts(t){
 const cap=Number(t.capacity_bytes||t.capacityBytes||0),used=Number(t.trackedBytes||0);
 if(t.kind!=='s3'&&cap>0)return {text:`${bytes(Math.max(0,cap-used))||'0 B'} free of ${bytes(cap)}`,pct:clamp(used/cap,0,1)};
 return {text:used?`${bytes(used)} stored`:'Nothing stored yet',pct:null};
}

function CopyText({text,label}){
 const [done,setDone]=useState(false),t=useRef(null);
 useEffect(()=>()=>clearTimeout(t.current),[]);
 return <button type="button" className={'icon-button map-copy'+(done?' done':'')} title={done?'Copied':'Copy'} aria-label={'Copy '+label} onClick={async()=>{try{await navigator.clipboard.writeText(text);setDone(true);clearTimeout(t.current);t.current=setTimeout(()=>setDone(false),1500)}catch{}}}>{done?<IconCheck size={16} stroke={1.75} aria-hidden="true"/>:<IconCopy size={16} stroke={1.75} aria-hidden="true"/>}</button>;
}
const Val=({text,label,children})=><span className="map-val"><span className="map-val-text" title={text}>{children||text}</span><CopyText text={text} label={label}/></span>;
function useNarrow(){
 const q='(max-width:767px)',[narrow,setNarrow]=useState(()=>matchMedia(q).matches);
 useEffect(()=>{const m=matchMedia(q),h=()=>setNarrow(m.matches);m.addEventListener('change',h);return()=>m.removeEventListener('change',h)},[]);
 return narrow;
}

function BackupCaption({line}){
 const Icon=line?.warn?IconAlertTriangle:IconShieldCheck;
 return line?<p className={'map-caption lk-line'+(line.warn?' warn':'')}><Icon size={14} stroke={1.75} aria-hidden="true"/>{line.text}</p>:null;
}
function LinkCaption({links,nameOf}){
 const text=linkSummary(links,nameOf);
 return text?<p className="map-caption lk-line"><IconLink size={14} stroke={1.75} aria-hidden="true"/>{text}</p>:null;
}
function MapList({visible,siteGroup,groupList,gfilter,collapsedGroups,onToggleGroup,onFilter,layer,cov,servers,nameOf,groups,storage,canMove,canAdd,locked,recoveryOf,onMoveTo,onDetails,onAddSite,onAdd,alertsList,backupOf:backupWord,undo,domainsOf:appDomains,statusOf,looseDomains=[],onDomain,problemsOf,warnOf}){
 return <div className="map-list">
  {undo}
 {groupList.length>0&&<div className="map-gfilter-list"><GroupFilter groups={groupList} value={gfilter} onChange={onFilter}/></div>}
 {canAdd&&<div className="map-list-top"><button type="button" onClick={e=>onAdd(e.currentTarget)}><IconPlus size={18} stroke={1.75} aria-hidden="true"/>Add to the map</button></div>}
 {groups.map(({server,sites})=>{
  const id='map-list-'+(server?server.id:'unassigned'),shown=sites.filter(x=>visible.has(x.id));
  if(gfilter!==ALL&&!shown.length)return null;
  return <section key={id} className="map-list-group" aria-labelledby={id}>
   <div className="map-list-head">{server?<h2><RowOpen chip icon={IconServer} label={'Details for '+server.name} onClick={e=>onDetails({kind:'server',id:server.id},e.currentTarget)}><span className="row-title" id={id}>{server.name}</span></RowOpen></h2>:<><span className="icon-chip"><IconServer size={20} stroke={1.75} aria-hidden="true"/></span><h2 id={id}>Not on a server</h2></>}</div>
   {server&&<div className="map-list-meta">{serverStatus(server)}<span className="map-caption">{serverFacts(server,sites.length)}</span>{cov&&server.status==='connected'&&<CoverageLine entry={cov[server.id]}/>}</div>}
   {server&&canMove&&<div className="map-list-actions"><button type="button" className="text-link" onClick={e=>onAddSite(server.id,e.currentTarget)}><IconPlus size={16} stroke={2} aria-hidden="true"/>Add app</button></div>}
   {shown.length?<ul>{listRows(shown,siteGroup,collapsedGroups).map(item=>item.head?<ListGroupHead key={item.key} group={item.group} total={item.total} warn={item.collapsed&&shown.some(x=>siteGroup[x.id]?.id===item.group?.id&&warnOf(x))} collapsed={item.collapsed} onToggle={()=>onToggleGroup(item.group?item.group.id:null)}/>:(s=><li key={s.id}><RowOpen icon={props=><SiteIcon site={s} size={props.size}/>} label={'Details for '+s.name+', '+(server?siteFacts(s):'Not connected')+problemsOf(s).map(p=>'. '+p).join('')+(s.reviewDue?'. Needs review':'')} onClick={e=>onDetails({kind:'site',id:s.id},e.currentTarget)}><span className="map-name">{s.name}</span>{' '}<span className="map-caption">{server?siteFacts(s):'Not connected'}</span>{s.reviewDue&&<>{' '}<span className="map-caption map-review-flag"><IconAlertTriangle size={12} stroke={2} aria-hidden="true"/>Needs review</span></>}</RowOpen>{canMove&&server&&<OverflowMenu label={'More actions for '+s.name} items={[locked(s)?{label:'Review recovery',onSelect:recoveryOf(s.id)}:{label:'Move to…',onSelect:()=>onMoveTo(s.id,document.activeElement)}]}/>}{layer==='apps'&&<LinkCaption links={linksOf(servers,s).links} nameOf={nameOf}/>}<BackupCaption line={backupWord(s)}/>{appDomains&&<DomainRows list={appDomains(s)} statusOf={statusOf} onOpen={onDomain}/>}</li>)(item.site))}</ul>:<p className="map-caption map-none">No apps on this server yet.</p>}
  </section>;
 })}
 {storage.length>0&&<section className="map-list-group" aria-labelledby="map-list-storage">
  <div className="map-list-head"><IconDatabaseExport size={20} stroke={1.75} aria-hidden="true"/><div><h2 id="map-list-storage">Backup storage</h2></div></div>
  <div className="map-list-store">{storage.map(t=>{const f=storageFacts(t);return <div key={t.id}><RowOpen label={'Details for '+t.name+', '+f.text+(storageWord(t)&&'. '+storageWord(t).trim())} onClick={e=>onDetails({kind:'storage',id:t.id},e.currentTarget)}><span className="map-name">{t.name}</span>{' '}<span className="map-caption">{f.text}</span></RowOpen>{storageMark(t)}{f.pct!==null&&<div className="map-meter" role="meter" aria-label={t.name+' used'} aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(f.pct*100)}><span style={{width:Math.round(f.pct*100)+'%'}}/></div>}</div>})}</div>
 </section>}
 {looseDomains.filter(r=>r.nowhere).length>0&&<section className="map-list-group" aria-labelledby="map-list-loose"><div className="map-list-head"><IconWorldOff size={20} stroke={1.75} aria-hidden="true"/><div><h2 id="map-list-loose">Domains that point nowhere</h2></div></div><DomainRows list={looseDomains.filter(r=>r.nowhere)} statusOf={statusOf} onOpen={onDomain} title="Not reaching one of your servers"/></section>}
 {looseDomains.filter(r=>!r.nowhere).length>0&&<section className="map-list-group" aria-labelledby="map-list-other"><div className="map-list-head"><IconWorld size={20} stroke={1.75} aria-hidden="true"/><div><h2 id="map-list-other">Other domains</h2></div></div><DomainRows list={looseDomains.filter(r=>!r.nowhere)} statusOf={statusOf} onOpen={onDomain} title="Not part of one of your apps"/></section>}
 {alertsList}
 </div>;
}

export function MapPage({focus,onFocused,servers=[],sites=[],backups=[],policies=[],jobs=[],backupStates=NO_STATES,user,api,onSessionExpired,alertsAccess=false,leaveRef,refreshed,onOpenConnections,onAddServer,onAddStorage,onAddSite,onOpenSite,onOpenServer,onOpenStorage,onRefresh,onSafeEdit,onEditHistory,recoveryOf}){
 const narrow=useNarrow(),canMove=user?.role==='admin';
 const [targets,setTargets]=useState(null),[adrag,setAdrag]=useState(null),[hot,setHot]=useState(null),[positions,setPositions]=useState(()=>loadLayout(user?.id).offsets),[legacy,setLegacy]=useState(()=>loadLayout(user?.id).legacy),[classic,setClassic]=useState(()=>loadLayout(user?.id).classic),[kept,setKept]=useState(()=>loadLayout(user?.id).kept),[dragPos,setDragPos]=useState(null),[sel,setSel]=useState(null),[ghost,setGhost]=useState(null),[,bump]=useState(0);
 const H=useRef({past:[],future:[]}),dragItem=useRef(null);
 const gClient=useMemo(()=>createGroupsClient(api||(()=>Promise.reject(new Error('Groups are not available.')))),[api]);
 const [groupData,setGroupData]=useState(null),[gview,setGview]=useState(()=>loadView(user?.id)),[gflow,setGflow]=useState(null),[gundo,setGundo]=useState(null),[gerr,setGerr]=useState(''),[picked,setPicked]=useState([]),[grouping,setGrouping]=useState(false),groupBtn=useRef(null),[box,setBox]=useState(null);
 const groupList=useMemo(()=>groupData||[],[groupData]),siteKey=useMemo(()=>sites.map(x=>x.id).join(','),[sites]);
 const [groupsFailed,setGroupsFailed]=useState(false);
 const loadGroups=useCallback(()=>{if(!api)return Promise.resolve();return gClient.list().then(r=>{setGroupData(cleanGroups(r?.groups));setGroupsFailed(false);return true}).catch(e=>{if(e.status!==401)setGroupsFailed(true);return false})},[gClient,api]);
 useEffect(()=>{loadGroups()},[loadGroups,siteKey,refreshed]);
 const siteGroup=useMemo(()=>siteGroupOf(groupList,sites),[groupList,sites]);
 const [peek,setPeek]=useState(null),[finder,setFinder]=useState(null);
 const gvSaved=useMemo(()=>groupData?cleanView(gview,groupList):{collapsed:[],filter:ALL},[gview,groupData,groupList]);
 const gv=useMemo(()=>peekedView(gvSaved,peek),[gvSaved,peek]);
 const visibleApps=useMemo(()=>new Set(sites.filter(s=>showsSite(gv.filter,siteGroup,s.id)).map(s=>s.id)),[sites,gv.filter,siteGroup]);
 useEffect(()=>{if(groupData&&(gvSaved.filter!==gview.filter||gvSaved.collapsed.length!==gview.collapsed.length))setGview(gvSaved)},[gvSaved,groupData,gview]);
 useEffect(()=>{if(groupData)saveView(user?.id,gview)},[user?.id,gview,groupData]);
 const [targetsSettled,setTargetsSettled]=useState(false),[alertsSettled,setAlertsSettled]=useState(false);
 useEffect(()=>{if(!canMove||!api)return;let live=true;api('/storage-targets').then(r=>{if(live&&Array.isArray(r?.targets))setTargets(r)}).catch(()=>{}).finally(()=>{if(live)setTargetsSettled(true)});return()=>{live=false}},[canMove,api]);
 const storage=useMemo(()=>targets?.targets||[],[targets]);
 const backupOf=useMemo(()=>backupStorageOf({sites,states:backupStates,backups:backups||[],policies:policies||[],activeTargetId:targets?.activeTargetId,known:new Set(storage.map(t=>t.id))}),[backups,backupStates,policies,sites,targets,storage]);
 const mayAlert=user?.role==='admin'||!!alertsAccess,fail=()=>Promise.reject(new Error('Alerts are not available.'));
 const alertsClient=useMemo(()=>createAlertsClient(api||fail),[api]),connClient=useMemo(()=>createConnectionsClient(api||fail),[api]);
 const [alerts,setAlerts]=useState(NO_ALERTS),[aflow,setAflow]=useState(null),[canAlert,setCanAlert]=useState(false),[undone,setUndo]=useState(null);
 const loadAlerts=useCallback(()=>{if(!mayAlert||!api){setCanAlert(false);setAlerts(NO_ALERTS);return Promise.resolve()}return alertsClient.load().then(r=>{setCanAlert(true);setAlerts({nodes:listOf(r?.nodes),rules:listOf(r?.rules),connections:listOf(r?.connections),providers:listOf(r?.providers),role:r?.role||null})}).catch(e=>{if(e.status===403){setCanAlert(false);setAlerts(NO_ALERTS)}}).finally(()=>setAlertsSettled(true))},[alertsClient,mayAlert,api]);
 useEffect(()=>{loadAlerts();const t=setInterval(loadAlerts,30000);return()=>clearInterval(t)},[loadAlerts]);
 const alertsOn=canAlert&&mayAlert;
 const canDomains=!!api&&(user?.role==='admin'||user?.role==='operator'),domKey=useMemo(()=>sites.map(x=>x.id+':'+domainsOf(x).join(',')).join('|'),[sites]);
 const dom=useDomains(api,canDomains,domKey);
 const [layerPref,setLayerPref]=useState(()=>loadLayer(user?.id)),[forcedApps,setForcedApps]=useState(false);
 const layers=availableLayers({backups:!!api,domains:canDomains&&dom.view?.domains?.length>0,alerts:alertsOn}),baseLayer=forcedApps?'apps':effectiveLayer(layerPref,layers),layer=peekedLayer(baseLayer,peek),showCov=layer==='backups';
 const connected=servers.filter(server=>server.status==='connected').map(server=>server.id),coverage=useCoverage(api,connected,showCov,onSessionExpired);
 const domRows=useMemo(()=>Object.fromEntries((dom.view?.domains||[]).map(r=>[r.domain,r])),[dom.view]);
 const serverIdSet=useMemo(()=>new Set(servers.map(x=>x.id)),[servers]);
 const [moves,setMoves]=useState([]),[edit,setEdit]=useState(null);
 const mv=useMemo(()=>moveState(moves,edit),[moves,edit]);
 const domLayout=useMemo(()=>dom.view?layoutDomains(dom.view,serverIdSet,{sites,pending:mv.pending,done:mv.done}):[],[dom.view,serverIdSet,sites,mv]);
 const statusOf=r=>domainStatus(r,{checking:!!dom.checking[r.domain],error:dom.errors[r.domain]});
 const domGroup=useMemo(()=>groupDomains(dom.view?.domains||[]),[dom.view]),groupOf=id=>domGroup.nodes.find(n=>n.id===id)||{id,aliases:[],names:[id]},nodeStatus=id=>groupStatus(groupOf(id).names,domRows,statusOf);
 const livePos=useMemo(()=>dragPos?{[dragPos.key]:{x:dragPos.x,y:dragPos.y}}:undefined,[dragPos]);
 const links=useMemo(()=>linkPairs(servers),[servers]);
 const col=useMemo(()=>collapseSites({sites,siteGroup,collapsed:gv.collapsed,backupOf,links}),[sites,siteGroup,gv.collapsed,backupOf,links]);
 const alertLayout=useMemo(()=>{const seen=new Set();return {channels:alerts.nodes,rules:alerts.rules.map(r=>r.sourceKind==='site'&&col.remap[r.sourceId]?{...r,sourceId:col.remap[r.sourceId]}:r).filter(r=>{const k=r.sourceKind==='site'?r.channelId+':'+r.sourceId:r.id;if(seen.has(k))return false;seen.add(k);return true})}},[alerts,col]);
 const shownInputs=useMemo(()=>({...layerInputs(layer,{storage,backupOf:col.backupOf,links:col.links,alerts:alertLayout,domains:domLayout}),siteGroup,singleColumn:classic}),[layer,storage,col,alertLayout,domLayout,siteGroup,classic]);
 const target=useMemo(()=>layoutMap(servers,col.sites,{...shownInputs,offsets:positions,kept,positions:livePos}),[servers,col.sites,shownInputs,positions,kept,livePos]);
 useEffect(()=>{
  if(peek||!Object.keys(legacy).length)return;
  const ready={apps:servers.length>0||sites.length>0,backups:Boolean(targets),alerts:canAlert,domains:Boolean(dom.view)};
  const single=classic||!Object.keys(positions).length,needed=new Set(Object.keys(legacy).map(layerOf)),autos=Object.fromEntries(Object.entries(ready).map(([name,on])=>[name,on&&needed.has(name)?layoutMap(servers,col.sites,{...layerInputs(name,{storage,backupOf:col.backupOf,links:col.links,alerts:alertLayout,domains:domLayout}),siteGroup,singleColumn:single}).autos:null]));
  const {offsets,rest}=convertLegacy(legacy,autos);
  if(Object.keys(rest).length===Object.keys(legacy).length)return;
  setPositions(p=>({...offsets,...p}));if(single&&Object.keys(offsets).length)setClassic(true);setKept(k=>({...k,...Object.fromEntries(Object.keys(offsets).map(key=>[key,true]))}));setLegacy(rest);
 },[peek,legacy,classic,positions,servers,sites,col,targets,canAlert,dom.view,storage,alertLayout,domLayout,siteGroup]);
 const anim=useRef(null),shown=useRef(null),[tick,setTick]=useState(0);
 useLayoutEffect(()=>{
  const next=Object.fromEntries(Object.entries(target.keys).map(([k,n])=>[k,{x:n.x,y:n.y}])),from=shown.current;
  const moves=from&&Object.keys(next).some(k=>from[k]&&(Math.abs(from[k].x-next[k].x)>1||Math.abs(from[k].y-next[k].y)>1));
  if(dragPos||!moves||(typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches)){anim.current=null;shown.current=next;setTick(n=>n+1);return}
  const start=performance.now(),dur=420,begin={...from};let raf;
  anim.current=true;
  const step=now=>{
   const u=Math.min(1,(now-start)/dur),e=u<.5?2*u*u:1-Math.pow(-2*u+2,2)/2;
   shown.current=Object.fromEntries(Object.keys(next).map(k=>{const a=begin[k]||next[k];return [k,{x:a.x+(next[k].x-a.x)*e,y:a.y+(next[k].y-a.y)*e}]}));
   if(u>=1){anim.current=null;shown.current=next}else raf=requestAnimationFrame(step);
   setTick(n=>n+1);
  };
  raf=requestAnimationFrame(step);
  return()=>cancelAnimationFrame(raf);
 },[target]);
 const layout=useMemo(()=>anim.current?layoutMap(servers,col.sites,{...shownInputs,offsets:positions,kept,positions:shown.current}):target,[target,tick]);
 const groups=useMemo(()=>groupForList(servers,sites,siteGroup),[servers,sites,siteGroup]);
 const nameOf=useMemo(()=>appNameOf(sites),[sites]);
 const byId=useMemo(()=>({servers:Object.fromEntries(servers.map(s=>[s.id,s])),sites:Object.fromEntries(sites.map(s=>[s.id,s])),storage:Object.fromEntries(storage.map(s=>[s.id,s]))}),[servers,sites,storage]);
 const searchIndex=useMemo(()=>buildIndex({
  apps:sites.map(s=>({id:s.id,name:s.name,server:byId.servers[s.serverId]?.name})),servers,storage,
  domains:canDomains&&dom.view?dom.view.domains.map(r=>({id:domLayout.find(n=>n.id===r.domain||n.aliases.includes(r.domain))?.id||r.domain,name:r.domain,app:byId.sites[r.siteId]?.name})):[],
  groups:groupList.map(g=>({id:g.id,name:g.name,apps:g.siteIds.filter(id=>byId.sites[id]).length})).filter(g=>g.apps),
 }),[sites,servers,storage,canDomains,dom.view,domLayout,groupList,byId]);
 const view=useRef(null),mode=useRef('home'),modeBefore=useRef('home'),pointers=useRef(new Map()),gesture=useRef(null);
 const [t,setT]=useState({x:0,y:0,k:1}),[drag,setDrag]=useState(null),[note,setNote]=useState('');
 const client=useMemo(()=>createMovesClient(api||(()=>Promise.reject(new Error('Moving is not available.')))),[api]);
 const [panel,setPanel]=useState(null);
 const [draft,setDraft]=useState(null),[leaving,setLeaving]=useState(null),noteDirty=useRef(false);
 noteDirty.current=!!draft&&(draft.text!==draft.from.text||draft.reviewBy!==draft.from.reviewBy);
 const keepNote=go=>{if(noteDirty.current){setLeaving({note:true,go});return}setDraft(null);go()};
 function openPanel(p,el){
  if(p.kind==='site'&&isCollapsedId(p.id)){toggleGroup(groupIdOf(p.id));return}
  const found=peek&&!peek.details&&p.kind+':'+p.id===peek.key;
  const show=()=>{if(found){setFinder(null);setPeek(p=>detailsPeek(p,true))}opener.current=el;setFlow(null);setGhost(null);if(['server','site','storage','alert','docknest','domain'].includes(p.kind))setSel({type:'node',key:p.kind==='docknest'?'docknest:root':p.kind+':'+p.id});else if(p.kind==='down')setSel({type:'node',key:p.scope+':'+p.id});setPanel(p)};
  if((panel?.kind===p.kind&&panel.id===p.id&&panel.scope===p.scope)||(p.kind==='site'&&draft?.siteId===p.id))show();else keepNote(show);
 }
 function closePanel(back=true){keepNote(()=>{
  const from=document.activeElement;
  if(back&&peek?.details)endFind({focus:false,closing:true});
  else{setPanel(null);setGhost(null);setSel(null)}
  if(back)setTimeout(()=>{if([from,document.body].includes(document.activeElement))(opener.current?.isConnected?opener.current:view.current)?.focus?.()},0);
 })}
 useEffect(()=>{if(!panel||narrow)return;const h=e=>{if(e.key==='Escape'&&!e.isComposing&&!e.defaultPrevented&&!document.querySelector('dialog[open]')){e.preventDefault();closePanel(true)}};document.addEventListener('keydown',h);return()=>document.removeEventListener('keydown',h)});
 const besideFind=el=>{const box=findBox.current,beside=box?box.offsetLeft+box.offsetWidth+16:0;return el.clientWidth-beside>=200?beside:0},leftOfPanel=el=>document.querySelector('.map-panel')?.offsetLeft??el.clientWidth;
 const spot=useRef(null),tNow=useRef(t),wantFocus=useRef(null),findBox=useRef(null),findInput=useRef(null),findOpener=useRef(null),focusLater=useRef(0);
 const [phoneQuery,setPhoneQuery]=useState(''),[phoneList,setPhoneList]=useState(null);
 tNow.current=t;
 const userPanned=()=>!!spot.current&&spot.current.t!==tNow.current,nodeEl=key=>[...(view.current?.querySelectorAll('[data-node]')||[])].find(n=>n.dataset.node===key);
 const panelOf=item=>({kind:item.type==='app'?'site':item.type,id:item.id});
 const stillThere=(type,id)=>{
  if(type==='app'||type==='site')return !!byId.sites[id];
  if(type==='server')return !!byId.servers[id];
  if(type==='storage')return !targets||!!byId.storage[id];
  if(type==='alert')return !canAlert||alerts.nodes.some(n=>n.id===id);
  if(type==='domain')return !dom.view||domLayout.some(n=>n.id===id);
  if(type==='group')return !groupData||groupList.some(g=>g.id===id&&g.siteIds.some(x=>byId.sites[x]));
  return type==='docknest';
 };
 const panelThere=p=>p.kind==='domain'?!dom.view||!!domRows[p.id]:stillThere(p.scope||p.kind,p.id),lastSeen=useRef(null);
 const applyNow=useRef(null);
 function restoreView(){
  wantFocus.current=null;
  if(peek){
   const back=peekReturn(peek,{panned:userPanned()});
   setPeek(null);setSel(back.sel);
   if(back.position){mode.current=back.position.mode;if(back.position.t)setT(back.position.t);requestAnimationFrame(()=>applyNow.current?.())}
  }
  spot.current=null;
 }
 function endFind({focus=true,reopen=true,closing=false}={}){
  const held=finder?.held||peek?.before.held;
  setFinder(null);restoreView();
  const open=!closing&&panel&&panelThere(panel);
  if(panel&&!open){setPanel(null);setGhost(null)}
  if(reopen&&!narrow&&held&&!open){
   if(held.panel&&panelThere(held.panel))setPanel(held.panel);
   const key=held.sel?.type==='node'?held.sel.key:'',at=key.indexOf(':');
   setSel(!key||stillThere(key.slice(0,at),key.slice(at+1))?held.sel:null);
  }
  if(focus){const from=findOpener.current;clearTimeout(focusLater.current);focusLater.current=setTimeout(()=>(from?.isConnected&&from!==document.body?from:document.querySelector('[data-find]')||view.current)?.focus?.({preventScroll:true}),0)}
 }
 function holdPanel(then){
  keepNote(()=>{
   clearTimeout(focusLater.current);
   const held=panel&&!peek?.details?{panel,sel}:peek?finder?.held||peek.before.held:sel?{panel,sel}:finder?.held||null;
   if(panel){setPanel(null);setGhost(null);setSel(null)}
   setPeek(p=>detailsPeek(p,false));
   then(held);
  });
 }
 function startSearch(){findOpener.current=document.activeElement;holdPanel(held=>{if(peek){restoreView();setSel(null)}setFinder({mode:'search',query:'',shown:null,held})})}
 function showMatch(item,toNode,held,then){
  const key=nodeKey(item),change=peekFor(item,{layer:baseLayer,view:gvSaved,siteGroup}),panned=userPanned(),was=mode.current;
  setPanel(null);setFlow(null);setAflow(null);setGhost(null);
  setPeek(p=>openPeek(p,{item,change,panned,before:{t,mode:was,sel,held}}));
  setSel(key?{type:'node',key}:null);mode.current='user';wantFocus.current=toNode?key||'':null;
  then();
 }
 const pickMatch=(item,byKeyboard)=>holdPanel(held=>showMatch(item,byKeyboard,held,()=>setFinder(f=>({mode:'search',query:f?.query||'',shown:item,held}))));
 const goStep=(list,at)=>holdPanel(held=>showMatch(list[at],false,held,()=>setFinder({mode:'steps',list,at,held})));
 const typeFind=query=>{
  if(finder.shown&&query!==finder.query)restoreView();
  setFinder(f=>({...f,query,shown:query===f.query?f.shown:null}));
 };
 function openDetails(item){
  openPanel(panelOf(item),nodeEl(nodeKey(item))||view.current);
 }
 function openRow(item,panelId=item.id){
  const next={...panelOf(item),id:panelId},change=peekFor(item,{layer:baseLayer,view:gvSaved,siteGroup});
  if(narrow||!stillThere(item.type,item.id)||(!peek&&!changesView(change))){openPanel(next,opener.current);return}
  keepNote(()=>{
   const panned=userPanned(),was=mode.current;
   setFinder(null);
   setPeek(p=>detailsPeek(openPeek(p,{item,change,panned,before:{t,mode:was,sel:null,held:{panel,sel}}}),true));
   mode.current='user';openPanel(next,opener.current);
  });
 }
 const openDomainRow=name=>openRow({type:'domain',id:domLayout.find(n=>n.id===name||n.aliases.includes(name))?.id||name,name},name);
 function phonePick(item){
  if(item.type!=='group'){openPanel(panelOf(item),findInput.current);return}
  const change=peekFor(item,{layer:baseLayer,view:gvSaved,siteGroup});
  setPhoneQuery('');setPhoneList(null);
  setPeek(p=>{const next=openPeek(p,{item,change,before:{t:null,mode:'home',sel,held:null}});return changesView(next)?next:null});
  setTimeout(()=>{const head=document.querySelector(`[data-group="${CSS.escape(item.id)}"] button`);head?.scrollIntoView({block:'center'});head?.focus({preventScroll:true})},0);
 }
 useEffect(()=>{
  const h=e=>{
   if(!(servers.length||sites.length)||!slashOpens(e,document))return;
   e.preventDefault();
   if(narrow)findInput.current?.focus();
   else if(finder?.mode==='search')holdPanel(held=>{setFinder(f=>({...f,held}));findInput.current?.focus()});
   else startSearch();
  };
  document.addEventListener('keydown',h);return()=>document.removeEventListener('keydown',h);
 });
 const toggleGroup=id=>{const shut=gv.collapsed.includes(id);setGview(v=>v.collapsed.includes(id)===shut?toggleCollapsed(v,id):v);setPeek(p=>ownChoice(p,'group',id));setSel(null)};
 const pickFilter=filter=>{setGview(v=>({...v,filter}));setPeek(p=>ownChoice(p,'filter'))};
 const [shFlow,setShFlow]=useState(null),shClient=useMemo(()=>createSelfHealClient(api||(()=>Promise.reject(new Error('Self-heal is not available.')))),[api]);
 const [checks,setChecks]=useState({}),[flow,setFlow]=useState(null),opener=useRef(null);
 useEffect(()=>{
  if(!peek?.details||panel||flow||aflow||gflow||shFlow)return;
  endFind({focus:false,reopen:false});setTimeout(()=>{if(document.activeElement===document.body)view.current?.focus()},0);
 },[peek,panel,flow,aflow,gflow,shFlow]);
 useEffect(()=>{
  if(!peek||noteDirty.current||stillThere(peek.item.type,peek.item.id))return;
  const name=peek.item.name;endFind();setNote(name+' was removed.');
 },[peek,byId,targets,canAlert,alerts.nodes,dom.view,domLayout,groupData,groupList]);
 useEffect(()=>{
  if(!['server','storage','domain','site','alert','down'].includes(panel?.kind))return;
  if(panelThere(panel)){lastSeen.current={panel,name:panel.name||(panel.kind==='domain'?panel.id:panel.kind==='alert'?alerts.nodes.find(n=>n.id===panel.id)?.name:(panel.kind==='site'?byId.sites:panel.kind==='server'?byId.servers:byId.storage)[panel.id]?.name)};return}
  const name=lastSeen.current?.panel===panel&&lastSeen.current.name;
  if(!name||noteDirty.current)return;
  setPanel(p=>p===panel?null:p);setNote(name+' was removed.');
  setTimeout(()=>{if(document.activeElement===document.body)view.current?.focus()},0);
 },[panel,byId,targets,canAlert,alerts.nodes,dom.view,domRows]);
 const changing=canMove&&!!edit,pending=edit&&edit.targetId?edit:null,unconnected=edit&&!edit.targetId?edit:null;
 const siteChecks=checks[drag?.id]||{};
 function precheck(siteId){
  const home=byId.sites[siteId]?.serverId;
  servers.filter(s=>s.id!==home).forEach(s=>{
   if(checks[siteId]?.[s.id])return;
   client.preview(siteId,s.id).then(r=>setChecks(c=>({...c,[siteId]:{...c[siteId],[s.id]:r}}))).catch(()=>{});
  });
 }
 function openReview(siteId,targetId){
  setFlow(f=>({kind:'review',siteId,targetId,busy:true,preview:f?.preview}));
  client.preview(siteId,targetId).then(p=>setFlow(f=>f&&{...f,kind:'review',preview:p,busy:false,error:''})).catch(e=>setFlow(f=>f&&{...f,error:e.message,busy:false,preview:{ok:false,blockers:[friendly(e)]}}));
 }

 const loadMoves=useCallback(()=>{if(canMove)client.list().then(r=>setMoves(Array.isArray(r?.moves)?r.moves:[])).catch(()=>{})},[client,canMove]);
 useEffect(()=>{loadMoves();const t=setInterval(loadMoves,15000);return()=>clearInterval(t)},[loadMoves]);
 const [running,setRunning]=useState({id:null,list:[]}),[runTick,setRunTick]=useState(0);
 useEffect(()=>{
  if(panel?.kind!=='server'||!canMove||!api){setRunning({id:null,list:[]});return}
  let live=true;
  createLaunchClient(api).forServer(panel.id).then(r=>{if(live)setRunning({id:panel.id,list:(Array.isArray(r?.launches)?r.launches:[]).filter(x=>x.state!=='done')})}).catch(()=>{});
  return()=>{live=false};
 },[panel?.kind,panel?.id,canMove,api,runTick]);
 function closeFlow(finished){setRunTick(n=>n+1);setFlow(null);if(finished){const moved='site:'+(flow?.siteId??edit?.siteId);setPositions(({[moved]:_,...rest})=>rest);setEdit(null);H.current={past:[],future:[]};bump(n=>n+1)}loadMoves();setTimeout(()=>{const o=opener.current;(!finished&&o?.isConnected?o:view.current)?.focus?.()},0)}
 function openMove(m,button){opener.current=button;setFlow({kind:'progress',siteId:m.siteId,targetId:m.targetServerId,moveId:m.id})}
 const strip=canMove&&moves.length>0&&<ul className="map-moves" aria-label="Moves">{moves.map(m=><li key={m.id}><span><b>{m.siteName}</b> <span className="map-caption">{m.actions?.resolve?.length?'Needs your attention':m.actions?.askRemoveOldCopy?'The old copy can be removed':m.state==='done'?'Moved. You can still switch back.':m.statusLine||'Moving'}</span></span><button type="button" onClick={e=>openMove(m,e.currentTarget)}>Open</button></li>)}</ul>;
 async function startMove(options){
  const {envRewrite,askBeforeSwitch,moveAnyway,ownershipChecked,dnsMode}=options;
  setFlow(f=>({...f,busy:true,error:''}));
  try{
   let p=flow.preview;
   if(envRewrite.length||askBeforeSwitch||dnsMode==='cloudflare')p=await client.preview(flow.siteId,flow.targetId,{dnsMode,envRewrite,askBeforeSwitch});
   if(blocked(p)){setFlow(f=>({...f,preview:p,busy:false}));return;}
   if(ownershipChecked&&ackNotes(p)!==ackNotes(flow.preview)){setFlow(f=>({...f,preview:p,busy:false,error:'Something changed on the servers. Please review and press Move again.'}));return;}
   await client.start(p.id,{preflightHash:p.preflightHash,moveAnyway,ownershipChecked});
   setFlow(f=>({kind:'progress',siteId:f.siteId,targetId:f.targetId,moveId:p.id}));
  }catch(e){
   if(e.code==='REAUTH_REQUIRED'){setFlow(f=>({...f,busy:false}));throw e;}
   if(e.code==='PREFLIGHT_CHANGED'){
    try{const p=await client.preview(flow.siteId,flow.targetId);setFlow(f=>({...f,preview:p,busy:false,error:'Something changed on the servers. Please review and press Move again.'}));return;}catch{}
   }
   setFlow(f=>({...f,busy:false,error:friendly(e)}));
  }
 }
 function moveTo(siteId,button){
  keepNote(()=>{
   setPanel(null);
   if(edit&&edit.siteId!==siteId){setNote('Save or cancel the current change first.');return;}
   opener.current=button;precheck(siteId);setFlow({kind:'target',siteId});
  });
 }
 function connect(siteId,targetId,loose){
  pushHist();
  const name=short(byId.sites[siteId]?.name),target=short(byId.servers[targetId]?.name),r=checks[siteId]?.[targetId];
  if(targetId===byId.sites[siteId]?.serverId){setEdit(null);setNote(`${name} stays on ${target}. Nothing changes.`);return;}
  if(r&&blocked(r)){setEdit({siteId,targetId:null,loose:loose||edit?.loose||null});setNote(`${name} cannot move to ${target}. ${why(r)} ${name} is not connected.`);return;}
  setEdit({siteId,targetId});setNote(`${name} will move to ${target}. Choose Save changes to continue.`);
 }
 function dropOn(g,d){
  if(g.domain){
   if(!d.over)return;
   const v=dropVerdict({domain:g.domain,rows:dom.view?.domains||[],sites,servers,targetServerId:d.over,moves});
   if(!v.ok){setNote(v.hint);return}
   connect(v.siteId,d.over,{x:d.px,y:d.py});
   return;
  }
  if(d.over){
   const v=dropVerdict({siteId:g.id,sites,servers,targetServerId:d.over,moves});
   if(!v.ok&&v.reason==='running'){setNote(v.hint);return}
   connect(g.id,d.over,{x:d.px,y:d.py});
  }else disconnect(g.id,{x:d.px,y:d.py});
 }
 function disconnect(siteId,loose){
  const s=layout.sites.find(x=>x.id===siteId);if(!s)return;
  if(locked(byId.sites[siteId])){setNote(lockNote(siteId));return;}
  pushHist();
  setEdit({siteId,targetId:null,loose:loose||{x:s.x-70,y:s.y+s.h+30}});
  setNote(`${short(byId.sites[siteId]?.name)} is not connected. Connect it to a server to save.`);
 }
 function choose(siteId,targetId){connect(siteId,targetId);closeFlow(false);}
 function cancelEdit(){pushHist();setEdit(null);setNote('Change cancelled. Nothing was changed.');setTimeout(()=>view.current?.focus(),0)}

 const groupNote=site=>{const g=siteGroup[site.id];return g&&g.count>1?{name:g.name,others:g.count-1}:null},groupById=id=>groupList.find(g=>g.id===id)||null,mayGroup=canMove&&!!api;
 const staleGroups=async e=>{if(e.status===404){await loadGroups();throw Object.assign(new Error('That group was already removed.'),{status:404})}if(e.status===409&&e.code==='STALE'){await loadGroups();throw Object.assign(new Error('The groups were changed by someone else. They are reloaded: try again.'),{status:409})}throw e};
 async function createGroup(name){
  const siteIds=gflow.siteIds;
  try{await gClient.create({name,siteIds})}catch(e){await staleGroups(e)}
  await loadGroups();setPicked([]);setGflow(null);setNote(name+' is saved.');
 }
 async function renameGroup(name){
  const g=groupById(gflow.id);
  try{await gClient.update(g.id,{expectedUpdatedAt:g.updatedAt,name})}catch(e){try{await staleGroups(e)}catch(err){if(err.status!==404)throw err;setGflow(null);setNote(err.message);return}}
  await loadGroups();setGflow(null);setNote('The group is renamed to '+name+'.');
 }
 async function assignGroup(siteId,groupId){
  const current=siteGroup[siteId]?.id||null;if(current===groupId)return;
  const g=groupId&&groupById(groupId),from=current&&groupById(current);
  setGerr('');
  try{
   if(g)await gClient.update(g.id,{expectedUpdatedAt:g.updatedAt,siteIds:[...g.siteIds,siteId]});
   else await gClient.update(from.id,{expectedUpdatedAt:from.updatedAt,siteIds:from.siteIds.filter(x=>x!==siteId)});
   await loadGroups();if(from&&from.siteIds.length===1)setGundo({name:from.name,siteIds:from.siteIds,back:true});setNote(g?short(byId.sites[siteId]?.name)+' is in '+g.name+'.':short(byId.sites[siteId]?.name)+' is not in a group.');
  }catch(e){try{await staleGroups(e)}catch(err){const m=err.message||'The group could not be saved.';setGerr(m);setNote(m)}}
 }
 async function removeGroup(id){
  const g=groupById(id);if(!g)return;
  try{await gClient.remove(g.id,g.updatedAt);await loadGroups();setGundo({name:g.name,siteIds:g.siteIds});setNote(g.name+' is removed.')}
  catch(e){try{await staleGroups(e)}catch(err){setNote(err.message||'The group could not be removed.')}}
 }
 async function undoRemoveGroup(){
  const u=gundo;setGundo(null);if(!u)return;
  try{await gClient.create({name:u.name,siteIds:u.siteIds,keepExisting:!u.back});await loadGroups();setNote(u.name+' is back.')}
  catch(e){setNote(e.message||'The group could not be put back.')}
 }
 const sourceOf=r=>({kind:r.sourceKind,id:r.sourceId||null,name:r.sourceKind==='docknest'?'DockNest':(r.sourceKind==='server'?byId.servers[r.sourceId]:byId.sites[r.sourceId])?.name||'Something removed'});
 const sourceName=r=>sourceOf(r).name;
 const ruleFor=(source,channelId)=>alerts.rules.find(r=>r.channelId===channelId&&sameSource(r,source))||null;
 const focusBack=()=>setTimeout(()=>opener.current?.focus?.(),0);
 function openAlert(channelId,source,el){keepNote(()=>{if(el)opener.current=el;setFlow(null);setAflow(null);setSel({type:'node',key:'alert:'+channelId});setPanel({kind:'alert',id:channelId,preselect:source||null,scrollTo:source?srcKey(source):null,n:Date.now()})})}
 const editRule=(rule,el)=>openAlert(rule.channelId,sourceOf(rule),el);
 function pickChannel(source,el){keepNote(()=>{if(el)opener.current=el;setPanel(null);setFlow(null);setAflow({kind:'pick',source})})}
 function addNode(el,source){keepNote(()=>{if(el)opener.current=el;setFlow(null);setAflow(null);setPanel({kind:'alert-new',preselect:source||null,scrollTo:source?srcKey(source):null,n:Date.now()})})}
 async function requestDelete(node,el){
  if(el)opener.current=el;
  const count=sourcesOf(alerts.rules,node.id);
  if(count>0){setAflow({kind:'delete',node,count});return}
  try{await alertsClient.deleteNode(node.id);if(panel?.kind==='alert'&&panel.id===node.id)setPanel(null);await loadAlerts();setUndo({name:node.name,provider:node.provider,connectionId:node.connectionId});setNote(node.name+' is deleted.');setTimeout(()=>view.current?.focus?.(),0)}
  catch(e){setNote(e.message||'This node could not be deleted.')}
 }
 async function undoDelete(){const u=undone;setUndo(null);if(!u)return;try{await alertsClient.createNode({name:u.name,provider:u.provider,connectionId:u.connectionId||null});await loadAlerts();setNote(u.name+' is back.')}catch(e){setNote(e.message||'The node could not be put back.')}}
 function closeAflow(){setAflow(null);focusBack()}
 const alertSource=(k,id)=>k==='docknest'?{kind:'docknest',id:null,name:'DockNest',from:layout.docknest?.alertOut}:k==='server'?{kind:'server',id,name:byId.servers[id]?.name,from:layout.servers.find(n=>n.id===id)?.alertOut}:{kind:'site',id,name:byId.sites[id]?.name,from:[...layout.sites,...layout.unassigned].find(n=>n.id===id)?.alertOut};

 useEffect(()=>{
  if(!leaveRef)return;
  leaveRef.current=go=>{
   if((!noteDirty.current&&!edit)||(!servers.length&&!sites.length))return go();
   setLeaving({note:noteDirty.current,move:!!edit,go,from:document.activeElement});
  };
  return()=>{leaveRef.current=null};
 });
 const unsaved=noteDirty.current||!!edit;
 useEffect(()=>{
  if(!leaving?.note||noteDirty.current)return;
  setLeaving(leaving.move?{...leaving,note:false}:null);
  if(!leaving.move)setTimeout(()=>document.getElementById('map-panel-title')?.focus(),0);
 },[leaving,draft]);
 useEffect(()=>{
  if(!unsaved)return;
  const h=e=>{e.preventDefault();e.returnValue=''};
  window.addEventListener('beforeunload',h);return()=>window.removeEventListener('beforeunload',h);
 },[unsaved]);
 useEffect(()=>{if(!focus?.siteId)return;if(byId.sites[focus.siteId]){setForcedApps(true);setSel({type:'node',key:'site:'+focus.siteId})}onFocused?.()},[focus]);
 useEffect(()=>{if(classic&&!Object.keys(positions).length)setClassic(false)},[classic,positions]);
 useEffect(()=>saveLayout(user?.id,positions,legacy,classic,kept),[user?.id,positions,legacy,classic,kept]);
 useEffect(()=>{
  if(peek)return;
  const loaded=servers.length>0||sites.length>0,ids=list=>list.map(x=>x.id);
  setPositions(p=>prunePositions(p,{server:loaded?ids(servers):null,site:loaded?[...ids(sites),...col.sites.filter(x=>x.group).map(x=>x.id)]:null,storage:targets?ids(storage):null,alert:canAlert?ids(alerts.nodes):null,domain:dom.view?dom.view.domains.map(r=>r.domain):null}));
 },[peek,servers,sites,col.sites,targets,storage,canAlert,alerts.nodes,dom.view]);
 const snap=()=>({positions,edit,classic,kept});
 function pushHist(){H.current.past.push(snap());if(H.current.past.length>50)H.current.past.shift();H.current.future=[];bump(n=>n+1)}
 function restore(from,to,word){const h=H.current;if(!h[from].length)return;h[to].push(snap());const v=h[from].pop();setPositions(v.positions);setClassic(v.classic);setKept(v.kept);setEdit(v.edit);bump(n=>n+1);setNote(word)}
 const undo=()=>restore('past','future','Undone.'),redo=()=>restore('future','past','Redone.');
 useEffect(()=>{
  const h=e=>{if(e.key==='Escape'){if(e.isComposing)return;if((finder||peek)&&!panel&&!e.defaultPrevented&&!document.querySelector('dialog[open],[role=menu]')){e.preventDefault();endFind();return}setSel(null);setPicked([]);setGrouping(false);return}if(!(e.ctrlKey||e.metaKey)||e.altKey||!canMove)return;const k=e.key.toLowerCase();if(k!=='z'&&k!=='y')return;if(/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName||'')||document.querySelector('dialog[open]'))return;e.preventDefault();if(k==='y'||e.shiftKey)redo();else undo()};
  document.addEventListener('keydown',h);return()=>document.removeEventListener('keydown',h);
 });
 useEffect(()=>{if(picked.length)setGrouping(false)},[picked]);
 const picking=mayGroup&&!!groupData&&!narrow&&(grouping||picked.length>0),togglePick=id=>setPicked(p=>p.includes(id)?p.filter(x=>x!==id):[...p,id]),full=groupList.length>=MAX_GROUPS, limitText=`You can have up to ${MAX_GROUPS} groups.`,groupsReady=!!groupData,waitText='Groups are not loaded yet.';
 function startGroup(){if(full||!groupsReady)return;if(picked.length){setGflow({kind:'create',siteIds:picked});return}if(layer!=='apps')chooseLayer('apps');setGrouping(true)}
 function tidy(){if(mode.current==='held')mode.current=modeBefore.current;pushHist();setPositions({});setClassic(false);setKept({});setNote('The map is tidy again. Undo brings your layout back.')}

 const home=useCallback(()=>{
  const el=view.current;if(!el)return;
  const w=el.clientWidth,h=el.clientHeight;if(!w||!h)return;
  const k=clamp(Math.min(w/layout.width,h/layout.height),FIT_MIN,1);
  const near={k,...homeOffset(layout,k,w,h)},far={k:FIT_FLOOR,...homeOffset(layout,FIT_FLOOR,w,h)};
  setT(!serverInView(layout,near,w,h)&&serverInView(layout,far,w,h)?far:keepServerInView(layout,near,w,h));
 },[layout.x0,layout.y0,layout.width,layout.height]);
 const fit=useCallback(()=>{
  const el=view.current;if(!el)return;
  const w=el.clientWidth,h=el.clientHeight;if(!w||!h)return;
  const wanted=Math.min(w/layout.width,h/layout.height),k=clamp(wanted,FIT_FLOOR,1);
  setT(keepServerInView(layout,{k,...(wanted<FIT_FLOOR?{x:FIT_PAD-layout.x0*k,y:FIT_PAD-layout.y0*k}:homeOffset(layout,k,w,h))},w,h));
 },[layout.x0,layout.y0,layout.width,layout.height]);
 const [viewH,setViewH]=useState(null);
 const size=useCallback(()=>{
  const el=view.current;if(!el)return;
  const box=el.getBoundingClientRect(),last=el.closest('.map-root').querySelector('.map-live')||el;
  const below=last.getBoundingClientRect().bottom-box.bottom,top=box.top+window.scrollY;
  const next=Math.max(360,Math.floor(window.innerHeight-top-below-24));
  if(Math.abs(next-box.height)>1)setViewH(next);
 },[]);
 useEffect(()=>{setGerr('')},[panel]);
  useEffect(()=>{if(!note)return;const id=setTimeout(()=>setNote(''),6000);return()=>clearTimeout(id)},[note]);
 useLayoutEffect(()=>{if(narrow||!servers.length)return;size();window.addEventListener('resize',size);return()=>window.removeEventListener('resize',size)},[narrow,size,servers.length,note,!!strip,!!edit,layer,groupsFailed]);
 useLayoutEffect(()=>{
  const el=view.current;if(!el||!peek||(peek.details&&spot.current?.n===peek.n)||gesture.current?.type==='node'||narrow)return;
  if(spot.current&&spot.current.n===peek.n&&(spot.current.t!==tNow.current||peek.moved))return;
  const node=peek.key?target.keys[peek.key]:target.frames.find(f=>f.id===peek.groupId);if(!node)return;
  const left=besideFind(el),right=peek.details?leftOfPanel(el):el.clientWidth;
  const k=clamp(tNow.current.k,FIT_MIN,1),next={k,x:left+(right-left)/2-(node.x+node.w/2)*k,y:el.clientHeight/2-(node.y+node.h/2)*k};
  spot.current={n:peek.n,t:next};tNow.current=next;setT(next);
 },[peek,target,viewH,narrow]);
 useEffect(()=>{
  const key=wantFocus.current;if(key===null||!peek)return;
  const el=key?nodeEl(key):view.current;if(!el)return;
  wantFocus.current=null;el.focus({preventScroll:true});
 },[peek,tick]);
 const apply=useCallback(()=>{if(gesture.current?.type==='node')return;if(mode.current==='fit')fit();else if(mode.current==='home')home()},[fit,home]);
 useLayoutEffect(()=>{if(narrow||!servers.length)return;apply();},[narrow,apply,servers.length,viewH]);
 const release=()=>{if(mode.current!=='held')return;mode.current=modeBefore.current;apply()};
 applyNow.current=apply;
 useLayoutEffect(release,[baseLayer]);
 useEffect(()=>{window.addEventListener('resize',release);return()=>window.removeEventListener('resize',release)});
 useEffect(()=>{
  const el=view.current;if(!el||typeof ResizeObserver==='undefined')return;
  const ro=new ResizeObserver(()=>apply());ro.observe(el);return()=>ro.disconnect();
 },[apply,narrow,servers.length]);

 const zoomAt=useCallback((factor,cx,cy)=>{
  mode.current='user';
  setT(p=>{const k=clamp(p.k*factor,MIN,MAX),r=k/p.k;return {k,x:cx-(cx-p.x)*r,y:cy-(cy-p.y)*r}});
 },[]);
 const zoomCentre=factor=>{const el=view.current;zoomAt(factor,el.clientWidth/2,el.clientHeight/2)};
 useEffect(()=>{
  const el=view.current;if(!el)return;
  const wheel=e=>{e.preventDefault();const r=el.getBoundingClientRect();zoomAt(Math.exp(-e.deltaY*0.0015),e.clientX-r.left,e.clientY-r.top)};
  el.addEventListener('wheel',wheel,{passive:false});return()=>el.removeEventListener('wheel',wheel);
 },[zoomAt,narrow,servers.length]);

 function showFocused(e){
  if(e.key!=='Tab')return;
  const el=view.current;el.scrollTo(0,0);
  const area=el.getBoundingClientRect(),card=(e.target.closest('[data-node]')||e.target).getBoundingClientRect();
  const shift=(from,to,low,high)=>from<low?low-from:to>high?Math.max(high-to,low-from):0;
  const x=shift(card.left-area.left,card.right-area.left,besideFind(el)+FIT_PAD,Math.min(leftOfPanel(el),el.querySelector('.map-controls').offsetLeft)-FIT_PAD),y=shift(card.top-area.top,card.bottom-area.top,FIT_PAD,el.clientHeight-FIT_PAD);
  if(x||y){mode.current='user';setT(p=>({...p,x:p.x+x,y:p.y+y}));el.scrollIntoView({block:'nearest'})}
 }
 const toCanvas=(e)=>{const r=view.current.getBoundingClientRect();return [(e.clientX-r.left-t.x)/t.k,(e.clientY-r.top-t.y)/t.k]};
 const alertAt=(px,py)=>layout.alerts.find(n=>px>=n.x-HIT&&px<=n.x+n.w+HIT&&py>=n.y-HIT&&py<=n.y+n.h+HIT);
 const serverAt=(px,py)=>layout.servers.find(s=>{const b=s.block;return px>=s.x-HIT&&px<=s.x+s.w+HIT&&py>=s.y-HIT&&py<=b.y+b.h+HIT&&px>=b.x&&px<=b.x+b.w});
 function down(e){
  if(e.button>0)return;
  pointers.current.set(e.pointerId,{x:e.clientX,y:e.clientY});
  const port=canMove&&e.target.closest?.('[data-port-site],[data-port-domain]'),aport=alertsOn&&e.target.closest?.('[data-alert-src]');
  if(pointers.current.size===2){gesture.current={type:'pinch'};const [a,b]=[...pointers.current.values()];gesture.current.d=Math.hypot(a.x-b.x,a.y-b.y);setDrag(null);setAdrag(null);}
  else if(aport){const [k,...r]=aport.dataset.alertSrc.split(':'),src=alertSource(k,r.join(':')),[px,py]=toCanvas(e);if(src.kind==='site')precheck(src.id);gesture.current={type:'alert',src,x:e.clientX,y:e.clientY,moved:false};setAdrag({src,px,py,over:null});}
  else if(port&&port.dataset.portDomain&&edit&&edit.siteId&&ownersOf(port.dataset.portDomain,dom.view?.domains||[],sites)[0]!==edit.siteId){setNote('Save or cancel the current change first.');gesture.current=null;}
  else if(port&&port.dataset.portSite&&locked(byId.sites[port.dataset.portSite])){setNote(lockNote(port.dataset.portSite));gesture.current=null;}
  else if(port&&port.dataset.portSite&&edit&&edit.siteId!==port.dataset.portSite){setNote('Save or cancel the current change first.');gesture.current=null;}
  else if(port&&port.dataset.portDomain){
   const name=port.dataset.portDomain,owners=ownersOf(name,dom.view?.domains||[],sites),id=owners.length===1?owners[0]:null;
   if(id)precheck(id);const [px,py]=toCanvas(e);gesture.current={type:'drag',id,domain:name,x:e.clientX,y:e.clientY,moved:false};setDrag({id,domain:name,px,py,over:null});
  }
  else if(port){const id=port.dataset.portSite;precheck(id);const [px,py]=toCanvas(e);gesture.current={type:'drag',id,x:e.clientX,y:e.clientY,moved:false};setDrag({id,px,py,over:null});}
  else if(mayGroup&&groupsReady&&!narrow&&(e.shiftKey||(picking&&e.target.closest?.('[data-node^="site:"]')))){
   const nk=e.target.closest?.('[data-node^="site:"]')?.dataset.node,[px,py]=toCanvas(e);
   if(nk)gesture.current={type:'pick',id:nk.slice(5)};
   else{gesture.current={type:'marquee',px,py,moved:false};setBox({x0:px,y0:py,x1:px,y1:py})}
  }
  else{
   const node=e.target.closest?.('[data-node]')||null,nk=node?.dataset.node,kind=nk?nk.split(':')[0]:'',n=nk&&layout.keys?.[nk];
   if(canMove&&n&&['server','site','storage','alert','docknest','domain'].includes(kind))gesture.current={type:'node',key:nk,node,sx:e.clientX,sy:e.clientY,ox:n.x,oy:n.y,moved:false};
   else gesture.current={type:'pan',x:e.clientX,y:e.clientY,sx:e.clientX,sy:e.clientY,moved:false,node};
  }
  e.currentTarget.setPointerCapture?.(e.pointerId);
 }
 function move(e){
  if(!pointers.current.has(e.pointerId))return;
  const prev=pointers.current.get(e.pointerId);pointers.current.set(e.pointerId,{x:e.clientX,y:e.clientY});
  const g=gesture.current;if(!g)return;
  if(g.type==='pinch'&&pointers.current.size===2){
   const [a,b]=[...pointers.current.values()],d=Math.hypot(a.x-b.x,a.y-b.y),r=view.current.getBoundingClientRect();
   if(g.d)zoomAt(d/g.d,(a.x+b.x)/2-r.left,(a.y+b.y)/2-r.top);g.d=d;
  }else if(g.type==='pan'){
   if(!g.moved&&Math.hypot(e.clientX-g.sx,e.clientY-g.sy)<=4)return;
   g.moved=true;mode.current='user';setT(p=>({...p,x:p.x+e.clientX-prev.x,y:p.y+e.clientY-prev.y}));}
  else if(g.type==='node'){
   if(!g.moved&&Math.hypot(e.clientX-g.sx,e.clientY-g.sy)<=4)return;
   g.moved=true;if(mode.current!=='held'){modeBefore.current=mode.current;mode.current='held'}setDragPos({key:g.key,x:snapToGrid(g.ox+(e.clientX-g.sx)/t.k),y:snapToGrid(g.oy+(e.clientY-g.sy)/t.k)});
  }
  else if(g.type==='marquee'){
   const [px,py]=toCanvas(e);g.moved=true;setBox(b=>b&&{...b,x1:px,y1:py});
  }
  else if(g.type==='alert'){
   if(Math.hypot(e.clientX-g.x,e.clientY-g.y)>6)g.moved=true;
   const [px,py]=toCanvas(e),over=alertAt(px,py),sv=!over&&g.src.kind==='site'?serverAt(px,py):null;
   setAdrag({src:g.src,px,py,over:over?over.id:null,overServer:sv&&sv.id!==byId.sites[g.src.id]?.serverId?sv.id:null});
  }
  else if(g.type==='drag'){
   if(Math.hypot(e.clientX-g.x,e.clientY-g.y)>6)g.moved=true;
   const [px,py]=toCanvas(e),over=serverAt(px,py);
   setDrag({id:g.id,domain:g.domain,px,py,over:over?over.id:null});
  }
 }
 function up(e){
  pointers.current.delete(e.pointerId);
  const g=gesture.current;
  if(g?.type==='pan'&&!g.moved&&g.node&&e.type==='pointerup'){const [kind,...rest]=g.node.dataset.node.split(':'),rid=rest.join(':');if(kind==='rule'){setSel({type:'line',id:'r'+rid});if(rid.startsWith('bundle:'))openAlert(rid.slice(7),null,view.current);else{const r=alerts.rules.find(x=>x.id===rid);if(r)editRule(r,view.current)}}else openPanel({kind,id:rid},g.node);}
  if(g?.type==='node'&&e.type==='pointerup'){if(g.moved&&dragPos){setPeek(movedPeek);pushHist();setKept(({[dragPos.key]:_,...rest})=>rest);setPositions(({[dragPos.key]:_,...rest})=>{const moved=offsetOf(target.autos[dragPos.key],dragPos.x,dragPos.y);return moved?{...rest,[dragPos.key]:moved}:rest});setNote('Moved. Undo with Ctrl+Z.')}else if(!g.moved){const [kind,...rest]=g.node.dataset.node.split(':');openPanel({kind,id:rest.join(':')},g.node)}}
  if(g?.type==='pick'&&e.type==='pointerup'&&byId.sites[g.id])togglePick(g.id);
  if(g?.type==='marquee'&&e.type==='pointerup'){
   if(g.moved&&box){const x0=Math.min(box.x0,box.x1),x1=Math.max(box.x0,box.x1),y0=Math.min(box.y0,box.y1),y1=Math.max(box.y0,box.y1);setPicked([...new Set([...picked,...[...layout.sites,...layout.unassigned].filter(r=>byId.sites[r.id]&&r.x<x1&&r.x+r.w>x0&&r.y<y1&&r.y+r.h>y0).map(r=>r.id)])])}
   else setPicked([]);
  }
  if(g?.type==='pan'&&!g.moved&&!g.node&&e.type==='pointerup')setSel(null);
  if(g?.type==='alert'&&g.moved&&e.type==='pointerup'){if(adrag?.over)openAlert(adrag.over,g.src,view.current);else if(adrag?.overServer)connect(g.src.id,adrag.overServer,{x:adrag.px,y:adrag.py});}
  if(g?.type==='drag'&&g.moved&&drag){
   dropOn(g,drag);
  }
  if(!pointers.current.size){gesture.current=null;setDrag(null);setAdrag(null);setDragPos(null);setBox(null);}
 }
 function drop(e){
  const item=dragItem.current;dragItem.current=null;if(!item||!(canMove||alertsOn))return;e.preventDefault();
  const [px,py]=toCanvas(e),g={x:snapToGrid(px-32),y:snapToGrid(py-32),kind:item.kind,name:item.name};
  if(item.kind==='server'){setGhost(g);onAddServer?.()}
  else if(item.kind==='storage'){setGhost(g);onAddStorage?.()}
  else if(item.kind==='site'){setGhost(g);setPanel(null);onAddSite?.(item.serverId,item.name,item.choice)}
  else if(item.kind==='alert'){addNode();setGhost(g)}
 }
 function key(e){
  if(e.defaultPrevented)return;
  const step=48;let handled=true;
  if(e.key==='ArrowLeft')setT(p=>({...p,x:p.x+step}));
  else if(e.key==='ArrowRight')setT(p=>({...p,x:p.x-step}));
  else if(e.key==='ArrowUp')setT(p=>({...p,y:p.y+step}));
  else if(e.key==='ArrowDown')setT(p=>({...p,y:p.y-step}));
  else if(e.key==='+'||e.key==='=')zoomCentre(1.25);
  else if(e.key==='-')zoomCentre(0.8);
  else if(e.key==='0'){mode.current='fit';fit();}
  else handled=false;
  if(handled){e.preventDefault();if(/Arrow/.test(e.key))mode.current='user';}
 }

 if(!servers.length&&!sites.length)return <section className="map-root map-empty"><IconMap2 size={28} stroke={1.5} aria-hidden="true"/><h2>Nothing to show yet</h2><p>Connect a server and add an app. They will appear here, arranged automatically.</p></section>;
 const vh=view.current?.clientHeight||0,vw=view.current?.clientWidth||0,clipped=!narrow&&vh>0&&clippedIn(layout,t,vw,vh);
 const noteName=leaving?.note&&draft?.name,noteGone=leaving?.note&&draft&&!byId.sites[draft.siteId],moveName=leaving?.move&&byId.sites[edit?.siteId]?.name;
 function keepEditing(){if(!leaving)return;const {note,from}=leaving;setLeaving(null);setGhost(null);if(note&&draft&&(panel?.kind!=='site'||panel.id!==draft.siteId))setPanel({kind:'site',id:draft.siteId});setTimeout(()=>(note?document.querySelector('.map-note-edit textarea'):from)?.focus?.(),0)}
 function discardChanges(){if(!leaving)return;const {go}=leaving;setLeaving(null);setDraft(null);noteDirty.current=false;go()}
 const flowSite=flow&&byId.sites[flow.siteId],flowTo=flow&&byId.servers[flow.targetId],flowFrom=flowSite&&byId.servers[flowSite.serverId];
 const checkServer=c=>byId.servers[c.serverId]||flowTo;
 const serverFlow=flow?.context==='server';
 const backToReview=()=>serverFlow?closeFlow(false):setFlow(f=>({...f,kind:'review',busy:false}));
 async function recheckServer(){const id=flow.check.serverId;try{await api('/servers/'+encodeURIComponent(id)+'/test',{});await onRefresh?.()}catch{}closeFlow(false);setPanel({kind:'server',id})}
 const verb=unconnected&&flow?.siteId===unconnected.siteId?'Connect':'Move';
 const dialogs=<>
  {leaving&&<Sheet className="map-fit" focusFirst="[data-keep]" labelId="map-leave-title" title={leaving.note&&leaving.move?'Discard unsaved changes?':leaving.move?'Leave without saving the move?':'Discard the note changes?'} onClose={keepEditing} actions={<div className="map-panel-foot"><button type="button" className="link-action" onClick={discardChanges}>Discard changes</button><button type="button" className="primary" data-keep onClick={keepEditing}>Keep editing</button></div>}>
   {leaving.note&&<p>The note for <bdi>{noteName}</bdi> is not saved.</p>}{noteGone&&<><p>This app is no longer in the list. Copy the text if you want to keep it.</p><label className="map-field">Your note<textarea readOnly dir="auto" rows={6} value={draft.text}/></label></>}
   {leaving.move&&<p>The move of <bdi>{moveName}</bdi> is not saved. Leaving the Map drops it.</p>}
  </Sheet>}
  {flow?.kind==='target'&&<TargetDialog verb={verb} site={flowSite} servers={servers.filter(s=>s.id!==flowSite.serverId||verb==='Connect')} results={verb==='Connect'?{...(checks[flow.siteId]||{}),[flowSite.serverId]:{ok:true}}:checks[flow.siteId]||{}} onCancel={()=>closeFlow(false)} onPick={id=>narrow?openReview(flow.siteId,id):choose(flow.siteId,id)}/>}
  {flow?.kind==='review'&&flow.preview&&<ReviewDialog key={flow.preview.id||'p'} site={flowSite} linked={warningsFor(appLinksOf(servers,flowSite),flowSite,nameOf,'move')} impact={impactFor(servers,flowSite,nameOf,'move',groupNote(flowSite))} onOpenApp={id=>openPanel({kind:'site',id},null)} from={flowFrom} to={flowTo} preview={flow.preview} busy={flow.busy} error={flow.error} client={client} onCancel={()=>closeFlow(false)} onMove={startMove} onInstall={c=>setFlow(f=>({...f,kind:'install',check:c}))} onCommand={c=>setFlow(f=>({...f,kind:'command',check:c}))}/>}
  {flow?.kind==='install'&&<InstallConfirmDialog server={checkServer(flow.check)} siteId={serverFlow?undefined:flow.siteId} check={flow.check} client={client} onCancel={backToReview} onStarted={jobId=>setFlow(f=>({...f,kind:'install-run',jobId}))} onCheckAgain={serverFlow?recheckServer:()=>openReview(flow.siteId,flow.targetId)}/>}
  {flow?.kind==='install-run'&&<InstallProgressDialog server={checkServer(flow.check)} pkg={flow.check.install.package} client={client} jobId={flow.jobId} onClose={backToReview} onCheckAgain={serverFlow?recheckServer:()=>openReview(flow.siteId,flow.targetId)}/>}
  {flow?.kind==='command'&&<CommandDialog server={checkServer(flow.check)} check={flow.check} onClose={backToReview} onCheckAgain={()=>openReview(flow.siteId,flow.targetId)}/>}
  {flow?.kind==='launch'&&byId.servers[flow.serverId]&&<LaunchFlow server={byId.servers[flow.serverId]} api={api} narrow={narrow} onClose={finished=>{closeFlow(false);if(finished)onRefresh?.()}}/>}
  {flow?.kind==='launch-open'&&byId.servers[flow.serverId]&&<OpenLaunch server={byId.servers[flow.serverId]} api={api} launchId={flow.launchId} onClose={finished=>{closeFlow(false);if(finished)onRefresh?.()}}/>}
  {flow?.kind==='remove-launch'&&byId.sites[flow.siteId]&&byId.sites[flow.siteId].launch&&<RemoveLaunchDialog impact={impactFor(servers,byId.sites[flow.siteId],nameOf,'remove',groupNote(byId.sites[flow.siteId]))} launch={byId.sites[flow.siteId].launch} server={byId.servers[byId.sites[flow.siteId].serverId]} api={api} onClose={finished=>{closeFlow(false);if(finished)onRefresh?.()}}/>}
  {flow?.kind==='progress'&&<ProgressDialog site={flowSite} to={flowTo} client={client} moveId={flow.moveId} onClose={()=>closeFlow(true)}/>}
  {shFlow&&byId.sites[shFlow]&&<SelfHealSheet client={shClient} impact={impactFor(servers,byId.sites[shFlow],nameOf,'heal',groupNote(byId.sites[shFlow]))} site={byId.sites[shFlow]} onSessionExpired={onSessionExpired} narrow={narrow} onClose={()=>{setShFlow(null);focusBack()}} onSaved={m=>{setShFlow(null);setNote(m);focusBack()}}/>}
  {gflow?.kind==='create'&&<GroupDialog mode="create" groups={groupList} apps={gflow.siteIds.map(id=>byId.sites[id]?.name).filter(Boolean)} onCancel={()=>setGflow(null)} onSave={createGroup}/>}
  {gflow?.kind==='rename'&&groupById(gflow.id)&&<GroupDialog mode="rename" groups={groupList} group={groupById(gflow.id)} onCancel={()=>setGflow(null)} onSave={renameGroup}/>}
  {aflow?.kind==='pick'&&<PickSheet source={aflow.source} nodes={alerts.nodes} rules={alerts.rules} providers={alerts.providers} onClose={closeAflow} onAdd={()=>addNode(null,aflow.source)} onPick={c=>openAlert(c.id,aflow.source)}/>}
  {aflow?.kind==='delete'&&<DeleteNodeSheet node={aflow.node} count={aflow.count} client={alertsClient} onClose={closeAflow} onDeleted={async()=>{const gone=aflow.node;setAflow(null);if(panel?.kind==='alert'&&panel.id===gone.id)setPanel(null);await loadAlerts();setUndo(null);setNote(gone.name+' is deleted.');setTimeout(()=>view.current?.focus?.(),0)}}/>}
 </>;

 const lastBackup=s=>backupStates[s.id]?.lastBackup,backupFailed=s=>backupStates[s.id]?.failedBackupJob?.status==='failed',locked=s=>!!backupStates[s?.id]?.locked,lockNote=id=>`${short(byId.sites[id]?.name)} needs recovery. ${RECOVERY_FIRST}`;
 const factsFor=s=>appFacts(s,{connected:!!byId.servers[s.serverId]&&unconnected?.siteId!==s.id,state:backupStates[s.id],key:keyState(s)});
 const siteWarn=s=>appProblems(factsFor(s)).length>0,warningsOf=s=>appProblems(factsFor(s)).filter(p=>p!=='Not connected'),protectionOf=s=>warningsOf(s).filter(p=>p!=='Needs review');
 const when=v=>{const d=new Date(v);if(isNaN(d))return '';const day=new Date(d).setHours(0,0,0,0),today=new Date().setHours(0,0,0,0),time=d.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});return day===today?'Today '+time:day===today-864e5?'Yesterday '+time:formatDate(v,{shortTime:true})};
 const tool=(label,pkg,v,server)=>{
  if(v===undefined)return null;
  if(v)return [label,typeof v==='string'?v:'Installed'];
  return [label,<span className="map-missing"><span>Missing</span>{canMove&&<button type="button" className="link-action" onClick={e=>{opener.current=e.currentTarget;setPanel(null);setFlow({kind:'install',context:'server',check:{serverId:server.id,install:{package:pkg,command:'',supported:true}}})}}>Install {pkg}</button>}</span>];
 };
 const appDomainRows=s=>[...new Set([...domainsOf(s),...(dom.view?.domains||[]).filter(r=>r.siteId===s.id).map(r=>r.domain)])].map(d=>domRows[d]).filter(Boolean);
 function panelBody(){
  if(!panel)return null;
  const close=()=>closePanel(true);
  if(panel.kind==='add')return <SidePanel narrow={narrow} labelId="map-panel-title" title="Add to the map" onClose={close}><AddToMap onDragItem={canMove||alertsOn?i=>{dragItem.current=i}:undefined} onAddServer={canMove?()=>{closePanel(false);onAddServer?.()}:undefined} onAddStorage={canMove?()=>{closePanel(false);onAddStorage?.()}:undefined} onAddAlert={alertsOn?()=>addNode():undefined} onConnections={alertsOn&&onOpenConnections?()=>{closePanel(false);onOpenConnections()}:undefined}/></SidePanel>;
  if(panel.kind==='add-server'&&byId.servers[panel.id])return <AddServerPanel key={panel.id} onDragItem={canMove?i=>{dragItem.current={...i,serverId:panel.id}}:undefined} server={byId.servers[panel.id]} sites={sites} api={api} narrow={narrow} onClose={close} onPick={c=>{closePanel(false);onAddSite?.(panel.id,c.name)}} onNewSite={canMove?e=>{closePanel(false);setFlow({kind:'launch',serverId:panel.id})}:undefined}/>;
  if(panel.kind==='site'&&byId.sites[panel.id]){
   const s=byId.sites[panel.id],home=byId.servers[s.serverId],dbs=databasesOf(s),doms=domainsOf(s),lb=lastBackup(s),target=byId.storage[backupOf[s.id]],failed=backupFailed(s),pol=(policies||[]).find(x=>x.siteId===s.id),ports=Array.isArray(s.config?.ports)?s.config.ports.map(String):[],sched=pol?.enabled?(pol.zoneUnknown?'Paused: time zone unknown':pol.nextRun?'Next run '+when(pol.nextRun):'On a schedule'):'No schedule';
   const appRows=appDomainRows(s),warnings=warningsOf(s),backedUp=when(lb?.capturedAt)&&'Backed up '+when(lb.capturedAt);
   const cs=Array.isArray(s.config?.containers)?s.config.containers:[],names=cs.length&&cs.every(x=>typeof x==='string')?cs.join(', '):cs.length?String(cs.length):'';
   return <SidePanel narrow={narrow} labelId="map-panel-title" title={s.name} icon={<SiteIcon site={s} size={20}/>} sub={warnings.length?<div className="map-problems">{warnings.map(w=><StatusLabel key={w} state={['Needs recovery','Not backed up yet','Needs review'].includes(w)?'needs-review':'failed'}>{w}</StatusLabel>)}{backedUp&&<span className="map-caption">{backedUp}</span>}</div>:<StatusLabel state={when(lb?.capturedAt)?'success':'queued'}>{backedUp||'Backup time not known'}</StatusLabel>} onClose={close} footer={<>{locked(s)?<span className="link-row"><button type="button" className="link-action" onClick={recoveryOf(s.id)}>Review recovery</button></span>:((canMove&&home)||(canMove&&onSafeEdit&&s.config?.kind!=='static'))&&<span className="link-row">{canMove&&home&&<button type="button" className="link-action" onClick={e=>moveTo(s.id,opener.current||e.currentTarget)}>Move to{'…'}</button>}{canMove&&onSafeEdit&&s.config?.kind!=='static'&&<button type="button" className="link-action" onClick={()=>onSafeEdit(s)}>Edit</button>}</span>}<button type="button" className="primary" onClick={()=>onOpenSite?.(s)}>Open app</button></>}>
    {locked(s)&&<p>{RECOVERY_FIRST} Until then, this app cannot be moved or changed.</p>}
    {canMove&&offerOpen(s.launch)&&<LaunchOffer launch={s.launch} onRemove={locked(s)?undefined:e=>{const el=e.currentTarget;keepNote(()=>{opener.current=el;setPanel(null);setFlow({kind:'remove-launch',siteId:s.id})})}}/>}
    {s.recovery&&<section className="map-sec"><h3 className="map-group-title">Recovery</h3><RecoveryLine recovery={s.recovery}/><RecoveryBar phases={s.recovery.phases}/>{s.recovery.mayBeLow&&<MayBeLow/>}</section>}
    <section className="map-sec"><h3 className="map-group-title">Details</h3><Defs rows={[['Server',home?home.name:'Not connected'],['Type',s.config?.kind==='static'?'Static nginx site':'Docker app'],doms.length>0&&!appRows.length&&['Domains',<span className="map-vals">{doms.map(d=><Val key={d} text={d} label={d}><a href={'https://'+d} target="_blank" rel="noreferrer">{d}</a></Val>)}</span>],names&&['Containers',names],ports.length>0&&['Ports',ports.join(', ')],['Schedule',sched],['Backup storage',target?target.name:!lb?'Not backed up yet':canMove?'Not known':'Not shown here'],lb?.size>0&&['Backup size',bytes(lb.size)]]}/></section>
    {mayGroup&&<section className="map-sec"><GroupField error={gerr} waiting={!groupsReady} groups={groupList} current={siteGroup[s.id]?.id||null} onPick={id=>assignGroup(s.id,id)} onNew={()=>setGflow({kind:'create',siteIds:[s.id]})}/></section>}
    {api&&['admin','operator'].includes(user?.role)&&<AppNote key={s.id} site={s} api={api} canEdit={canMove} onSaved={onRefresh} draft={draft} onDraft={setDraft}/>}
    <AppDomains list={appRows} statusOf={statusOf} onOpen={(r,el)=>openPanel({kind:'domain',id:r.domain},el)}/>
    <LinkedSection site={s} servers={servers} nameOf={nameOf} onOpen={(id,el)=>openPanel({kind:'site',id},el)}/>
    <KeysSection site={s} canEdit={canMove&&!locked(s)} api={api} onChanged={onRefresh}/>
    <HardeningSection site={s} onCheck={canMove?async site=>{await api('/servers/'+encodeURIComponent(site.serverId)+'/discover');await onRefresh?.();}:undefined} checking={(jobs||[]).some(j=>j.siteId===s.id&&/backup/i.test(j.type||'')&&['queued','running'].includes(j.status))}/>
    {dbs.length>0&&<section className="map-sec"><h3 className="map-group-title">Databases</h3><Defs rows={dbs.map(d=>[d.label,d.mode])}/></section>}
    {alertsOn&&<SourceAlerts source={{kind:'site',id:s.id,name:s.name}} rules={alerts.rules} nodes={alerts.nodes} onEdit={editRule} onAdd={pickChannel}/>}
    {((api&&s.config?.kind!=='static')||onEditHistory)&&<section className="map-sec"><h3 className="map-group-title">Tools</h3><span className="link-row">{api&&s.config?.kind!=='static'&&<button type="button" className="link-action" onClick={e=>{opener.current=e.currentTarget;setShFlow(s.id)}}>Self-heal</button>}{onEditHistory&&<button type="button" className="link-action" onClick={()=>onEditHistory(s)}>Edit history</button>}</span></section>}
   </SidePanel>;
  }
  if(panel.kind==='server'&&byId.servers[panel.id]){
   const sv=byId.servers[panel.id],c=sv.capabilities||{},mine=sites.filter(x=>x.serverId===sv.id).length,free=bytes(c.freeBytes);
   const nginx=c.nginx===undefined?undefined:(c.nginx?.installed??!!c.nginx),certbot=c.certbot===undefined?undefined:(c.certbot?.installed??!!c.certbot);
   return <SidePanel narrow={narrow} labelId="map-panel-title" title={sv.name} icon={<IconServer size={20} stroke={1.5} aria-hidden="true"/>} sub={<>{serverStatus(sv)}{c.nas?.kind&&<NasLabel kind={c.nas.kind}/>}</>} onClose={close} footer={<button type="button" className="primary" onClick={()=>onOpenServer?.(sv)}>Open server</button>}>
    {canDomains&&<DownEntry onOpen={()=>openPanel({kind:'down',scope:'server',id:sv.id,name:sv.name},opener.current)}/>}
    {canMove&&c.nas?.kind&&<NasReadiness api={api} server={sv} onSessionExpired={onSessionExpired}/>}
    <section className="map-sec"><h3 className="map-group-title">Details</h3><Defs rows={[['Address',<Val text={sv.host} label="address"/>],['SSH','Port '+sv.port+', user '+sv.username],sv.hostKey&&['Host key',<Val text={sv.hostKey} label="host key">{String(sv.hostKey).replace(/^SHA256:/,'').slice(0,16)+'…'}</Val>],(c.os||c.osName)&&['System',c.os||c.osName],c.architecture&&['Architecture',c.architecture],!c.nas&&['Docker',c.dockerVersion||c.docker||'Not checked yet'],tool('Compose','compose',c.composeVersion===null?false:c.composeVersion,sv),tool('nginx','nginx',nginx,sv),tool('Certbot','certbot',certbot,sv),(free||c.totalBytes)&&['Disk',free?free+' free'+(c.totalBytes?' of '+bytes(c.totalBytes):''):bytes(c.totalBytes)+' total'],['Apps',String(mine)]]}/></section>
    {canMove&&running.id===sv.id&&running.list.length>0&&<section><h3 className="map-group-title">Launches</h3><ul className="map-rows">{running.list.map(x=><LaunchRow key={x.id} item={x} onOpen={e=>{opener.current=e.currentTarget;setPanel(null);setFlow({kind:'launch-open',serverId:sv.id,launchId:x.id})}}/>)}</ul></section>}
    {showCov&&sv.status==='connected'&&<MapCoverage api={api} server={sv} coverage={coverage} onSessionExpired={onSessionExpired} onAddApp={(serverId,names)=>{closePanel(false);onAddSite?.(serverId,names)}} onOpenApp={siteId=>{if(byId.sites[siteId])openPanel({kind:'site',id:siteId},opener.current)}}/>}
    {canMove&&<section className="map-sec"><h3 className="map-group-title">Tools</h3><span className="link-row"><button type="button" className="link-action" onClick={e=>openPanel({kind:'add-server',id:sv.id},e.currentTarget)}>Add an app found here</button></span></section>}
    {alertsOn&&<SourceAlerts source={{kind:'server',id:sv.id,name:sv.name}} rules={alerts.rules} nodes={alerts.nodes} onEdit={editRule} onAdd={pickChannel}/>}
   </SidePanel>;
  }
  if(panel.kind==='down'){
   const storageLost=panel.scope==='storage',node=storageLost?byId.storage[panel.id]:byId.servers[panel.id];
   if(!node)return null;
   return <DownPanel key={panel.scope+':'+panel.id} scope={{kind:panel.scope,id:panel.id}} name={node.name} api={api} admin={canMove} narrow={narrow} servers={servers} domains={storageLost?[]:(dom.view?.domains||[]).filter(r=>r.serverId===panel.id)} statusOf={statusOf} unsaved={!!pending} onOpenApp={(id,name)=>stillThere('app',id)?openRow({type:'app',id,name}):setNote(name+' was removed.')} onDomain={r=>openDomainRow(r.domain)} onServer={id=>openPanel({kind:'down',scope:'server',id,name:byId.servers[id].name},opener.current)} onClose={close}/>;
  }
  if(panel.kind==='docknest'&&alertsOn){
   const src={kind:'docknest',id:null,name:'DockNest'};
   return <SidePanel narrow={narrow} labelId="map-panel-title" title="DockNest" onClose={close}>
    <p>Alerts from DockNest cover everything here: backups, moves, servers, and new DockNest versions.</p>
    <SourceAlerts source={src} rules={alerts.rules} nodes={alerts.nodes} onEdit={editRule} onAdd={pickChannel}/>
   </SidePanel>;
  }
  if((panel.kind==='alert'||panel.kind==='alert-new')&&alertsOn){
   const ch=panel.kind==='alert'?alerts.nodes.find(c=>c.id===panel.id):null;if(panel.kind==='alert'&&!ch)return null;
   return <AlertPanel key={(ch?.id||'new')+':'+panel.n} narrow={narrow} node={ch} rules={alerts.rules} connections={alerts.connections} providers={alerts.providers} sourceList={sourceList} sourceName={sourceName} preselect={panel.preselect} scrollTo={panel.scrollTo} client={alertsClient} connClient={connClient} role={alerts.role||user?.role} onClose={close} onReload={loadAlerts} onSaved={async(saved,created)=>{if(created&&ghost)setPositions(p=>({...p,['alert:'+saved.id]:{x:ghost.x,y:ghost.y}}));await loadAlerts();setNote(created?saved.name+' is saved.':'Alert settings saved.');closePanel(true)}}/>;
  }
  if(panel.kind==='domain'&&domRows[panel.id]){
   const r=domRows[panel.id],site=byId.sites[r.siteId],grp=groupOf(r.domain),others=grp.aliases.map(a=>domRows[a]).filter(Boolean);
   return <DomainPanel key={r.domain} row={r} onAddApp={canMove&&onAddSite?d=>{closePanel(false);onAddSite(d.hops?.proxy?.params?.serverId||d.serverId,d.domain)}:undefined} others={others} checkingOf={d=>!!dom.checking[d]} errorOf={d=>dom.errors[d]} status={nodeStatus(r.domain)} narrow={narrow} ctx={{serverName:id=>byId.servers[id]?.name||'the server',siteName:site?.name||'the app'}} checking={!!dom.checking[r.domain]} error={dom.errors[r.domain]} canCheck={canDomains} onCheck={d=>{dom.check(d);others.forEach(o=>dom.check(o.domain))}} onClose={close} onConnections={onOpenConnections} onOpenApp={byId.sites[r.siteId]?id=>onOpenSite?.(byId.sites[id]):undefined}/>;
  }
  if(panel.kind==='storage'&&byId.storage[panel.id]){
   const t=byId.storage[panel.id],f=storageFacts(t),here=sites.filter(x=>backupOf[x.id]===t.id),lastUp=here.map(lastBackup).filter(b=>b?.capturedAt).sort((a,b)=>String(b.capturedAt).localeCompare(String(a.capturedAt)))[0];
   return <SidePanel narrow={narrow} labelId="map-panel-title" title={t.name} onClose={close} footer={<button type="button" className="primary" onClick={()=>onOpenStorage?.(t)}>Open storage</button>}>
    <Defs rows={[['Type',t.kind==='s3'?'S3-compatible storage':t.kind==='rclone'?labelOf(t.backend):t.kind==='local'?'Local folder':'SFTP server'],['Space',f.text],['Status',storageMark(t)&&!t.needsReconnect?storageMark(t):storageReason(t)||(t.status==='connected'?'Connected':'Not checked yet')],!t.needsReconnect&&t.lastTestFailedAt&&['Test failed',when(t.lastTestFailedAt)],['Delete protection',protectionLabel(t.protection)],['Apps using it',String(here.length)],lastUp&&['Last upload',when(lastUp.capturedAt)]]}/>
    <DownEntry onOpen={()=>openPanel({kind:'down',scope:'storage',id:t.id,name:t.name},opener.current)}/>
    <section><h3 className="map-group-title">Backed up here</h3>{here.length?<ul className="map-plain">{here.map(x=><li key={x.id}>{x.name}</li>)}</ul>:<p className="map-caption">No apps back up here yet.</p>}</section>
   </SidePanel>;
  }
  return null;
 }
 const panelKey=!panel?null:panel.kind==='alert'?'alert:'+panel.id:panel.kind==='docknest'?'docknest:root':panel.kind==='down'?panel.scope+':'+panel.id:['server','site','storage','domain'].includes(panel.kind)?panel.kind+':'+panel.id:null;
 const ends=[...layout.paths.map(p=>['w'+p.id,'server:'+p.serverId,'site:'+p.id]),...layout.backupPaths.map(p=>['b'+p.id,'site:'+p.id,'storage:'+p.storageId]),...layout.linkPaths.map(p=>['l'+p.id,'site:'+p.a,'site:'+p.b]),...layout.domainPaths.filter(p=>p.serverId||p.parentId).map(p=>['d'+p.id,'domain:'+p.id,p.parentId?'domain:'+p.parentId:'server:'+p.serverId]),...layout.rulePaths.map(p=>['r'+p.id,p.sourceKind&&p.sourceKind!=='docknest'?p.sourceKind+':'+p.sourceId:'docknest:root','alert:'+p.channelId])];
 const actKey=hot||(sel?.type==='node'?sel.key:null),actLine=!hot&&sel?.type==='line'?sel.id:null,lit=new Set(),litNodes=new Set();
 if(actLine){const e=ends.find(x=>x[0]===actLine);if(e){lit.add(e[0]);litNodes.add(e[1]);litNodes.add(e[2])}}
 else if(actKey){litNodes.add(actKey);for(const [id,a,b] of ends)if(a===actKey||b===actKey){lit.add(id);litNodes.add(a);litNodes.add(b)}}
 const impactKey=sel?.type==='node'&&sel.key.startsWith('site:')&&(!hot||hot===sel.key)?sel.key:null,focused=!!impactKey&&layout.linkPaths.some(p=>'site:'+p.a===impactKey||'site:'+p.b===impactKey);
 const lineCls=id=>lit.size?(lit.has(id)?' lit':' dim'):'',nodeCls=k=>(litNodes.has(k)?' lit':'')+(peek?.key===k?' found':'');
 const hov=(h)=>({onPointerEnter:()=>setHot(h),onPointerLeave:()=>setHot(null)});
 const sourceList=[{kind:'docknest',id:null,name:'DockNest'},...servers.map(x=>({kind:'server',id:x.id,name:x.name})),...sites.map(x=>({kind:'site',id:x.id,name:x.name}))];
 const backupWordOf=s=>backupLine(layer,{...factsFor(s),capturedAt:lastBackup(s)?.capturedAt});
 const chooseLayer=id=>keepNote(()=>{setForcedApps(false);setLayerPref(id);saveLayer(user?.id,id);setPeek(p=>ownChoice(p,'layer'));closePanel(false)});
 const layerIcon={apps:IconApps,backups:IconShieldCheck,domains:IconWorld,alerts:IconBell};
 const layerControl=layers.length>1&&<div className="bd-segment map-layers" role="radiogroup" aria-label="Map layer">{LAYERS.filter(([id])=>layers.includes(id)).map(([id,name])=>{const I=layerIcon[id];return <label key={id} title={name} className={layer===id?'selected':''}><input type="radio" name="map-layer" value={id} checked={layer===id} onChange={()=>chooseLayer(id)}/><I size={16} stroke={1.75} aria-hidden="true"/><span className="map-layer-name">{name}</span></label>})}</div>;
 const layerNote=layer!=='apps'&&<p className="map-layer-note map-caption"><IconInfoCircle size={16} stroke={1.75} aria-hidden="true"/><span>{layerNoteText(layer,canMove)}</span></p>;
 const retryGroups=()=>loadGroups().then(ok=>{if(ok)setTimeout(()=>(view.current||document.querySelector('.map-list button'))?.focus(),0)});
 const groupsMessage=groupsFailed&&<Message variant="error" action={<button type="button" onClick={retryGroups}>Try again</button>}>{groupData?'Groups could not be loaded. You see the ones loaded before.':'Groups could not be loaded.'}</Message>;
 const filtered=gv.filter!==ALL;
 const exportLayout=()=>{
  if(!filtered)return target;
  const apps=new Set([...target.sites,...target.unassigned].filter(n=>(col.collapsedNodes[n.id]?.memberIds||[n.id]).some(id=>visibleApps.has(id))).map(n=>n.id));
  const mine=sites.filter(s=>visibleApps.has(s.id)),domainsUsed=list=>new Set(list.flatMap(s=>appDomainRows(s).map(r=>r.domain)));
  const own=domainsUsed(mine),others=domainsUsed(sites.filter(s=>!visibleApps.has(s.id)));
  const domainIds=new Set(target.domains.filter(n=>own.has(n.id)||(!others.has(n.id)&&groupOf(n.id).names.some(d=>own.has(d)))).map(n=>n.id));
  return exportScope({layout:target,apps,storageIds:new Set(mine.map(s=>backupOf[s.id]).filter(Boolean)),domainIds,rules:alertLayout.rules,group:gv.filter});
 };
 const exportLabels=drawn=>Object.fromEntries([
  ...drawn.servers.map(n=>{const s=byId.servers[n.id],own=sites.filter(x=>x.serverId===s.id&&visibleApps.has(x.id)).length;return ['server:'+n.id,{name:s.name,caption:filtered?own?count(own,'app'):'':serverFacts(s,own)}]}),
  ...[...drawn.sites,...drawn.unassigned].map(n=>{const c=col.collapsedNodes[n.id];if(c)return ['site:'+n.id,{name:c.name,caption:count(c.memberIds.length,'app')+', collapsed'}];const s=byId.sites[n.id],bw=backupWordOf(s);return ['site:'+n.id,{name:s.name,caption:!byId.servers[s.serverId]||unconnected?.siteId===s.id?'Not connected':bw?bw.text:siteFacts(s)}]}),
  ...drawn.storage.map(n=>{const t=byId.storage[n.id];return ['storage:'+n.id,{name:t.name,caption:filtered?'':storageFacts(t).text}]}),
  ...drawn.alerts.map(n=>{const c=alerts.nodes.find(x=>x.id===n.id);return ['alert:'+n.id,{name:c.name,caption:providerOf(alerts.providers,c.provider)?.label||c.provider}]}),
  ...drawn.domains.map(n=>['domain:'+n.id,{name:n.id,caption:DOMAIN_WORD[nodeStatus(n.id)]}]),
  ...(drawn.docknest?[['docknest:root',{name:'DockNest',caption:'Whole installation'}]]:[]),
 ]);
 async function exportMap(kind){
  if(api&&!groupData&&gview.filter!==ALL){setNote('Nothing was exported. The saved group filter cannot be applied until groups are loaded.');return}
  try{
   const drawn=exportLayout();
   if(filtered&&!drawn.sites.length&&!drawn.unassigned.length){setNote('No apps match this group filter, so nothing was saved.');return}
   const scene=mapScene(drawn,exportLabels(drawn)),colors=readColors(view.current),nodes=[...view.current.querySelectorAll('[data-node]')];
   const icons=Object.fromEntries(scene.nodes.map(n=>[n.key,iconUrl(nodes.find(el=>el.dataset.node===n.key),colors.accent)]).filter(([,url])=>url));
   const blob=kind==='png'?await renderPng(scene,colors,icons):new Blob([renderSvg(scene,colors,icons)],{type:'image/svg+xml'}),name=fileName(kind);
   download(blob,name);setNote('Map saved as '+name+'.');
  }catch{setNote('The map could not be saved. Try again.')}
 }
 const exportWhat=filtered?'only '+(gv.filter===NONE?'the apps that are not in a group':'the '+groupById(gv.filter)?.name+' group')+' and what those apps use':gvSaved.filter===ALL?'the map as you see it':'all groups, as shown now';
 const moreMenu=<OverflowMenu label="More map actions" note={'Export saves '+exportWhat+'. Names and links only.'} items={[...(canMove?[{label:'Tidy up',icon:IconLayoutGrid,onSelect:tidy}]:[]),{label:'Export as PNG',icon:IconPhoto,onSelect:()=>exportMap('png')},{label:'Export as SVG',icon:IconVectorTriangle,onSelect:()=>exportMap('svg')}]}/>;
 const alertsList=alertsOn&&<AlertsList nodes={alerts.nodes} rules={alerts.rules} providers={alerts.providers} sourceName={sourceName} onOpen={(n,el)=>openPanel({kind:'alert',id:n.id},el)} onEditRule={editRule} onDelete={requestDelete} onAdd={el=>addNode(el)} onDocknest={el=>pickChannel({kind:'docknest',id:null,name:'DockNest'},el)}/>;
 const groupBar=<GroupUndo undone={gundo} onUndo={undoRemoveGroup} onDismiss={()=>setGundo(null)}/>;
 const undoBar=undone&&<div className="map-undo" role="status"><span>{undone.name} is deleted.</span><button type="button" onClick={undoDelete}>Undo</button></div>;
 const claimed=new Set(sites.flatMap(x=>appDomainRows(x).map(r=>r.domain))),nowhereSet=new Set(dom.view?.groups?.pointsNowhere||[]),looseRows=canDomains&&dom.view?dom.view.domains.filter(r=>!claimed.has(r.domain)).map(r=>({...r,nowhere:nowhereSet.has(r.domain)})):[];
 const serverName=id=>byId.servers[id]?.name;
 const attentionReady=(!api||((!canMove||targetsSettled)&&(!mayAlert||alertsSettled)))&&dom.status!=='loading';
 const attention=attentionReady?attentionList({groups,storage,domains:canDomains&&dom.view?domLayout:[],alerts:alertsOn?alerts.nodes:[],appFacts:factsFor,domainStatus:nodeStatus}):[];
 const reasonsOf=item=>attention.find(x=>x.type===item.type&&x.id===item.id)?.reasons||[];
 const domainNote=!canDomains||dom.status==='ready'?'':dom.status==='loading'?'Domains are not included yet.':'Domains could not be loaded.';
 if(narrow)return <div className="map-root">{strip}{layerControl&&<div className="map-toolbar">{layerControl}</div>}{layerNote}{groupsMessage}<div className="map-find-phone" role="search">
  <FindField index={searchIndex} query={phoneQuery} onQuery={setPhoneQuery} onPick={phonePick} note={phoneQuery?domainNote:''} clearable inputRef={findInput}/>
  {!phoneQuery&&!changing&&(attention.length>0||phoneList)&&<AttentionButton total={attention.length} aria-expanded={!!phoneList} onClick={()=>setPhoneList(v=>v?null:attention)}/>}
  {!phoneQuery&&phoneList&&<AttentionList items={phoneList.map(x=>({...x,reasons:!stillThere(x.type,x.id)?['Removed.']:reasonsOf(x).length?reasonsOf(x):['No longer needs attention.']}))} onOpen={(item,el)=>stillThere(item.type,item.id)?openPanel(panelOf(item),el):setNote(item.name+' was removed.')}/>}
  {!phoneQuery&&peek&&!peek.details&&<div className="map-find-shownline"><span role="status" dir="auto">{peekLine(peek,groupList)}</span><button type="button" onClick={()=>endFind()}>Done</button></div>}
  <div className="map-live" role="status" aria-live="polite">{note}</div>
 </div>{!phoneQuery&&!phoneList&&<MapList locked={locked} warnOf={siteWarn} problemsOf={protectionOf} recoveryOf={recoveryOf} visible={visibleApps} siteGroup={siteGroup} groupList={groupList} gfilter={gv.filter} collapsedGroups={gv.collapsed} onToggleGroup={toggleGroup} onFilter={pickFilter} layer={layer} backupOf={backupWordOf} cov={showCov?coverage.byServer:null} servers={servers} nameOf={nameOf} groups={groups} storage={layer==='backups'?storage:[]} canMove={canMove} canAdd={canMove||alertsOn} undo={<>{undoBar}{groupBar}</>} onMoveTo={moveTo} onDetails={(p,el)=>openPanel(p,el)} onAddSite={(id,el)=>openPanel({kind:'add-server',id},el)} onAdd={el=>openPanel({kind:'add'},el)} alertsList={layer==='alerts'?alertsList:null} domainsOf={layer==='domains'&&canDomains&&dom.view?appDomainRows:undefined} statusOf={statusOf} looseDomains={layer==='domains'?looseRows:[]} onDomain={(r,el)=>openPanel({kind:'domain',id:r.domain},el)}/>}{panelBody()}{dialogs}</div>;

 const M=METRICS,item=(r)=>({left:r.x,top:r.y,width:r.w,height:r.h});
 const at=(x,y)=>({left:x,top:y});
 const siteRect=id=>layout.sites.find(s=>s.id===id);
 const draggedSite=drag&&!drag.domain&&siteRect(drag.id),broken=unconnected&&siteRect(unconnected.siteId);
 const brokenPoint=drag?{x:drag.px,y:drag.py}:unconnected?.loose;
 const amber=(site,pt)=>site&&pt&&<path className="warn" markerEnd="url(#map-arrow-warn)" d={edgePath([pt.x,pt.y],[site.x-14,site.y+site.h/2],{forward:true}).d}/>;
 const pendingLine=pending&&(()=>{const a=siteRect(pending.siteId),b=layout.servers.find(x=>x.id===pending.targetId);if(!a||!b)return null;const x1=b.x+b.w,y1=b.y+b.h/2,y2=a.y+a.h/2,cx=x1+M.serverGap/2;return <path className="pending" markerEnd="url(#map-arrow-pending)" d={edgePath([x1,y1],[a.x-14,y2],{forward:true}).d}/>})();
 const enter=(e,p)=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();e.stopPropagation();openPanel(p,e.currentTarget);return true}return false};
 const renderCollapsed=r=>{
  const n=col.collapsedNodes[r.id];
  return <CollapsedGroup key={r.id} node={n} warn={n.memberIds.some(id=>byId.sites[id]&&siteWarn(byId.sites[id]))} dimmed={!n.memberIds.some(id=>visibleApps.has(id))} className={nodeCls('site:'+r.id)+(canMove?' movable':'')} hov={hov('site:'+r.id)} onOpen={()=>toggleGroup(n.groupId)} style={item(r)}/>;
 };
 const renderSite=r=>{
  if(col.collapsedNodes[r.id])return renderCollapsed(r);
  const s=byId.sites[r.id],lost=unconnected?.siteId===r.id,moving=pending?.siteId===r.id;
  const home=byId.servers[s.serverId],warn=siteWarn(s),bw=backupWordOf(s);
  const label=`${s.name}. ${siteFacts(s)}. ${lost?'Not connected.':moving?`Will move to ${byId.servers[pending.targetId]?.name}.`:home?`Connected to ${home.name}.`:'Not on a server.'} ${protectionOf(s).map(p=>p+'. ').join('')}${s.reviewDue?'Needs review. ':''}Press Enter for details${canMove&&home&&!locked(s)?', or Delete to disconnect it':''}.`;
  return <article key={r.id} {...hov('site:'+r.id)} data-node={'site:'+r.id} data-site={r.id} tabIndex={0} aria-label={label} onKeyDown={e=>{if(picking&&(e.key==='Enter'||e.key===' ')){e.preventDefault();e.stopPropagation();togglePick(r.id);return}if(enter(e,{kind:'site',id:r.id}))return;if(canMove&&home&&(e.key==='Delete'||e.key==='Backspace')&&!edit){e.preventDefault();e.stopPropagation();disconnect(r.id)}}} className={'map-site'+nodeCls('site:'+r.id)+(canMove&&home?' movable':'')+(lost?' lost':'')+(moving?' chosen':'')+(drag?.id===r.id?' lifted':'')+(picked.includes(r.id)?' picked':'')+(visibleApps.has(r.id)?'':' dim')} style={item(r)} title={s.name}>
   <SiteIcon site={s} size={32}/>
   <Padlock state={keyState(s)}/>
   {warn?<IconAlertTriangle className="map-badge warn" size={16} stroke={2} aria-hidden="true"/>:<IconCircleCheck className="map-badge ok" size={16} stroke={2} aria-hidden="true"/>}
   <span className="map-label"><b className="map-name" dir="auto">{s.name}</b><span className={'map-caption'+(lost||bw?.warn?' warn':'')}>{lost||!home?'Not connected':bw?bw.text:siteFacts(s)}</span>{s.reviewDue&&(lost||!home||bw?.text!==KEY_MISSING)&&<span className="map-caption map-review-flag"><IconAlertTriangle size={12} stroke={2} aria-hidden="true"/>Needs review</span>}</span>
  </article>;
 };
 return <section className="map-root" aria-label="Infrastructure map">
  {api&&<div className="map-toolbar map-tb">{layerControl}<div className="map-tb-end">
   <IconButton data-find label="Find on the map (/)" icon={IconSearch} aria-expanded={finder?.mode==='search'} onClick={()=>finder?.mode==='search'?endFind():startSearch()}/>
   {!changing&&attention.length>0&&<AttentionButton className="map-tb-ghost map-tb-attention" brief total={attention.length} aria-expanded={finder?.mode==='steps'} onClick={e=>{if(finder?.mode==='steps'){endFind();return}findOpener.current=e.currentTarget;goStep(attention,0)}}/>}
   {!changing&&groupList.length>0&&<GroupFilter groups={groupList} value={gv.filter} onChange={pickFilter}/>}
   {!changing&&mayGroup&&<><button type="button" ref={groupBtn} className="map-tb-ghost" aria-disabled={full||!groupsReady||undefined} aria-describedby={full||!groupsReady?'map-group-limit':undefined} title={full?limitText:groupsReady?'New group':waitText} onClick={startGroup}><Folders size={16} stroke={1.75} aria-hidden="true"/><span className="map-tb-newtext">New group</span></button>{(full||!groupsReady)&&<span id="map-group-limit" className="sr-only">{full?limitText:waitText}</span>}</>}
   {canMove&&!changing&&<span className="map-tb-sep" aria-hidden="true"/>}
   {canMove&&<><IconButton label="Undo" icon={IconArrowBackUp} disabled={!H.current.past.length} onClick={undo}/><IconButton label="Redo" icon={IconArrowForwardUp} disabled={!H.current.future.length} onClick={redo}/></>}
   {moreMenu}
   {changing&&<span className="map-tb-sep" aria-hidden="true"/>}
   {unconnected&&<span className="map-warn" role="status" title="Connect every app to a server to save"><IconAlertTriangle size={18} stroke={1.75} aria-hidden="true"/><span className="map-tb-full">Connect every app to a server to save</span><span className="map-tb-brief" aria-hidden="true">Not connected</span></span>}
   {pending&&<span className="map-unsaved" role="status" title="Unsaved changes"><span className="map-unsaved-dot" aria-hidden="true"/><span className="map-tb-text"><span className="map-tb-lead">Unsaved</span><span className="map-tb-extra"> changes</span></span></span>}
   {changing&&<button type="button" className="map-tb-ghost" onClick={cancelEdit}>Cancel</button>}
   {changing&&pending&&<button type="button" className="primary" disabled={!!flow} onClick={e=>{opener.current=e.currentTarget;openReview(pending.siteId,pending.targetId)}}><span>Save<span className="map-tb-extra"> changes</span></span></button>}
  </div></div>}
  {layerNote}
  {groupsMessage}
  {strip}
  <div className="map-stage">
  {finder?.mode==='search'&&<FindBox boxRef={findBox} inputRef={findInput} index={searchIndex} query={finder.query} shown={finder.shown} changes={peekSentences(peek,groupList)} note={domainNote} onQuery={typeFind} onPick={pickMatch} onDetails={()=>openDetails(finder.shown)} onClose={()=>endFind()}/>}
  {finder?.mode==='steps'&&<AttentionStep boxRef={findBox} item={finder.list[finder.at]} at={finder.at} total={finder.list.length} reasons={reasonsOf(finder.list[finder.at])} changes={peekSentences(peek,groupList)} onStep={at=>goStep(finder.list,at)} onDetails={()=>openDetails(finder.list[finder.at])} onDone={()=>endFind()}/>}
  {!finder&&peek&&!peek.details&&<div ref={findBox} className="map-find" role="group" aria-label="Temporary view"><p className="map-caption" role="status" dir="auto">{peekLine(peek,groupList)}</p><div className="map-find-actions"><button type="button" className="primary" onClick={()=>endFind()}>Done</button></div></div>}
  <div ref={view} className="map-viewport" style={viewH?{height:viewH}:undefined} tabIndex={0} role="group" aria-label="Map. Use arrow keys to move, plus and minus to zoom, 0 to fit to screen." onKeyDown={key} onDragOver={e=>{if(dragItem.current)e.preventDefault()}} onDrop={drop} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
   <div className={'map-canvas'+(focused?' impact':'')} onKeyUp={showFocused} style={{transform:`translate(${t.x}px,${t.y}px) scale(${t.k})`}}>
    <svg className="map-lines" width={layout.width} height={layout.height} style={{left:layout.x0,top:layout.y0}} viewBox={`${layout.x0} ${layout.y0} ${layout.width} ${layout.height}`}>
     <defs>
      {['','-warn','-pending','-rule','-dok','-dwn','-der','-dnc'].map(k=><marker key={k} id={'map-arrow'+k} viewBox="0 0 8 8" refX="0" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0 L8 4 L0 8 Z" className={'arr'+k}/></marker>)}
     </defs>
     <g aria-hidden="true" className="decor">
     {layout.paths.map(p=>edit?.siteId===p.id||(drag&&!drag.domain&&drag.id===p.id)?null:<path key={p.id} data-wire={p.id} className={'wire'+lineCls('w'+p.id)} markerEnd="url(#map-arrow)" d={p.d}/>)}
     {layout.backupPaths.map(p=><path key={'b'+p.id} className={'backup'+lineCls('b'+p.id)} markerEnd="url(#map-arrow)" d={p.d}/>)}
     {layout.domainPaths.map(p=>{const r=domRows[p.id];if(!r)return null;const st=lineState(nodeStatus(p.id));return p.stub?<path key={'d'+p.id} className={'dstub '+p.stub+lineCls('d'+p.id)} d={p.d}/>:<path key={'d'+p.id} className={'dwire st-'+st+(p.pending?' pending':'')+lineCls('d'+p.id)} d={p.d}/>})}
     {drag?.domain&&(()=>{const n=layout.domains.find(x=>x.id===drag.domain);return n&&<path className="pending dragging" d={edgePath([n.out.x,n.out.y],[drag.px,drag.py],{forward:true}).d}/>})()}
     {layout.linkPaths.map(p=><path key={'l'+p.id} className={'link'+lineCls('l'+p.id)} d={p.d}/>)}
     {pendingLine}
     {amber(draggedSite||broken,brokenPoint)}
     </g>
     {layout.rulePaths.map(p=>{const r=alerts.rules.find(x=>x.id===p.ruleId);return <g key={'r'+p.id} className={'rule-g'+(r&&!r.enabled?' off':'')+lineCls('r'+p.id)}>
      <path className="rule" d={p.d}/>
      <path className="rule-hit" data-node={'rule:'+p.id} tabIndex={0} role="button" aria-label={p.bundle?`Alerts to ${alerts.nodes.find(c=>c.id===p.channelId)?.name}. Press Enter to open.`:`Alerts from ${r?sourceName(r):''} to ${alerts.nodes.find(c=>c.id===p.channelId)?.name}. Press Enter to open.`} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();e.stopPropagation();if(p.bundle)openAlert(p.channelId,null,e.currentTarget);else if(r)editRule(r,e.currentTarget)}}} d={p.d}/>
     </g>})}
     {adrag?.src.from&&<path className="rule dragging hot" d={edgePath([adrag.src.from.x,adrag.src.from.y],[adrag.px,adrag.py],{forward:true}).d}/>}
    </svg>
    <GroupFrames frames={layout.frames} dimmed={id=>gv.filter!==ALL&&gv.filter!==id} collapsedIds={gv.collapsed} canEdit={mayGroup} onRename={id=>setGflow({kind:'rename',id})} onToggle={toggleGroup} onRemove={removeGroup}/>
    {box&&<div className="map-marquee" aria-hidden="true" style={{left:Math.min(box.x0,box.x1),top:Math.min(box.y0,box.y1),width:Math.abs(box.x1-box.x0),height:Math.abs(box.y1-box.y0)}}/>}
    {ghost&&<div className="map-ghost" aria-hidden="true" style={{left:ghost.x,top:ghost.y,width:64,height:64}}>{ghost.kind==='alert'?<IconBell size={28} stroke={1.5}/>:ghost.kind==='server'?<IconServer size={28} stroke={1.5}/>:ghost.kind==='storage'?<IconDatabaseExport size={28} stroke={1.5}/>:<IconBox size={28} stroke={1.5}/>}<span className="map-label"><b className="map-name">New</b></span></div>}
    {layout.docknest&&<div {...hov('docknest:root')} data-node="docknest:root" tabIndex={0} aria-label="DockNest. Alerts for the whole installation. Press Enter for details." onKeyDown={e=>enter(e,{kind:'docknest',id:'root'})} className={'map-docknest'+nodeCls('docknest:root')} style={item(layout.docknest)}>
     <DockNestIcon size={32}/>
     <span className="map-label"><b className="map-name">DockNest</b><span className="map-caption">Whole installation</span></span>
    </div>}
    {layout.docknest&&<span aria-hidden="true" data-handle="out:docknest" data-alert-src={alertsOn?'docknest:':undefined} className={'map-port out'+(alertsOn?' grab':'')+(adrag?.src.kind==='docknest'?' active':'')} style={at(layout.docknest.alertOut.x,layout.docknest.alertOut.y)}/>}
    {layout.nowhere.map(h=><div key={'t'+h.kind} className="map-dtitle" style={{left:h.x,top:h.y,width:h.w,height:28}}>{h.kind==='nowhere'&&<IconWorldOff size={14} stroke={1.75} aria-hidden="true"/>}{h.title}</div>)}
    {layout.domains.map(n=>{const r=domRows[n.id];if(!r)return null;const st=nodeStatus(n.id),word=DOMAIN_WORD[st],extra=n.aliases?.length;return <React.Fragment key={'dn'+n.id}>
     <div {...hov('domain:'+n.id)} data-node={'domain:'+n.id} tabIndex={0} aria-label={`${n.id}. ${word}. Press Enter for the path from this domain to your app.`} onKeyDown={e=>enter(e,{kind:'domain',id:n.id})} className={'map-dnode'+(st==='queued'||st==='running'?' dashed':'')+nodeCls('domain:'+n.id)} style={item(n)} title={n.id}>
      <IconWorld size={24} stroke={1.5} aria-hidden="true"/>
      {React.createElement(domainReason(st)?IconAlertTriangle:st==='success'?IconCircleCheck:IconClock,{className:'map-badge dom-'+st,size:16,stroke:2,'aria-hidden':'true'})}
      <span className="map-label"><b className="map-name">{n.id}</b>{n.partOf&&<span className="map-caption">part of {n.partOf}</span>}{extra>0&&<span className="map-caption">{extra===1&&n.aliases[0]===('www.'+n.id)?'+ www':'+ '+extra+(extra===1?' alias':' aliases')}</span>}<span className="sr-only">{word}</span></span>
     </div>
     {<span aria-hidden="true" data-handle={'out:domain:'+n.id} data-port-domain={canMove?n.id:undefined} className={'map-port out'+(canMove?' grab':'')+(drag?.domain===n.id?' active':'')} style={at(n.out.x,n.out.y)}/>}
     {n.in&&<span aria-hidden="true" className="map-port" data-handle={'in:domain:'+n.id} style={at(n.in.x,n.in.y)}/>}
     {n.loose&&<span aria-hidden="true" className={'map-port loose '+(n.loose==='nowhere'?'dead':'pending')} style={at(n.out.x+44,n.out.y)}/>}
    </React.Fragment>})}
    {layout.alerts.map(r=>{const ch=alerts.nodes.find(c=>c.id===r.id),pv=providerOf(alerts.providers,ch.provider),needs=ch.needsConnection,bad=alertReason(ch),failed=bad==='Last message failed';return <React.Fragment key={'n'+r.id}>
     <div {...hov('alert:'+r.id)} data-node={'alert:'+r.id} data-alert={r.id} tabIndex={0} aria-label={`${ch.name}. ${pv?.label||ch.provider} alerts${needs?'. Needs a connection':failed?'. The last message could not be sent':''}. Press Enter for details${alertsOn?', or Delete to delete it':''}.`} onKeyDown={e=>{if(enter(e,{kind:'alert',id:r.id}))return;if(alertsOn&&(e.key==='Delete'||e.key==='Backspace')&&e.target===e.currentTarget){e.preventDefault();e.stopPropagation();requestDelete(ch,e.currentTarget)}}} className={'map-alert'+nodeCls('alert:'+r.id)+(adrag?.over===r.id?' target':'')} style={item(r)}>
      {alertsOn&&<button type="button" className="cx-del" tabIndex={-1} aria-label={'Delete '+ch.name} title={'Delete '+ch.name} onPointerDown={e=>e.stopPropagation()} onPointerUp={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();requestDelete(ch,e.currentTarget.parentElement)}}><IconTrash size={16} stroke={1.75} aria-hidden="true"/></button>}
      <NodeIcon provider={pv} size={32}/>
      {bad&&<IconAlertTriangle className="map-badge warn" size={16} stroke={2} aria-hidden="true"/>}
      <span className="map-label"><b className="map-name" title={ch.name}>{ch.name}</b><span className={'map-caption'+(bad?' warn':'')}>{bad||pv?.label||ch.provider}</span></span>
     </div>
     <span aria-hidden="true" data-handle={'in:'+r.id} className={'map-port'+(adrag?.over===r.id?' active':'')} style={at(r.in.x,r.in.y)}/>
    </React.Fragment>})}
    {layout.servers.filter(r=>r.in).map(r=><span key={'di'+r.id} aria-hidden="true" data-handle={'in:'+r.id} className="map-port" style={at(r.in.x,r.in.y)}/>)}
    {layout.servers.map(r=><span key={'o'+r.id} aria-hidden="true" data-handle={'out:'+r.id} data-alert-src={alertsOn&&layout.docknest?'server:'+r.id:undefined} className={'map-port out'+(alertsOn&&layout.docknest?' grab':'')+(drag?.over===r.id||adrag?.overServer===r.id||(adrag?.src.kind==='server'&&adrag.src.id===r.id)?' active':'')} style={at(r.x+r.w,r.y+r.h/2)}/>)}
    {layout.sites.map(r=>{const lost=!!drag&&!drag.domain&&drag.id===r.id||unconnected?.siteId===r.id;const grab=canMove&&!lost&&!col.collapsedNodes[r.id];const out=r.out;return <React.Fragment key={'p'+r.id}>
     <span aria-hidden="true" data-handle={'in:'+r.id} data-port-site={grab?r.id:undefined} className={'map-port in'+(grab?' grab':'')+(lost?' lost':'')} style={at(r.x,r.y+r.h/2)}/>
     <span aria-hidden="true" data-handle={'out:'+r.id} data-alert-src={alertsOn&&layout.docknest?'site:'+r.id:undefined} className={'map-port out'+(alertsOn&&layout.docknest?' grab':'')+(adrag?.src.kind==='site'&&adrag.src.id===r.id?' active':'')} style={at(out.x,out.y)}/>
     {(layer==='backups'&&!r.backupId&&canMove||layer==='alerts'&&alertsOn&&!alerts.rules.some(x=>x.sourceKind==='site'&&x.sourceId===r.id))&&<button type="button" className="map-stub" aria-label={'Add backup storage or alerts for '+r.name} style={at(out.x+8,out.y)} onPointerDown={e=>e.stopPropagation()} onClick={e=>openPanel({kind:'add'},e.currentTarget)}><IconPlus size={14} stroke={2} aria-hidden="true"/></button>}
    </React.Fragment>})}
    {unconnected?.loose&&!drag&&<span aria-hidden="true" data-port-site={canMove?unconnected.siteId:undefined} className="map-port grab loose" style={at(unconnected.loose.x,unconnected.loose.y)}/>}
    {drag&&<span aria-hidden="true" className="map-port loose active" style={at(drag.px,drag.py)}/>}
    {layout.storage.map(r=><span key={'i'+r.id} aria-hidden="true" data-handle={'in:'+r.id} className="map-port" style={at(r.x,r.y+r.h/2)}/>)}
    {layout.servers.map(r=>{const s=byId.servers[r.id],mine=layout.sites.filter(x=>x.serverId===r.id),realCount=sites.filter(x=>x.serverId===r.id).length,bad=drag&&r.id!==byId.sites[drag.id]?.serverId&&siteChecks[r.id]&&blocked(siteChecks[r.id]);
     return <div key={r.id} role="group" aria-labelledby={'map-server-'+r.id} className="map-group">
      <div {...hov('server:'+r.id)} data-node={'server:'+r.id} tabIndex={0} aria-label={`${s.name}. ${serverFacts(s,realCount)}. Press Enter for details.`} onKeyDown={e=>enter(e,{kind:'server',id:r.id})} className={'map-server'+nodeCls('server:'+r.id)+(drag?.over===r.id?' target':'')+(bad?' blocked':'')+(pending?.targetId===r.id?' chosen':'')+(serverReason(s)?' attention':'')} style={item(r)}>
       <IconServer size={44} stroke={1.5} aria-hidden="true"/>
       {serverReason(s)?<IconAlertTriangle className="map-badge warn" size={16} stroke={2} aria-hidden="true"/>:s.status==='connected'?<IconCircleCheck className="map-badge ok" size={16} stroke={2} aria-hidden="true"/>:<IconClock className="map-badge" size={16} stroke={2} aria-hidden="true"/>}
       <span className="map-label"><b id={'map-server-'+r.id} className="map-name" title={s.name}>{s.name}</b>
        <span className={'map-caption'+(bad?' bad':'')}>{bad?why(siteChecks[r.id]):pending?.targetId===r.id?'New home for '+byId.sites[pending.siteId]?.name:serverFacts(s,realCount)}</span>
        {showCov&&s.status==='connected'&&<CoverageLine entry={coverage.byServer[s.id]}/>}{s.status==='connected'?<span className="sr-only">Connected</span>:<span className="map-caption warn">{serverReason(s)||'Not checked yet'}</span>}</span>
      </div>
      {canMove&&<button type="button" className="map-plus" aria-label={'New app on '+s.name} style={at(r.x+r.w+14,r.y+r.h/2+14)} onPointerDown={e=>e.stopPropagation()} onClick={e=>openPanel({kind:'add-server',id:r.id},e.currentTarget)}><IconPlus size={16} stroke={2} aria-hidden="true"/></button>}
      {mine.map(renderSite)}
     </div>})}
    {layout.unassigned.length>0&&<div role="group" aria-label="Not on a server" className="map-group">{layout.unassigned.map(renderSite)}</div>}
    {layout.storage.map(r=>{const tg=byId.storage[r.id],f=storageFacts(tg);return <div key={r.id} {...hov('storage:'+r.id)} data-node={'storage:'+r.id} tabIndex={0} role="group" aria-label={`Backup storage ${tg.name}. ${f.text}. ${storageWord(tg)}Delete protection: ${protectionLabel(tg.protection)}. Press Enter for details.`} onKeyDown={e=>enter(e,{kind:'storage',id:r.id})} className={'map-storage'+nodeCls('storage:'+r.id)} style={item(r)}>
     <StorageGlyph target={tg} size={44}/>
     <ProtectionBadge protection={tg.protection}/>
     {f.pct!==null&&<div className="map-meter" role="meter" aria-label={tg.name+' used'} aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(f.pct*100)}><span style={{width:Math.round(f.pct*100)+'%'}}/></div>}
     <span className="map-label"><b className="map-name" title={tg.name}>{tg.name}</b><span className="map-caption">{f.text}</span>{storageMark(tg)}</span></div>})}
   </div>
   {clipped&&<div className="map-fade" aria-hidden="true"/>}
   <div className="map-controls" onPointerDown={e=>e.stopPropagation()}>
    <IconButton label="Zoom in" icon={IconPlus} onClick={()=>zoomCentre(1.25)}/>
    <IconButton label="Zoom out" icon={IconMinus} onClick={()=>zoomCentre(0.8)}/>
    <IconButton label="Fit to screen" icon={IconArrowsMaximize} onClick={()=>{mode.current='fit';fit()}}/>
   </div>
  </div>
  {(picked.length>0||grouping)&&mayGroup&&<SelectionBar total={picked.length} onGroup={()=>setGflow({kind:'create',siteIds:picked})} onClear={()=>{setPicked([]);setGrouping(false);setTimeout(()=>groupBtn.current?.focus(),0)}}/>}
  {(canMove||alertsOn)&&<button type="button" className="map-add" aria-label="Add to the map" aria-expanded={panel?.kind==='add'} onClick={e=>panel?.kind==='add'?closePanel(true):openPanel({kind:'add'},e.currentTarget)}><IconPlus size={20} stroke={1.75} aria-hidden="true"/></button>}
  {panelBody()}
  </div>
  {undoBar}
  {groupBar}
  <p className="map-hint map-caption"><IconInfoCircle size={16} stroke={1.75} aria-hidden="true"/><span>{clipped?'Part of the map is out of view. ':''}{canMove?'Click a node to open it. Drag an app’s line to another server to move it.':'Click a node for details. Drag the background to move around.'}</span></p>
  <div className="map-live" role="status" aria-live="polite">{note}</div>
  {dialogs}
 </section>;
}

const LaunchRow=({item,onOpen})=><li><button type="button" className="map-row" onClick={onOpen}><IconRocket size={24} stroke={1.5} aria-hidden="true"/><span><b className="map-name">{item.domain}</b><span className="map-caption">{stateText(item)}</span></span></button></li>;
function AddServerPanel({server,sites,api,narrow,onClose,onPick,onDragItem,onNewSite}){
 const found=useDiscovery(api,server,sites);
 return <SidePanel narrow={narrow} labelId="map-panel-title" title={'Add to '+server.name} onClose={onClose} footer={<DiscoverFooter found={found}/>}><AddToServer found={found} onPick={onPick} onDragItem={onDragItem} onNewSite={onNewSite}/></SidePanel>;
}
