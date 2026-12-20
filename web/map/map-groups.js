import {cleanLine} from '../../shared/plain-text.js';

export const MAX_GROUPS=50,MAX_NAME=60,NONE='none',ALL='all';
const VIEW_KEY=userId=>'docknest-map-groups:'+(userId||'');
const UNIT=text=>[...text].slice(0,MAX_NAME).join('');

export const cleanName=text=>UNIT(cleanLine(text));
export const sameName=(a,b)=>cleanName(a).toLowerCase()===cleanName(b).toLowerCase();

export function cleanGroups(value){
 if(!Array.isArray(value))return [];
 return value.filter(g=>g&&typeof g.id==='string'&&typeof g.name==='string'&&Array.isArray(g.siteIds)&&typeof g.updatedAt==='string').map(g=>({id:g.id,name:cleanName(g.name),siteIds:g.siteIds.filter(x=>typeof x==='string'),updatedAt:g.updatedAt})).filter(g=>g.name&&g.siteIds.length).sort((a,b)=>a.name.toLowerCase()<b.name.toLowerCase()?-1:a.name.toLowerCase()>b.name.toLowerCase()?1:a.id<b.id?-1:1);
}
export function siteGroupOf(groups,sites){
 const live=new Set(sites.map(s=>s.id)),out={};
 for(const g of groups){const mine=g.siteIds.filter(id=>live.has(id));for(const id of mine)out[id]={id:g.id,name:g.name,count:mine.length}}
 return out;
}

export function cleanView(value,groups){
 const known=new Set(groups.map(g=>g.id)),own=value&&typeof value==='object'&&!Array.isArray(value)?value:{};
 const collapsed=Array.isArray(own.collapsed)?[...new Set(own.collapsed.filter(id=>known.has(id)))]:[];
 const filter=own.filter===NONE||known.has(own.filter)?own.filter:ALL;
 return {collapsed,filter};
}
export function loadView(userId){
 try{const v=JSON.parse(localStorage.getItem(VIEW_KEY(userId))||'{}');return {collapsed:Array.isArray(v.collapsed)?v.collapsed.filter(x=>typeof x==='string'):[],filter:typeof v.filter==='string'?v.filter:ALL}}catch{return {collapsed:[],filter:ALL}}
}
export function saveView(userId,view){
 try{if(view.collapsed.length||view.filter!==ALL)localStorage.setItem(VIEW_KEY(userId),JSON.stringify(view));else localStorage.removeItem(VIEW_KEY(userId))}catch{}
}
export const toggleCollapsed=(view,id)=>({...view,collapsed:view.collapsed.includes(id)?view.collapsed.filter(x=>x!==id):[...view.collapsed,id]});
export const showsSite=(filter,siteGroup,siteId)=>filter===ALL||(filter===NONE?!siteGroup[siteId]:siteGroup[siteId]?.id===filter);
export const filterLabel=(filter,groups)=>filter===ALL?'All groups':filter===NONE?'Not in a group':groups.find(g=>g.id===filter)?.name||'All groups';

export function listRows(sites,siteGroup,collapsed){
 if(!sites.some(s=>siteGroup[s.id]))return sites.map(site=>({site,key:site.id}));
 const runs=[];
 for(const site of sites){
  const group=siteGroup[site.id]||null,last=runs.at(-1);
  if(last&&(last.group?.id||null)===(group?.id||null))last.sites.push(site);else runs.push({group,sites:[site]});
 }
 return runs.flatMap(run=>{
  const shut=!!run.group&&collapsed.includes(run.group.id);
  return [{head:true,key:'head:'+(run.group?run.group.id:'none'),group:run.group,total:run.sites.length,collapsed:shut},...(shut?[]:run.sites.map(site=>({site,key:site.id})))];
 });
}

export const collapsedId=(groupId,serverId)=>'group:'+groupId+':'+(serverId||'');
export const isCollapsedId=id=>typeof id==='string'&&id.startsWith('group:');
export const groupIdOf=id=>id.split(':')[1];

export function collapseSites({sites,siteGroup,collapsed,backupOf={},links=[]}){
 const shut=new Set(collapsed),members=new Map(),remap={};
 for(const s of sites){
  const g=siteGroup[s.id];
  if(!g||!shut.has(g.id))continue;
  const id=collapsedId(g.id,s.serverId);
  if(!members.has(id))members.set(id,{id,groupId:g.id,name:g.name,serverId:s.serverId,memberIds:[]});
  members.get(id).memberIds.push(s.id);remap[s.id]=id;
 }
 if(!members.size)return {sites,backupOf,links,collapsedNodes:{},remap:{}};
 const nodes=[...members.values()].map(n=>({id:n.id,serverId:n.serverId,name:n.name,groupId:n.groupId,memberIds:n.memberIds,group:true}));
 const kept=sites.filter(s=>!remap[s.id]);
 const stores=Object.fromEntries(nodes.map(n=>{const set=new Set(n.memberIds.map(id=>backupOf[id]||null));return [n.id,set.size===1?[...set][0]:null]}));
 const nextBackup={};for(const s of kept)if(backupOf[s.id])nextBackup[s.id]=backupOf[s.id];
 for(const n of nodes)if(stores[n.id])nextBackup[n.id]=stores[n.id];
 const seen=new Set(),nextLinks=[];
 for(const l of links){
  const a=remap[l.a]||l.a,b=remap[l.b]||l.b;
  if(a===b)continue;
  const key=a<b?a+'~'+b:b+'~'+a;
  if(seen.has(key))continue;
  seen.add(key);nextLinks.push({...l,id:key,a,b});
 }
 return {sites:[...kept,...nodes],backupOf:nextBackup,links:nextLinks,collapsedNodes:Object.fromEntries(nodes.map(n=>[n.id,n])),remap};
}

export function createGroupsClient(api){
 const id=x=>encodeURIComponent(x);
 return {
  list:()=>api('/map-groups'),
  create:(body)=>api('/map-groups',body),
  update:(groupId,body)=>api('/map-groups/'+id(groupId),body,'PATCH'),
  remove:(groupId,expectedUpdatedAt)=>api('/map-groups/'+id(groupId)+'?expectedUpdatedAt='+id(expectedUpdatedAt),undefined,'DELETE')
 };
}
