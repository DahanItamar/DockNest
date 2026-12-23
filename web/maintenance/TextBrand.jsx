import React,{useEffect,useReducer,useState} from 'react';
import {Save,RefreshCw,Check,Folder} from '../icons.jsx';
import {AlertPanel} from '../system.jsx';
import {MAINTENANCE_LIMITS,maintenanceDefaultText} from '../../shared/maintenance-design.js';
import {designReach,inheritedDesign,plural} from './model.js';
import {designKey,draftReducer,emptyDraft,languageChange,savedDesign,viewDraft} from './draft.js';
import {LOGO_BYTES} from './limits.js';
import {htmlOf,usable} from './library.js';
import {Visitor} from './preview.jsx';
import {DEVICES,Segment} from './Segment.jsx';

const ACCENTS=[['Violet','#5E35B1'],['Blue','#1D4ED8'],['Teal','#0F766E'],['Red','#B91C1C'],['Amber','#B45309'],['Slate','#334155']];
export function TextBrand({data,client,narrow,domainOf,onDirty,leave,onChanged,onPublish}){
 const {designs,clients,custom,apps}=data,targets=apps.filter(app=>app.status!=='not_needed');
 const [who,setWho]=useState('all'),[clientId,setClientId]=useState(clients[0]?.id??''),[siteId,setSiteId]=useState(targets[0]?.siteId??'');
 const [state,dispatch]=useReducer(draftReducer,emptyDraft),[device,setDevice]=useState('desktop'),[savedKey,setSavedKey]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const scope=who==='all'?'shared':who,target=who==='client'?clientId:who==='app'?siteId:null,key=designKey(scope,target),stored=savedDesign(designs,key);
 const inherited=who==='app'?inheritedDesign(siteId,{...designs,clients}).design:designs.shared;
 const {design:edited,dirty}=viewDraft(state,key,stored),design=edited??inherited,locked=!edited;
 useEffect(()=>{onDirty(dirty);return()=>onDirty(false)},[dirty]);
 const change=changes=>{setSavedKey('');dispatch({type:'edit',key,saved:stored,changes})};
 const select=apply=>leave(()=>{dispatch({type:'undo'});setSavedKey('');setError('');apply()});
 const attempt=async request=>{
  setBusy(true);setError('');
  try{await request()}catch(problem){setError(problem.message);dispatch({type:'failed',fields:problem.data?.fields})}
  setBusy(false);
 };
 const save=()=>attempt(async()=>{const {design:saved}=await client.save(key,edited);await onChanged();dispatch({type:'saved',key,design:edited??saved});setSavedKey(key)});
 const remove=()=>attempt(async()=>{await client.remove(key);dispatch({type:'undo'});await onChanged()});
 const logo=event=>{
  const file=event.target.files[0];event.target.value='';
  if(!file)return;
  if(file.size>LOGO_BYTES){setError('Use a logo of at most 100 KB.');return}
  attempt(async()=>change({logo:(await client.addLogo(file)).logo}));
 };
 const older=designReach(scope,target,apps,designs,clients).older;
 const problem=name=>state.errors[name]&&<span className="field-error" role="alert">{state.errors[name]}</span>;
 const field=(label,name,props)=><label className="field"><span>{label}</span><input dir="auto" disabled={locked} value={design[name]} aria-invalid={state.errors[name]?true:undefined} onChange={event=>change({[name]:event.target.value})} {...props}/>{problem(name)}</label>;
 const look=design.custom?custom.find(item=>item.id===design.custom&&usable(item)):null;
 return <><section className="mt-head"><div><h2>Text and brand</h2><p>What the page says. Set it once for all apps, or for one client or app.</p></div>
   <Segment label="Text and brand for" value={who} options={[['all','All apps'],...(clients.length?[['client','One client']]:[]),...(targets.length?[['app','One app']]:[])]} onChange={next=>select(()=>setWho(next))}/></section>
  {who!=='all'&&<section className="panel mt-scope"><label className="field"><span>{who==='client'?'Client':'App'}</span><select value={target} onChange={event=>{const next=event.target.value;select(()=>who==='client'?setClientId(next):setSiteId(next))}}>{who==='client'?clients.map(item=><option key={item.id} value={item.id}>{item.name}</option>):targets.map(app=><option key={app.siteId} value={app.siteId}>{app.name}</option>)}</select></label>
   <p>{edited?'Has its own text and brand. Changes for all apps do not reach it.':'Uses the text and brand of all apps.'}</p>
   {edited?<button type="button" disabled={busy} onClick={stored?remove:()=>dispatch({type:'undo'})}>Use the one for all apps</button>:<button type="button" onClick={()=>dispatch({type:'create',key,from:inherited})}>Create its own</button>}</section>}
  {error&&<AlertPanel onDismiss={()=>setError('')}>{error}</AlertPanel>}
  <div className="mt-editor"><form className="panel mt-fields" onSubmit={event=>{event.preventDefault();save()}}>
    <h3>Words</h3>{field('Title','title',{maxLength:MAINTENANCE_LIMITS.title,required:true})}
    <label className="field"><span>Message</span><textarea rows={4} dir="auto" required disabled={locked} maxLength={MAINTENANCE_LIMITS.message} value={design.message} onChange={event=>change({message:event.target.value})}/>{problem('message')}</label>
    <label className="field"><span>Language</span><select disabled={locked} value={design.language} onChange={event=>change(languageChange(design,event.target.value))}><option value="auto">Automatic</option><option value="en">English</option><option value="he">Hebrew</option></select></label>
    <button type="button" className="link-action mt-start" disabled={locked} onClick={()=>change(maintenanceDefaultText[design.language==='he'?'he':'en'])}>Use the default text</button>
    <h3>Brand</h3>{field('Business name','businessName',{maxLength:MAINTENANCE_LIMITS.businessName})}
    <div className="mt-field"><span>Logo</span><div className="mt-logo">{design.logo&&<img src={'/api/maintenance/logos/'+design.logo} alt="Current logo"/>}<label className={'mt-drop small'+(locked?' off':'')}><Folder size={16} aria-hidden="true"/><span>{design.logo?'Replace':'Add a logo'}</span><input type="file" accept="image/png,image/jpeg,image/webp" disabled={locked||busy} onChange={logo}/></label>{design.logo&&<button type="button" className="link-action" disabled={locked} onClick={()=>change({logo:null})}>Remove</button>}</div><small>PNG, JPEG or WebP, up to 100 KB.</small>{problem('logo')}</div>
    <div className="mt-field"><span>Accent color</span><div className="mt-swatches" role="group" aria-label="Accent color">{ACCENTS.map(([name,color])=><button type="button" key={color} disabled={locked} aria-label={name} aria-pressed={design.color===color} style={{background:color,color:'#FFFFFF'}} onClick={()=>change({color})}>{design.color===color&&<Check size={16} aria-hidden="true"/>}</button>)}<input type="color" aria-label="Other color" disabled={locked} value={design.color} onChange={event=>change({color:event.target.value.toUpperCase()})}/></div></div>
    <h3>Contact</h3><small>Visitors can see this. Use a public address and number.</small>
    {field('Email','email',{type:'email',dir:'ltr'})}{field('Phone','phone',{type:'tel',dir:'ltr'})}{field('Status page address','statusUrl',{type:'url',dir:'ltr'})}
    <button type="submit" className="primary mt-big" disabled={busy||locked||(Boolean(stored)&&!dirty)}><Save size={16} aria-hidden="true"/>Save</button>
    {savedKey===key&&!dirty&&<div className="mt-after" role="status"><p>{older.length?`Saved. ${plural(older.length,'app still shows','apps still show')} the old page.`:'Saved.'}</p>{older.length>0&&<button type="button" className="mt-big" onClick={()=>attempt(()=>onPublish(older))}><RefreshCw size={16} aria-hidden="true"/>Publish to {plural(older.length,'app','apps')}</button>}</div>}
   </form>
   <section className="mt-canvas" aria-label="Preview"><div className="mt-devices"><Segment label="Screen size" value={device} options={DEVICES} onChange={setDevice}/></div><Visitor bounded view={{design,look:look?.look??null,picture:look?.picture??null,...htmlOf(look)}} device={device} domain={domainOf(who==='app'?[siteId]:targets.map(app=>app.siteId))} flag="Preview" title="Text and brand preview"/></section>
  </div></>;
}
