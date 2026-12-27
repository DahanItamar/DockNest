import test from 'node:test';
import assert from 'node:assert/strict';
import {layoutMap} from '../web/map/layout.js';
import {prunePositions} from '../web/map/saved-layout.js';
import {LAYERS,loadLayer,saveLayer,availableLayers,effectiveLayer,layerInputs,backupLine,isLayer} from '../web/map/layers.js';

const store=(initial={})=>{const data={...initial};return {data,getItem:key=>key in data?data[key]:null,setItem:(key,value)=>{data[key]=String(value)},removeItem:key=>{delete data[key]}}};
const servers=[{id:'s1',name:'server-a'}];
const sites=[{id:'wiki',serverId:'s1',name:'wiki'},{id:'shop',serverId:'s1',name:'shop'}];
const everything={
 storage:[{id:'t1',name:'local-disk'}],backupOf:{wiki:'t1',shop:'t1'},links:[{id:'shop~wiki',a:'shop',b:'wiki',kind:'volume'}],
 alerts:{channels:[{id:'c1',name:'ops'}],rules:[{id:'r1',channelId:'c1',sourceKind:'docknest',sourceId:null}]},
 domains:[{id:'wiki.example.test',serverId:'s1',ownerSiteId:'wiki'}],
};
const count=layout=>({storage:layout.storage.length,backups:layout.backupPaths.length,links:layout.linkPaths.length,alerts:layout.alerts.length,rules:layout.rulePaths.length,domains:layout.domains.length});

test('four single-select layers, Apps first',()=>{
 assert.deepEqual(LAYERS.map(([id])=>id),['apps','backups','domains','alerts']);
 assert.ok(isLayer('alerts'));assert.ok(!isLayer('coverage'));assert.ok(!isLayer(null));
});

test('each layer feeds the layout only its own inputs',()=>{
 const run=layer=>count(layoutMap(servers,sites,layerInputs(layer,everything)));
 assert.deepEqual(run('apps'),{storage:0,backups:0,links:1,alerts:0,rules:0,domains:0});
 assert.deepEqual(run('backups'),{storage:1,backups:2,links:0,alerts:0,rules:0,domains:0});
 assert.deepEqual(run('domains'),{storage:0,backups:0,links:0,alerts:0,rules:0,domains:1});
 assert.deepEqual(run('alerts'),{storage:0,backups:0,links:0,alerts:1,rules:1,domains:0});
 for(const [id] of LAYERS){const layout=layoutMap(servers,sites,layerInputs(id,everything));assert.equal(layout.servers.length,1);assert.equal(layout.sites.length,2)}
});

test('hiding a layer keeps saved positions when the full lists are given to prunePositions',()=>{
 const saved={'server:s1':{x:10,y:10},'site:wiki':{x:200,y:40},'storage:t1':{x:400,y:80},'alert:c1':{x:600,y:80},'domain:wiki.example.test':{x:0,y:200},'site:gone':{x:1,y:1}};
 const kept=prunePositions(saved,{server:['s1'],site:['wiki','shop'],storage:['t1'],alert:['c1'],domain:['wiki.example.test']});
 assert.deepEqual(Object.keys(kept).sort(),['alert:c1','domain:wiki.example.test','server:s1','site:wiki','storage:t1']);
 const shown=layoutMap(servers,sites,{...layerInputs('backups',everything),positions:kept});
 assert.deepEqual({x:shown.keys['storage:t1'].x,y:shown.keys['storage:t1'].y},{x:400,y:80});
 const hidden=layoutMap(servers,sites,{...layerInputs('apps',everything),positions:kept});
 assert.equal(hidden.keys['storage:t1'],undefined);
 assert.equal(hidden.keys['site:wiki'].x,200);
 const again=layoutMap(servers,sites,{...layerInputs('backups',everything),positions:kept});
 assert.deepEqual({x:again.keys['storage:t1'].x,y:again.keys['storage:t1'].y},{x:400,y:80});
});

test('layers that cannot be used are not offered and fall back to Apps',()=>{
 assert.deepEqual(availableLayers({backups:false,domains:false,alerts:false}),['apps']);
 assert.deepEqual(availableLayers({backups:true,domains:false,alerts:true}),['apps','backups','alerts']);
 assert.deepEqual(availableLayers({backups:true,domains:true,alerts:true}),['apps','backups','domains','alerts']);
 assert.equal(effectiveLayer('alerts',['apps','backups']),'apps');
 assert.equal(effectiveLayer('backups',['apps','backups']),'backups');
});

test('the choice is remembered per user',()=>{
 const local=store();
 assert.equal(loadLayer('u1',local),'apps');
 saveLayer('u1','backups',local);
 assert.equal(loadLayer('u1',local),'backups');
 assert.equal(loadLayer('u2',local),'apps');
 local.setItem('docknest-map-layer:u1','nonsense');
 assert.equal(loadLayer('u1',local),'apps');
});

test('the old Domains switch is migrated once and removed',()=>{
 const on=store({'docknest-map-domains:u1':'on'});
 assert.equal(loadLayer('u1',on),'domains');
 assert.deepEqual(on.data,{'docknest-map-layer:u1':'domains'});
 const off=store({'docknest-map-domains:u1':'off'});
 assert.equal(loadLayer('u1',off),'apps');
 assert.deepEqual(off.data,{'docknest-map-layer:u1':'apps'});
 const both=store({'docknest-map-domains:u1':'on','docknest-map-layer:u1':'alerts'});
 assert.equal(loadLayer('u1',both),'alerts');
});

test('storage that throws or is missing gives Apps',()=>{
 const broken={getItem(){throw new Error('blocked')},setItem(){throw new Error('blocked')},removeItem(){throw new Error('blocked')}};
 assert.equal(loadLayer('u1',broken),'apps');
 assert.doesNotThrow(()=>saveLayer('u1','alerts',broken));
 assert.equal(loadLayer('u1',undefined),'apps');
});

test('the Apps layer captions only problems and the Backups layer also says when the app was backed up',()=>{
 const at=new Date(Date.now()-2*3600e3).toISOString();
 assert.equal(backupLine('apps',{failed:false,capturedAt:at}),null);
 for(const layer of ['apps','backups'])assert.deepEqual(backupLine(layer,{locked:true,failed:false,capturedAt:at}),{text:'Needs recovery',warn:true});
 assert.deepEqual(backupLine('backups',{failed:false,capturedAt:at}),{text:'Backed up 2 hours ago',warn:false});
 assert.deepEqual(backupLine('backups',{failed:true,capturedAt:at}),{text:'Last backup failed',warn:true});
 assert.deepEqual(backupLine('backups',{failed:false,never:true,capturedAt:undefined}),{text:'Not backed up yet',warn:true});
 assert.deepEqual(backupLine('backups',{failed:false,never:false,capturedAt:'unreadable'}),{text:'Backup time not known',warn:false});
 assert.equal(backupLine('apps',{failed:false,never:false,capturedAt:'unreadable'}),null);
});
