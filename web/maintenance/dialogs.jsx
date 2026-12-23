import React,{useState} from 'react';
import {Box,Layers,Folders,Palette,Plus} from '../icons.jsx';
import {AlertPanel} from '../system.jsx';
import {MAINTENANCE_GALLERY,MAINTENANCE_THEMES} from '../../shared/maintenance-design.js';
import {CUSTOM_LIMITS,DESIGN_FILE_MESSAGES,freeName,readDesignFile} from '../../shared/maintenance-look.js';
import {inheritedDesign,plural} from './model.js';
import {designKey,savedDesign} from './draft.js';
import {addImported,editOfNothing,editOfTheme,themeName,viewOfCustom} from './library.js';
import {Thumbnail} from './preview.jsx';

function useAction(onClose){
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const run=async request=>{
  setBusy(true);setError('');
  try{await request();onClose()}catch(problem){setError(problem.message);setBusy(false)}
 };
 return {busy,error,run};
}
function Sheet({Modal,title,onClose,error,label,onConfirm,danger,off,children}){
 return <Modal title={title} onClose={onClose}><div className="modal-body mt-dialog">
  {error&&<AlertPanel>{error}</AlertPanel>}
  {children}
  <div className="modal-foot"><button type="button" onClick={onClose}>Cancel</button><button type="button" className={danger?'danger':'primary'} disabled={off} onClick={onConfirm}>{label}</button></div>
 </div></Modal>;
}
function Choice({name,value,onChange,options}){
 return <div className="mt-choice" role="radiogroup" aria-label={name}>{options.map(([key,Icon,title,note])=><label key={key} className={value===key?'selected':''}><input type="radio" name={name} checked={value===key} onChange={()=>onChange(key)}/><Icon size={20} aria-hidden="true"/><span><b>{title}</b><small>{note}</small></span></label>)}</div>;
}
export function UseDesignDialog({Modal,choice,data,client,appId,onClose,onUsed}){
 const {designs,clients,apps}=data,targets=apps.filter(app=>app.status!=='not_needed'),action=useAction(onClose);
 const [where,setWhere]=useState(appId?'app':'all'),[clientId,setClientId]=useState(clients[0]?.id??''),[siteId,setSiteId]=useState(appId??targets[0]?.siteId??'');
 const target=where==='client'?clientId:where==='app'?siteId:null,key=designKey(where==='all'?'shared':where,target),own=key?savedDesign(designs,key):null;
 const name=where==='client'?clients.find(item=>item.id===clientId)?.name:targets.find(app=>app.siteId===siteId)?.name;
 const use=()=>action.run(async()=>{
  const current=own??(where==='app'?inheritedDesign(siteId,{...designs,clients}).design:designs.shared);
  await client.save(key,{...current,template:choice.template,custom:choice.custom});
  await onUsed();
 });
 return <Sheet Modal={Modal} title={'Use “'+choice.name+'” for'} onClose={onClose} error={action.error} label="Use design" onConfirm={use} off={action.busy||!key}>
  <Choice name="Use for" value={where} onChange={setWhere} options={[['all',Layers,'All apps','Every app without its own design.'],...(clients.length?[['client',Folders,'One client','All apps of that client.']]:[]),...(targets.length?[['app',Box,'One app','Only this app.']]:[])]}/>
  {where==='client'&&<label className="field"><span>Client</span><select value={clientId} onChange={event=>setClientId(event.target.value)}>{clients.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
  {where==='app'&&<label className="field"><span>App</span><select value={siteId} onChange={event=>setSiteId(event.target.value)}>{targets.map(app=><option key={app.siteId} value={app.siteId}>{app.name}</option>)}</select></label>}
  {where!=='all'&&!own&&name&&<p>{name} gets its own text and brand, copied from the one it uses now.</p>}
  <p>Visitors see the change after you publish.</p>
 </Sheet>;
}
export function DeleteDesignDialog({Modal,item,client,onClose,onDone}){
 const action=useAction(onClose),count=item.usedBy.apps.length;
 return <Sheet Modal={Modal} title={'Delete “'+item.name+'”?'} onClose={onClose} error={action.error} label="Delete" danger off={action.busy} onConfirm={()=>action.run(async()=>{await client.removeCustom(item.id);await onDone()})}>
  <p className="mt-lead">{count?`${plural(count,'app uses','apps use')} this design. ${count===1?'It goes':'They go'} back to the ${themeName(item.base)} theme. Visitors see the change after you publish.`:'No app uses this design.'}</p>
 </Sheet>;
}
export function RenameDesignDialog({Modal,item,client,onClose,onDone}){
 const action=useAction(onClose),[name,setName]=useState(item.name);
 const save=()=>action.run(async()=>{await client.changeCustom(item.id,{name,look:item.look,picture:item.picture,revision:item.revision});await onDone()});
 return <Sheet Modal={Modal} title="Rename design" onClose={onClose} error={action.error} label="Rename" off={action.busy||!name.trim()} onConfirm={save}>
  <label className="field"><span>Name</span><input dir="auto" autoFocus maxLength={CUSTOM_LIMITS.name} value={name} onChange={event=>setName(event.target.value)}/></label>
 </Sheet>;
}
export function NewDesignDialog({Modal,list,onClose,onStart}){
 const [kind,setKind]=useState('theme'),[theme,setTheme]=useState(MAINTENANCE_THEMES[0]);
 return <Sheet Modal={Modal} title="New design" onClose={onClose} label="Continue" onConfirm={()=>onStart(kind==='theme'?editOfTheme(theme,list):editOfNothing(list))}>
  <Choice name="Start from" value={kind} onChange={setKind} options={[['theme',Palette,'Start from a theme','Copy one and change it.'],['empty',Plus,'Start empty','A plain page with your words and logo.']]}/>
  {kind==='theme'&&<label className="field"><span>Theme</span><select value={theme} onChange={event=>setTheme(event.target.value)}>{MAINTENANCE_GALLERY.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
 </Sheet>;
}
export function ImportDialog({Modal,shared,list,client,onClose,onDone}){
 const action=useAction(onClose),[file,setFile]=useState(null),[refused,setRefused]=useState(''),[name,setName]=useState('');
 const choose=async event=>{
  const picked=event.target.files[0];event.target.value='';
  if(!picked)return;
  setRefused('');setFile(null);
  try{
   if(picked.size>CUSTOM_LIMITS.fileBytes)throw new Error(DESIGN_FILE_MESSAGES.large);
   const design=readDesignFile(await picked.text());
   setFile(design);setName(freeName(design.name,list.map(item=>item.name)));
  }catch(problem){setRefused(problem.message)}
 };
 const view=file&&{...viewOfCustom(shared,{base:file.base,look:file.look,picture:null}),pictureData:file.picture?`data:${file.picture.type};base64,${file.picture.data}`:null};
 return <Sheet Modal={Modal} title="Import a design" onClose={onClose} error={action.error} label="Add to My designs" off={!file||action.busy||!name.trim()} onConfirm={()=>action.run(async()=>{await addImported(client,{...file,name},list);await onDone()})}>
  {refused&&<AlertPanel title="This file was not imported">{refused}</AlertPanel>}
  <label className="mt-drop"><span>{file?'Choose another file':'Choose a .json file'}</span><input type="file" accept=".json,application/json" onChange={choose}/></label>
  {file&&<><Thumbnail view={view} title={'Preview of '+name}/>
   <label className="field"><span>Name</span><input dir="auto" maxLength={CUSTOM_LIMITS.name} value={name} onChange={event=>setName(event.target.value)}/></label></>}
  <p>{file?'':'It is added to My designs. '}Visitors see no change until you use and publish it.</p>
 </Sheet>;
}
