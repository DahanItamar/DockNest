import {showsSite,ALL} from './map-groups.js';
import {LAYERS} from './layers.js';

const LAYER_FOR={storage:'backups',domain:'domains',alert:'alerts'};
export const nodeKey=item=>item.type==='group'?null:(item.type==='app'?'site':item.type)+':'+item.id;

export function peekFor(item,{layer,view,siteGroup,groups}){
 const next={layer:null,filter:null,expand:[],changes:[]},wanted=LAYER_FOR[item.type];
 if(wanted&&wanted!==layer){next.layer=wanted;next.changes.push('Showing the '+LAYERS.find(([id])=>id===wanted)[1]+' layer.')}
 const groupId=item.type==='group'?item.id:item.type==='app'?siteGroup[item.id]?.id:null;
 if(groupId&&view.collapsed.includes(groupId)){next.expand=[groupId];next.changes.push('Opened the group '+groups.find(g=>g.id===groupId)?.name+'.')}
 if(item.type==='app'&&!showsSite(view.filter,siteGroup,item.id)){next.filter=ALL;next.changes.push('Showing all groups.')}
 if(item.type==='group'&&view.filter!==item.id){next.filter=item.id;next.changes.push('Showing only the group '+item.name+'.')}
 return next;
}

export const peekedView=(view,peek)=>peek?{collapsed:view.collapsed.filter(id=>!peek.expand.includes(id)),filter:peek.filter??view.filter}:view;
