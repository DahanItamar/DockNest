import {MAINTENANCE_GALLERY,maintenanceDefaultText} from '../../shared/maintenance-design.js';
import {freeName,startingLook,writeDesignFile} from '../../shared/maintenance-look.js';

export const themeName=id=>MAINTENANCE_GALLERY.find(theme=>theme.id===id)?.name??'';
export const viewOfTheme=(shared,id)=>({design:{...shared,template:id,custom:null},look:null,picture:null});
export const viewOfCustom=(shared,item)=>({design:{...shared,template:item.base,custom:null},look:item.look,picture:item.picture,...htmlOf(item)});
export const htmlOf=item=>item?.kind==='html'?{htmlId:item.id,revision:item.revision}:{};
export const usable=item=>Boolean(item.look)||item.kind==='html';
export const inHebrew=design=>({...design,...maintenanceDefaultText.he,language:'he'});
const taken=list=>list.map(item=>item.name);
export const editOfCustom=item=>({id:item.id,revision:item.revision,base:item.base,name:item.name,look:item.look??startingLook(item.base),broken:!item.look,picture:item.look?item.picture:null,apps:item.usedBy.apps});
export const editOfTheme=(id,list)=>({id:null,base:id,name:freeName(themeName(id)+' (my copy)',taken(list)),look:startingLook(id),picture:null,apps:[]});
export const editOfNothing=list=>({id:null,base:'minimal',name:freeName('Untitled design',taken(list)),look:startingLook('minimal'),picture:null,apps:[]});
export const body=({name,base,look,picture})=>({name,base,look,picture:look.background.type==='picture'?picture:null});
export const copyOf=(item,list)=>({...body(item),name:freeName(item.name,taken(list))});

const base64=bytes=>{let text='';for(let at=0;at<bytes.length;at+=8192)text+=String.fromCharCode(...bytes.subarray(at,at+8192));return btoa(text)};
export async function designFile(item,fetcher=fetch){
 let picture=null;
 if(item.look.background.type==='picture'&&item.picture){
  const response=await fetcher('/api/maintenance/logos/'+item.picture,{credentials:'same-origin'});
  if(!response.ok)throw new Error('The picture of this design could not be loaded.');
  const blob=await response.blob();
  picture={type:blob.type,data:base64(new Uint8Array(await blob.arrayBuffer()))};
 }
 return writeDesignFile(item,picture);
}
export const fileName=(name,type='json')=>(name.replace(/[^\p{L}\p{N} _-]+/gu,'').trim()||'design')+'.'+type;
export async function addImported(client,design,list){
 let picture=null;
 if(design.picture){
  const bytes=Uint8Array.from(atob(design.picture.data),letter=>letter.charCodeAt(0));
  picture=(await client.addPicture(new Blob([bytes],{type:design.picture.type}))).picture;
 }
 return client.addCustom({name:freeName(design.name,taken(list)),base:design.base,look:design.look,picture});
}
