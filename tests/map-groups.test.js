import test from 'node:test';
import assert from 'node:assert/strict';
import {layoutMap,groupForList} from '../web/map/layout.js';
import {mapScene,renderSvg} from '../web/map/export.js';
import {cleanName,cleanGroups,siteGroupOf,cleanView,collapseSites,listRows,showsSite,toggleCollapsed,loadView,saveView,ALL,NONE,collapsedId,isCollapsedId,groupIdOf} from '../web/map/map-groups.js';
import {impactFor} from '../web/linked/linked.js';
import {cleanLine,cleanBlock} from '../shared/plain-text.js';

const servers=[{id:'s1',name:'server-a'},{id:'s2',name:'server-b'}];
const sites=[
 {id:'wiki',serverId:'s1',name:'wiki'},{id:'photos',serverId:'s1',name:'photos'},{id:'media',serverId:'s1',name:'media'},
 {id:'shop',serverId:'s1',name:'shop'},{id:'shop-db',serverId:'s1',name:'shop-db'},{id:'blog',serverId:'s2',name:'blog'},
];
const groups=cleanGroups([
 {id:'g-media',name:'Media',siteIds:['photos','media'],updatedAt:'2026-12-01T00:00:00.000Z'},
 {id:'g-client',name:'Client A',siteIds:['shop','shop-db','blog'],updatedAt:'2026-12-01T00:00:00.000Z'},
]);
const siteGroup=siteGroupOf(groups,sites);

test('names lose control and direction characters and are cut to 60 characters',()=>{
 assert.equal(cleanName('  Client\u202e A\u0000\n  B  '),'Client A B');
 assert.equal([...cleanName('x'.repeat(200))].length,60);
 assert.equal(cleanName('\u202a\u202c'),'');
 assert.equal(cleanLine('a\u200fb\u2066c'),'a b c');
 assert.equal(cleanBlock('one\r\ntwo\u202e\u0007\tthree'),'one\ntwo three');
});

test('groups from the server are cleaned, ordered by name and tied to live apps only',()=>{
 assert.deepEqual(cleanGroups([{id:'b',name:'b',siteIds:['x'],updatedAt:'t'},{id:'a',name:'A',siteIds:['y'],updatedAt:'t'},{id:'c',name:'',siteIds:['z'],updatedAt:'t'},{id:'d',name:'d',siteIds:[],updatedAt:'t'},null,'x']).map(g=>g.id),['a','b']);
 assert.deepEqual(cleanGroups('nope'),[]);
 assert.deepEqual(siteGroup.photos,{id:'g-media',name:'Media',count:2});
 assert.equal(siteGroup.wiki,undefined);
 assert.equal(siteGroupOf(groups,sites.filter(s=>s.id!=='blog')).shop.count,2,'removed apps do not count');
});

test('without groups the layout is exactly what it was before',()=>{
 const plain=layoutMap(servers,sites),same=layoutMap(servers,sites,{siteGroup:{}});
 assert.deepEqual(same,plain);
 assert.deepEqual(plain.frames,[]);
 assert.deepEqual(plain.sites.filter(s=>s.serverId==='s1').map(s=>s.id),['media','photos','shop','shop-db','wiki']);
});

test('apps are ordered by group, ungrouped first, and the group frames wrap exactly their apps',()=>{
 const list=groupForList(servers,sites,siteGroup);
 assert.deepEqual(list[0].sites.map(s=>s.id),['wiki','shop','shop-db','media','photos']);
 const l=layoutMap(servers,sites,{siteGroup});
 assert.deepEqual(l.sites.filter(s=>s.serverId==='s1').map(s=>s.id),['wiki','shop','shop-db','media','photos']);
 assert.equal(l.frames.length,3,'one frame per group and server');
 const frame=(id,server)=>l.frames.find(f=>f.id===id&&f.serverId===server),inside=(f,n)=>n.block.x>=f.x&&n.block.y>=f.y&&n.block.x+n.block.w<=f.x+f.w&&n.block.y+n.block.h<=f.y+f.h;
 for(const n of l.sites){
  for(const f of l.frames)assert.equal(inside(f,n),siteGroup[n.id]?.id===f.id&&n.serverId===f.serverId,n.id+' vs '+f.id);
 }
 for(const f of l.frames)assert.equal(f.count,l.sites.filter(n=>inside(f,n)).length,f.id+' on '+f.serverId+': the label counts the apps in that frame');
 const [a,b]=[frame('g-client','s1'),frame('g-media','s1')];
 assert.ok(a.y+a.h<=b.y||b.y+b.h<=a.y,'frames of one server do not overlap');
 for(const f of l.frames)assert.ok(f.y>=0&&f.y+f.h<=l.height);
});

test('frames follow custom positions and keep the picture inside its bounds',()=>{
 const base=layoutMap(servers,sites,{siteGroup}),moved=layoutMap(servers,sites,{siteGroup,positions:{'site:photos':{x:base.keys['site:photos'].x+400,y:base.keys['site:photos'].y}}});
 assert.equal(moved.custom,true);
 const f=moved.frames.find(x=>x.id==='g-media'&&x.serverId==='s1');
 assert.ok(f.x+f.w>base.keys['site:photos'].x+400);
 for(const g of moved.frames)assert.ok(g.x>=moved.x0&&g.x+g.w<=moved.x0+moved.width&&g.y>=moved.y0&&g.y+g.h<=moved.y0+moved.height);
});

test('a collapsed group is one node with a count, and its lines are merged',()=>{
 const backupOf={photos:'t1',media:'t1',shop:'t1',wiki:'t2'},links=[{id:'a',a:'photos',b:'media',kind:'volume'},{id:'b',a:'photos',b:'wiki',kind:'volume'},{id:'c',a:'media',b:'wiki',kind:'volume'}];
 const col=collapseSites({sites,siteGroup,collapsed:['g-media'],backupOf,links}),node=col.collapsedNodes[collapsedId('g-media','s1')];
 assert.deepEqual(node.memberIds,['photos','media']);
 assert.equal(col.sites.filter(s=>['photos','media'].includes(s.id)).length,0);
 assert.equal(col.backupOf[node.id],'t1','one shared storage stays');
 assert.equal(col.backupOf.photos,undefined);
 assert.deepEqual(col.links.map(l=>[l.a,l.b].sort().join('|')),[[node.id,'wiki'].sort().join('|')],'the link inside the group disappears and the two to wiki become one');
 assert.equal(collapseSites({sites,siteGroup,collapsed:[],backupOf,links}).sites,sites);
 const mixed=collapseSites({sites,siteGroup,collapsed:['g-client'],backupOf:{shop:'t1',blog:'t2',['shop-db']:'t1'},links:[]});
 assert.equal(mixed.backupOf[collapsedId('g-client','s1')],'t1');
 const l=layoutMap(servers,col.sites,{siteGroup,backupOf:col.backupOf,storage:[{id:'t1',name:'disk'},{id:'t2',name:'other'}],links:col.links});
 assert.ok(l.keys['site:'+node.id]);assert.equal(l.paths.filter(p=>p.id===node.id).length,1);
 assert.ok(isCollapsedId(node.id)&&groupIdOf(node.id)==='g-media');
});

test('the view keeps only groups that still exist and survives storage trouble',()=>{
 assert.deepEqual(cleanView({collapsed:['g-media','gone',7],filter:'gone'},groups),{collapsed:['g-media'],filter:ALL});
 assert.deepEqual(cleanView({collapsed:[],filter:NONE},groups),{collapsed:[],filter:NONE});
 assert.deepEqual(cleanView(null,groups),{collapsed:[],filter:ALL});
 assert.deepEqual(toggleCollapsed({collapsed:['a'],filter:ALL},'a'),{collapsed:[],filter:ALL});
 const store=new Map(),previous=globalThis.localStorage;
 globalThis.localStorage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
 try{
  saveView('u1',{collapsed:['g-media'],filter:'g-client'});
  assert.deepEqual(loadView('u1'),{collapsed:['g-media'],filter:'g-client'});
  assert.deepEqual(loadView('u2'),{collapsed:[],filter:ALL},'per user');
  saveView('u1',{collapsed:[],filter:ALL});assert.equal(store.size,0);
  store.set('docknest-map-groups:u3','{not json');assert.deepEqual(loadView('u3'),{collapsed:[],filter:ALL});
 }finally{globalThis.localStorage=previous}
});

test('the filter keeps only the chosen group, or only apps with no group',()=>{
 assert.equal(showsSite(ALL,siteGroup,'wiki'),true);
 assert.equal(showsSite('g-media',siteGroup,'photos'),true);assert.equal(showsSite('g-media',siteGroup,'wiki'),false);
 assert.equal(showsSite(NONE,siteGroup,'wiki'),true);assert.equal(showsSite(NONE,siteGroup,'photos'),false);
});

test('the phone list gets a heading per run, collapsed groups hide their rows, and no groups means no headings',()=>{
 const mine=groupForList(servers,sites,siteGroup)[0].sites;
 const rows=listRows(mine,siteGroup,[]);
 assert.deepEqual(rows.map(r=>r.head?'#'+(r.group?.name||'none')+r.total:r.site.id),['#none1','wiki','#Client A2','shop','shop-db','#Media2','media','photos']);
 assert.deepEqual(listRows(mine,siteGroup,['g-media']).map(r=>r.head?'#'+(r.group?.name||'none'):r.site.id),['#none','wiki','#Client A','shop','shop-db','#Media']);
 assert.equal(listRows(mine,siteGroup,['g-media']).find(r=>r.group?.id==='g-media').collapsed,true);
 assert.deepEqual(listRows(sites,{},[]).map(r=>r.site.id),sites.map(s=>s.id));
});

test('a linked-apps warning says which group an app belongs to',()=>{
 const info=impactFor([],{id:'photos',name:'photos'},()=>'x','move',{name:'Media',others:1}).info;
 assert.deepEqual(info.map(i=>i.before),['photos is in the group Media with 1 other app.']);
 assert.equal(impactFor([],{id:'photos',name:'photos'},()=>'x','move',{name:'Media',others:3}).info[0].before,'photos is in the group Media with 3 other apps.');
 assert.deepEqual(impactFor([],{id:'wiki',name:'wiki'},()=>'x','move').info,[]);
});

const colors={background:'#fff',node:'#fff',border:'#ccc',text:'#111',muted:'#666',line:'#999',accent:'#0b7a6b',font:'Inter, sans-serif'};
test('exported frames escape hostile group names in the SVG',()=>{
 const hostile=cleanGroups([{id:'g',name:'<script>"a"&\'b\' שלום\u202e',siteIds:['photos','media'],updatedAt:'t'}]);
 const sg=siteGroupOf(hostile,sites),l=layoutMap(servers,sites,{siteGroup:sg}),scene=mapScene(l,{});
 assert.equal(scene.frames.length,1);
 const svg=renderSvg(scene,colors);
 assert.ok(!svg.includes('<script'),'no script element');
 assert.ok(!svg.includes('\u202e'),'no direction override');
 assert.match(svg,/&lt;script&gt;&quot;a&quot;&amp;&#39;b&#39; שלום/);
 assert.match(svg,/2 apps/);
 assert.equal(mapScene(layoutMap(servers,sites),{}).frames.length,0);
});
