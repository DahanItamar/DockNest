import {showsSite,ALL} from './map-groups.js';
import {LAYERS} from './layers.js';

const LAYER_FOR={storage:'backups',domain:'domains',alert:'alerts'};
export const nodeKey=item=>item.type==='group'?null:(item.type==='app'?'site':item.type)+':'+item.id;

export function peekFor(item,{layer,view,siteGroup}){
 const next={layer:null,filter:null,expand:[]},wanted=LAYER_FOR[item.type];
 if(wanted&&wanted!==layer)next.layer=wanted;
 const groupId=item.type==='group'?item.id:item.type==='app'?siteGroup[item.id]?.id:null;
 if(groupId&&view.collapsed.includes(groupId))next.expand=[groupId];
 if(item.type==='app'&&!showsSite(view.filter,siteGroup,item.id))next.filter=ALL;
 if(item.type==='group'&&view.filter!==item.id)next.filter=item.id;
 return next;
}

export function openPeek(previous,{item,change,before,panned=false}){
 return {
  ...change,item:{type:item.type,id:item.id,name:item.name},key:nodeKey(item),groupId:item.type==='group'?item.id:null,
  n:(previous?.n||0)+1,before:previous?.before||before,moved:!!previous&&(previous.moved||panned),details:false,exporting:null,
 };
}

export const changesView=peek=>!!peek&&!!(peek.layer||peek.filter!==null||peek.expand.length);
export const movedPeek=peek=>peek&&!peek.moved?{...peek,moved:true}:peek;
export const detailsPeek=(peek,details)=>peek&&peek.details!==details?{...peek,details}:peek;

export function ownChoice(peek,kind,id){
 if(!peek)return peek;
 if(kind==='layer')return {...peek,layer:null};
 if(kind==='filter')return {...peek,filter:null};
 return {...peek,expand:peek.expand.filter(x=>x!==id)};
}

export const needsExportView=peek=>!!peek&&!!(peek.layer||peek.expand.length);
export const exportPeek=(peek,kind)=>peek&&{...peek,exporting:kind};
export const peekedLayer=(layer,peek)=>(!peek?.exporting&&peek?.layer)||layer;
export const peekedView=(view,peek)=>peek?{collapsed:peek.exporting?view.collapsed:view.collapsed.filter(id=>!peek.expand.includes(id)),filter:peek.filter??view.filter}:view;

export function peekSentences(peek,groups){
 if(!peek)return [];
 const name=id=>groups.find(g=>g.id===id)?.name,out=[];
 if(peek.layer)out.push('Showing the '+LAYERS.find(([id])=>id===peek.layer)[1]+' layer.');
 for(const id of peek.expand)out.push('Opened the group '+name(id)+'.');
 if(peek.filter===ALL)out.push('Showing all groups.');
 else if(peek.filter!==null)out.push('Showing only the group '+name(peek.filter)+'.');
 return out;
}
export const peekLine=(peek,groups)=>peekSentences(peek,groups).join(' ')||'Showing '+peek.item.name+'.';

export function peekReturn(peek,{panned=false}={}){
 return {sel:peek.before.sel??null,position:panned||peek.moved?null:{t:peek.before.t,mode:peek.before.mode}};
}
