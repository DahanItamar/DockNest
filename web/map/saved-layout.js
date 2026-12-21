const LIMIT=100000,NODE=/^(server|site|storage|alert|docknest|domain):./;
const keyOf=userId=>'docknest-map-layout:'+(userId||'');
const ok=v=>typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<=LIMIT;

export function cleanPositions(value){
 if(!value||typeof value!=='object'||Array.isArray(value))return {};
 return Object.fromEntries(Object.entries(value).filter(([k,p])=>NODE.test(k)&&p&&ok(p.x)&&ok(p.y)).map(([k,p])=>[k,{x:p.x,y:p.y}]));
}
const LAYER={server:'apps',site:'apps',storage:'backups',alert:'alerts',docknest:'alerts',domain:'domains'};
export const layerOf=key=>LAYER[key.slice(0,key.indexOf(':'))];
const cleanKept=v=>Array.isArray(v)?Object.fromEntries(v.filter(k=>typeof k==='string'&&NODE.test(k)).map(k=>[k,true])):{};
export function loadLayout(userId){
 try{
  const saved=JSON.parse(localStorage.getItem(keyOf(userId))||'{}');
  if(saved&&saved.v===2)return {offsets:cleanPositions(saved.offsets),legacy:cleanPositions(saved.legacy),classic:saved.classic===true,kept:cleanKept(saved.kept)};
  return {offsets:{},legacy:cleanPositions(saved),classic:false,kept:{}};
 }catch{return {offsets:{},legacy:{},classic:false,kept:{}}}
}
const heldKeys=(offsets,kept)=>Object.keys(kept).filter(k=>kept[k]&&offsets[k]).sort();
export function saveLayout(userId,offsets,legacy={},classic=false,kept={}){
 try{
  const hasLegacy=Object.keys(legacy).length>0;
  if(Object.keys(offsets).length||hasLegacy)localStorage.setItem(keyOf(userId),JSON.stringify({v:2,offsets,...(classic&&Object.keys(offsets).length?{classic:true}:{}),...(heldKeys(offsets,kept).length?{kept:heldKeys(offsets,kept)}:{}),...(hasLegacy?{legacy}:{})}));
  else localStorage.removeItem(keyOf(userId));
 }catch{}
}
export function convertLegacy(legacy,autos){
 const offsets={},rest={};
 for(const [key,p] of Object.entries(legacy)){
  const layer=autos[layerOf(key)];
  if(!layer){rest[key]=p;continue}
  const auto=layer[key];
  if(auto&&(p.x!==auto.x||p.y!==auto.y))offsets[key]={x:p.x-auto.x,y:p.y-auto.y};
 }
 return {offsets,rest};
}
export const offsetOf=(auto,x,y)=>x===auto.x&&y===auto.y?null:{x:x-auto.x,y:y-auto.y};
export function prunePositions(positions,known){
 const ids=Object.fromEntries(Object.entries(known).map(([kind,list])=>[kind,list&&new Set(list)]));
 const keep=Object.entries(positions).filter(([key])=>{const at=key.indexOf(':'),set=ids[key.slice(0,at)];return !set||set.has(key.slice(at+1))});
 return keep.length===Object.keys(positions).length?positions:Object.fromEntries(keep);
}
