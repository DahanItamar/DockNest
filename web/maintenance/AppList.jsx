import React,{useState} from 'react';
import {Search,Wrench,AlertTriangle,InfoCircle,Minus,CheckCircle2,ChevronRight} from '../icons.jsx';
import {GROUPS,plural} from './model.js';

const FILTERS=[['all','All',()=>true],['on','On',row=>row.group==='on'],['ready','Ready',row=>row.group==='ready'],['fix','To fix',row=>row.group==='attention'||row.group==='setup']];
const PAGE=50;
function mark({group,label}){
 if(label.state==='failed')return ['bad',AlertTriangle];
 if(label.state==='needs-review')return ['warn',AlertTriangle];
 if(group==='on')return ['on',Wrench];
 if(label.state==='pending')return ['warn',InfoCircle];
 if(group==='ready')return ['good',CheckCircle2];
 return ['muted',Minus];
}
export function AppList({entries,current,onPick}){
 const [query,setQuery]=useState(''),[filter,setFilter]=useState('all'),[more,setMore]=useState({});
 const wanted=FILTERS.find(([key])=>key===filter)[2],needle=query.trim().toLowerCase();
 const shown=entries.filter(entry=>wanted(entry.row)&&(entry.name+' '+entry.domain).toLowerCase().includes(needle));
 const groups=GROUPS.map(([key,title])=>{const all=shown.filter(entry=>entry.row.group===key);return {key,title,total:all.length,list:all.slice(0,PAGE+(more[key]??0))}}).filter(group=>group.total);
 const tabbable=groups.flatMap(group=>group.list).find(entry=>entry.siteId===current)?.siteId??groups[0]?.list[0].siteId;
 const move=event=>{
  if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
  event.preventDefault();
  const options=[...event.currentTarget.querySelectorAll('[role=option]')],at=options.indexOf(document.activeElement);
  const next=options[event.key==='Home'?0:event.key==='End'?options.length-1:Math.max(0,Math.min(options.length-1,at+(event.key==='ArrowDown'?1:-1)))];
  next?.focus();next?.click();
 };
 return <aside className="mt-list">
  <label className="mt-search"><Search size={16} aria-hidden="true"/><input type="search" aria-label="Find an app" placeholder={`Find among ${plural(entries.length,'app','apps')}`} value={query} onChange={event=>setQuery(event.target.value)}/></label>
  <div className="mt-filters" role="group" aria-label="Show">{FILTERS.map(([key,title,match])=><button type="button" key={key} aria-pressed={filter===key} onClick={()=>setFilter(key)}>{title}<span>{entries.filter(entry=>match(entry.row)).length}</span></button>)}</div>
  {groups.length?<div className="mt-options" role="listbox" aria-label="Apps" onKeyDown={move}>{groups.map(group=><div role="group" aria-label={group.title} key={group.key}>
    <h3 aria-hidden="true">{group.title}<span>{group.total}</span></h3>
    {group.list.map(entry=>{const [tone,Icon]=mark(entry.row);return <button type="button" role="option" aria-selected={entry.siteId===current} tabIndex={entry.siteId===tabbable?0:-1} key={entry.siteId} onClick={()=>onPick(entry.siteId)}>
     <span className={'mt-dot mt-'+tone} aria-hidden="true"><Icon size={16}/></span>
     <span className="mt-option-text"><b dir="auto">{entry.name}</b><small>{group.key==='ready'||group.key==='none'?<bdi dir="ltr">{entry.domain}</bdi>:entry.row.label.text}</small></span>
     <ChevronRight size={16} aria-hidden="true"/></button>})}
    {group.total>group.list.length&&<button type="button" className="link-action mt-showmore" onClick={()=>setMore(before=>({...before,[group.key]:(before[group.key]??0)+PAGE}))}>Show {PAGE} more</button>}
   </div>)}</div>
  :<div className="mt-nomatch" role="status"><b>No app matches</b><small>{needle?<>Nothing is called “<bdi>{query}</bdi>”.</>:'No app is in this group.'}</small><button type="button" className="link-action" onClick={()=>{setQuery('');setFilter('all')}}>Show all apps</button></div>}
 </aside>;
}
