import {age} from '../age.js';
import {appProblems} from './attention.js';

export const LAYERS=[['apps','Apps'],['backups','Backups'],['domains','Domains'],['alerts','Alerts']];
export const NOTES={
 backups:'Backups layer: each app shows its last backup. Lines go to where the backup is kept.',
 domains:'Domains layer: each domain is drawn to the server it points at.',
 alerts:'Alerts layer: alert channels and the lines that feed them.',
};
export const layerNoteText=(layer,seesStorage)=>layer==='backups'&&!seesStorage?'Backups layer: each app shows its last backup. Where backups are kept is not shown here.':NOTES[layer];
const NONE={channels:[],rules:[]};
const layerKey=userId=>'docknest-map-layer:'+(userId||'');
const legacyKey=userId=>'docknest-map-domains:'+(userId||'');
export const isLayer=value=>LAYERS.some(([id])=>id===value);

export function loadLayer(userId,store=globalThis.localStorage){
 try{
  const saved=store.getItem(layerKey(userId));
  if(isLayer(saved))return saved;
  const old=store.getItem(legacyKey(userId));
  if(old===null)return 'apps';
  const layer=old==='on'?'domains':'apps';
  store.setItem(layerKey(userId),layer);
  store.removeItem(legacyKey(userId));
  return layer;
 }catch{return 'apps'}
}
export function saveLayer(userId,layer,store=globalThis.localStorage){
 try{store.setItem(layerKey(userId),layer)}catch{}
}

export const availableLayers=({backups,domains,alerts})=>LAYERS.map(([id])=>id).filter(id=>id==='apps'||(id==='backups'&&backups)||(id==='domains'&&domains)||(id==='alerts'&&alerts));
export const effectiveLayer=(layer,available)=>available.includes(layer)?layer:'apps';

export const layerInputs=(layer,{storage,backupOf,links,alerts,domains})=>({
 storage:layer==='backups'?storage:[],
 backupOf:layer==='backups'?backupOf:{},
 links:layer==='apps'?links:[],
 alerts:layer==='alerts'?alerts:NONE,
 domains:layer==='domains'?domains:[],
});

export function backupLine(layer,facts){
 const when=facts.capturedAt?age(facts.capturedAt):'',[problem]=appProblems({...facts,connected:true,reviewDue:false});
 if(problem)return {text:problem,warn:true};
 return layer==='backups'?{text:when?'Backed up '+when:'Backup time not known',warn:false}:null;
}
