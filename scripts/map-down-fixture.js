import {createMock} from './groups-notes-fixture.js';

const ago=hours=>new Date(Date.now()-hours*3600000).toISOString();
export const ids=Object.fromEntries(['shop','shopDb','photos','wiki','ledger','orders','hebrew','blog','wikiB'].map((name,i)=>[name,`${String(i+1).repeat(8)}-1111-4111-8111-111111111111`]));
export const hebrew='מערכת ההזמנות של הסניף הצפוני';
const server=(id,name)=>({id,name,host:name+'.example.invalid',port:22,username:'root',status:'connected',capabilities:{freeBytes:57*1024**3,composeVersion:'v2.29.1',nginx:false,certbot:false}});
export const servers=[server('a','atlas'),server('b','boreas')];
const site=(key,name,serverId,domains=[])=>({id:ids[key],name,serverId,config:{containers:[0],domains}});
export const sites=()=>[
 site('orders','customer-orders-and-invoicing-archive-for-all-branches','a'),site('ledger','Ledger','a'),site('hebrew',hebrew,'a'),
 site('shop','Shop','a',['shop.example.invalid']),site('shopDb','Shop DB','a'),site('photos','Photos','a',['photos.example.invalid']),site('wiki','Wiki','a',['wiki.example.invalid']),
 site('blog','Blog','b'),site('wikiB','Wiki','b')];
export const domains=['wiki','photos','shop'].map(name=>({domain:name+'.example.invalid',serverId:'a',siteId:ids[name],hops:null,checkedAt:null,trigger:null}));
export const storage={activeTargetId:'s3',targets:[{id:'s3',name:'Main S3',kind:'s3',status:'connected',trackedBytes:5*1024**3},{id:'nas',name:'Basement NAS',kind:'sftp',status:'connected',trackedBytes:1024**3}]};
export function downMock(){
 const mock=createMock();
 mock.groups=[{id:'g-client',name:'Client A',siteIds:[ids.shop,ids.shopDb],updatedAt:'2026-12-01T00:00:00.000Z'},{id:'g-media',name:'Media',siteIds:[ids.photos,ids.wiki],updatedAt:'2026-12-01T00:00:00.000Z'}];
 mock.state={backupStates:Object.fromEntries(sites().map((item,i)=>[item.id,{lastBackup:item.id===ids.ledger?null:{id:'bk'+i,capturedAt:ago(i+2),size:1024,targetId:'s3',integrity:'passed'},lastGoodBackup:null,hasCheckedBackup:true,locked:false,failedBackupJob:null,attentionJob:null}]))};
 return mock;
}

const s3={targetId:'s3',name:'Main S3'},nas={targetId:'nas',name:'Basement NAS'},recovery={seconds:240,phases:[],provenAt:ago(72),stale:false,mayBeLow:false};
const listed=new Map(sites().map(item=>[item.id,item]));
export const row=(key,result,reason,{hours=4,places=[s3],risks=[],test='passed',stale=false,why=null,name,serverId='a'}={})=>({siteId:ids[key]??key,name:name??listed.get(ids[key]).name,serverId:listed.get(ids[key])?.serverId??serverId,why,result,reason,risks,backup:hours===null?null:{id:'bk',capturedAt:ago(hours),places},test:{state:test,at:test==='never'?null:ago(72)},recovery:test==='passed'?{...recovery,stale}:null});
const answer=(kind,id,rows,extra={})=>({scope:{kind,id},computedAt:new Date().toISOString(),dockNest:'elsewhere',dockNestWhy:null,kit:null,onServerId:null,main:null,counts:Object.fromEntries(['recoverable','atRisk','lost','unknown'].map(result=>[result,rows.filter(item=>item.result===result).length])),apps:rows,others:[],unsureOthers:0,order:null,removedApps:0,...extra});
const lost=[row('ledger','lost','never',{hours:null,test:'never'}),row('orders','lost','all_gone',{hours:null})];
const order=(extra={})=>({steps:[[ids.shopDb],[ids.shop],[ids.wiki,ids.photos],[ids.hebrew]],blocked:[ids.orders,ids.ledger],links:'ok',needs:[{siteId:ids.hebrew,needsId:ids.ledger,state:'lost'},{siteId:ids.hebrew,needsId:ids.shopDb,state:'refused'},{siteId:ids.hebrew,needsId:ids.photos,state:'unknown'}],...extra});
const middle=[
 row('shopDb','atRisk','kept',{hours:5,test:'never',risks:[{code:'fixed_ip'},{code:'never_tested'}]}),
 row('hebrew','atRisk','kept',{hours:8,test:'failed',risks:[{code:'needs_lost',name:'Ledger'},{code:'needs_refused',name:'Shop DB'},{code:'needs_unknown',name:'Photos'},{code:'test_failed'},{code:'unowned',name:'redis-cache'}]}),
 row('photos','unknown','place',{places:[nas],why:'network'}),row('shop','recoverable','kept'),row('wiki','recoverable','kept',{hours:2,stale:true})];
const every=(reason,places)=>['shopDb','hebrew','photos','shop','wiki'].map(key=>row(key,'unknown',reason,{places,why:reason==='place'?'scan':null}));

export const views={
 server:()=>answer('server','a',[...lost,...middle],{others:[row('blog','atRisk','kept',{hours:10,test:'never',risks:[{code:'never_tested'}]})],unsureOthers:1,order:order(),removedApps:2}),
 serverB:()=>answer('server','b',[row('blog','recoverable','kept')],{order:{steps:[[ids.blog]],blocked:[],links:'partial',needs:[]}}),
 here:()=>answer('server','a',[...lost,...every('kit',[s3])],{dockNest:'here',kit:{state:'none',createdAt:null,lastCheck:null},order:order()}),
 unknown:()=>answer('server','a',[...lost,...every('place',[s3])],{dockNest:'unknown',dockNestWhy:'scan',kit:{state:'none',createdAt:null,lastCheck:null},order:order({links:'never',needs:[],steps:[[ids.shopDb],[ids.photos],[ids.shop],[ids.wiki],[ids.hebrew]]})}),
 operator:()=>answer('server','a',[...lost,row('shopDb','atRisk','kept',{hours:5,test:'never',risks:[{code:'never_tested'},{code:'kit_admin'}]}),row('photos','unknown','place',{places:[nas],why:'scan'}),row('hebrew','unknown','kit_admin'),row('shop','atRisk','kept',{risks:[{code:'kit_admin'}]}),row('wiki','atRisk','kept',{hours:2,risks:[{code:'kit_admin'}]})],{dockNest:null,order:order()}),
 storage:()=>answer('storage','s3',[row('wikiB','atRisk','none_left',{hours:null}),row('orders','atRisk','none_left',{hours:null}),
  row('shopDb','atRisk','kept',{hours:26,places:[nas],test:'never',risks:[{code:'never_tested'}]}),row('hebrew','atRisk','kept',{hours:26,places:[nas],risks:[{code:'same_machine'}]}),
  row('photos','unknown','place',{places:[nas],why:'network'}),row('shop','recoverable','kept',{hours:6,places:[nas]}),row('wiki','recoverable','kept',{hours:6,places:[nas]})],{dockNest:null,main:'default',onServerId:'b'}),
 joined:()=>answer('server','a',[row('shop','lost','all_gone',{hours:null}),row('blog','recoverable','kept'),{...row('wikiB','unknown','place',{places:[nas],why:'proxy'}),siteId:'99999999-9999-4999-8999-999999999999',name:'Just added'},row('ledger','atRisk','kept',{risks:[{code:'locked_lost'},{code:'external_storage'},{code:'kit_sign_in',name:'Kit drive'},{code:'kit_unchecked'}]})],{dockNest:'unknown',dockNestWhy:'copies',order:order({steps:[['99999999-9999-4999-8999-999999999999'],[ids.blog]],blocked:[ids.shop],needs:[]})}),
 empty:()=>answer('server','b',[]),
 emptyStorage:()=>answer('storage','nas',[],{dockNest:null}),
};
export const fleet=count=>Array.from({length:count},(_,i)=>({id:`aaaaaaaa-0000-4000-8000-${String(i).padStart(12,'0')}`,name:'service-'+String(i).padStart(3,'0'),serverId:'a',config:{containers:[0],domains:[]}}));
export const fleetView=list=>answer('server','a',list.map((item,i)=>row(item.id,['lost','atRisk','unknown','recoverable'][Math.floor(i/(list.length/4))],['never','kept','place','kept'][Math.floor(i/(list.length/4))],{name:item.name,why:'network'})),{order:{steps:list.slice(list.length/4).map(item=>[item.id]),blocked:list.slice(0,list.length/4).map(item=>item.id),links:'ok',needs:[]}});
