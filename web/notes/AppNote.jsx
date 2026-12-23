import React,{useEffect,useMemo,useState} from 'react';
import {Pencil,Calendar,AlertTriangle} from '../icons.jsx';
import {MAX_NOTE,HINT,PRESETS,addMonths,dayLabel,length,problemWith,createNotesClient} from './note-model.js';

export function AppNote({site,api,canEdit,onSaved,onDirty}){
 const client=useMemo(()=>createNotesClient(api),[api]);
 const [state,setState]=useState(null),[loadError,setLoadError]=useState(false),[edit,setEdit]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{
  let live=true;setState(null);setEdit(null);setError('');setLoadError(false);
  client.load(site.id).then(r=>{if(live)setState(r)}).catch(()=>{if(live)setLoadError(true)});
  return()=>{live=false};
 },[client,site.id]);
 const dirty=!!edit&&!!state&&(edit.text!==state.note.text||edit.reviewBy!==(state.note.reviewBy||''));
 useEffect(()=>{onDirty?.(dirty);return()=>onDirty?.(false)},[dirty,onDirty]);
 if(loadError)return <section className="map-sec"><h3 className="map-group-title">Notes</h3><p className="map-caption">The note could not be loaded.</p></section>;
 if(!state)return null;
 const {note,today,latest}=state;
 if(!edit&&!note.text&&!canEdit)return null;
 const start=review=>setEdit({text:note.text,reviewBy:review?addMonths(today,6):note.reviewBy||''});
 const problem=edit?problemWith({text:edit.text,reviewBy:edit.reviewBy,today,latest,kept:note.reviewBy}):'';
 async function save(e){
  e.preventDefault();if(problem||busy)return;
  setBusy(true);setError('');
  try{
   const r=await client.save(site.id,{text:edit.text,reviewBy:edit.reviewBy||null,expectedUpdatedAt:note.updatedAt});
   setState(r);setEdit(null);await onSaved?.();
  }catch(err){
   setError(err.status===409?'This note was changed by someone else. Cancel to see the latest version.':err.message||'The note could not be saved.');
  }
  setBusy(false);
 }
 if(edit)return <section className="map-sec"><div className="map-note-head"><h3 className="map-group-title">Notes</h3></div>
  <form className="map-note-edit" onSubmit={save}>
   <label className="map-field">Note<textarea dir="auto" value={edit.text} rows={6} onChange={e=>setEdit({...edit,text:e.target.value})} aria-describedby="note-hint note-count" aria-invalid={!!problem}/></label>
   <div className="map-note-counter"><span id="note-hint" className="map-caption">Plain text. {HINT}</span><span id="note-count" className={'map-caption'+(length(edit.text)>MAX_NOTE?' warn':'')}>{length(edit.text).toLocaleString('en-US')} of {MAX_NOTE.toLocaleString('en-US')}</span></div>
   <label className="map-field">Review by<input type="date" value={edit.reviewBy} min={today} max={latest} onChange={e=>setEdit({...edit,reviewBy:e.target.value})}/></label>
   <div className="map-note-presets">{PRESETS.map(([label,months])=><button key={label} type="button" className="link-action" onClick={()=>setEdit({...edit,reviewBy:addMonths(today,months)})}>{label}</button>)}<button type="button" className="link-action" onClick={()=>setEdit({...edit,reviewBy:''})}>No date</button></div>
   {(problem||error)&&<p className="map-caption warn" role="alert">{problem||error}</p>}
   <div className="map-note-presets"><button type="submit" className="primary" disabled={!!problem||busy}>Save note</button><button type="button" disabled={busy} onClick={()=>{setEdit(null);setError('');client.load(site.id).then(setState).catch(()=>{})}}>Cancel</button></div>
  </form></section>;
 return <section className="map-sec"><div className="map-note-head"><h3 className="map-group-title">Notes</h3>{canEdit&&<button type="button" className="link-action" aria-label={note.text?'Edit note':'Add note'} onClick={()=>start(false)}><Pencil size={16} stroke={1.75} aria-hidden="true"/>{note.text?'Edit':'Add note'}</button>}</div>
  {note.text?<p className="map-note-text" dir="auto">{note.text}</p>:<p className="map-caption">No note yet. {HINT}</p>}
  {note.reviewBy&&<div className="map-note-meta"><span><Calendar size={16} stroke={1.75} aria-hidden="true"/> Review by {dayLabel(note.reviewBy)}</span>{note.reviewDue&&<span className="warn"><AlertTriangle size={16} stroke={2} aria-hidden="true"/>Needs review</span>}</div>}
  {note.reviewDue&&canEdit&&<button type="button" onClick={()=>start(true)}>Mark as reviewed</button>}
 </section>;
}
