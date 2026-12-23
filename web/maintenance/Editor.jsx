import React,{useEffect,useReducer,useState} from 'react';
import {ChevronLeft,Restore,Save,RefreshCw,PanelTop,Photo,Box,Type,Layers,Corner,HandClick,Sun,Moon} from '../icons.jsx';
import {AlertPanel,StatusLabel} from '../system.jsx';
import {CUSTOM_LIMITS} from '../../shared/maintenance-look.js';
import {plural} from './model.js';
import {draftReducer,emptyDraft,viewDraft} from './draft.js';
import {body,copyOf,editOfCustom,inHebrew,themeName,viewOfCustom} from './library.js';
import {Visitor} from './preview.jsx';
import {DEVICES,Segment} from './Segment.jsx';
import {EditorControls} from './EditorControls.jsx';

const GROUPS=[['layout','Layout',PanelTop],['background','Background',Photo],['card','Card',Box],['corners','Corners',Corner],['text','Text',Type],['blocks','Blocks',Layers],['button','Button',HandClick]];
export function Editor({start,shared,list,client,domainOf,narrow,onDirty,onBack,onSaved,onPublish}){
 const [stored,setStored]=useState(start),[state,dispatch]=useReducer(draftReducer,emptyDraft);
 const [group,setGroup]=useState('background'),[device,setDevice]=useState(narrow?'phone':'desktop'),[scheme,setScheme]=useState('light'),[language,setLanguage]=useState('en');
 const [published,setPublished]=useState(false),[justSaved,setJustSaved]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[conflict,setConflict]=useState(false);
 const key=stored.id??'new',{design:edit,dirty}=viewDraft(state,key,stored),unsaved=dirty||!stored.id||Boolean(stored.broken);
 useEffect(()=>{onDirty(dirty);return()=>onDirty(false)},[dirty]);
 const change=changes=>{setJustSaved(false);dispatch({type:'edit',key,saved:stored,changes})};
 const look=changes=>change({look:{...edit.look,...changes}});
 const attempt=async request=>{
  setBusy(true);setError('');
  try{await request()}
  catch(problem){if(problem.code==='DESIGN_CHANGED')setConflict(true);else{setError(problem.message);dispatch({type:'failed',fields:problem.data?.fields})}}
  setBusy(false);
 };
 const take=item=>{setConflict(false);setStored(editOfCustom(item));dispatch({type:'undo'});setJustSaved(true);setPublished(false)};
 const save=()=>attempt(async()=>{
  const {base,...fields}=body(edit);
  take(stored.id?await client.changeCustom(stored.id,{...fields,revision:stored.revision}):await client.addCustom({base,...fields}));
  await onSaved();
 });
 const reload=()=>attempt(async()=>{
  const current=(await client.custom()).designs.find(item=>item.id===stored.id);
  if(!current)throw new Error('This design no longer exists.');
  take(current);setJustSaved(false);await onSaved();
 });
 const saveCopy=()=>attempt(async()=>{take(await client.addCustom(copyOf(edit,list)));await onSaved()});
 const count=stored.apps.length,used=count?`Used by ${plural(count,'app','apps')}`:'Not used yet';
 const publishable=justSaved&&!dirty&&count>0&&!published;
 const view=viewOfCustom({...shared,mode:scheme},{base:edit.base,look:edit.look,picture:edit.look.background.type==='picture'?edit.picture:null});
 const shown=language==='he'?{...view,design:inHebrew(view.design)}:view,current=GROUPS.find(([id])=>id===group);
 const move=event=>{
  const step={ArrowDown:1,ArrowRight:1,ArrowUp:-1,ArrowLeft:-1}[event.key];
  if(!step)return;
  event.preventDefault();
  const tabs=[...event.currentTarget.querySelectorAll('[role=tab]')],next=tabs[(tabs.indexOf(document.activeElement)+step+tabs.length)%tabs.length];
  next.focus();next.click();
 };
 return <>
  <header className="panel mt-editbar"><button type="button" onClick={onBack}><ChevronLeft size={16} aria-hidden="true"/>Designs</button>
   <input aria-label="Design name" className="mt-name" dir="auto" value={edit.name} maxLength={CUSTOM_LIMITS.name} aria-invalid={state.errors.name?true:undefined} onChange={event=>change({name:event.target.value})}/>
   <div className="mt-savestate" role="status"><StatusLabel state={unsaved?'needs-review':publishable?'pending':'success'}>{unsaved?'Unsaved changes':publishable?`Saved. ${plural(count,'app still shows','apps still show')} the old page`:'Saved'}</StatusLabel><small>{publishable?'Publish to show visitors the change.':count?`${used}. Visitors see no change until you publish.`:used}</small></div>
   <button type="button" disabled={!dirty} onClick={()=>dispatch({type:'undo'})}><Restore size={16} aria-hidden="true"/>Undo changes</button>
   {publishable?<button type="button" className="primary mt-big" onClick={()=>attempt(async()=>{await onPublish(stored.apps);setPublished(true)})}><RefreshCw size={16} aria-hidden="true"/>Publish to {plural(count,'app','apps')}</button>
    :<button type="button" className="primary mt-big" disabled={busy||!edit.name.trim()||(edit.look.background.type==='picture'&&!edit.picture)} onClick={save}><Save size={16} aria-hidden="true"/>Save design</button>}
  </header>
  {conflict&&<AlertPanel variant="warning" title="This design was changed by someone else" action={<span className="mt-alert-actions"><button type="button" disabled={busy} onClick={reload}>Reload it</button><button type="button" disabled={busy} onClick={saveCopy}>Save a copy</button></span>}>Reload it, or save yours as a copy.</AlertPanel>}
  {stored.broken&&<AlertPanel variant="warning" title="This design could not be read">It starts again from the {themeName(stored.base)} theme. Save it to keep it.</AlertPanel>}
  {error&&<AlertPanel onDismiss={()=>setError('')}>{error}</AlertPanel>}
  <div className="mt-editor">
   <section className="panel mt-controls"><div className="mt-rail" role="tablist" aria-orientation={narrow?'horizontal':'vertical'} aria-label="Design settings" onKeyDown={move}>{GROUPS.map(([id,title,Icon])=><button type="button" role="tab" key={id} aria-selected={group===id} tabIndex={group===id?0:-1} onClick={()=>setGroup(id)}><Icon size={20} aria-hidden="true"/>{title}</button>)}</div>
    <div className="mt-fields" role="tabpanel" aria-label={current[1]}><h3>{current[1]}</h3><EditorControls group={group} edit={edit} accent={shared.color} client={client} onLook={look} onPicture={picture=>change({picture})}/></div></section>
   <section className="mt-canvas" aria-label="Preview"><div className="mt-devices"><Segment label="Screen size" value={device} options={DEVICES} onChange={setDevice}/><Segment label="Light or dark" value={scheme} options={[['light','Light',Sun],['dark','Dark',Moon]]} onChange={setScheme}/><Segment label="Preview language" value={language} options={[['en','English'],['he','Hebrew']]} onChange={setLanguage}/></div>
    <Visitor bounded view={shown} device={device} domain={domainOf(stored.apps)} flag="Preview" title="Design preview"/></section>
  </div>
 </>;
}
