import React,{useEffect,useRef,useState} from 'react';
import {IconServer,IconBox,IconDatabaseExport,IconWorld,IconChevronLeft,IconChevronRight,IconAlertTriangle} from '@tabler/icons-react';
import {Folders,X} from '../../icons.jsx';
import {IconButton} from '../../system.jsx';
import {Search} from '../Panels.jsx';
import {search,SHOWN} from './find-model.js';
import './find.css';

const ICON={app:IconBox,server:IconServer,storage:IconDatabaseExport,domain:IconWorld,group:Folders};
const Card=({item,children})=><div className="map-find-shown" role="status"><b className="map-name" dir="auto">{item.name}</b><span className="map-caption" dir="auto">{item.line}</span>{children}</div>;
const escapes=onEscape=>e=>{if(e.key==='Escape'&&!e.defaultPrevented&&!e.nativeEvent.isComposing){e.preventDefault();e.stopPropagation();onEscape()}};

export function FindField({index,query,onQuery,onPick,onEscape,shown,clearable,note,inputRef,aside}){
 const [active,setActive]=useState(0),list=useRef(null);
 const found=shown?[]:search(index,query),rows=found.slice(0,SHOWN),at=Math.min(active,rows.length-1),text=query.trim();
 useEffect(()=>{list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest'})},[at,query]);
 const change=value=>{setActive(0);onQuery(value)};
 const key=e=>{
  if(e.nativeEvent.isComposing)return;
  if(e.key==='ArrowDown'){e.preventDefault();setActive(Math.min(at+1,rows.length-1))}
  else if(e.key==='ArrowUp'){e.preventDefault();setActive(Math.max(at-1,0))}
  else if(e.key==='Enter'&&rows[at]){e.preventDefault();onPick(rows[at],true)}
  else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();if(query&&!shown)change('');else if(onEscape)onEscape();else change('')}
 };
 const field=<Search value={query} onChange={change} label="Find on the map" onClear={clearable&&query?()=>change(''):undefined} input={{ref:inputRef,type:'text',role:'combobox','aria-expanded':rows.length>0,'aria-controls':rows.length?'map-find-list':undefined,'aria-activedescendant':rows.length?'map-find-'+at:undefined,'aria-autocomplete':'list',autoComplete:'off',spellCheck:false,onKeyDown:key,placeholder:'Find on the map',dir:'auto'}}/>;
 return <>
  {aside?<div className="map-find-head">{field}{aside}</div>:field}
  {!shown&&<>
   {!text&&aside&&<p className="map-caption map-find-note" role="status">Type a name.</p>}
   {text&&!found.length&&<p className="map-caption map-find-note" role="status">Nothing on the map matches "<bdi>{text}</bdi>".</p>}
   {rows.length>0&&<><span className="sr-only" role="status">{found.length===1?'1 match':found.length+' matches'}</span><ul ref={list} className="map-find-list" role="listbox" id="map-find-list" aria-label="Matches">{rows.map((item,i)=>{const I=ICON[item.type];return <li key={item.key} id={'map-find-'+i} role="option" aria-selected={i===at} onPointerMove={()=>setActive(i)} onPointerDown={e=>e.preventDefault()} onClick={()=>onPick(item,false)}><I size={18} stroke={1.75} aria-hidden="true"/><span><b className="map-name" dir="auto">{item.name}</b><span className="map-caption" dir="auto">{item.line}</span></span></li>})}</ul></>}
   {found.length>SHOWN&&<p className="map-caption map-find-note">{found.length-SHOWN} more. Type more to narrow it down.</p>}
   {note&&<p className="map-caption map-find-note">{note}</p>}
  </>}
 </>;
}

const Actions=({item,onDetails,onDone,doneRef})=><div className="map-find-actions">{item.type!=='group'&&<button type="button" onClick={onDetails}>Open details</button>}<button type="button" ref={doneRef} className="primary" onClick={onDone}>Done</button></div>;

export function FindBox({index,query,shown,changes,note,onQuery,onPick,onDetails,onClose,boxRef,inputRef}){
 useEffect(()=>{inputRef.current?.focus()},[inputRef]);
 return <div ref={boxRef} className="map-find" role="search" onKeyDown={escapes(onClose)}>
  <FindField index={index} query={query} shown={shown} note={note} inputRef={inputRef} onQuery={onQuery} onPick={onPick} onEscape={onClose} aside={<IconButton label="Close" icon={X} onClick={onClose}/>}/>
  {shown&&<><Card item={shown}>{changes.map(c=><span key={c} dir="auto">{c}</span>)}</Card><Actions item={shown} onDetails={onDetails} onDone={onClose}/></>}
 </div>;
}

export function AttentionStep({item,at,total,reasons,changes,onStep,onDetails,onDone,boxRef}){
 const previous=useRef(null),next=useRef(null),done=useRef(null);
 useEffect(()=>{(next.current&&!next.current.disabled?next.current:done.current)?.focus()},[]);
 useEffect(()=>{if(!document.activeElement?.disabled)return;const other=[next.current,previous.current,done.current].find(b=>b&&!b.disabled);other?.focus()},[at]);
 return <div ref={boxRef} className="map-find" role="group" aria-label="Needs attention" onKeyDown={escapes(onDone)}>
  <div className="map-find-step"><IconButton ref={previous} label="Previous" icon={IconChevronLeft} disabled={at===0} onClick={()=>onStep(at-1)}/><span role="status">{at+1} of {total}</span><IconButton ref={next} label="Next" icon={IconChevronRight} disabled={at===total-1} onClick={()=>onStep(at+1)}/></div>
  <Card item={item}>{reasons.length?reasons.map(r=><span key={r} className="map-find-reason">{r}</span>):<span className="map-caption">No longer needs attention.</span>}{changes.map(c=><span key={c} className="map-caption" dir="auto">{c}</span>)}</Card>
  <Actions item={item} doneRef={done} onDetails={onDetails} onDone={onDone}/>
 </div>;
}

export const AttentionButton=({total,className,brief,...rest})=>{const words=total===1?' needs attention':' need attention';return <button type="button" className={className} title={total+words} {...rest}><IconAlertTriangle size={16} stroke={1.75} aria-hidden="true"/><span>{total}<span className={brief?'map-tb-attention-words':undefined}>{words}</span></span></button>};

export function AttentionList({items,onOpen}){
 return <ul className="map-find-list map-find-attention" id="map-find-attention" aria-label="Needs attention">{items.map(item=><li key={item.type+item.id}><button type="button" onClick={e=>onOpen(item,e.currentTarget)}><IconAlertTriangle size={18} stroke={1.75} aria-hidden="true"/><span><b className="map-name" dir="auto">{item.name}</b><span className="map-caption" dir="auto">{item.line}</span><span className="map-find-reason">{item.reasons.join(', ')}</span></span></button></li>)}</ul>;
}
