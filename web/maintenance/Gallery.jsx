import React,{useState} from 'react';
import {Download,Pencil,Copy,Trash,Type,Plus,Palette,Eye,Folder} from '../icons.jsx';
import {AlertPanel,OverflowMenu} from '../system.jsx';
import {MAINTENANCE_GALLERY} from '../../shared/maintenance-design.js';
import {CUSTOM_LIMITS} from '../../shared/maintenance-look.js';
import {writeHtmlFile} from '../../shared/maintenance-html.js';
import {plural} from './model.js';
import {copyOf,designFile,editOfCustom,editOfTheme,fileName,usable,viewOfCustom,viewOfTheme} from './library.js';
import {Thumbnail,Visitor} from './preview.jsx';
import {DeleteDesignDialog,ImportDialog,NewDesignDialog,RenameDesignDialog,UseDesignDialog} from './dialogs.jsx';

const FILE_NOTE="A downloaded file holds the design's name and its background picture, but no texts, logo or contact details.";
function saveFile(name,text,type='application/json'){
 const link=document.createElement('a');link.href=URL.createObjectURL(new Blob([text],{type}));link.download=name;link.click();
 setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}
function Card({name,note,view,onOpen,openLabel,onUse,menu,menuNote}){
 return <li>
  <button type="button" className="mt-shot" aria-label={openLabel} onClick={onOpen}><Thumbnail view={view} title={name}/></button>
  <div className="mt-card-foot"><span><b dir="auto">{name}</b><small>{note}</small></span>{onUse&&<button type="button" className="mt-main" aria-label={'Use for: '+name} onClick={onUse}>Use for...</button>}<OverflowMenu floating label={'More for '+name} items={menu} note={menuNote}/></div>
 </li>;
}
export function Gallery({data,client,Modal,admin,appId,domain,onEdit,onChanged}){
 const [dialog,setDialog]=useState(null),[error,setError]=useState(''),close=()=>setDialog(null);
 const {designs,custom}=data,shared=designs.shared,full=custom.length>=CUSTOM_LIMITS.designs;
 const attempt=async request=>{setError('');try{await request()}catch(problem){setError(problem.message)}};
 const preview=item=>setDialog({type:'preview',name:item.name,view:viewOfCustom(shared,item)});
 const download=item=>attempt(async()=>saveFile(fileName(item.name,'html'),writeHtmlFile((await client.readCustom(item.id)).page),'text/html'));
 const mine=item=>item.kind==='html'?[
  {label:'Preview',icon:Eye,onSelect:()=>preview(item)},
  {label:'Rename',icon:Type,onSelect:()=>setDialog({type:'rename',item})},
  ...(admin?[{label:'Replace file',icon:Folder,onSelect:()=>setDialog({type:'import',replace:item})}]:[]),
  {label:'Download',icon:Download,onSelect:()=>download(item)},
  {label:'Delete',icon:Trash,onSelect:()=>setDialog({type:'delete',item})},
 ]:item.look?[
  {label:'Edit',icon:Pencil,onSelect:()=>onEdit(editOfCustom(item))},
  {label:'Duplicate',icon:Copy,disabled:full,onSelect:()=>attempt(async()=>{await client.addCustom(copyOf(editOfCustom(item),custom));await onChanged()})},
  {label:'Rename',icon:Type,onSelect:()=>setDialog({type:'rename',item})},
  {label:'Download',icon:Download,onSelect:()=>attempt(async()=>saveFile(fileName(item.name),await designFile(editOfCustom(item))))},
  {label:'Delete',icon:Trash,onSelect:()=>setDialog({type:'delete',item})},
 ]:[
  {label:'Start again',icon:Pencil,onSelect:()=>onEdit(editOfCustom(item))},
  {label:'Delete',icon:Trash,onSelect:()=>setDialog({type:'delete',item})},
 ];
 return <>
  <section className="mt-head"><div><h2>Designs</h2><p>A design is how the page looks. Your words and logo stay the same in every design.</p></div>
   <div><button type="button" className="mt-big" disabled={full} onClick={()=>setDialog({type:'import'})}><Folder size={16} aria-hidden="true"/>Import</button><button type="button" className="primary mt-big" disabled={full} onClick={()=>setDialog({type:'new'})}><Plus size={16} aria-hidden="true"/>New design</button></div></section>
  {full&&<AlertPanel variant="info" title={`You have ${CUSTOM_LIMITS.designs} designs`}>Delete one first.</AlertPanel>}
  {error&&<AlertPanel onDismiss={()=>setError('')}>{error}</AlertPanel>}
  <h3 className="mt-group">My designs{custom.length>0&&<span>{custom.length}</span>}</h3>
  {custom.length?<ul className="mt-gallery">{custom.map(item=><Card key={item.id} name={item.name} note={item.kind==='html'?'Your HTML page · '+(item.usedBy.apps.length?`Used by ${plural(item.usedBy.apps.length,'app','apps')}`:'Not used yet'):!item.look?'This design cannot be read. Start it again or delete it.':item.usedBy.apps.length?`Used by ${plural(item.usedBy.apps.length,'app','apps')}`:'Not used yet'} view={viewOfCustom(shared,item)} openLabel={(item.kind==='html'?'Preview ':'Edit ')+item.name} onOpen={()=>item.kind==='html'?preview(item):onEdit(editOfCustom(item))} onUse={usable(item)?()=>setDialog({type:'use',choice:{name:item.name,template:item.base,custom:item.id}}):undefined} menu={mine(item)} menuNote={item.look?FILE_NOTE:undefined}/>)}</ul>
   :<section className="panel mt-empty"><span className="mt-dot" aria-hidden="true"><Palette size={16}/></span><div><b>No designs of your own yet</b><small>Copy a DockNest theme below, start empty, or import a file.</small></div></section>}
  <h3 className="mt-group">DockNest themes</h3>
  <ul className="mt-gallery">{MAINTENANCE_GALLERY.map(theme=>{const view=viewOfTheme(shared,theme.id),customize=()=>onEdit(editOfTheme(theme.id,custom)),show=()=>setDialog({type:'preview',name:theme.name,view,full});return <Card key={theme.id} name={theme.name} note={theme.note} view={view} openLabel={(full?'Preview ':'Customize ')+theme.name} onOpen={full?show:customize} onUse={()=>setDialog({type:'use',choice:{name:theme.name,template:theme.id,custom:null}})} menu={[{label:'Preview',icon:Eye,onSelect:show},{label:'Customize',icon:Pencil,disabled:full,onSelect:customize}]}/>})}</ul>
  {dialog?.type==='preview'&&<Modal title={dialog.name} className="mt-wide" onClose={close}><div className="modal-body mt-dialog">{dialog.full&&<AlertPanel variant="info">You have {CUSTOM_LIMITS.designs} designs. Delete one first, then you can customize this theme.</AlertPanel>}<Visitor view={dialog.view} device="desktop" domain={domain} flag="Preview" title={'Preview of '+dialog.name}/></div></Modal>}
  {dialog?.type==='use'&&<UseDesignDialog Modal={Modal} choice={dialog.choice} data={data} client={client} appId={appId} onClose={close} onUsed={onChanged}/>}
  {dialog?.type==='delete'&&<DeleteDesignDialog Modal={Modal} item={dialog.item} client={client} onClose={close} onDone={onChanged}/>}
  {dialog?.type==='rename'&&<RenameDesignDialog Modal={Modal} item={dialog.item} client={client} onClose={close} onDone={onChanged}/>}
  {dialog?.type==='new'&&<NewDesignDialog Modal={Modal} list={custom} onClose={close} onStart={edit=>{close();onEdit(edit)}}/>}
  {dialog?.type==='import'&&<ImportDialog Modal={Modal} admin={admin} replace={dialog.replace} shared={shared} list={custom} client={client} onClose={close} onDone={onChanged}/>}
 </>;
}
