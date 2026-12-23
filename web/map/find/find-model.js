import {cleanLine} from '../../../shared/plain-text.js';
import {count} from '../../plural.js';

export const SHOWN=30;
const TYPES=['app','server','storage','domain','group'];
export const normalize=value=>cleanLine(value).normalize('NFKC').toLowerCase();

export function buildIndex({apps=[],servers=[],storage=[],domains=[],groups=[]}){
 const entry=(type,id,name,line,server='')=>({type,id,name,line,server,key:type+':'+id+':'+name,match:normalize(name),help:normalize(server)});
 return [
  ...apps.map(a=>entry('app',a.id,a.name,a.server?'App on '+a.server:'App, not on a server',a.server||'')),
  ...servers.map(s=>entry('server',s.id,s.name,'Server')),
  ...storage.map(t=>entry('storage',t.id,t.name,'Backup storage')),
  ...domains.map(d=>entry('domain',d.id,d.name,d.app?'Domain of '+d.app:'Domain')),
  ...groups.map(g=>entry('group',g.id,g.name,'Group, '+count(g.apps,'app'))),
 ];
}

function rankOf(item,query){
 if(item.match===query)return 0;
 if(item.match.startsWith(query))return 1;
 if(item.match.split(/[\s._/-]+/).some(word=>word.startsWith(query)))return 2;
 return item.match.includes(query)?3:4;
}
export function search(index,text){
 const query=normalize(text),words=query.split(' ').filter(Boolean);
 if(!words.length)return [];
 return index.filter(item=>words.every(word=>item.match.includes(word)||item.help.includes(word)))
  .map(item=>({item,rank:rankOf(item,query)}))
  .sort((a,b)=>a.rank-b.rank||TYPES.indexOf(a.item.type)-TYPES.indexOf(b.item.type)||a.item.name.localeCompare(b.item.name)||a.item.server.localeCompare(b.item.server))
  .map(x=>x.item);
}

const NOT_TEXT=['radio','checkbox','button','submit','reset','range','color','file','image'];
const TEXT_FIELDS='input'+NOT_TEXT.map(type=>':not([type='+type+'])').join('')+',textarea,[contenteditable]:not([contenteditable=false])';

export function slashOpens(event,root){
 if(event.key!=='/'||event.ctrlKey||event.metaKey||event.altKey||event.isComposing||event.defaultPrevented)return false;
 const target=event.target;
 if(target?.isContentEditable||target?.closest?.(TEXT_FIELDS))return false;
 return !root.querySelector('dialog[open],[role=menu]');
}
