import './wizards.css';
import {Paginated} from './pagination.jsx';
import {FolderList} from './mounts/FolderList.jsx';
import {useFolders} from './mounts/useFolders.js';
import {savedExclusions,folderRows,orphanedChoices,buildExclusions,needsPartsConfirmed,reviewList} from './mounts/model.js';
import {AlertPanel,Stepper} from "./system.jsx";
import {RECOVERY_FIRST} from './backup-states.js';
import React,{useEffect,useRef,useState} from 'react';

import {containerName,containerGroups,suggestedGroups,STACK_MANAGERS} from './container-groups.js';
import {MANAGER_LABELS,managerCaption,webUiText,TRUENAS_OLD,headingBefore,sortByManager} from './nas/nas.js';
import {RunDefinition} from './backup-coverage/RunDefinition.jsx';
import {normalizeDomain} from '../shared/domains.js';
import {coverageIndex,splitGroup,availableChoices,coveredCaption,hiddenCaption,hiddenOwners,ownerNames} from '../shared/backup-coverage.js';
import {detectedConfiguration} from './site-configuration.js';
import {ConfigurationFiles} from './configuration-files.jsx';
import {HardDrive as Database,Layers,Plus} from './icons.jsx';
import {RuntimeBadge} from './runtime-ui.jsx';
import {engineLabel,groupRuntime,isRootful,oneEngineMessage,runtimeConfig,sharedRuntime,sortByEngine} from './runtime-ui.js';
import {DatabasesBlock} from './online-dumps.jsx';
import {detectDatabases,reviewText} from './online-dumps.js';
import {sqliteGroups,sqliteProblem,mergeSqliteFiles} from './sqlite-files.js';
import {stopExitCodeProblem,mergeStopExitCodes} from './stop-exit-code.js';
import {zoneCity} from './schedule-editor.jsx';
import {describeCron} from './backup-defaults-schedule.js';
import {validDefaults,BackupDefaultsDialog} from './backup-defaults.jsx';
import {ScheduleChoice,PlanFacts,choiceOf,choiceValid,choiceSet,withDefaults} from './schedule-choice.jsx';
const containerStatus=container=>typeof container.state==='object'?container.state.status:container.state||container.State?.Status||'unknown';

function SqliteFiles({services,texts,setTexts,split,setSplit,adding,setAdding}){
 if(!services.length)return null;
 const groups=sqliteGroups(services).flatMap(group=>group.shared&&split.includes(group.key)?group.containers.map(container=>({...group,key:container,containers:[container],shared:false})):[group]);
 const edit=(group,value)=>setTexts(previous=>({...previous,...Object.fromEntries(group.containers.map(container=>[container,value]))}));
 return <section className="sq-section" aria-label="SQLite databases"><h4>SQLite databases</h4>
  <p className="hint">Files DockNest checks and captures while the service is stopped. One absolute path per line.</p>
  {groups.map(group=>{
   const text=texts[group.containers[0]]??'',empty=!group.files.length&&!text.trim()&&!group.containers.some(container=>adding.includes(container));
   if(empty&&!group.version)return null;
   return <section className="sq-group" key={group.key} aria-label={group.shared?'Shared SQLite list':'SQLite files for '+group.containers[0]}>
    <div className="sq-head"><b><Database size={20} stroke={1.75} aria-hidden="true"/>{group.shared?'Shared list':group.containers[0]}</b><small>{group.version?'SQLite '+group.version:'No SQLite declared'}</small></div>
    <div className="sq-body">
     {group.shared&&<div className="sq-tags">{group.containers.map(container=><span className="sq-tag" key={container}>{container}</span>)}</div>}
     {empty?(group.version?<button type="button" className="sq-link" onClick={()=>setAdding(previous=>[...previous,...group.containers])}><Plus size={16} stroke={1.75} aria-hidden="true"/>Add database file</button>:null)
      :<label className="field"><span>Database files</span><textarea rows={3} aria-label={'Database files for '+(group.shared?group.containers.join(', '):group.containers[0])} value={text} onChange={event=>edit(group,event.target.value)} spellCheck={false}/><small>{group.shared?'Both services declare these files. Changes apply to '+(group.containers.length===2?'both.':'all of them.'):'Paths inside the container. Links are not allowed.'}</small></label>}
     {group.shared&&<button type="button" className="sq-link" onClick={()=>setSplit(previous=>[...previous,group.key])}>Edit separately</button>}
    </div>
   </section>;
  })}
 </section>;
}

export function SiteWizard({canSetUpMaintenance=false,canChooseType=false,engines=[],api,Field,servers,sites=[],initialServer='',initialPick='',initialSite=null,allowFileBrowsing=false,focusFolders=false,onSaved,onCancel,onRecovery,onSessionExpired}) {
 const [autoMaintenance,setAutoMaintenance]=useState(true);
 const [policy,setPolicy]=useState(null),[defaults,setDefaults]=useState(null),[editDefaults,setEditDefaults]=useState(false);
 useEffect(()=>{if(initialSite)return;let live=true;api('/settings/backup-defaults').then(d=>{if(live&&validDefaults(d)){setDefaults(d);setPolicy(choiceOf(d.startAs,d));}}).catch(()=>{});return()=>{live=false};},[api,initialSite]);
 const [step,setStep]=useState(initialSite?'details':'select'),[serverId,setServerId]=useState(initialSite?.serverId||initialSite?.server_id||initialServer||(servers.length===1?servers[0].id:''));
 const [containers,setContainers]=useState([]),[primary,setPrimary]=useState(initialSite?.config.containers?.[0]||''),[additional,setAdditional]=useState(initialSite?.config.containers?.slice(1)||[]);
 const [staticSites,setStaticSites]=useState([]),[staticRoot,setStaticRoot]=useState(initialSite?.config.kind==='static'?initialSite.config.documentRoot:'');
 const [siteSearch,setSiteSearch]=useState('');
 const [browser,setBrowser]=useState('');
 const [loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[scan,setScan]=useState(0);
 const [pageHeld,setPageHeld]=useState(''),[pageAccepted,setPageAccepted]=useState(false);
 const [settings,setSettings]=useState({probeOrigin:!!initialSite?.config.maintenance?.probeOrigin,name:initialSite?.name||'',healthUrl:initialSite?.config.healthUrl||'',domains:initialSite?.config.domains?.join(', ')||'',shutdownProfile:initialSite?.config.shutdownProfile||'generic',stagingRoot:initialSite?.config.stagingRoot||'/var/lib/docknest',deliveryMode:initialSite?.config.deliveryMode||'staged',configFiles:initialSite?.config.configFiles?.join('\n')||'',composeFiles:initialSite?.config.composeFiles?.join('\n')||'',externalReferencesConfirmed:false,cleanShutdownConfirmed:!!initialSite?.config.cleanShutdownConfirmed,exclusiveSourcesConfirmed:!!initialSite?.config.exclusiveSourcesConfirmed});
 const savedServices=Array.isArray(initialSite?.config.services)?initialSite.config.services:[];
 const [sqliteText,setSqliteText]=useState(()=>Object.fromEntries(savedServices.map(service=>[service.container,(service.sqliteFiles||[]).join('\n')]))),[sqliteSplit,setSqliteSplit]=useState([]),[sqliteAdding,setSqliteAdding]=useState([]);
 const [stopText,setStopText]=useState(()=>Object.fromEntries(savedServices.filter(service=>service.stopExitCodeConfirmed).map(service=>[service.container,String(service.stopExitCodeConfirmed)])));
 const [onlineDumps,setOnlineDumps]=useState(initialSite?.config.onlineDumps===true);
 const nameEdited=useRef(!!initialSite),firstDiscovery=useRef(true),filesEdited=useRef({composeFiles:!!initialSite?.config.composeFiles?.length,configFiles:!!initialSite?.config.configFiles?.length});
 const healthEdited=useRef(!!initialSite),domainsEdited=useRef(!!initialSite);
 const publicEdited=useRef(!!initialSite),[publicUrl,setPublicUrl]=useState(initialSite?.config.maintenance?.publicUrl||initialSite?.config.maintenancePublicUrl||(initialSite?.config.domains?.[0]?'https://'+initialSite.config.domains[0]:''));
 useEffect(()=>{if(!publicEdited.current)setPublicUrl(settings.domains.split(',').map(normalizeDomain).filter(Boolean).map(domain=>'https://'+domain)[0]||'');},[settings.domains]);
 useEffect(()=>{
  let current=true;
  const preserve=firstDiscovery.current&&!!initialSite;firstDiscovery.current=false;
  setContainers([]);setStaticSites([]);setSiteSearch('');if(!preserve){setStaticRoot('');setPrimary('');setAdditional([]);filesEdited.current={composeFiles:false,configFiles:false};healthEdited.current=false;publicEdited.current=domainsEdited.current=!!initialSite;if(!initialSite)setPublicUrl('');}setBrowser('');setError('');setLoading(!!serverId);
  setSettings(previous=>({...previous,...(!nameEdited.current?{name:''}:{}),...(!preserve?{composeFiles:'',configFiles:'',externalReferencesConfirmed:false,cleanShutdownConfirmed:false,exclusiveSourcesConfirmed:false}:{})}));
  if(serverId)api('/servers/'+serverId+'/discover').then(result=>{
   if(current){setContainers((result.containers||[]).filter(container=>containerName(container)));setStaticSites(result.staticSites||[]);}
  }).catch(error=>{
   if(!current)return;
   if(error.status===401)onSessionExpired();else setError(error.message);
  }).finally(()=>{if(current)setLoading(false);});
  return()=>{current=false;};
 },[serverId,scan]);
 const serverName=servers.find(server=>server.id===serverId)?.name;
 const holding=!!serverId&&pageHeld===serverId;
 const savedServer=initialSite?.serverId||initialSite?.server_id;
 const groups=containerGroups(containers),coverage=coverageIndex(sites,serverId,{exceptSiteId:initialSite?.id,keep:savedServer===serverId?initialSite.config:null});
 const freeContainers=splitGroup(containers,coverage,containerName).free;
 const suggested=suggestedGroups(freeContainers).map(group=>({id:'network:'+group.networks.join(','),name:group.networks.join(', '),kind:'network',compose:false,containers:group.containers.map(name=>freeContainers.find(container=>containerName(container)===name))})),grouped=new Set(suggested.flatMap(group=>group.containers.map(containerName)));
 const {shown:siteChoices,hidden}=availableChoices([...staticSites.map(site=>({...site,id:'static:'+site.documentRoot,containers:[]})),...suggested,...groups.flatMap(group=>group.kind==='standalone'?group.containers.filter(container=>!grouped.has(containerName(container))).map(container=>({...group,nasManager:container.nasApp?.manager||null,id:'container:'+containerName(container),name:containerName(container),containers:[container]})):[group])],coverage,containerName);
 const ordered=sortByEngine(sortByManager(siteChoices),groupRuntime);
 const pickedOnce=useRef(false);
 useEffect(()=>{if(!initialPick||pickedOnce.current||loading)return;const wanted=[].concat(initialPick),c=siteChoices.find(x=>wanted.length===1&&x.name===wanted[0])||siteChoices.find(x=>wanted.every(name=>x.containers.some(container=>containerName(container)===name)));if(!c)return;pickedOnce.current=true;if(c.kind==='static')selectStatic(c);else if(c.kind==='network')selectNames(wanted,wanted[0]);else selectNames(c.containers.map(containerName),c.name);},[loading,staticSites,containers]);
 const selected=[primary,...additional].filter(Boolean);
 const isStatic=!!staticRoot,hasSelection=isStatic||!!selected.length;
 const chosen=policy&&{...policy,type:isStatic?'full':policy.type},chosenSet=chosen&&choiceSet(chosen),policyOk=!chosen||choiceValid(chosen);
 const databases=detectDatabases({selected,containers,services:savedServices,engines});
 const stopCodeContainers=isStatic?[]:selected.filter(name=>!databases.some(db=>db.container===name)&&['auto','generic',undefined].includes(savedServices.find(service=>service.container===name)?.engine));
 const confirmedStops=stopCodeContainers.filter(name=>String(stopText[name]??'').trim()).map(name=>({name,code:String(Number(String(stopText[name]).trim()))}));
 const detected=isStatic?{compose:false,composeFiles:[],configFiles:staticSites.find(site=>site.documentRoot===staticRoot)?.configFiles||initialSite?.config.configFiles||[],directory:staticRoot}:detectedConfiguration(containers,selected);
 const swarm=groups.some(group=>group.kind==='swarm'&&group.containers.some(container=>selected.includes(containerName(container))));
 const recreate=!initialSite&&!isStatic&&selected.length>0&&!detected.compose&&!swarm,order=['select',...(recreate?['recreate']:[]),'details',...(!initialSite&&policy?['plan']:[]),'review'],labels={select:'Select app',recreate:'Recreate',details:'App details',plan:'Backup plan',review:'Review & add'};
 const temporaryFolders=containers.filter(c=>selected.includes(containerName(c))).flatMap(c=>(c.temporaryMemoryFolders||[]).map(destination=>({container:containerName(c),destination})));
 useEffect(()=>{
  if(loading||!selected.length||isStatic)return;
  const discovery=detectedConfiguration(containers,selected);
  const web=containers.filter(container=>selected.includes(containerName(container))).map(container=>container.webHints).find(hints=>hints?.healthUrls?.length);
  setSettings(previous=>({...previous,...(!filesEdited.current.composeFiles?{composeFiles:discovery.composeFiles.join('\n')}:{ }),...(!filesEdited.current.configFiles?{configFiles:discovery.configFiles.join('\n')}:{ }),...(!healthEdited.current?{healthUrl:web?.healthUrls?.[0]||''}:{}),...(!domainsEdited.current?{domains:web?.domains?.join(', ')||''}:{})}));
 },[containers,primary,additional,loading]);
 const [folderPicks,setFolderPicks]=useState({}),[removedChoices,setRemovedChoices]=useState([]),[partsConfirmed,setPartsConfirmed]=useState(false);
 useEffect(()=>{setFolderPicks({});setRemovedChoices([]);setPartsConfirmed(false);},[serverId]);
 const folderList=useFolders({api,serverId,containers:isStatic?[]:selected,siteId:initialSite&&serverId===savedServer?initialSite.id:'',runtime:runtimeConfig(containers.filter(container=>selected.includes(containerName(container)))).runtime,enabled:step!=='select',onSessionExpired});
 const savedChoices=savedExclusions(initialSite?.config),folderItems=folderRows(folderList.folders,savedChoices,folderPicks);
 const exclusions=folderList.status==='ready'?buildExclusions(savedChoices,folderItems,removedChoices):{list:savedChoices,changed:false};
 const leftOut=isStatic?[]:reviewList(exclusions.list,folderItems);
 const confirmParts=!isStatic&&needsPartsConfirmed(initialSite?.config,exclusions);
 const chooseFolder=(folder,choice)=>{setError('');setFolderPicks(previous=>({...previous,[folder.source]:{choice,confirm:folder.confirm}}));};
 function selectNames(names,title){if(names.length>30){setError('An app can include up to 30 containers. Select the services it needs individually.');return;}if(sharedRuntime(containers.filter(container=>names.includes(containerName(container)))).conflict){setError(oneEngineMessage(title||'This app'));return;}setStaticRoot('');setPrimary(names[0]||'');setAdditional(names.slice(1));setError('');setSettings(previous=>({...previous,...(!nameEdited.current?{name:title||names[0]||''}:{}),externalReferencesConfirmed:false,cleanShutdownConfirmed:false,exclusiveSourcesConfirmed:false}));}
 function selectStatic(site){setStaticRoot(site.documentRoot);setPrimary('');setAdditional([]);setError('');filesEdited.current={composeFiles:false,configFiles:false};setSettings(previous=>({...previous,...(!nameEdited.current?{name:site.name}:{}),healthUrl:site.healthUrl,domains:site.domains.join(', '),composeFiles:'',configFiles:site.configFiles.join('\n'),externalReferencesConfirmed:false,cleanShutdownConfirmed:false,exclusiveSourcesConfirmed:false}));}
 function toggleGrouped(name,checked){selectNames(checked?[...selected,name]:selected.filter(value=>value!==name),settings.name);}
 const source=containers.find(container=>containerName(container)===primary);
 const update=event=>{
  const {name,value,type,checked}=event.target;
  if(name==='name')nameEdited.current=true;
  if(name==='healthUrl')healthEdited.current=true;
  if(name==='domains')domainsEdited.current=true;
  if(name==='composeFiles'||name==='configFiles')filesEdited.current[name]=true;
  setSettings(previous=>({...previous,[name]:type==='checkbox'?checked:value}));
 };
 function chooseContainer(event){
  const value=event.target.value;setStaticRoot('');setPrimary(value);setAdditional([]);
  setSettings(previous=>({...previous,...(!nameEdited.current?{name:value}:{}),externalReferencesConfirmed:false,cleanShutdownConfirmed:false,exclusiveSourcesConfirmed:false}));
 }
 async function submit(event){
  event.preventDefault();if(busy)return;setError('');
  if(!serverId||!hasSelection||loading)return;
  if(step==='select'&&error)return;
  if(step==='details'&&detected.compose&&!settings.composeFiles.trim()){setError('Select the Compose project file below so this app can be backed up.');return;}
  if(step==='details'&&!isStatic){const problem=sqliteProblem(savedServices.filter(service=>selected.includes(service.container)),sqliteText);if(problem){setError(problem);return;}const bad=stopCodeContainers.find(name=>stopExitCodeProblem(stopText[name]));if(bad){setError(bad+': '+stopExitCodeProblem(stopText[bad]));return;}}
  if(step==='plan'&&!policyOk){setError('Check the backup plan before you continue.');return;}
  if(step!=='review'){setStep(order[order.indexOf(step)+1]);return;}
  if(!policyOk){setStep('plan');setError('Check the backup plan before you continue.');return;}
  if(!isStatic&&folderList.status!=='ready'&&(Object.keys(folderPicks).length||removedChoices.length)){setError(folderList.status==='error'?'Folders could not be loaded. Go back to App details and retry before you save.':'Folders are still loading. Try again in a moment.');return;}
  setBusy(true);
  const scheduleNote=policy?(policy.enabled?(text=>text.startsWith('Custom')?'Backup schedule: '+text.slice(8)+' ('+zoneCity(chosenSet.timezone)+' time).':'Backups run '+text[0].toLowerCase()+text.slice(1)+', '+zoneCity(chosenSet.timezone)+' time.')(describeCron(chosenSet.schedule)):'Automatic backups are off.'):'Set its schedule when ready.';
  const paths=value=>value.split('\n').map(path=>path.trim()).filter(Boolean);
  const domains=settings.domains.split(',').map(normalizeDomain).filter(Boolean);
  const mergedServices=mergeStopExitCodes(mergeSqliteFiles(savedServices,Object.fromEntries(Object.entries(sqliteText).filter(([container])=>selected.includes(container)))),Object.fromEntries(Object.entries(stopText).filter(([container])=>stopCodeContainers.includes(container))));
  try{
   const site=await api(initialSite?'/sites/'+initialSite.id:'/sites',{...(!initialSite&&policy?{policy:{type:chosen.type,...chosenSet,enabled:policy.enabled}}:{}),serverId,name:settings.name,config:{...initialSite?.config,...(!isStatic?runtimeConfig(containers.filter(container=>selected.includes(containerName(container)))):{}),...(mergedServices.length?{services:mergedServices}:{}),kind:isStatic?'static':'docker',...(!isStatic&&(onlineDumps||initialSite?.config.onlineDumps!==undefined)?{onlineDumps}:{}),...(isStatic?{documentRoot:staticRoot}:{}),containers:selected,...(!isStatic&&exclusions.changed?{mountExclusions:exclusions.list,mountExclusionsConfirmed:exclusions.list.length>0&&(!confirmParts||partsConfirmed)}:{}),temporaryMemoryFolders:temporaryFolders,stagingRoot:settings.stagingRoot,deliveryMode:settings.deliveryMode,maintenanceRequired:!isStatic,maintenanceProbeOrigin:!!settings.probeOrigin,maintenancePublicUrl:isStatic?settings.healthUrl:publicUrl,domains,healthUrl:settings.healthUrl,...(initialSite?.config.maintenance?{maintenance:{...initialSite.config.maintenance,required:!isStatic,healthUrl:settings.healthUrl,publicUrl:isStatic?settings.healthUrl:publicUrl}}:{}),shutdownProfile:settings.shutdownProfile,configFiles:paths(settings.configFiles),composeFiles:paths(settings.composeFiles),externalReferencesConfirmed:settings.externalReferencesConfirmed,cleanShutdownConfirmed:settings.cleanShutdownConfirmed,exclusiveSourcesConfirmed:settings.exclusiveSourcesConfirmed},...(holding?{maintenancePageMayStay:true}:{})},initialSite?'PATCH':'POST');
   if(!initialSite&&!isStatic&&canSetUpMaintenance&&autoMaintenance&&domains.length){
    try{await api('/sites/'+site.id+'/maintenance/setup',{});onSaved(site,'App added with its maintenance page, tested on your domain. '+scheduleNote);}
    catch(error){if(error.status===401){onSessionExpired();return;}onSaved(site,'App added. The maintenance page was not set up: '+error.message+' Backups still work; visitors may see an error for a few seconds during each one.');}
    return;
   }
   onSaved(site,initialSite?undefined:'App added. '+scheduleNote);
  }catch(error){
   if(error.status===401)onSessionExpired();
   else if(initialSite&&serverId!==savedServer&&error.code==='maintenance_on'&&error.data?.serverUnreachable){setPageHeld(serverId);setPageAccepted(false);}
   else{setPageHeld('');setError(error.message);}
  }finally{setBusy(false);}
 }
 return <form className="modal-body site-wizard" onSubmit={submit}>
  <Stepper label="App setup steps" steps={order.map(name=>labels[name])} current={Math.max(0,order.indexOf(step))}/>
  {onRecovery&&<AlertPanel variant="warning" title="Needs recovery">You can look at these settings, but not save them. {RECOVERY_FIRST}</AlertPanel>}
  {step==='select'&&<>
   <h3>Which app do you want to back up?</h3>
   <Field label="Source server" value={serverId} onChange={event=>setServerId(event.target.value)} options={[[ '', 'Choose a server'],...servers.map(server=>[server.id,server.name+(server.note?' · '+server.note:'')])]} required/>
   {loading&&<p role="status">Loading Docker containers from this server…</p>}
   {serverId&&!loading&&!error&&<>
    {siteChoices.length?<>
     <p>Choose a Docker project or static nginx website. Docker projects include their services; static websites include their files without stopping nginx.</p>
     <Field label="Find an app" value={siteSearch} onChange={event=>setSiteSearch(event.target.value)} help="Search a domain, project or container name."/>
     {!!hidden.length&&<p className="t-caption" role="note">{hiddenCaption(hidden)}</p>}
     <Paginated rows={ordered.filter(group=>[group.name,...(group.domains||[]),...group.containers.flatMap(container=>[containerName(container),...(container.webHints?.domains||[])])].join(' ').toLowerCase().includes(siteSearch.toLowerCase()))} label="Discovered apps" pageSize={2} resetKey={serverId+':'+siteSearch}>{visible=>visible.length?<div className="application-groups">{visible.map((group,at)=>{
      const names=group.containers.map(containerName),shared=sharedRuntime(group.containers),runtime=groupRuntime(group),conflict=!!shared.conflict;
      const nasHeading=headingBefore(visible,at,ordered);
      const heading=group.kind!=='static'&&(at===0||engineLabel(groupRuntime(visible[at-1]))!==engineLabel(runtime));
      const chosen=group.kind==='static'?staticRoot===group.documentRoot:!isStatic&&names.length===selected.length&&names.every(name=>selected.includes(name));
      return <React.Fragment key={group.id}>{nasHeading&&<h3 className="nas-group-heading">{nasHeading}</h3>}{heading&&<h3 className="engine-heading">{engineLabel(runtime)}</h3>}<section className={'application-group'+(chosen?' chosen':'')} {...(conflict?{'data-conflict':''}:{})} aria-label={group.name}>
       <header><div><h4>{group.name}</h4><p>{group.kind==='static'?'Static nginx website · no downtime':group.kind==='network'?'Suggested app':group.compose?'Compose project':group.kind==='swarm'?'Swarm stack · this server only':'Single container · check whether it needs a database'} {group.kind!=='static'&&<span className="count">{group.kind==='network'?names.length+' containers on network '+group.name:names.length+' '+(names.length===1?'service':'services')}</span>}</p>{group.manager&&<p className="stack-manager"><Layers size={16} aria-hidden="true"/><span>Managed by {STACK_MANAGERS[group.manager]}</span></p>}{Object.hasOwn(MANAGER_LABELS,group.nasManager)&&<p className="stack-manager nas-manager"><Layers size={16} aria-hidden="true"/><span>{managerCaption(group.nasManager)}</span></p>}{group.containers.some(webUiText)&&<p className="t-caption nas-webui">Web page setting: {group.containers.map(webUiText).find(Boolean)}</p>}{!!group.covered?.length&&<p className="t-caption" role="note">{coveredCaption(group)}</p>}{!conflict&&!isRootful(runtime)&&<p className="runtime-note"><RuntimeBadge runtime={runtime}/></p>}</div><button type="button" aria-label={'Select app '+group.name} aria-pressed={chosen} disabled={conflict} onClick={()=>group.kind==='static'?selectStatic(group):selectNames(names,group.name)}>{chosen?'Selected':'Select app'}</button></header>
       {conflict&&<AlertPanel variant="error" title="One app, one engine">{oneEngineMessage(group.name)}</AlertPanel>}
       <p className="site-services">{group.kind==='static'?group.documentRoot:group.containers.map(container=>container.service||containerName(container)).join(', ')}</p>
       {group.kind!=='static'&&<details className="site-service-review"><summary>Review services in {group.name}</summary><div className="container-list">{group.containers.map(container=>{const name=containerName(container);return <label className="container-option" key={name}><input type="checkbox" aria-label={'Include '+name} checked={selected.includes(name)} disabled={!selected.includes(name)&&selected.length>=30} onChange={event=>toggleGrouped(name,event.target.checked)}/><div><b>{container.service||name}</b><small>{name} / {container.image||container.Config?.Image||'Image unavailable'}</small></div><span className="container-state">{containerStatus(container)}</span></label>;})}</div></details>}
      </section></React.Fragment>;
     })}</div>:<p role="status">No apps match this search.</p>}</Paginated>
     <div className="selection-summary" role="status"><b>{hasSelection?settings.name||primary:'No app selected'}</b><span>{isStatic?staticRoot:selected.length?selected.length+' services included: '+selected.join(', '):'Use Select app on one of the cards above.'}</span>{hasSelection&&<button type="button" onClick={()=>selectNames([])}>Clear selection</button>}</div>
     <details className="manual-container-picker"><summary>My app needs a custom selection</summary>
     <p>Select the app and its database or other services. Docker project labels suggest membership; check that shared services belong in this backup.</p>
     <Field label="Docker container (app)" value={primary} onChange={chooseContainer} options={[[ '', 'Choose a Docker container'],...freeContainers.map(container=>[containerName(container),containerName(container)+' · '+containerStatus(container)])]}/>
     {source&&<div className="hint"><b>{primary}</b><p>{source.image||source.Config?.Image||'Docker container'} · {containerStatus(source)}</p><p>{(source.mounts||source.Mounts)?.map(mount=>(mount.Type||mount.type)+': '+(mount.Destination||mount.destination)).join(' · ')||'Mounted data is inspected during backup preflight.'}</p></div>}
     {primary&&freeContainers.length>1&&<details open><summary>Review selected services ({selected.length}) and add or remove containers</summary><p>Include its database or other services only when they belong to the same app.</p><div className="container-list">{freeContainers.filter(container=>containerName(container)!==primary).map(container=>{const name=containerName(container);return <label className="container-option" key={name}><input type="checkbox" checked={additional.includes(name)} disabled={!additional.includes(name)&&selected.length>=30} onChange={event=>{setAdditional(previous=>event.target.checked?[...previous,name]:previous.filter(value=>value!==name));}}/><div><b>{name}</b><small>{container.image||container.Config?.Image} · {containerStatus(container)}</small></div></label>;})}</div></details>}
     </details>
    </>:hidden.length?<div role="status"><p><b>Everything on {serverName} is already backed up.</b></p><p>It belongs to {ownerNames(hiddenOwners(hidden))}. To change what an app includes, use Edit configuration on its card.</p></div>
    :<p role="status">No Docker containers found. Check the selected server, or create your app’s container and refresh.</p>}
   </>}
   {serverId&&!loading&&<button type="button" onClick={()=>setScan(value=>value+1)}>{error?'Retry container discovery':'Refresh containers'}</button>}
  </>}
  {recreate&&step==='recreate'&&<RunDefinition api={api} serverId={serverId} containers={selected} onSessionExpired={onSessionExpired}/>}
  {step==='details'&&<>
   <h3>Set up {settings.name||primary}</h3>
   {isStatic&&<p className="hint">Static website: {staticRoot}. DockNest copies and verifies the files while nginx keeps serving visitors. Restores use a separate private directory.</p>}
   <Field label="App name" name="name" value={settings.name} onChange={update} required maxLength={100}/>
   {!isStatic&&<Field label="Public website URL" type="url" value={publicUrl} onChange={event=>{publicEdited.current=true;setPublicUrl(event.target.value);if(!domainsEdited.current)setSettings(previous=>({...previous,domains:normalizeDomain(event.target.value)}));}} required help="Use a page that returns HTTP 200, such as your homepage or /login. This checks maintenance and recovery; keep the internal app health URL below."/>}
   <Field label="Application health URL" name="healthUrl" type="url" value={settings.healthUrl} onChange={update} required help="Use the URL that responds when this app is healthy, as reached from its source server."/>
   <p className="hint">{isStatic?'The website address is filled in from nginx. Confirm that it loads normally.':'Published web ports fill in the health URL when available. Confirm this URL belongs to the selected app; without a detected web port, enter its health endpoint.'}</p>
   <section className="site-files" aria-label="Backup configuration files"><h4>Configuration files to include</h4>
    {!!temporaryFolders.length&&<div className="hint"><h4>Temporary RAM folders</h4><p>{temporaryFolders.map(item=>item.container+': '+item.destination).join(' | ')}</p><p>Docker empties these folders whenever the container restarts, so there is nothing in them to back up. A restore recreates them empty with their original size and permissions. Keep app files and database data in persistent mounts.</p></div>}
    {detected.manager&&<p className="hint">Managed by {STACK_MANAGERS[detected.manager]}. DockNest reads this stack's Compose file from {STACK_MANAGERS[detected.manager]}'s stacks folder on the server and never changes {STACK_MANAGERS[detected.manager]}.</p>}
    {detected.compose&&<p>{detected.composeFiles.length?'Detected Compose files are filled in below. Review them and any environment files before saving.':'This app uses Compose. Select its project file so DockNest can recreate it.'}</p>}
    <Field label="Compose project files (one absolute path per line)" aria-label="Compose project files (one absolute path per line)" name="composeFiles" multiline value={settings.composeFiles} onChange={update} required={detected.compose} help="Project definitions needed to recreate this app."/>
    {allowFileBrowsing&&detected.compose&&<div className="link-row"><button type="button" className="link-action" onClick={()=>setBrowser('composeFiles')}>Browse Compose files</button></div>}
    <Field label="Environment and other configuration files (one absolute path per line)" aria-label="Environment and other configuration files (one absolute path per line)" name="configFiles" multiline value={settings.configFiles} onChange={update} help="Include .env and other files needed by your project. File contents stay off this screen."/>
    {allowFileBrowsing&&detected.compose&&<div className="link-row"><button type="button" className="link-action" onClick={()=>setBrowser('configFiles')}>Browse configuration files</button></div>}
    {browser&&<ConfigurationFiles key={serverId+selected.join(',')+browser} api={api} serverId={serverId} containers={selected} directory={detected.directory} onSessionExpired={onSessionExpired} onClose={()=>setBrowser('')} onChoose={path=>{filesEdited.current[browser]=true;setSettings(previous=>({...previous,[browser]:[...new Set([...previous[browser].split('\n').filter(Boolean),path])].join('\n'),externalReferencesConfirmed:false}));setBrowser('');}}/>}
   </section>
   {!isStatic&&<FolderList status={folderList.status} error={folderList.error} onRetry={folderList.retry} rows={folderItems} orphans={orphanedChoices(folderList.folders,savedChoices,removedChoices)} hasSaved={savedChoices.length>0} choose={chooseFolder} remove={source=>setRemovedChoices(previous=>[...previous,source])} focus={focusFolders&&!loading}/>}
   <Field label="Backup delivery" name="deliveryMode" value={settings.deliveryMode} onChange={update} options={[['staged','Create a temporary copy, then upload'],['direct','Stream directly to backup storage']]} help={settings.deliveryMode==='direct'?(isStatic?'Streams compressed, encrypted data without a full temporary copy. Website files must remain unchanged during capture.':'Saves source disk space. Services stay in maintenance during verification and transfer; slow storage can extend downtime. Small recovery journals and Docker snapshots still use local space.'):'Creates temporary archives on the source server. Docker services restart before compression and upload; enough local space is required.'}/>
   <details open={savedServices.some(service=>service.sqliteFiles?.length||service.stopExitCodeConfirmed)||undefined}><summary>Advanced backup settings</summary>
    <Field label="Domains (comma separated)" name="domains" value={settings.domains} onChange={update} onBlur={()=>setSettings(previous=>({...previous,domains:previous.domains.split(',').map(normalizeDomain).filter(Boolean).join(', ')}))} help="Enter www.blog.example.invalid or paste https://www.blog.example.invalid. Separate multiple domains with commas. Used for the maintenance page."/>
    {!isStatic&&<><Field label="Shutdown profile" name="shutdownProfile" value={settings.shutdownProfile} onChange={update} options={[[ 'generic','Generic services'],['postgres','PostgreSQL'],['mysql','MySQL']]} help="Generic requires you to verify clean shutdown in the next step. Choose a database profile only when it matches this app's database."/>
    <label className="check"><input type="checkbox" name="probeOrigin" checked={!!settings.probeOrigin} onChange={update}/> Check the website through this server's local proxy</label><p className="hint">Use when a CDN blocks automated probes. Keeps the website hostname and verifies its HTTPS certificate, while connecting to 127.0.0.1 on the source server. Verify CDN behavior separately.</p></>}
    <Field label="Staging directory" name="stagingRoot" value={settings.stagingRoot} onChange={update} required help="Local capture and recovery directory. Direct delivery keeps only small journals here. Permanent backups use the selected storage destination."/>
    {!isStatic&&<DatabasesBlock databases={databases} engines={engines} on={onlineDumps} setOn={setOnlineDumps} incremental={initialSite?.incremental?.enabled===true} site={initialSite} api={api} onSessionExpired={onSessionExpired}/>}
    {!isStatic&&<SqliteFiles services={savedServices.filter(service=>selected.includes(service.container))} texts={sqliteText} setTexts={setSqliteText} split={sqliteSplit} setSplit={setSqliteSplit} adding={sqliteAdding} setAdding={setSqliteAdding}/>}
    {stopCodeContainers.length>0&&<p className="hint" id="stop-exit-code-help">Expected exit code on stop: accepted only after a normal stop, such as 2 for Portainer. A timeout kill or out-of-memory always fails the backup. Leave empty if the app stops with code 0.</p>}
    {stopCodeContainers.map(name=><Field key={name} label={'Expected exit code on stop'+(stopCodeContainers.length>1?' ('+name+')':'')} name={'stopExitCode-'+name} type="number" inputMode="numeric" aria-describedby="stop-exit-code-help" value={stopText[name]??''} onChange={event=>setStopText(previous=>({...previous,[name]:event.target.value}))} error={stopExitCodeProblem(stopText[name])}/>)}
   </details>
  </>}
  {step==='plan'&&policy&&<>
   <h3>Backup plan</h3>
   <ScheduleChoice id="wiz" api={api} value={policy} onChange={setPolicy} canChooseType={canChooseType} fullOnly={isStatic} disabled={busy} nextFull onChangeDefaults={canChooseType?()=>setEditDefaults(true):undefined}/>
   {editDefaults&&<BackupDefaultsDialog api={api} saved={defaults} onClose={()=>setEditDefaults(false)} onSaved={next=>{setDefaults(next);setPolicy(previous=>withDefaults(previous,next));}}/>}
  </>}
  {step==='review'&&<>
   <h3>Review your app</h3>
   {!!leftOut.length&&<div className="hint"><strong>Left out of backups</strong><ul>{leftOut.map(item=><li key={item.path}><bdi>{item.path}</bdi>: {item.text}</li>)}</ul></div>}
   {confirmParts&&<label className="check"><input type="checkbox" checked={partsConfirmed} onChange={event=>setPartsConfirmed(event.target.checked)} required/> The parts inside folders in this list are not in the backup. I recover them separately.</label>}
   <dl className="setup-review"><dt>App</dt><dd>{settings.name}</dd><dt>Server</dt><dd>{serverName}</dd><dt>{isStatic?'Website files':'Containers'}</dt><dd>{isStatic?staticRoot:selected.join(', ')}</dd><dt>Health check</dt><dd>{settings.healthUrl}</dd><dt>Backup delivery</dt><dd>{settings.deliveryMode==='direct'?'Direct stream to backup storage':'Temporary copy, then upload'}</dd>{!isStatic&&<><dt>Compose files</dt><dd>{settings.composeFiles||'None selected'}</dd></>}{!isStatic&&(databases.length>0||onlineDumps)&&<><dt>Database backup</dt><dd>{reviewText(databases,onlineDumps)}</dd></>}{confirmedStops.length>0&&<><dt>Confirmed stop exit code</dt><dd>{confirmedStops.map(item=>stopCodeContainers.length>1?item.name+': '+item.code:item.code).join(', ')}</dd></>}<dt>Other configuration</dt><dd>{settings.configFiles||'None selected'}</dd></dl>
   {!initialSite&&chosen&&<section className="wizard-schedule wizard-plan" aria-labelledby="wiz-plan-title"><div className="bd-row"><span id="wiz-plan-title" className="sb-switch-label">Backup plan</span><button type="button" className="text-link" onClick={()=>setStep('plan')}>Edit</button></div><PlanFacts type={chosen.type} form={chosen.forms[chosen.type]} plan={chosen}/></section>}
   <label className="check"><input type="checkbox" name="externalReferencesConfirmed" checked={settings.externalReferencesConfirmed} onChange={update} required/> I reviewed external dependencies and included the configuration files and secrets needed to recreate this app.</label>
   {!isStatic&&<label className="check"><input type="checkbox" name="cleanShutdownConfirmed" checked={settings.cleanShutdownConfirmed} onChange={update} required={settings.shutdownProfile==='generic'}/> I verified that a normal stop cleanly closes the application and database writers (required for Generic).</label>}
   <label className="check"><input type="checkbox" name="exclusiveSourcesConfirmed" checked={settings.exclusiveSourcesConfirmed} onChange={update} required/> {isStatic?'No deployment or process will change these website files during capture.':'No containers or processes outside this app write to its mounted data.'}</label>
   {!isStatic&&!initialSite&&canSetUpMaintenance&&<label className="check"><input type="checkbox" checked={autoMaintenance} onChange={event=>setAutoMaintenance(event.target.checked)}/> Show a maintenance page during backups. DockNest adds it to this app's nginx, tests it and undoes the change if anything fails.</label>}
   <p className="hint">{isStatic?'Saving does not start a backup. Connect storage, then use Check readiness. Static backups keep your website online and verify the captured files.':'Saving does not start a backup. Connect storage, then use Check readiness. '+(settings.deliveryMode==='direct'?'Direct capture keeps selected services stopped through verification and transfer.':'Selected services stop during the local copy and restart before upload.')}</p>
  </>}
  {error&&<AlertPanel variant="error" title={TRUENAS_OLD.test(error)?'This TrueNAS version is not supported':'The app could not be saved'}>{error}</AlertPanel>}
  {holding&&step==='review'&&<>
   <AlertPanel variant="warning" title="The server cannot be reached">The maintenance page may still be showing{initialSite.config.domains?.[0]?<> at <bdi dir="ltr">{initialSite.config.domains[0]}</bdi></>:null}. DockNest cannot take it down after the app moves.</AlertPanel>
   <label className="checkbox"><input type="checkbox" checked={pageAccepted} onChange={event=>setPageAccepted(event.target.checked)}/>I understand the page may still be there</label>
  </>}
  <div className="modal-foot"><button type="button" className="link-action" onClick={onCancel} disabled={busy}>Cancel</button>{step!==order[0]&&<button type="button" className="link-action" disabled={busy} onClick={()=>{setStep(value=>order[Math.max(0,order.indexOf(value)-1)]);setError('');}}>Back</button>}{onRecovery&&step==='review'?<button type="button" className="primary" onClick={onRecovery}>Review recovery</button>:<button className="primary" disabled={busy||loading||holding&&step==='review'&&!pageAccepted||!hasSelection||(step==='select'&&!!error)}>{busy?'Saving app…':step==='review'?(initialSite?'Save configuration':'Add app'):'Continue'}</button>}</div>
 </form>;
}
