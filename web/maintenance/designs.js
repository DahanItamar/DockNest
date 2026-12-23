import {MAINTENANCE_GALLERY} from '../../shared/maintenance-design.js';
import {htmlOf,usable} from './library.js';

export function designOfApp(siteId,{designs,custom,clients}){
 if(!designs)return null;
 const entry=designs.apps.find(item=>item.id===siteId);
 const owner=entry?.source==='app'?['app',siteId]:entry?.source==='client'?['client',entry.clientId]:null;
 const design=(owner&&designs.own.find(item=>item.scope===owner[0]&&item.id===owner[1])?.design)||designs.shared;
 const mine=design.custom?custom?.find(item=>item.id===design.custom&&usable(item)):null;
 return {design,look:mine?.look??null,picture:mine?.picture??null,...htmlOf(mine),name:mine?.name??MAINTENANCE_GALLERY.find(theme=>theme.id===design.template)?.name??'',source:entry?.source??'shared',clientName:clients?.find(client=>client.id===entry?.clientId)?.name??null};
}
