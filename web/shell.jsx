import React,{useEffect,useRef,useState} from 'react';
import {IconMap2,IconX,IconLogout,IconDatabase,IconPlugConnected,IconBook2,IconUsers,IconBell} from '@tabler/icons-react';
import {Brand,BrandIcon,ThemeToggle,ThemePreferences,useTheme} from './brand.jsx';
import './shell.css';
import {CompactStorage} from './sidebar-storage.jsx';
import {ReportProblem} from './report/ReportProblem.jsx';
import {buildBugReport} from './report/builders.js';
import {NotificationBell} from './notifications/NotificationBell.jsx';
import {NasSupportSettings} from './nas/NasSupportSettings.jsx';
import {BackupDefaultsSettings} from './backup-defaults.jsx';
import './nas/nas.css';

function MenuSymbol({open}){
 return <svg className={'menu-symbol'+(open?' open':'')} width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><line className="menu-bar menu-bar-top" x1="4" y1="12" x2="20" y2="12"/><line className="menu-bar menu-bar-middle" x1="4" y1="12" x2="20" y2="12"/><line className="menu-bar menu-bar-bottom" x1="4" y1="12" x2="20" y2="12"/></svg>;
}
export function BerryShell({route,navigate,routes,user,active,storage,bytes,onLogout,onRefresh,updateCount=0,api,notifications=null,onNotificationItem,onNotificationsChanged,children}){
 const {bindUser}=useTheme();
 useEffect(()=>{bindUser(user?.id);return()=>bindUser(null)},[user?.id]);
 const [collapsed,setCollapsed]=useState(()=>localStorage.getItem('docknest-sidebar')==='collapsed'),[mobile,setMobile]=useState(false),[customizer,setCustomizer]=useState(false);
 const drawer=useRef(null),label=user?.name||user?.email||'Administrator';
 useEffect(()=>{localStorage.setItem('docknest-sidebar',collapsed?'collapsed':'expanded')},[collapsed]);
 useEffect(()=>{if(customizer)drawer.current?.showModal();else drawer.current?.close()},[customizer]);
 const [release,setRelease]=useState(null);
 useEffect(()=>{if(customizer&&!release)fetch('/api/version').then(r=>r.ok?r.json():null).then(setRelease,()=>{})},[customizer]);
 useEffect(()=>{const close=e=>{if(e.key==='Escape')setMobile(false)};addEventListener('keydown',close);return()=>removeEventListener('keydown',close)},[]);
 function go(next){navigate(next);setMobile(false)}
 const percent=storage?.total?Math.min(100,Math.round((storage.used||0)/storage.total*100)):0;
 return <div className={'berry-shell '+(collapsed?'collapsed ':'')+(mobile?'mobile-open':'')}>
  <header className="berry-header">
   <button className="brand brand-button" aria-label="DockNest home, Backup & Restore for Self-Hosted Apps" onClick={()=>go('Overview')}><Brand/></button>
   <button className="berry-menu berry-mobile-menu menu-control" aria-label="Open navigation" aria-expanded={mobile} onClick={()=>setMobile(!mobile)}><MenuSymbol open={mobile}/></button>
   <div className="berry-header-tools"><ThemeToggle/><button className="icon" aria-label="Refresh dashboard" onClick={onRefresh}><BrandIcon name="refresh" size={20}/></button><NotificationBell summary={notifications} active={active} onOpenItem={async item=>{if(!item.read)await api('/notifications/read',{ids:[item.id]}).catch(()=>{});onNotificationItem?.(item);onNotificationsChanged?.()}} onMarkAllRead={async()=>{await api('/notifications/read-all',{}).catch(()=>{});onNotificationsChanged?.()}} onOpenCenter={()=>go('Notifications')} onOpenJobs={()=>go('Jobs')}/><button className="berry-profile" aria-label="Open account preferences" title={label} onClick={()=>setCustomizer(true)}><span className="avatar">{label[0].toUpperCase()}</span></button><button className="icon berry-logout" aria-label="Sign out" onClick={onLogout}><IconLogout size={20}/></button></div>
  </header>
  {mobile&&<button className="berry-nav-backdrop" aria-hidden="true" tabIndex={-1} onClick={()=>setMobile(false)}/>}
  <aside className="berry-sidebar" aria-label="Primary navigation">
   <nav aria-label="Main navigation">{[['Dashboard',['Overview']],['Infrastructure',['Map','Servers','Apps & Schedules','Backups']],['Operations',['Jobs','Notifications','Maintenance','Audit','Clients']],['Administration',['Storage','Self Backup','Recovery Guide','Access','Connections','Update Center']]].map(([group,names])=>{
    const items=routes.filter(([name])=>names.includes(name));return items.length?<div className="berry-nav-group" key={group}><h2>{group}</h2>{group==='Dashboard'&&<button className="berry-nav-toggle menu-control" aria-label={(innerWidth<900?mobile:!collapsed)?'Collapse menu':'Expand menu'} title={collapsed?'Expand navigation':'Collapse navigation'} aria-expanded={innerWidth<900?mobile:!collapsed} onClick={()=>{if(innerWidth<900)setMobile(false);else setCollapsed(!collapsed)}}><MenuSymbol open={innerWidth<900?mobile:!collapsed}/><span>Collapse menu</span></button>}{items.map(([name])=><button key={name} aria-label={name==='Overview'?'Dashboard':name==='Notifications'&&notifications?.unread>0?`Notifications, ${notifications.unread} unread`:name==='Update Center'&&updateCount>0?`Update Center, ${updateCount} update${updateCount===1?'':'s'} available`:name} title={collapsed?name:undefined} aria-describedby={name==='Jobs'&&active.length>0?'nav-jobs-count':undefined} aria-current={route===name?'page':undefined} className={route===name?'selected':''} onClick={()=>go(name)}>{name==='Map'?<IconMap2 size={20} stroke={1.5} className="brand-icon" aria-hidden="true"/>:name==='Connections'?<IconPlugConnected size={20} stroke={1.5} className="brand-icon" aria-hidden="true"/>:name==='Recovery Guide'?<IconBook2 size={20} stroke={1.5} className="brand-icon" aria-hidden="true"/>:name==='Clients'?<IconUsers size={20} stroke={1.5} className="brand-icon" aria-hidden="true"/>:name==='Notifications'?<IconBell size={20} stroke={1.5} className="brand-icon" aria-hidden="true"/>:<BrandIcon name={{Overview:'overview',Servers:'server','Apps & Schedules':'sites',Backups:'backups',Jobs:'jobs',Maintenance:'maintenance',Audit:'audit',Storage:'storage','Self Backup':'backups',Access:'access','Update Center':'update'}[name]} size={20}/>}<span>{name==='Overview'?'Dashboard':name==='Apps & Schedules'?'Apps & Schedules':name}</span>{name==='Jobs'&&active.length>0&&<>{' '}<span className="count" aria-hidden="true">{active.length}</span><span hidden id="nav-jobs-count">{active.length} running or waiting</span></>}{name==='Notifications'&&(notifications?.unread||0)>0&&<>{' '}<span className="count" aria-hidden="true">{notifications.unread>9?'9+':notifications.unread}</span></>}{name==='Update Center'&&updateCount>0&&<>{' '}<span className="count" aria-hidden="true">{updateCount}</span></>}</button>)}</div>:null;
   })}</nav>
   <div className="berry-sidebar-storage"><div><span className="berry-storage-icon"><IconDatabase size={24}/></span><span><b>Backup storage</b>{storage?.name&&<small className="storage-name" title={storage.name}>{storage.name}</small>}<small>{bytes(storage?.used)}{storage?.total?' / '+bytes(storage.total):''}</small></span></div><p><span>{storage?.unavailable?(storage.problem==='not_responding'?'Destination not responding':'Destination unavailable'):storage?.total?'Capacity used':'Capacity not reported'}</span><b>{storage?.total?percent+'%':'\u2014'}</b></p><progress aria-label="Sidebar storage used" value={percent} max={100}/></div>
   <CompactStorage active={collapsed} storage={storage} bytes={bytes}/>
  </aside>
  <div className="workspace">{children}</div>
  <dialog className="berry-customizer" ref={drawer} aria-labelledby="customizer-title" onCancel={()=>setCustomizer(false)} onClick={e=>{if(e.target===drawer.current)setCustomizer(false)}}><header><h2 id="customizer-title">Settings</h2><button className="icon" aria-label="Close preferences" onClick={()=>setCustomizer(false)}><IconX size={20}/></button></header><section><h3>NAVIGATION</h3><button onClick={()=>setCollapsed(!collapsed)}>{collapsed?'Expand sidebar':'Collapse sidebar'}</button></section><section><ThemePreferences/></section>{user?.role==='admin'&&api&&<section><h3>BACKUP DEFAULTS</h3><BackupDefaultsSettings api={api}/></section>}{user?.role==='admin'&&api&&<section><h3>NAS SERVERS</h3><NasSupportSettings api={api}/></section>}<section><h3>ACCOUNT</h3><p>{label}</p><small>{user?.role==='admin'?'Administrator':'Operator'}</small><button onClick={onLogout}><IconLogout size={18}/> End session</button></section><section><h3>ABOUT</h3><p>DockNest {release?.version?'v'+release.version:'version unavailable'}</p><small>Licence: AGPL-3.0-only</small><p><a href="https://github.com/DahanItamar/DockNest/releases" target="_blank" rel="noopener noreferrer">Release notes and upgrades</a></p><div className="about-report"><div><b>Found something wrong?</b><small>Tell us on GitHub. A review opens first; only the DockNest version and the install mode are included.</small></div><ReportProblem audience="all" label="Report a bug" summary="Bug report" build={(facts)=>buildBugReport(facts)}/></div></section></dialog>
 </div>;
}
