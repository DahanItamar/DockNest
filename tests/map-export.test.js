import test from 'node:test';
import assert from 'node:assert/strict';
import {layoutMap} from '../web/map/layout.js';
import {layerInputs} from '../web/map/layers.js';
import {mapScene,renderSvg,esc,pngSize,fileName,LINE_STYLE,MAX_SIDE} from '../web/map/export.js';

const servers=[{id:'s1',name:'server-a'},{id:'s2',name:'server-b'}];
const sites=[{id:'wiki',serverId:'s1',name:'wiki'},{id:'shop',serverId:'s1',name:'shop'},{id:'loose',serverId:'gone',name:'loose'}];
const everything={
 storage:[{id:'t1',name:'local-disk'}],backupOf:{wiki:'t1'},links:[{id:'shop~wiki',a:'shop',b:'wiki',kind:'volume'}],
 alerts:{channels:[{id:'c1',name:'ops'}],rules:[{id:'r1',channelId:'c1',sourceKind:'docknest',sourceId:null}]},
 domains:[{id:'wiki.example.test',serverId:'s1',ownerSiteId:'wiki'}],
};
const colors={background:'#f8f8fb',node:'#ffffff',border:'#d9d9e0',text:'#1c2024',muted:'#60646c',line:'#8b8d98',accent:'#0b7a6b',font:'Inter, sans-serif'};
const labels=layout=>Object.fromEntries([...layout.servers.map(n=>['server:'+n.id,{name:n.id,caption:'2 apps'}]),...[...layout.sites,...layout.unassigned].map(n=>['site:'+n.id,{name:n.id,caption:'1 container'}])]);
const text=svg=>svg.replace(/<[^>]*>/g,'');

test('the scene holds only what the layout draws',()=>{
 const apps=layoutMap(servers,sites,layerInputs('apps',everything)),scene=mapScene(apps,labels(apps));
 assert.deepEqual(scene.nodes.map(n=>n.kind).sort(),['server','server','site','site','site']);
 assert.deepEqual([...new Set(scene.lines.map(l=>l.kind))].sort(),['link','wire']);
 const backups=mapScene(layoutMap(servers,sites,layerInputs('backups',everything)),{});
 assert.equal(backups.nodes.filter(n=>n.kind==='storage').length,1);
 assert.ok(backups.lines.some(l=>l.kind==='backup'));
 assert.ok(!backups.lines.some(l=>l.kind==='link'));
 const alerts=mapScene(layoutMap(servers,sites,layerInputs('alerts',everything)),{});
 assert.deepEqual([...new Set(alerts.nodes.map(n=>n.kind))].sort(),['alert','docknest','server','site']);
 assert.ok(alerts.lines.some(l=>l.kind==='rule'));
 const domains=mapScene(layoutMap(servers,sites,layerInputs('domains',everything)),{});
 assert.ok(domains.nodes.some(n=>n.kind==='domain'));
 for(const line of [...scene.lines,...backups.lines,...alerts.lines,...domains.lines])assert.ok(LINE_STYLE[line.kind],'style for '+line.kind);
});

test('the scene is the same for the same layout and covers its bounds',()=>{
 const layout=layoutMap(servers,sites,layerInputs('apps',everything)),a=mapScene(layout,labels(layout)),b=mapScene(layout,labels(layout));
 assert.deepEqual(a,b);
 assert.equal(a.width,layout.width);assert.equal(a.height,layout.height);
 for(const node of a.nodes){assert.ok(node.x>=a.x&&node.y>=a.y&&node.x+node.w<=a.x+a.width&&node.y+node.h<=a.y+a.height,node.key+' is inside')}
});

test('saved node positions move the exported nodes',()=>{
 const plain=layoutMap(servers,sites,layerInputs('apps',everything)),moved=layoutMap(servers,sites,{...layerInputs('apps',everything),positions:{'site:wiki':{x:600,y:300}}});
 const at=(layout,key)=>mapScene(layout,{}).nodes.find(n=>n.key===key);
 assert.notEqual(at(plain,'site:wiki').x,at(moved,'site:wiki').x);
 assert.equal(at(moved,'site:wiki').x,600);
});

test('every name and caption is escaped in the SVG',()=>{
 const layout=layoutMap([{id:'s1',name:'x'}],[{id:'a',serverId:'s1',name:'x'}],{});
 const evil='"><script>alert(1)</script>&\'';
 const svg=renderSvg(mapScene(layout,{'server:s1':{name:evil,caption:evil},'site:a':{name:'<img src=x onerror=alert(1)>',caption:'</text><g>'}}),{...colors,font:evil},{});
 assert.ok(!/<script/i.test(svg)&&!/<img/i.test(svg),'no raw tags from names');
 assert.ok(!svg.includes('</text><g>'));
 assert.ok(svg.includes('&lt;script&gt;'));
 assert.ok(svg.includes('&amp;'));
 assert.ok(!/onerror=alert\(1\)>/.test(text(svg)),'markup in a name stays text');
 const tags=svg.match(/<[^>]+>/g);
 assert.ok(tags.every(tag=>/^<\/?(svg|rect|path|g|title|text|image)\b/.test(tag)),'only known elements exist: '+tags.find(tag=>!/^<\/?(svg|rect|path|g|title|text|image)\b/.test(tag)));
});

test('esc handles every special character and non-strings',()=>{
 assert.equal(esc('<a href="x">&\'</a>'),'&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
 assert.equal(esc(null),'');assert.equal(esc(5),'5');
});

test('icons travel as data URLs and an unknown icon is skipped',()=>{
 const layout=layoutMap(servers,[],{}),scene=mapScene(layout,{});
 const icon='data:image/svg+xml;charset=utf-8,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
 const svg=renderSvg(scene,colors,{'server:s1':icon});
 assert.equal((svg.match(/<image /g)||[]).length,1);
 assert.ok(svg.includes('href="data:image/svg+xml'));
 assert.ok(!/href="https?:/.test(svg),'nothing is fetched from a network address');
});

test('long names are shortened and nothing private is added',()=>{
 const layout=layoutMap([{id:'s1',name:'x'}],[],{}),long='n'.repeat(80);
 const scene=mapScene(layout,{'server:s1':{name:long,caption:''}});
 assert.equal(scene.nodes[0].name.length,28);assert.ok(scene.nodes[0].name.endsWith('…'));
 const svg=renderSvg(scene,colors,{});
 assert.ok(!/192\.0\.2|example\.invalid|password|token/i.test(svg));
});

test('the PNG is at most 2x and stays inside the canvas limit',()=>{
 assert.deepEqual(pngSize({width:476,height:300}),{scale:2,width:1048,height:696});
 const big=pngSize({width:20000,height:4000});
 assert.ok(big.width<=MAX_SIDE&&big.height<=MAX_SIDE&&big.scale<2);
 assert.ok(pngSize({width:1,height:1}).width>=1);
});

test('file names carry the date',()=>{
 assert.equal(fileName('png',new Date('2026-12-20T10:00:00Z')),'docknest-map-2026-12-20.png');
 assert.equal(fileName('svg',new Date('2026-01-02T00:00:00Z')),'docknest-map-2026-01-02.svg');
});

test('every line that arrives at a card is drawn up to the card',()=>{
 for(const layer of ['apps','backups','domains','alerts']){
  const layout=layoutMap(servers,sites,layerInputs(layer,everything)),scene=mapScene(layout,labels(layout));
  for(const line of scene.lines){
   const [x,y]=line.d.match(/-?[\d.]+/g).slice(-2).map(Number);
   const short=scene.nodes.filter(n=>Math.abs(n.x-x-14)<1&&y>=n.y&&y<=n.y+n.h);
   assert.deepEqual(short.map(n=>n.key),[],layer+': a '+line.kind+' line stops before the card');
  }
 }
});

test('shortened right-to-left and mixed names keep the ellipsis on the reading end',()=>{
 const layout=layoutMap([{id:'s1',name:'x'}],[],{}),name=text=>mapScene(layout,{'server:s1':{name:text,caption:''}}).nodes[0].name;
 const hebrew='מערכת גיבוי של חנות ההזמנות הראשית ושל כל הסניפים',mixed='Shop '+hebrew,hebrewFirst='חנות Shop Europe orders and invoices 2026';
 for(const long of [hebrew,mixed,hebrewFirst]){
  const out=name(long);
  assert.ok(out.startsWith('\u2068')&&out.endsWith('…\u2069'),'the name and its ellipsis follow the direction of the name: '+JSON.stringify(out));
  assert.equal([...out].length,30);
 }
 assert.equal(name('חנות'),'\u2068חנות\u2069');
 assert.equal(name('plain-name'),'plain-name');
});
