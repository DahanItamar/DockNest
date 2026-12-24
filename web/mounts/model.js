export const CHOICE_LABELS=Object.freeze({include:'Include',external:'External storage',temporary:'Temporary data'});
const REASONS=Object.freeze({external:'Kept on its own storage',temporary:'Made again by the app'});
const list=value=>Array.isArray(value)?value:[];
const object=value=>!!value&&typeof value==='object';
const leftOutMode=item=>item.path===item.source&&(item.mode==='external'||item.mode==='temporary');

export const savedExclusions=config=>list(config?.mountExclusions);
export const wholeEntry=(saved,source)=>saved.find(item=>object(item)&&item.source===source&&leftOutMode(item));

const places=value=>list(value?.destinations).map(place=>JSON.stringify([place?.container,place?.destination])).sort().join('\n');
export const sameConfirm=(first,second)=>object(first)&&object(second)&&first.filesystem===second.filesystem&&places(first)===places(second);

export function folderRow(folder,saved,pick){
 const entry=wholeEntry(saved,folder.source);
 const partial=list(folder.excludedInside).length>0||saved.some(item=>object(item)&&item.source===folder.source&&item.path!==item.source);
 const canExclude=!!folder.canExclude&&!partial;
 const options=[...(folder.canInclude?['include']:[]),...(canExclude?['external','temporary']:[])];
 const picked=pick&&sameConfirm(pick.confirm,folder.confirm)&&options.includes(pick.choice)?pick.choice:null;
 const changed=!picked&&(!!pick||!!entry&&(!!folder.changed||!canExclude||!sameConfirm(entry.confirmed,folder.confirm)));
 const value=picked||(changed?'':entry?entry.mode:folder.canInclude&&folder.choice!==null?'include':'');
 return {folder,source:folder.source,entry,options,value,picked,
  state:changed?'changed':value?'chosen':'undecided',
  locked:!entry&&!canExclude&&!!folder.canInclude,
  note:folder.reason||(partial?'Parts inside are left out':null)};
}
export const folderRows=(folders,saved,picks)=>list(folders).map(folder=>folderRow(folder,saved,picks[folder.source]));

export function orphanedChoices(folders,saved,removed){
 const listed=new Set(list(folders).map(folder=>folder.source));
 return saved.filter(item=>object(item)&&leftOutMode(item)&&!listed.has(item.source)&&!removed.includes(item.source));
}

export function buildExclusions(saved,rows,removed=[]){
 let next=saved.filter(item=>!(object(item)&&leftOutMode(item)&&removed.includes(item.source)&&!rows.some(row=>row.source===item.source)));
 let changed=next.length!==saved.length;
 for(const row of rows){
  if(!row.picked)continue;
  const entry=row.entry;
  if(row.picked==='include'){if(entry){next=next.filter(item=>item!==entry);changed=true;}continue;}
  if(entry&&entry.mode===row.picked&&sameConfirm(entry.confirmed,row.folder.confirm))continue;
  const record={source:row.source,path:row.source,reason:entry&&entry.mode===row.picked?entry.reason:REASONS[row.picked],mode:row.picked,confirmed:row.folder.confirm};
  next=entry?next.map(item=>item===entry?record:item):[...next,record];
  changed=true;
 }
 return {list:next,changed};
}

export function reviewList(exclusions,rows){
 const pending=new Map(rows.filter(row=>row.state!=='chosen').map(row=>[row.source,row.state==='changed'?'Choose again':'Not chosen yet']));
 const listed=list(exclusions).filter(object).map(item=>({path:item.path,text:(item.path===item.source&&pending.get(item.source))||(leftOutMode(item)?CHOICE_LABELS[item.mode]:item.reason)}));
 const shown=new Set(listed.map(item=>item.path));
 return [...listed,...[...pending].filter(([path])=>!shown.has(path)).map(([path,text])=>({path,text}))];
}

export function notInBackup(manifest){
 const excluded=manifest?.excludedPaths||manifest?.backupPlan?.coverage?.excludedPaths;
 return list(excluded).filter(item=>object(item)&&typeof item.path==='string'&&item.path).map(item=>{
  if(leftOutMode(item))return {path:item.path,label:CHOICE_LABELS[item.mode],effect:item.mode==='external'?'reattach after restore':'restores empty'};
  const reason=typeof item.reason==='string'?item.reason:'';
  return {path:item.path,label:reason||'Left out',effect:item.requiredForRestore?'reattach after restore':''};
 });
}

export const placesText=destinations=>list(destinations).filter(place=>typeof place?.destination==='string').map(place=>place.container+' · '+place.destination).join(', ');

export const reattachFolders=plan=>{
 const folders=list(plan?.externalFolders).filter(folder=>typeof folder?.path==='string');
 return folders.some(folder=>folder.filesystem||list(folder.destinations).length)?folders:[];
};
export const emptyFolders=plan=>list(plan?.temporaryFolders).filter(folder=>typeof folder?.path==='string');
export const hasLeftOut=plan=>reattachFolders(plan).length>0||emptyFolders(plan).length>0;

const plannedSources=plan=>new Map(list(plan?.mappings?.externalReadOnly).map(item=>[item?.capturedPath,item?.source]));
export const attachValue=(plan,typed,path)=>typed[path]??plannedSources(plan).get(path)??'';
export const attachPending=(plan,typed)=>{const planned=plannedSources(plan);return reattachFolders(plan).some(({path})=>attachValue(plan,typed,path).trim()!==(planned.get(path)??''));};
export function attachMappings(plan,typed,mappings={}){
 const folders=reattachFolders(plan),paths=new Set(folders.map(folder=>folder.path));
 const others=list(mappings.externalReadOnly).filter(item=>!paths.has(item?.capturedPath));
 const attached=folders.map(({path})=>({capturedPath:path,source:attachValue(plan,typed,path).trim()})).filter(item=>item.source);
 return {...mappings,externalReadOnly:[...others,...attached]};
}
