import React,{useEffect,useRef} from 'react';
import {IconLock} from '@tabler/icons-react';
import {DataTable} from '../data-table.jsx';
import {AlertPanel,StatusLabel} from '../system.jsx';
import {CHOICE_LABELS,placesText} from './model.js';
import './mounts.css';

const link=(label,onClick)=><button type="button" className="link-action" onClick={onClick}>{label}</button>;

function choiceAlert(row,choose){
 const {folder,source,options,entry}=row,kind=folder.filesystem||'unknown filesystem';
 if(row.state==='changed'){
  const keep=entry&&options.includes(entry.mode)?entry.mode:null;
  return <AlertPanel key={source} variant="warning" title="Choose this folder again" action={keep&&link('Keep '+CHOICE_LABELS[keep].toLowerCase(),()=>choose(folder,keep))}><bdi>{folder.changed||(folder.reason?source+': '+folder.reason+'.':source+' changed since it was chosen.')}</bdi></AlertPanel>;
 }
 if(!options.length)return <AlertPanel key={source} variant="warning" title="Folder cannot be backed up">Move <bdi>{source}</bdi> to a local disk of this server. {folder.reason}.</AlertPanel>;
 const suggested=options.includes(folder.suggestedChoice)?folder.suggestedChoice:null;
 return <AlertPanel key={source} variant="warning" title={folder.network?'Network folder needs a choice':'Folder needs a choice'} action={suggested&&link('Use '+CHOICE_LABELS[suggested].toLowerCase(),()=>choose(folder,suggested))}>DockNest cannot copy <bdi>{source}</bdi> ({kind}).{suggested?' '+CHOICE_LABELS[suggested]+' is suggested.':''}</AlertPanel>;
}

export function FolderList({status,error,onRetry,rows,orphans,hasSaved,choose,remove,focus}){
 const heading=useRef(null),focused=useRef(false);
 const settled=status==='ready'||status==='error';
 useEffect(()=>{if(!focus||!settled||focused.current||!heading.current)return;focused.current=true;heading.current.scrollIntoView({block:'center'});heading.current.focus({preventScroll:true});},[focus,settled]);
 if(status==='idle'||status==='ready'&&!rows.length&&!orphans.length)return null;
 return <section className="mt-section" aria-labelledby="mt-title">
  <h4 id="mt-title" ref={heading} tabIndex={-1}>Folders</h4>
  {status==='loading'&&<p role="status">Loading folders…</p>}
  {status==='error'&&<AlertPanel variant="error" title="Folders could not be loaded" action={link('Retry folders',onRetry)}>{error}{hasSaved?' Saved choices are kept.':''}</AlertPanel>}
  {status==='ready'&&<>
   <p className="t-caption">External storage stays where it is. Temporary data restores empty.</p>
   {rows.length>0&&<DataTable headers={['Folder','Filesystem','Backup']} columns={[undefined,'112px','216px']}>
    {rows.map(row=>{const {folder,source,value,options}=row,places=placesText(folder.destinations);return <tr key={source}>
     <td><span className="mt-path" title={source}><bdi>{source}</bdi></span><span className="t-caption mt-sub" title={places}>{places}</span></td>
     <td>{row.state==='chosen'?folder.filesystem||'Unknown':<StatusLabel state="needs-review">{folder.filesystem||'Unknown'}</StatusLabel>}</td>
     <td>{row.locked||!options.length?<><span className="mt-locked"><IconLock size={16} stroke={1.75} aria-hidden="true"/>{row.locked?'Include':'Locked'}</span>{row.note&&<span className="t-caption mt-note">{row.note}</span>}</>
      :<><div className="field mt-field"><select aria-label={'Backup choice for '+source} value={value} onChange={event=>choose(folder,event.target.value)}>{!value&&<option value="" disabled>Choose</option>}{options.map(option=><option key={option} value={option}>{CHOICE_LABELS[option]+(option===folder.suggestedChoice&&option!=='include'&&option!==value?' (suggested)':'')}</option>)}</select></div>{row.note&&<span className="t-caption mt-note">{row.note}</span>}</>}</td>
    </tr>;})}
   </DataTable>}
   {rows.filter(row=>row.state!=='chosen').map(row=>choiceAlert(row,choose))}
   {orphans.map(item=><AlertPanel key={item.source} variant="warning" title="Saved choice no longer applies" action={link('Remove choice',()=>remove(item.source))}>The app no longer uses <bdi>{item.source}</bdi>.</AlertPanel>)}
  </>}
 </section>;
}
