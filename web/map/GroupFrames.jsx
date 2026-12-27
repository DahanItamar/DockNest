import React,{useState} from 'react';
import {Folders,Pencil,ArrowsMinimize,ArrowsMaximize,ChevronDown,ChevronRight,Trash,AlertTriangle,CheckCircle2,Filter,X} from '../icons.jsx';
import {OverflowMenu} from '../system.jsx';
import {Sheet} from './MoveFlow.jsx';
import {count} from '../plural.js';
import {cleanName,sameName,ALL,NONE,MAX_NAME,MAX_GROUPS} from './map-groups.js';

export function GroupFrames({frames,dimmed,collapsedIds,canEdit,onRename,onToggle,onRemove}){
 return frames.map(f=>{
  const items=[
   ...(canEdit?[{label:'Rename group',icon:Pencil,onSelect:()=>onRename(f.id)}]:[]),
   {label:collapsedIds.includes(f.id)?'Expand group':'Collapse group',icon:collapsedIds.includes(f.id)?ArrowsMaximize:ArrowsMinimize,onSelect:()=>onToggle(f.id)},
   ...(canEdit?[{label:'Remove group',icon:Trash,onSelect:()=>onRemove(f.id)}]:[])
  ];
  return <div key={f.id+'|'+(f.serverId||'')} role="group" aria-label={`Group ${f.name}, ${count(f.count,'app')}`} className={'map-gframe'+(dimmed(f.id)?' dim':'')} style={{left:f.x,top:f.y,width:f.w,height:f.h}}>
   <div className="map-gtitle" onPointerDown={e=>e.stopPropagation()} onPointerUp={e=>e.stopPropagation()}>
    <Folders size={14} stroke={1.75} aria-hidden="true"/><span className="map-gname" dir="auto" title={f.name}>{f.name}</span><span className="map-caption">{count(f.count,'app')}</span>
    <OverflowMenu floating label={'Group menu for '+f.name} items={items} note={canEdit?'Removing a group never removes its apps.':undefined}/>
   </div>
  </div>;
 });
}

export function CollapsedGroup({node,rect,warn,dimmed,picked,className,onOpen,hov,style}){
 const label=`${node.name}, ${count(node.memberIds.length,'app')}, collapsed.${warn?' At least one app needs attention.':''} Press Enter to expand.`;
 return <article {...hov} data-node={'site:'+node.id} tabIndex={0} aria-label={label} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();e.stopPropagation();onOpen(e.currentTarget)}}} className={'map-site map-gcollapsed'+className+(dimmed?' dim':'')+(picked?' picked':'')} style={style} title={node.name}>
  <Folders size={32} stroke={1.5} aria-hidden="true"/>
  <span className="map-gcount" aria-hidden="true">{node.memberIds.length}</span>
  {warn?<AlertTriangle className="map-badge warn" size={16} stroke={2} aria-hidden="true"/>:<CheckCircle2 className="map-badge ok" size={16} stroke={2} aria-hidden="true"/>}
  <span className="map-label"><b className="map-name" dir="auto">{node.name}</b><span className={'map-caption'+(warn?' warn':'')}>{count(node.memberIds.length,'app')}, collapsed</span></span>
 </article>;
}

export function GroupFilter({groups,value,onChange}){
 return <label className="map-gfilter"><Filter size={16} stroke={1.75} aria-hidden="true"/><span className="sr-only">Show group</span>
  <select value={value} onChange={e=>onChange(e.target.value)} aria-label="Show group"><option value={ALL}>All groups</option>{groups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}<option value={NONE}>Not in a group</option></select></label>;
}

export function SelectionBar({total,onGroup,onClear}){
 if(!total)return <div className="map-selbar" role="status"><span>Click or tap apps to pick them, then choose Group them.</span><span className="map-selbar-actions"><button type="button" className="link-action" onClick={onClear}>Cancel</button></span></div>;
 return <div className="map-selbar" role="status"><span>{count(total,'app')} selected</span><span className="map-selbar-actions"><button type="button" className="primary" onClick={onGroup}><Folders size={16} stroke={1.75} aria-hidden="true"/>Group them</button><button type="button" className="link-action" onClick={onClear}>Clear selection</button></span></div>;
}

export function GroupDialog({mode,groups,group,apps,onCancel,onSave}){
 const [name,setName]=useState(group?group.name:''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const clean=cleanName(name),taken=groups.some(g=>g.id!==group?.id&&sameName(g.name,clean)),full=mode==='create'&&groups.length>=MAX_GROUPS;
 const problem=!clean?`Use 1 to ${MAX_NAME} characters for the group name.`:taken?'A group with that name already exists.':full?`You can have up to ${MAX_GROUPS} groups.`:'';
 async function save(e){
  e?.preventDefault();if(problem||busy)return;
  setBusy(true);setError('');
  try{await onSave(clean)}catch(err){setError(err.message||'The group could not be saved.');setBusy(false)}
 }
 return <Sheet className="map-fit" focusFirst="#map-group-form input" title={mode==='create'?'New group':'Rename group'} labelId="map-group-title" onClose={busy?undefined:onCancel} actions={<><button type="button" disabled={busy} onClick={onCancel}>Cancel</button><button type="submit" form="map-group-form" className="primary" disabled={!!problem||busy}>{mode==='create'?'Create group':'Save name'}</button></>}>
  <form id="map-group-form" onSubmit={save} className="map-gform">
   {apps?.length>0&&<p className="map-caption">{count(apps.length,'app')}: {apps.join(', ')}</p>}
   <label className="map-field">Group name<input type="text" dir="auto" value={name} maxLength={MAX_NAME} autoComplete="off" onChange={e=>setName(e.target.value)} aria-invalid={!!(name&&problem)} aria-describedby="map-group-hint"/></label>
   <p id="map-group-hint" className={'map-caption'+(name&&problem?' warn':'')}>{name&&problem?problem:'A group only tidies the map. It does not change backups, schedules or how the apps run.'}</p>
   {error&&<p className="map-caption warn" role="alert">{error}</p>}
  </form>
 </Sheet>;
}

export function GroupField({groups,current,onPick,onNew,busy,error,waiting}){
 return <><label className="map-field map-gfield">Group<select value={current||''} disabled={busy||waiting} onChange={e=>e.target.value==='__new'?onNew():onPick(e.target.value||null)}><option value="">{waiting?'Not known':'Not in a group'}</option>{groups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}<option value={'__new'} disabled={groups.length>=MAX_GROUPS}>New group…</option></select><span className="map-caption">{waiting?'Groups are not loaded, so the group cannot be shown or changed.':'A group only tidies the map.'}</span></label>{error&&<p className="map-caption warn" role="alert">{error}</p>}</>;
}

export function ListGroupHead({group,total,warn,collapsed,onToggle}){
 if(!group)return <li className="map-list-sub"><span className="map-list-sub-plain"><span className="map-gname">Not in a group</span><span className="map-caption">{count(total,'app')}</span></span></li>;
 const Chevron=collapsed?ChevronRight:ChevronDown;
 return <li className="map-list-sub" data-group={group.id}><button type="button" aria-expanded={!collapsed} aria-label={warn?`${group.name}, ${count(total,'app')}, collapsed. At least one app needs attention.`:undefined} onClick={onToggle}><Chevron size={16} stroke={1.75} aria-hidden="true"/><Folders size={16} stroke={1.75} aria-hidden="true"/><span className="map-gname" dir="auto">{group.name}</span>{warn?<span className="map-caption warn"><AlertTriangle size={14} stroke={2} aria-hidden="true"/>{count(total,'app')}, collapsed</span>:<span className="map-caption">{count(total,'app')}</span>}</button></li>;
}

export const GroupUndo=({undone,onUndo,onDismiss})=>undone&&<div className="map-undo" role="status"><span>{undone.name} is removed. Its apps are untouched.</span><span className="map-undo-actions"><button type="button" onClick={onUndo}>Undo</button><button type="button" className="icon-button small" aria-label="Dismiss" onClick={onDismiss}><X size={16} stroke={1.75} aria-hidden="true"/></button></span></div>;
