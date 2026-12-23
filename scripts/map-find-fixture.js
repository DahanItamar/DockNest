import {createMock,ids,baseSites,servers as baseServers} from './groups-notes-fixture.js';

export {ids};
const ago=hours=>new Date(Date.now()-hours*3600000).toISOString();
export const fleet=[...baseServers,{id:'c',name:'server-c',host:'c.example.invalid',port:22,username:'root',status:'error',capabilities:{}}];
export const hebrew='מערכת הזמנות';
export const extraIds={monitor:'77777777-7777-4777-8777-777777777777',ledger:'88888888-8888-4888-8888-888888888888',twin:'99999999-9999-4999-8999-999999999999'};
export function findSites(){
 return [...baseSites(),
  {id:extraIds.monitor,name:'monitor',serverId:'c',config:{containers:[0],domains:[]}},
  {id:extraIds.ledger,name:hebrew,serverId:'a',config:{containers:[0],domains:[]}},
  {id:extraIds.twin,name:'wiki',serverId:'b',config:{containers:[0],domains:[]}}];
}
const backupState=(hours,extra={})=>({lastBackup:{id:'bk',capturedAt:ago(hours),size:1024,targetId:'s3',integrity:'passed'},lastGoodBackup:null,hasCheckedBackup:false,locked:false,failedBackupJob:null,attentionJob:null,...extra});
export function findStates(sites){
 const states=Object.fromEntries(sites.map((s,i)=>[s.id,backupState(i+2)]));
 states[ids.blog]=backupState(30,{failedBackupJob:{id:'j1',status:'failed',createdAt:ago(1)}});
 states[ids.shop]=backupState(40,{locked:true,attentionJob:{id:'j2',status:'recovery_required'}});
 return states;
}
export function findMock(sites=findSites()){
 const mock=createMock();mock.state={backupStates:findStates(sites)};return mock;
}
const hop=(state,reason)=>({state,reason,params:{}});
const domain=(name,serverId,siteId,hops)=>({domain:name,serverId,siteId,hops,checkedAt:hops?ago(1):null,trigger:hops?'manual':null});
export const findDomains=[
 domain('wiki.example.invalid','a',ids.wiki,{dns:hop('ok','points-to-server'),proxy:hop('ok','routed'),app:hop('ok','running'),certificate:hop('ok','valid')}),
 domain('blog.example.invalid','b',ids.blog,{dns:hop('fail','no-record'),proxy:hop('unknown','skipped'),app:hop('unknown','skipped'),certificate:hop('unknown','skipped')}),
 domain('shop.example.invalid','a',ids.shop,{dns:hop('ok','points-to-server'),proxy:hop('ok','routed'),app:hop('ok','running'),certificate:hop('warn','expires-soon')}),
 domain('photos.example.invalid','a',ids.photos,null),
];
export const findAlerts={nodes:[{id:'al1',name:'Team chat',provider:'slack',needsConnection:true,lastSend:null},{id:'al2',name:'Night mail',provider:'smtp',needsConnection:false,lastSend:'ok'}],rules:[],providers:[{id:'slack',label:'Slack'},{id:'smtp',label:'Email'}],connections:[]};
export const findStorage={activeTargetId:'s3',targets:[
 {id:'s3',name:'Main S3',kind:'s3',status:'connected',trackedBytes:5*1024**3},
 {id:'drive',name:'Office drive',kind:'rclone',backend:'drive',status:'needs_reconnect',needsReconnect:true,lastTestFailedAt:ago(5),trackedBytes:0},
]};
export const scenario={domains:findDomains,alerts:findAlerts,storage:findStorage};
