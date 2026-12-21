import test from 'node:test';
import assert from 'node:assert/strict';
import {layoutMap,forgetRoutes,databasesOf,domainsOf,METRICS,snapToGrid,homeOffset,clippedIn} from '../web/map/layout.js';
import {cleanPositions,prunePositions,convertLegacy,offsetOf,layerOf,loadLayout,saveLayout} from '../web/map/saved-layout.js';

const make=(ns,nm)=>{const servers=[],sites=[];for(let i=0;i<ns;i++){servers.push({id:'s'+i,name:'Server '+String(ns-i).padStart(2,'0')});for(let j=0;j<(nm+i)%(nm+1);j++)sites.push({id:`s${i}-w${j}`,serverId:'s'+i,name:'site-'+((j*7)%13)+'.example.com'});}return {servers,sites};};
const storageFor=(sites,n=3)=>{const storage=Array.from({length:n},(_,i)=>({id:'t'+i,name:'Storage '+i})),backupOf={};sites.forEach((s,i)=>{if(i%4!==3)backupOf[s.id]=storage[i%n].id});return {storage,backupOf};};
const overlap=(a,b)=>a.x<b.x+b.w&&b.x<a.x+a.w&&a.y<b.y+b.h&&b.y<a.y+a.h;

test('empty and server-only inputs',()=>{
 assert.deepEqual(layoutMap([],[]).servers,[]);
 const l=layoutMap([{id:'a',name:'A'}],[]);
 assert.equal(l.servers.length,1);assert.equal(l.paths.length,0);assert.ok(l.height>0&&l.width>0);
});
test('deterministic and independent of input order',()=>{
 const {servers,sites}=make(6,5),o=storageFor(sites),r={storage:[...o.storage].reverse(),backupOf:o.backupOf};
 const a=layoutMap(servers,sites,o),b=layoutMap([...servers].reverse(),[...sites].reverse(),r);
 assert.deepEqual(a,b);
 assert.deepEqual(layoutMap(servers,sites,o),a);
});
test('servers ordered by name, sites by name inside their group',()=>{
 const l=layoutMap([{id:'2',name:'beta'},{id:'1',name:'Alpha'}],[{id:'x',serverId:'1',name:'b'},{id:'y',serverId:'1',name:'A'}]);
 assert.deepEqual(l.servers.map(s=>s.id),['1','2']);
 assert.deepEqual(l.sites.map(s=>s.id),['y','x']);
});
test('no overlaps (labels included) and sites sit beside their own server group',()=>{
 const {servers,sites}=make(12,9),l=layoutMap(servers,sites,storageFor(sites)),all=[...l.servers,...l.sites,...l.storage];
 for(const n of all)assert.ok(n.block&&n.block.w>=n.w);
 for(let i=0;i<all.length;i++)for(let j=i+1;j<all.length;j++)assert.ok(!overlap(all[i].block,all[j].block),`${all[i].id} overlaps ${all[j].id}`);
 assert.ok(l.sites.every(s=>{const n=l.servers.find(x=>x.id===s.serverId);return n&&s.x>n.x+n.w}));
 assert.ok(l.storage.every(t=>l.sites.every(s=>t.x>s.x+s.w)));
});

test('a small install spreads its servers side by side, the same in every layer, and never overlaps',()=>{
 const {servers,sites}=make(3,5),apps=layoutMap(servers,sites),o=storageFor(sites),backups=layoutMap(servers,sites,o),withDomains=layoutMap(servers,sites,{domains:[{id:'a.example.com',serverId:servers[0].id,aliases:[]}]}),all=[...apps.servers,...apps.sites];
 assert.ok(new Set(apps.servers.map(s=>s.x)).size>1,'servers use more than one column');
 const columns=l=>l.servers.map(server=>Math.round((server.x-l.servers[0].x)/10)>0?1:0).join('');
 assert.equal(columns(backups),columns(apps),'the Backups layer keeps the same columns');
 assert.equal(columns(withDomains),columns(apps),'the Domains layer keeps the same columns');
 assert.equal(new Set(layoutMap(servers.slice(0,1),sites.filter(x=>x.serverId==='s0')).servers.map(s=>s.x)).size,1,'one server stays in one column');
 for(let i=0;i<all.length;i++)for(let j=i+1;j<all.length;j++)assert.ok(!overlap(all[i].block,all[j].block),`${all[i].id} overlaps ${all[j].id}`);
 for(const p of apps.paths){const s=apps.servers.find(x=>x.id===p.serverId),site=apps.sites.find(x=>x.id===p.id);assert.ok(site.x>s.x+s.w&&p.points.at(-1)[1]===site.in.y)}
 const every=[...backups.servers,...backups.sites,...backups.storage];
 for(let i=0;i<every.length;i++)for(let j=i+1;j<every.length;j++)assert.ok(!overlap(every[i].block,every[j].block),`${every[i].id} overlaps ${every[j].id} with storage`);
});
const crossings=(l,lines)=>{
 const cards=[...l.servers,...l.sites,...l.unassigned,...l.storage,...l.alerts,...(l.docknest?[l.docknest]:[])],found=[];
 for(const {p,ends} of lines)for(const seg of p.points.slice(1).map((q,i)=>[p.points[i],q]))for(const card of cards){
  if(ends.includes(card.id))continue;
  const [[x1,y1],[x2,y2]]=seg;
  if(Math.min(x1,x2)<card.x+card.w-0.5&&Math.max(x1,x2)>card.x+0.5&&Math.min(y1,y2)<card.y+card.h-0.5&&Math.max(y1,y2)>card.y+0.5)found.push(`${ends.join('->')} crosses ${card.id}`);
 }
 return found;
};
const linesOf=l=>[...l.backupPaths.map(p=>({p,ends:[p.id,p.storageId]})),...l.linkPaths.map(p=>({p,ends:[p.a,p.b]})),...l.paths.map(p=>({p,ends:[p.id,p.serverId]})),...l.rulePaths.map(p=>({p,ends:[p.sourceId,p.channelId,'docknest'].filter(Boolean)}))];
const layers=(servers,sites,{domains})=>{
 const st=storageFor(sites),sources=[{kind:'docknest'},{kind:'server',id:servers[0].id},{kind:'site',id:sites[0].id}];
 return {
  apps:{},
  backups:st,
  alerts:{alerts:{channels:[{id:'c1',name:'C1'},{id:'c2',name:'C2'}],rules:sources.map((x,i)=>({id:'r'+i,channelId:i?'c2':'c1',sourceKind:x.kind,sourceId:x.id}))}},
  domains:{domains}
 };
};
const domainsFor=servers=>servers.flatMap((server,i)=>Array.from({length:i+1},(_,j)=>({id:`d${i}-${j}.example.com`,serverId:server.id,aliases:[]})));
test('a node moved in one layer keeps its distance from its own place in every other layer',()=>{
 const {servers,sites}=make(4,6),inputs=layers(servers,sites,{domains:domainsFor(servers)});
 for(const moved of ['alerts','domains','backups']){
  const base=layoutMap(servers,sites,inputs[moved]),last=base.servers.at(-1),first=base.sites[0],offsets={['server:'+last.id]:{x:16,y:-16},['site:'+first.id]:{x:32,y:16}};
  for(const [name,options] of Object.entries(inputs)){
   const auto=layoutMap(servers,sites,options),l=layoutMap(servers,sites,{...options,offsets}),every=[...l.servers,...l.sites,...l.storage,...l.alerts,...l.domains];
   const gone=(key,want)=>Math.hypot(l.keys[key].x-auto.keys[key].x-want[0],l.keys[key].y-auto.keys[key].y-want[1]);
   const held=layoutMap(servers,sites,{...options,offsets,kept:Object.fromEntries(Object.keys(offsets).map(k=>[k,true]))});
   for(const [key,want] of [['server:'+last.id,[16,-16]],['site:'+first.id,[32,16]]]){assert.deepEqual([held.keys[key].x-auto.keys[key].x,held.keys[key].y-auto.keys[key].y],want,`${moved} then ${name}`);assert.ok(gone(key,want)<=400)}
   for(let i=0;i<every.length;i++)for(let j=i+1;j<every.length;j++)assert.ok(!overlap(every[i].block,every[j].block),`${name}: ${every[i].id} overlaps ${every[j].id}`);
  }
 }
});
test('an absolute position can still be applied for animation and live dragging, and wins over a distance',()=>{
 const {servers,sites}=make(2,3),auto=layoutMap(servers,sites),key='site:'+sites[0].id,n=auto.keys[key];
 const l=layoutMap(servers,sites,{offsets:{[key]:{x:100,y:100}},positions:{[key]:{x:n.x+8,y:n.y+8}}});
 assert.deepEqual([l.keys[key].x-n.x,l.keys[key].y-n.y],[8,8]);
 assert.deepEqual(l.autos[key],{x:n.x,y:n.y});
 assert.equal(offsetOf(l.autos[key],n.x,n.y),null);
 assert.deepEqual(offsetOf(l.autos[key],n.x+4,n.y-4),{x:4,y:-4});
});
test('positions saved by 3.0.10 are converted once against the automatic place of their own layer',()=>{
 const {servers,sites}=make(3,4),inputs=layers(servers,sites,{domains:domainsFor(servers)}),autos=Object.fromEntries(Object.entries(inputs).map(([name,options])=>[name,layoutMap(servers,sites,options).autos])),a=autos.apps;
 const serverKey='server:'+servers[0].id,siteKey='site:'+sites[0].id,storageKey='storage:t1',domainKey='domain:d0-0.example.com';
 const legacy={[serverKey]:{x:a[serverKey].x+40,y:a[serverKey].y+8},[siteKey]:{x:a[siteKey].x,y:a[siteKey].y},[storageKey]:{x:autos.backups[storageKey].x+16,y:autos.backups[storageKey].y},[domainKey]:{x:autos.domains[domainKey].x-16,y:autos.domains[domainKey].y+16},'site:gone':{x:5,y:5}};
 const {offsets,rest}=convertLegacy(legacy,{...autos,alerts:null});
 assert.deepEqual(offsets,{[serverKey]:{x:40,y:8},[storageKey]:{x:16,y:0},[domainKey]:{x:-16,y:16}},'the unmoved app and the removed app are dropped');
 assert.deepEqual(rest,{},'nothing waits when every layer is known');
 const again=convertLegacy(rest,autos);
 assert.deepEqual([again.offsets,again.rest],[{},{}],'converting twice changes nothing');
 const same=layoutMap(servers,sites,{offsets});
 assert.deepEqual([same.keys[serverKey].x,same.keys[serverKey].y],[legacy[serverKey].x,legacy[serverKey].y],'the Apps layer looks the same as before');
 const waiting=convertLegacy({'alert:c1':{x:1,y:1},[serverKey]:legacy[serverKey]},{apps:a,backups:null,alerts:null,domains:null});
 assert.deepEqual(Object.keys(waiting.rest),['alert:c1'],'a node whose layer has not loaded yet waits');
 assert.deepEqual(['server:a','site:a','storage:a','alert:a','docknest:root','domain:a'].map(layerOf),['apps','apps','backups','alerts','alerts','domains']);
});
test('saved layouts are read as distances, and old files are held back until they are converted',()=>{
 const store={};
 globalThis.localStorage={getItem:k=>store[k]??null,setItem:(k,v)=>{store[k]=v},removeItem:k=>{delete store[k]}};
 store['docknest-map-layout:u']=JSON.stringify({'site:a':{x:10,y:20}});
 assert.deepEqual(loadLayout('u'),{offsets:{},legacy:{'site:a':{x:10,y:20}},classic:false,kept:{}});
 saveLayout('u',{'site:b':{x:1,y:2}},{});
 assert.deepEqual(JSON.parse(store['docknest-map-layout:u']),{v:2,offsets:{'site:b':{x:1,y:2}}});
 assert.deepEqual(loadLayout('u'),{offsets:{'site:b':{x:1,y:2}},legacy:{},classic:false,kept:{}});
 saveLayout('u',{'site:b':{x:1,y:2},'site:d':{x:5,y:6}},{},false,{'site:b':true,'site:gone':true});
 assert.deepEqual(JSON.parse(store['docknest-map-layout:u']).kept,['site:b']);
 assert.deepEqual(loadLayout('u').kept,{'site:b':true});
 saveLayout('u',{'site:b':{x:1,y:2}},{},true);
 assert.deepEqual(JSON.parse(store['docknest-map-layout:u']),{v:2,offsets:{'site:b':{x:1,y:2}},classic:true});
 assert.equal(loadLayout('u').classic,true);
 saveLayout('u',{},{'alert:c':{x:3,y:4}},true);
 assert.equal(loadLayout('u').classic,false);
 saveLayout('u',{},{'alert:c':{x:3,y:4}});
 assert.deepEqual(loadLayout('u'),{offsets:{},legacy:{'alert:c':{x:3,y:4}},classic:false,kept:{}});
 saveLayout('u',{},{});
 assert.equal('docknest-map-layout:u' in store,false);
 delete globalThis.localStorage;
});
test('with several columns no line crosses a card and every layer keeps the server places',()=>{
 const {servers,sites}=make(4,6),storage=storageFor(sites),links=[{id:'l1',a:sites[0].id,b:sites.at(-1).id,kind:'db'},{id:'l2',a:sites[1].id,b:sites[2].id,kind:'net'},{id:'l3',a:sites[3].id,b:sites.at(-2).id,kind:'net'}];
 const alerts={channels:[{id:'c1',name:'C1'},{id:'c2',name:'C2'}],rules:[{id:'r1',channelId:'c1',sourceKind:'docknest'},{id:'r2',channelId:'c1',sourceKind:'server',sourceId:servers[1].id},{id:'r3',channelId:'c2',sourceKind:'site',sourceId:sites[0].id},{id:'r4',channelId:'c2',sourceKind:'site',sourceId:sites.at(-3).id}]};
 const apps=layoutMap(servers,sites),backups=layoutMap(servers,sites,storage),full=layoutMap(servers,sites,{...storage,links,alerts}),places=l=>l.servers.map(n=>[n.id,n.x,n.y].join());
 assert.ok(new Set(apps.servers.map(n=>n.x)).size>=2,'at least two columns');
 assert.deepEqual(places(backups),places(apps));
 const linked=layoutMap(servers,sites,{links});
 assert.deepEqual(places(linked),places(apps));
 const shifted=full.servers.map((n,i)=>[n.x-apps.servers[i].x,n.y-apps.servers[i].y]);
 assert.ok(shifted.every(([dx,dy])=>dx===0&&dy===shifted[0][1]),'the Alerts layer keeps every server column and moves all servers down by the same band');
 assert.equal(full.linkPaths.length,links.length);
 assert.equal(full.backupPaths.length,Object.keys(storage.backupOf).length);
 for(const l of [backups,full]){
  const all=[...l.servers,...l.sites,...l.storage,...l.alerts];
  for(let i=0;i<all.length;i++)for(let j=i+1;j<all.length;j++)assert.ok(!overlap(all[i].block,all[j].block),`${all[i].id} overlaps ${all[j].id}`);
  assert.deepEqual(crossings(l,l.backupPaths.map(p=>({p,ends:[p.id,p.storageId]}))),[]);
  assert.deepEqual(crossings(l,l.linkPaths.map(p=>({p,ends:[p.a,p.b]}))),[]);
 }
});
test('linked apps at the same height in different columns get a line without failing',()=>{
 const servers=[{id:'a',name:'a'},{id:'b',name:'b'}],sites=['a','b'].flatMap(serverId=>Array.from({length:6},(_,i)=>({id:serverId+i,serverId,name:'app-'+i}))),links=[{id:'l',a:'a0',b:'b0',kind:'db'}];
 const l=layoutMap(servers,sites,{links});
 assert.equal(new Set(l.servers.map(n=>n.x)).size,2,'the two servers sit in two columns');
 const [from,to]=['a0','b0'].map(id=>l.sites.find(n=>n.id===id));
 assert.equal(from.out.y,to.out.y,'the linked apps sit at the same height');
 assert.equal(l.linkPaths.length,1);
 const [first,last]=[l.linkPaths[0].points[0],l.linkPaths[0].points.at(-1)];
 assert.deepEqual([first[0],first[1]],[from.out.x,from.out.y],'the line starts at the app\'s own port');
 assert.deepEqual([last[0],last[1]],[to.out.x,to.out.y]);
 assert.deepEqual(crossings(l,l.linkPaths.map(p=>({p,ends:[p.a,p.b]}))),[]);
});
const segments=p=>p.points.slice(1).map((q,i)=>[p.points[i],q]);
const inside=(pt,r)=>pt[0]>r.x+0.5&&pt[0]<r.x+r.w-0.5&&pt[1]>r.y+0.5&&pt[1]<r.y+r.h-0.5;
const hitsRect=(seg,r)=>{const [[x1,y1],[x2,y2]]=seg,minx=Math.min(x1,x2),maxx=Math.max(x1,x2),miny=Math.min(y1,y2),maxy=Math.max(y1,y2);return minx<r.x+r.w-0.5&&maxx>r.x+0.5&&miny<r.y+r.h-0.5&&maxy>r.y+0.5};
test('lines never cross another card (they are smooth curves, so a label may be touched)',()=>{
 const {servers,sites}=make(10,7),l=layoutMap(servers,sites,storageFor(sites)),blocks=[...l.servers,...l.sites,...l.storage].map(n=>({id:n.id,x:n.x,y:n.y,w:n.w,h:n.h}));
 const lines=[...l.paths.map(p=>({p,from:p.serverId,to:p.id})),...l.backupPaths.map(p=>({p,from:p.id,to:p.storageId}))];
 assert.ok(lines.length>0);
 for(const {p,from,to} of lines)for(const seg of segments(p))for(const b of blocks){
  if(b.id===from||b.id===to)continue;
  assert.ok(!hitsRect(seg,b),`line ${from}->${to} crosses ${b.id}`);
 }
});
test('server lines of different servers never cross',()=>{
 const {servers,sites}=make(20,15),l=layoutMap(servers,sites);
 assert.equal(l.paths.length,sites.length);
 const o=(p,q,r)=>(q[0]-p[0])*(r[1]-p[1])-(q[1]-p[1])*(r[0]-p[0]);
 const cross=(a,b,c,d)=>o(a,b,c)*o(a,b,d)<0&&o(c,d,a)*o(c,d,b)<0;
 for(let i=0;i<l.paths.length;i++)for(let j=i+1;j<l.paths.length;j++){
  if(l.paths[i].serverId===l.paths[j].serverId)continue;
  for(const [a,b] of segments(l.paths[i]))for(const [c,d] of segments(l.paths[j]))assert.ok(!cross(a,b,c,d),`${l.paths[i].id} crosses ${l.paths[j].id}`);
 }
});
test('only sites with a backup get a backup line, ending at their storage',()=>{
 const {servers,sites}=make(4,4),o=storageFor(sites),l=layoutMap(servers,sites,o);
 assert.equal(l.backupPaths.length,Object.keys(o.backupOf).length);
 for(const p of l.backupPaths){const t=l.storage.find(x=>x.id===p.storageId),end=p.points.at(-1);assert.ok(end[0]<t.x&&end[1]===t.in.y)}
 assert.equal(layoutMap(servers,sites).storage.length,0);
});
test('databases and domains come from existing site data and are never invented',()=>{
 const site={id:'1',config:{services:[{container:'db',engine:'postgres',version:'16.2',database:'shop_db'},{container:'c',engine:'redis',version:'7.4.1'},{container:'app',engine:'generic'},{container:'x',engine:'auto'}],domains:['a.example.com','',5]}};
 assert.deepEqual(databasesOf(site).map(d=>d.label),['PostgreSQL 16.2 · shop_db','Redis 7.4.1']);
 assert.deepEqual(domainsOf(site),['a.example.com']);
 assert.deepEqual(databasesOf({id:'2'}),[]);assert.deepEqual(domainsOf({id:'2'}),[]);
});
test('without channels the layout has no alert nodes and is unchanged',()=>{
 const {servers,sites}=make(4,4),a=layoutMap(servers,sites,storageFor(sites)),b=layoutMap(servers,sites,{...storageFor(sites),alerts:{channels:[],rules:[{id:'r',channelId:'x',sourceKind:'docknest',sourceId:null,events:['backup.failed']}]}});
 assert.deepEqual(a,b);assert.equal(a.docknest,null);assert.deepEqual(a.alerts,[]);assert.deepEqual(a.rulePaths,[]);
});
test('alert lines reach their alert node',()=>{
 const {servers,sites}=make(8,6),o=storageFor(sites),channels=[{id:'c1',name:'Ops chat',kind:'telegram'},{id:'c2',name:'Mail',kind:'email'},{id:'c3',name:'Pager',kind:'telegram'}];
 const rules=[{id:'d1',channelId:'c1',sourceKind:'docknest',sourceId:null}];
 servers.slice(0,3).forEach((s,i)=>rules.push({id:'sv'+i,channelId:channels[i%3].id,sourceKind:'server',sourceId:s.id}));
 sites.slice(0,5).forEach((s,i)=>{if(i%3===1)rules.push({id:'st'+i,channelId:channels[(i+1)%3].id,sourceKind:'site',sourceId:s.id})});
 rules.push({id:'gone',channelId:'c1',sourceKind:'site',sourceId:'missing'},{id:'nochan',channelId:'zzz',sourceKind:'docknest',sourceId:null});
 const l=layoutMap(servers,sites,{...o,alerts:{channels,rules}});
 assert.equal(l.rulePaths.length,rules.length-2,'rules for something gone are skipped');
 assert.equal(l.alerts.length,3);assert.ok(l.docknest);
 const blocks=[l.docknest,...l.servers,...l.sites,...l.storage,...l.alerts].map(n=>({id:n.id||'docknest',...n.block}));
 for(const n of blocks)for(const q of blocks)if(n!==q)assert.ok(!overlap(n,q),`${n.id} overlaps ${q.id}`);
 for(const p of l.rulePaths){
  const from=p.sourceKind==='docknest'?'docknest':p.sourceId,to=p.channelId,end=p.points.at(-1),node=l.alerts.find(a=>a.id===to);
  assert.ok(end[0]<node.x&&end[1]===node.in.y,'ends at the alert input');
  assert.ok(p.points[0][0]>=0&&p.d.startsWith('M'));
 }
 const top=Math.min(...[...l.servers,...l.sites,...l.storage].map(n=>n.y));
 assert.ok(top>l.docknest.block.y+l.docknest.block.h,'the map starts below the alert band');
});
test('more than 6 lines collapse to one line per alert node with a count of its sources',()=>{
 const {servers,sites}=make(8,6),channels=[{id:'c1',name:'A',kind:'telegram'},{id:'c2',name:'B',kind:'email'}];
 const rules=servers.map((s,i)=>({id:'sv'+i,channelId:channels[i%2].id,sourceKind:'server',sourceId:s.id}));
 const l=layoutMap(servers,sites,{alerts:{channels,rules}});
 assert.equal(l.bundled,true);assert.equal(l.rulePaths.length,2);assert.deepEqual(l.rulePaths.map(p=>p.count),[4,4]);
 assert.deepEqual(l.alerts.map(n=>n.count),[4,4]);
});
test('saved positions move only their node, lines follow and unknown nodes keep their automatic place',()=>{
 const {servers,sites}=make(3,3),o=storageFor(sites),auto=layoutMap(servers,sites,o),s0=auto.sites[0],t0=auto.storage[0];
 const l=layoutMap(servers,sites,{...o,positions:{['site:'+s0.id]:{x:s0.x+48,y:s0.y+96},['storage:'+t0.id]:{x:t0.x,y:t0.y+200},'site:gone':{x:1,y:1}}});
 const moved=l.sites.find(s=>s.id===s0.id);
 assert.deepEqual([moved.x,moved.y],[s0.x+48,s0.y+96]);assert.deepEqual([moved.in.x,moved.in.y],[s0.in.x+48,s0.in.y+96]);
 assert.deepEqual(l.sites.slice(1).map(s=>[s.x,s.y]),auto.sites.slice(1).map(s=>[s.x,s.y]),'other sites stay');
 assert.equal(l.paths.length,auto.paths.length);assert.equal(l.backupPaths.length,auto.backupPaths.length);
 assert.deepEqual(l.paths.find(p=>p.id===s0.id).points.at(-1),[moved.x-14,moved.in.y],'a line ends at the moved input');
 assert.equal(l.custom,true);assert.equal(auto.custom,undefined);
 assert.deepEqual(layoutMap(servers,sites,{...o,positions:{}}),auto,'no positions is the automatic layout');
});
test('metrics stay on the 8 px rhythm',()=>{for(const k of ['pad','serverS','siteS','storageS','rowGap','groupGap'])assert.equal(METRICS[k]%8,0,k)});
test('a node moved left of and above the layout grows the canvas there, with no wall at 0',()=>{
 const {servers,sites}=make(2,2),o=storageFor(sites),auto=layoutMap(servers,sites,o),key='site:'+auto.sites[0].id;
 assert.deepEqual([auto.x0,auto.y0],[0,0],'the automatic layout starts at 0');
 const l=layoutMap(servers,sites,{...o,positions:{[key]:{x:-400,y:-320}}}),n=l.keys[key];
 assert.deepEqual([n.x,n.y],[-400,-320],'the position is used as given');
 assert.ok(l.x0<=n.block.x&&l.x0<=n.x-METRICS.pad&&l.y0<=n.y-METRICS.pad,'the canvas reaches past the moved node');
 assert.ok(l.x0+l.width>=auto.width&&l.y0+l.height>=auto.height-1,'and still covers the rest of the map');
 assert.deepEqual(l.paths.find(p=>p.id===auto.sites[0].id).points.at(-1),[n.x-14,n.y+n.h/2],'its line follows it');
 const same=layoutMap(servers,sites,{...o,positions:{[key]:{x:auto.sites[0].x,y:auto.sites[0].y}}});
 assert.deepEqual([same.x0,same.y0],[0,0],'a node left in place keeps the canvas origin');
});
test('snapping, the home view and the out-of-view check use the same coordinates',()=>{
 assert.deepEqual([-500,-9,-7,0,7,8,23].map(snapToGrid),[-496,-16,0,0,0,16,16]);
 const l={x0:-200,y0:-100,width:600,height:400};
 assert.deepEqual(homeOffset(l,1,1000,800),{x:400,y:300},'centred when it fits: x0 lands at the left edge of the centred box');
 assert.deepEqual(homeOffset(l,1,100,100),{x:216,y:116},'otherwise it starts at its top left corner, a little inside the view, so nothing is cut off above or on the left');
 assert.deepEqual(homeOffset({...l,custom:true},1,100,100),{x:200,y:100},'a layout the owner arranged starts at its top left corner');
 assert.equal(clippedIn(l,{x:400,y:300,k:1},1000,800),false);
 assert.equal(clippedIn(l,{x:100,y:300,k:1},1000,800),true,'a node left of the view counts as out of view');
});
test('saved positions are read back only when they are sound',()=>{
 assert.deepEqual(cleanPositions({'site:a':{x:-480,y:-96},'server:b':{x:32,y:48,extra:1}}),{'site:a':{x:-480,y:-96},'server:b':{x:32,y:48}});
 for(const bad of [null,'x',[],42])assert.deepEqual(cleanPositions(bad),{});
 assert.deepEqual(cleanPositions({'site:a':{x:'1',y:2},'site:b':{x:NaN,y:0},'site:c':{x:1e9,y:0},'nope:d':{x:1,y:1},'site:':{x:1,y:1},'site:e':null}),{});
});
test('positions of removed nodes are dropped, kinds not loaded yet are kept',()=>{
 const p={'server:a':{x:0,y:0},'server:gone':{x:1,y:1},'site:s':{x:2,y:2},'storage:t':{x:3,y:3},'alert:c':{x:4,y:4},'docknest:root':{x:5,y:5}};
 assert.deepEqual(Object.keys(prunePositions(p,{server:['a'],site:[],storage:null,alert:null})),['server:a','storage:t','alert:c','docknest:root']);
 assert.equal(prunePositions(p,{server:['a','gone'],site:['s'],storage:['t'],alert:['c']}),p,'nothing removed: the same object, so nothing re-renders');
 assert.equal(prunePositions(p,{server:null,site:null,storage:null,alert:null}),p,'nothing loaded yet: everything is kept');
});
test('a database row says how it is backed up from the app data, never a fixed engine text',()=>{
 const svc=[{container:'c',engine:'mongo',version:'7.0.14'},{container:'p',engine:'postgres'}];
 assert.deepEqual(databasesOf({id:'1',config:{services:svc}}).map(d=>d.mode),['Stopped file copy','Stopped file copy'],'switch off: every database stops');
 assert.deepEqual(databasesOf({id:'1',config:{onlineDumps:true,services:svc}}).map(d=>d.mode),['Stopped file copy','Online copy, stays running'],'the engine capability decides, not the switch alone');
 assert.deepEqual(databasesOf({id:'1',incremental:{enabled:true},config:{onlineDumps:true,services:svc}}).map(d=>d.mode),['Stopped file copy','Stopped file copy'],'incremental chains always stop');
 assert.deepEqual(databasesOf({id:'1',config:{onlineDumps:true,services:[{container:'r',engine:'redis',persistence:'disk'},{container:'k',engine:'redis',flavor:'valkey',persistence:'disk'},{container:'x',engine:'redis',persistence:'cache'}]}}).map(d=>d.mode),['Online copy, stays running','Online copy, stays running','Stopped file copy'],'Redis and Valkey take an online copy unless they keep nothing on disk');
});

test('no line of an alert source crosses a card, with one column or several, and every label fits in the map',()=>{
 for(const [ns,per] of [[1,5],[2,3],[3,5],[4,6]]){
  const {servers,sites}=make(ns,per),options=layers(servers,sites,{domains:[]}).alerts,l=layoutMap(servers,sites,options);
  assert.deepEqual(crossings(l,l.rulePaths.map(p=>({p,ends:[p.sourceId,p.channelId,'docknest'].filter(Boolean)}))),[],`${ns} servers`);
  for(const card of [...l.servers,...l.sites,...l.alerts,l.docknest])assert.ok(card.block.x>=0&&card.block.y>=0&&card.block.x+card.block.w<=l.width&&card.block.y+card.block.h<=l.height,`${card.id} label inside the map`);
 }
});

const cardsOf=l=>[...l.servers,...l.sites,...l.unassigned,...l.storage,...l.alerts,...l.domains,...(l.docknest?[l.docknest]:[])];
const visible=n=>{const top=n.y-7,bottom=Math.max(n.block.y+n.block.h,n.y+n.h+(n.w===METRICS.serverS?57:n.aliases?(n.aliases.length?41:25):41));return {x:n.block.x,y:top,w:n.block.w,h:bottom-top}};
const anyOverlap=l=>{const a=cardsOf(l),found=[];for(let i=0;i<a.length;i++)for(let j=i+1;j<a.length;j++)if(overlap(visible(a[i]),visible(a[j])))found.push(a[i].id+'|'+a[j].id);return found};

test('a node moved in one layer never lands on another card after a layer switch, at any nudge size',()=>{
  const {servers,sites}=make(4,5),inputs=layers(servers,sites,{domains:domainsFor(servers)});
  for(const [from,to] of [['alerts','apps'],['apps','alerts'],['domains','apps'],['apps','domains'],['domains','alerts'],['alerts','domains'],['backups','alerts']])for(const nudge of [0,16,48,96])for(const kind of ['server','site']){
    const source=layoutMap(servers,sites,inputs[from]);
    for(const n of kind==='server'?source.servers:source.sites){
      const key=kind+':'+n.id,offsets={[key]:{x:snapToGrid(n.x+nudge)-source.autos[key].x,y:snapToGrid(n.y+nudge)-source.autos[key].y}};
      assert.deepEqual(anyOverlap(layoutMap(servers,sites,{...inputs[to],offsets})).filter(pair=>pair.split('|').includes(n.id)),[],`${from} to ${to} ${key} +${nudge}`);
    }
  }
});

test('a node dropped directly on another card is moved to the nearest free place, and the saved offset is not changed',()=>{
  const {servers,sites}=make(3,4),a=layoutMap(servers,sites),from=a.sites[0],onto=a.sites[1],key='site:'+from.id;
  const offsets={[key]:{x:onto.x-from.x,y:onto.y-from.y}},frozen=JSON.parse(JSON.stringify(offsets));
  const l=layoutMap(servers,sites,{offsets}),moved=l.keys[key];
  assert.deepEqual(offsets,frozen);
  assert.deepEqual(l.autos,a.autos);
  assert.deepEqual(anyOverlap(l),[]);
  assert.notDeepEqual({x:moved.x,y:moved.y},{x:onto.x,y:onto.y});
  assert.ok(Math.hypot(moved.x-onto.x,moved.y-onto.y)<=400);
  assert.deepEqual(layoutMap(servers,sites,{offsets}).keys[key],moved);
  for(const other of cardsOf(a))if(other.id!==from.id)assert.deepEqual({x:l.keys['site:'+other.id]?.x,y:l.keys['site:'+other.id]?.y},{x:a.keys['site:'+other.id]?.x,y:a.keys['site:'+other.id]?.y});
});

test('a node that was left in a free place is shown exactly where it was dropped',()=>{
  const {servers,sites}=make(2,3),a=layoutMap(servers,sites),n=a.sites[0],key='site:'+n.id,offsets={[key]:{x:0,y:-48}};
  const l=layoutMap(servers,sites,{offsets});
  assert.deepEqual({x:l.keys[key].x,y:l.keys[key].y},{x:n.x,y:n.y-48});
});

test('a node dropped on a group frame it does not belong to is moved out of the frame',()=>{
  const {servers,sites}=make(2,5),siteGroup={};
  sites.filter(s=>s.serverId==='s0').slice(0,3).forEach(s=>{siteGroup[s.id]={id:'g1',name:'Group'}});
  const a=layoutMap(servers,sites,{siteGroup}),frame=a.frames[0],loose=a.sites.find(s=>!siteGroup[s.id]&&s.serverId==='s0'),key='site:'+loose.id;
  const offsets={[key]:{x:frame.x+frame.w/2-loose.x,y:frame.y+frame.h/2-loose.y}},l=layoutMap(servers,sites,{siteGroup,offsets});
  assert.deepEqual(anyOverlap(l),[]);
  for(const f of l.frames)if(f.id==='g1')assert.ok(!overlap(l.keys[key].block,f),'moved card is outside the foreign frame');
});

test('a layout saved by 3.0.10 keeps every app where it was relative to its server after the upgrade',()=>{
  const servers=['a','b','c','d','e','f'].map(id=>({id,name:'server-'+id})),sites=[];
  servers.forEach((s,i)=>{for(let j=0;j<4+(i%3);j++)sites.push({id:s.id+j,serverId:s.id,name:'app-'+s.id+j})});
  const old=layoutMap(servers,sites,{singleColumn:true}),saved={};
  for(const id of ['b1','c0','e2'])saved['site:'+id]=(n=>({x:n.x+64,y:n.y}))(old.sites.find(x=>x.id===id));
  saved['server:c']=(n=>({x:n.x,y:n.y+32}))(old.servers.find(x=>x.id==='c'));
  const {offsets,rest}=convertLegacy(saved,{apps:layoutMap(servers,sites,{singleColumn:true}).autos});
  assert.deepEqual(rest,{});
  const was=layoutMap(servers,sites,{singleColumn:true,positions:saved}),now=layoutMap(servers,sites,{offsets});
  assert.ok(new Set(now.servers.map(s=>s.x)).size>1,'the new layout packs servers into columns');
  const relTo=(l,id)=>{const s=l.sites.find(x=>x.id===id),own=l.servers.find(x=>x.id===s.serverId);return [s.x-own.x,s.y-own.y]};
  for(const s of sites)assert.deepEqual(relTo(now,s.id),relTo(was,s.id),s.id);
  const gap=(l,a,b)=>{const p=l.servers.find(x=>x.id===a),q=l.servers.find(x=>x.id===b);return [q.x-p.x,q.y-p.y]};
  assert.ok(Math.abs(gap(now,'b','c')[1]-gap(layoutMap(servers,sites,{}),'b','c')[1]-32)<=400);
});

test('forcing one column leaves a layout that is already one column unchanged, in every layer',()=>{
  const {servers,sites}=make(2,3),inputs=layers(servers,sites,{domains:domainsFor(servers)});
  for(const options of Object.values(inputs)){
    const natural=layoutMap(servers,sites,options),one=layoutMap(servers,sites,{...options,singleColumn:true});
    assert.deepEqual(Object.fromEntries(Object.entries(one.keys).map(([k,n])=>[k,[n.x,n.y]])),Object.fromEntries(Object.entries(natural.keys).map(([k,n])=>[k,[n.x,n.y]])));
  }
  const many=make(6,8),packed=layoutMap(many.servers,many.sites,{}),single=layoutMap(many.servers,many.sites,{singleColumn:true});
  assert.ok(new Set(packed.servers.map(s=>s.x)).size>1);assert.equal(new Set(single.servers.map(s=>s.x)).size,1);
});

test('hand-arranged 3.0.10 maps come out exactly where they were, until Tidy up',()=>{
  for(const [ns,per,across] of [[6,5,3],[9,4,3],[12,3,4]]){
    const servers=Array.from({length:ns},(_,i)=>({id:'s'+i,name:'server-'+i})),sites=[];
    servers.forEach(s=>{for(let j=0;j<per;j++)sites.push({id:`${s.id}-${j}`,serverId:s.id,name:'app-'+j})});
    const old=layoutMap(servers,sites,{singleColumn:true}),saved={},top=old.servers[0].y;
    servers.forEach((s,i)=>{
      const dx=(i%across)*900,dy=Math.floor(i/across)*((per+1)*110)-old.servers.find(x=>x.id===s.id).y+top;
      for(const n of [old.servers.find(x=>x.id===s.id),...old.sites.filter(x=>x.serverId===s.id)])saved[(n.serverId?'site:':'server:')+n.id]={x:n.x+dx,y:n.y+dy};
    });
    const was=layoutMap(servers,sites,{singleColumn:true,positions:saved}),{offsets,rest}=convertLegacy(saved,{apps:old.autos});
    assert.deepEqual(rest,{});
    const kept=layoutMap(servers,sites,{offsets,singleColumn:true});
    for(const n of [...was.servers,...was.sites]){const m=[...kept.servers,...kept.sites].find(x=>x.id===n.id);assert.deepEqual([m.x,m.y],[n.x,n.y],`${ns} servers ${n.id}`)}
    assert.deepEqual(anyOverlap(kept),anyOverlap(was));
    const tidy=layoutMap(servers,sites,{});
    assert.ok(tidy.servers.some((s,i)=>s.x!==kept.servers[i].x||s.y!==kept.servers[i].y),'Tidy up changes the layout');
  }
});

test('many apps piled on one place resolve within a fixed amount of work',()=>{
  const servers=Array.from({length:6},(_,i)=>({id:'s'+i,name:'srv'+i})),sites=[];
  servers.forEach(s=>{for(let j=0;j<50;j++)sites.push({id:`${s.id}-${j}`,serverId:s.id,name:'app-'+j})});
  const siteGroup={};sites.forEach((s,i)=>{if(i%3===0)siteGroup[s.id]={id:'g'+(i%2),name:'G'}});
  const auto=layoutMap(servers,sites,{siteGroup});
  for(const n of [20,40]){
    const offsets={};
    auto.sites.slice(0,n).forEach((s,i)=>{offsets['site:'+s.id]={x:(i%7)*16-48+n,y:-(s.y-auto.sites[200].y)+(i%5)*8+n}});
    let t=performance.now();const l=layoutMap(servers,sites,{siteGroup,offsets});
    assert.ok(performance.now()-t<600,`first layout of ${n}`);
    assert.deepEqual(anyOverlap(l),[],`${n} piled`);
    t=performance.now();for(let i=0;i<10;i++)layoutMap(servers,sites,{siteGroup,offsets,positions:{['site:'+sites.at(-1).id]:{x:i,y:i}}});
    assert.ok((performance.now()-t)/10<50,`a drag frame of ${n}`);
  }
});

test('a linked app that was moved keeps its link on its own port and crossing no card',()=>{
  const servers=[{id:'a',name:'a'},{id:'b',name:'b'}],sites=['a','b'].flatMap(serverId=>Array.from({length:4},(_,i)=>({id:serverId+i,serverId,name:'app-'+i}))),links=[{id:'l1',a:'a0',b:'b0',kind:'db'},{id:'l2',a:'a1',b:'b2',kind:'net'}];
  const plain=layoutMap(servers,sites,{links}),n=plain.sites.find(s=>s.id==='b0'),offsets={'site:b0':{x:48,y:-32}},l=layoutMap(servers,sites,{links,offsets}),moved=l.sites.find(s=>s.id==='b0');
  for(const p of l.linkPaths){
    const a=l.sites.find(s=>s.id===p.a),b=l.sites.find(s=>s.id===p.b);
    assert.deepEqual(p.points[0],[a.out.x,a.out.y]);assert.deepEqual(p.points.at(-1),[b.out.x,b.out.y]);
    for(const card of [...l.servers,...l.sites]){if(card.id===p.a||card.id===p.b)continue;for(const seg of segments(p))assert.ok(!hitsRect(seg,card.block),`${p.id} crosses ${card.id}`)}
  }
  assert.notEqual(moved.x,n.x);
});

test('only a link with a moved end is redrawn, and nudging an unrelated node leaves the other links untouched',()=>{
  const servers=[{id:'a',name:'a'},{id:'b',name:'b'},{id:'c',name:'c'}],sites=servers.flatMap(sv=>Array.from({length:3},(_,i)=>({id:sv.id+i,serverId:sv.id,name:'app-'+i}))),links=[{id:'l1',a:'a0',b:'b0',kind:'db'},{id:'l2',a:'a1',b:'c1',kind:'net'},{id:'l3',a:'b2',b:'c2',kind:'net'}];
  const plain=layoutMap(servers,sites,{links}),nudged=layoutMap(servers,sites,{links,offsets:{'server:c':{x:8,y:0}}}),moved=layoutMap(servers,sites,{links,offsets:{'site:b0':{x:48,y:-32}}});
  assert.deepEqual(nudged.linkPaths,plain.linkPaths);
  const by=l=>Object.fromEntries(l.linkPaths.map(p=>[p.id,p.d]));
  assert.notEqual(by(moved).l1,by(plain).l1);
  assert.equal(by(moved).l2,by(plain).l2);assert.equal(by(moved).l3,by(plain).l3);
  const l1=moved.linkPaths.find(p=>p.id==='l1'),span=l1.points.reduce((s,q,i)=>i?s+Math.abs(q[0]-l1.points[i-1][0])+Math.abs(q[1]-l1.points[i-1][1]):0,0);
  assert.ok(span<900,'a short bracket, not a loop under the map: '+span);
});

test('a held link that goes around a card keeps its route while an unrelated card is dragged and when it is dropped',()=>{
 const servers=[{id:'a',name:'a'}],sites=['wiki','photos','media','files','shop','shop-db'].map(n=>({id:n,serverId:'a',name:n})),links=[{id:'l1',a:'wiki',b:'shop-db',kind:'db'}],auto=layoutMap(servers,sites,{links});
 const spot={'site:wiki':[300,40],'site:files':[300,136],'site:shop-db':[300,232],'site:photos':[900,40],'site:media':[436,136],'site:shop':[900,424],'server:a':[40,40]};
 const offsets=Object.fromEntries(Object.entries(spot).map(([k,v])=>[k,{x:v[0]-auto.keys[k].x,y:v[1]-auto.keys[k].y}])),kept=Object.fromEntries(Object.keys(offsets).map(k=>[k,true]));
 const base=layoutMap(servers,sites,{links,offsets,kept}),link=l=>l.linkPaths.find(p=>p.id==='l1');
 assert.deepEqual(crossed(base),[]);
 assert.ok(!/^M[\d.]+ [\d.]+ C/.test(link(base).d),'the link is routed around the card between its ends');
 for(const y of [100,300,500]){
  const frame=layoutMap(servers,sites,{links,offsets,kept,positions:{'site:photos':{x:900,y}}});
  assert.equal(link(frame).d,link(base).d,'while dragging at '+y);
 }
 const dropped=layoutMap(servers,sites,{links,offsets:{...offsets,'site:photos':{x:900-auto.keys['site:photos'].x,y:500-auto.keys['site:photos'].y}},kept:Object.fromEntries(Object.keys(kept).filter(k=>k!=='site:photos').map(k=>[k,true]))});
 assert.equal(link(dropped).d,link(base).d,'after the drop');
 assert.deepEqual(crossed(dropped),[]);
});

test('a 3.0.10 column spaced 96px or 80px apart stays exactly where it was saved, and a drag onto another card still resolves',()=>{
  const servers=[{id:'a',name:'a'}],sites=Array.from({length:8},(_,i)=>({id:'a'+i,serverId:'a',name:'app-'+i})),old=layoutMap(servers,sites,{singleColumn:true}),first=old.sites[0];
  for(const step of [96,80]){
    const saved=Object.fromEntries(old.sites.map((n,i)=>['site:'+n.id,{x:first.x,y:first.y+i*step}])),{offsets,rest}=convertLegacy(saved,{apps:old.autos}),kept=Object.fromEntries(Object.keys(offsets).map(k=>[k,true]));
    assert.deepEqual(rest,{});
    const l=layoutMap(servers,sites,{offsets,kept,singleColumn:true});
    for(const n of l.sites)assert.deepEqual([n.x,n.y],[saved['site:'+n.id].x,saved['site:'+n.id].y],`${step}px ${n.id}`);
    const {['site:a3']:_,...rest3}=kept,dropped={...offsets,'site:a3':{x:saved['site:a5'].x-old.autos['site:a3'].x,y:saved['site:a5'].y-old.autos['site:a3'].y}};
    const moved=layoutMap(servers,sites,{offsets:dropped,kept:rest3,singleColumn:true});
    assert.deepEqual(anyOverlap(moved).filter(p=>p.split('|').includes('a3')),[]);
    assert.notDeepEqual([moved.keys['site:a3'].x,moved.keys['site:a3'].y],[saved['site:a5'].x,saved['site:a5'].y]);
    for(const n of moved.sites)if(n.id!=='a3')assert.deepEqual([n.x,n.y],[saved['site:'+n.id].x,saved['site:'+n.id].y]);
  }
});

test('the automatic layout of every layer has no overlapping card, badge or caption, including domains with a www alias',()=>{
  for(const [ns,per] of [[1,2],[2,3],[4,6],[6,8]]){
    const {servers,sites}=make(ns,per),domains=servers.flatMap((server,i)=>Array.from({length:i+2},(_,j)=>({id:`d${i}-${j}.example.com`,serverId:server.id,aliases:j%2?[`www.d${i}-${j}.example.com`]:[]}))),inputs=layers(servers,sites,{domains});
    for(const [name,options] of Object.entries(inputs))assert.deepEqual(anyOverlap(layoutMap(servers,sites,options)),[],`${ns} servers, ${name}`);
  }
});

const reaches=(p,q,r)=>{
 let t0=0,t1=1;const dx=q[0]-p[0],dy=q[1]-p[1];
 for(const [d,lo,hi,o] of [[dx,r.x+0.5,r.x+r.w-0.5,p[0]],[dy,r.y+0.5,r.y+r.h-0.5,p[1]]]){
  if(d===0){if(o<=lo||o>=hi)return false;continue}
  let a=(lo-o)/d,b=(hi-o)/d;if(a>b)[a,b]=[b,a];
  t0=Math.max(t0,a);t1=Math.min(t1,b);if(t0>=t1)return false;
 }
 return true;
};
const wires=l=>[
 ...l.paths.map(p=>({p,ends:['server:'+p.serverId,'site:'+p.id]})),
 ...l.backupPaths.map(p=>({p,ends:['site:'+p.id,'storage:'+p.storageId]})),
 ...l.domainPaths.filter(p=>!p.stub).map(p=>({p,ends:['domain:'+p.id,p.parentId?'domain:'+p.parentId:'server:'+p.serverId]})),
 ...l.rulePaths.map(p=>({p,ends:[p.bundle||p.sourceKind==='docknest'?'docknest:root':p.sourceKind+':'+p.sourceId,'alert:'+p.channelId]})),
 ...l.linkPaths.map(p=>({p,ends:['site:'+p.a,'site:'+p.b]}))
];
const along=(pts,cut)=>{
 if(!cut)return pts;
 const len=pts.slice(1).map((q,i)=>Math.hypot(q[0]-pts[i][0],q[1]-pts[i][1])),total=len.reduce((a,b)=>a+b,0);
 if(total<=cut*2)return null;
 const at=d=>{let acc=0;for(let i=0;i<len.length;i++){if(acc+len[i]>=d){const t=len[i]?(d-acc)/len[i]:0;return [pts[i][0]+(pts[i+1][0]-pts[i][0])*t,pts[i][1]+(pts[i+1][1]-pts[i][1])*t]}acc+=len[i]}return pts.at(-1)};
 const out=[at(cut)];let acc=0;
 for(let i=0;i<len.length;i++){acc+=len[i];if(acc>cut&&acc<total-cut)out.push(pts[i+1])}
 out.push(at(total-cut));
 return out;
};
const touches=(pts,r)=>pts.slice(1).some((q,i)=>reaches(pts[i],q,r));
const crossed=(l,exempt=()=>false)=>{
 const found=[];
 for(const {p,ends} of wires(l)){
  const mine=ends.map(k=>l.keys[k]),id=p.id||p.ruleId;
  if(!(mine.length===2&&overlap(visible(mine[0]),visible(mine[1])))){
   const core=along(p.points,16);
   if(core)mine.forEach((e,i)=>{if(touches(core,{x:e.x+2,y:e.y+2,w:e.w-4,h:e.h-4})){const c=id+' through its own '+ends[i];if(!exempt(id,p.d,c))found.push(c)}});
  }
  for(const [key,card] of Object.entries(l.keys)){
   if(mine.includes(card))continue;
   const r=visible(card),near=e=>{const c=visible(e);return r.x<c.x+c.w+24&&c.x<r.x+r.w+24&&r.y<c.y+c.h+24&&c.y<r.y+r.h+24},cut=mine.some(e=>overlap(visible(e),r))?160:mine.some(near)?24:0,poly=along(p.points,cut);
   if(poly&&touches(poly,r)){const c=id+' through '+key;if(!exempt(id,p.d,c))found.push(c)}
  }
 }
 return found;
};
const seeded=seed=>()=>{seed=(seed*1664525+1013904223)%4294967296;return seed/4294967296};

test('after cards are dragged around in any layer, no line runs through a card, badge or caption except for the first and last 24 px of a line, or 160 px where a card sits on one of its own cards',()=>{
 const random=seeded(7);
 for(const [ns,per] of [[1,3],[2,4],[3,5],[5,6]]){
  const {servers,sites}=make(ns,per),domains=servers.flatMap((server,i)=>Array.from({length:i+2},(_,j)=>({id:`d${i}-${j}.example.com`,serverId:server.id,aliases:j%2?[`www.d${i}-${j}.example.com`]:[]}))),inputs=layers(servers,sites,{domains}),links=[{id:'l1',a:sites[0].id,b:sites.at(-1).id,kind:'db'},{id:'l2',a:sites[1].id,b:sites[2].id,kind:'net'}];
  for(const [name,options] of Object.entries(inputs))for(let round=0;round<20;round++){
   const auto=layoutMap(servers,sites,{...options,links}),offsets={},kept={};
   for(const key of Object.keys(auto.keys))if(random()<0.07){offsets[key]={x:snapToGrid((random()-0.5)*480),y:snapToGrid((random()-0.5)*480)};if(random()<0.3)kept[key]=true}
   if(!Object.keys(offsets).length)continue;
   const l=layoutMap(servers,sites,{...options,links,offsets,kept});
   const known=new Set(crossed(auto)),drawn=new Map(wires(auto).map(({p})=>[p.id||p.ruleId,p.d]));
   assert.deepEqual(crossed(l,(id,d,c)=>known.has(c)&&drawn.get(id)===d),[],`${ns} servers, ${name}, round ${round}`);
  }
 }
});

test('a server line goes around the card of the app that was dropped in its way',()=>{
 const servers=[{id:'a',name:'a'}],sites=['wiki','photos','media','shop'].map(n=>({id:n,serverId:'a',name:n})),auto=layoutMap(servers,sites,{});
 const photos=auto.keys['site:photos'],media=auto.keys['site:media'],offsets={'site:photos':{x:media.x-photos.x+200,y:media.y-photos.y+16},'site:media':{x:0,y:0}};
 const l=layoutMap(servers,sites,{offsets:{'site:photos':offsets['site:photos']}});
 assert.deepEqual(crossed(l),[]);
 assert.ok(!/ C/.test(l.paths.find(p=>p.id==='photos').d),'the plain curve is replaced');
 assert.equal(l.paths.find(p=>p.id==='wiki').d,auto.paths.find(p=>p.id==='wiki').d);
 assert.deepEqual(layoutMap(servers,sites,{}).paths.map(p=>p.d),auto.paths.map(p=>p.d));
});

test('an alert rule line goes around cards held where a 3.0.10 layout put them',()=>{
 const {servers,sites}=make(2,4),options=layers(servers,sites,{domains:[]}).alerts,auto=layoutMap(servers,sites,options),first=auto.keys['site:'+sites[0].id],channel=auto.alerts[0];
 const offsets=Object.fromEntries(auto.sites.map((n,i)=>['site:'+n.id,{x:channel.x-n.x-300,y:first.y-n.y+i*96}])),kept=Object.fromEntries(Object.keys(offsets).map(k=>[k,true]));
 const l=layoutMap(servers,sites,{...options,offsets,kept});
 assert.deepEqual(crossed(l),[]);
 for(const n of l.sites)assert.deepEqual([n.x,n.y],[auto.keys['site:'+n.id].x+offsets['site:'+n.id].x,auto.keys['site:'+n.id].y+offsets['site:'+n.id].y]);
});

test('routing the lines of 300 apps with 20 moved cards costs a few times the automatic layout, not more',()=>{
 const servers=Array.from({length:6},(_,i)=>({id:'s'+i,name:'srv'+i})),sites=Array.from({length:300},(_,i)=>({id:'a'+i,serverId:'s'+(i%6),name:'app'+i})),auto=layoutMap(servers,sites,{}),offsets={};
 auto.sites.slice(0,20).forEach((n,i)=>{offsets['site:'+n.id]={x:(i%5)*48-96,y:(i%7)*40-120}});
 const time=options=>{const runs=[];for(let i=0;i<9;i++){const t=performance.now();layoutMap(servers,sites,options);runs.push(performance.now()-t)}return runs.sort((a,b)=>a-b)[1]};
 time({offsets});
 const base=time({});
 assert.ok(time({offsets,kept:Object.fromEntries(Object.keys(offsets).map(k=>[k,true]))})<base*6+10);
});

test('a 3.0.10 map held on a 96 px grid keeps every line off every card in the backups layer, before and after one card is dropped on another',()=>{
 const servers=['a','b','c'].map(id=>({id,name:'server-'+id})),place=[0,0,0,0,1,1,1,2,2,2],sites=place.map((s,i)=>({id:'app'+i,serverId:servers[s].id,name:'app'+i})),storage=[{id:'t1',name:'t1'},{id:'t2',name:'t2'}],backupOf=Object.fromEntries(sites.map((s,i)=>[s.id,'t'+(i%2+1)]));
 const grid={'server:a':{x:40,y:40},'server:b':{x:1000,y:40},'server:c':{x:40,y:900}};
 [0,1,2,3].forEach((n,i)=>grid['site:app'+n]={x:300,y:40+96*i});[4,5,6].forEach((n,i)=>grid['site:app'+n]={x:1260,y:40+96*i});[7,8,9].forEach((n,i)=>grid['site:app'+n]={x:300,y:900+96*i});
 const apps=layoutMap(servers,sites,{}),offsets=Object.fromEntries(Object.entries(grid).map(([k,v])=>[k,{x:v.x-apps.keys[k].x,y:v.y-apps.keys[k].y}])),kept=Object.fromEntries(Object.keys(grid).map(k=>[k,true]));
 const held=layoutMap(servers,sites,{storage,backupOf,offsets,kept});
 assert.deepEqual(crossed(held),[]);
 const moved={...offsets,'site:app1':{x:offsets['site:app2'].x+80,y:offsets['site:app2'].y+16-apps.keys['site:app1'].y+apps.keys['site:app2'].y}},dropped=layoutMap(servers,sites,{storage,backupOf,offsets:moved,kept:Object.fromEntries(Object.keys(kept).filter(k=>k!=='site:app1').map(k=>[k,true]))});
 assert.deepEqual(crossed(dropped),[]);
});

test('the lines drawn from remembered routes are the same as lines routed from scratch',()=>{
 const random=seeded(11);
 for(const [ns,per] of [[2,4],[3,6]]){
  const {servers,sites}=make(ns,per),inputs=layers(servers,sites,{domains:[]}),offsets={},kept={};
  for(const options of Object.values(inputs)){
   const auto=layoutMap(servers,sites,options);
   for(const key of Object.keys(auto.keys))if(random()<0.2){offsets[key]={x:snapToGrid((random()-0.5)*480),y:snapToGrid((random()-0.5)*480)};if(random()<0.5)kept[key]=true}
   const shape=l=>JSON.stringify([l.paths,l.backupPaths,l.domainPaths,l.rulePaths,l.linkPaths].map(a=>(a||[]).map(p=>p.d)));
   for(let step=0;step<6;step++){
    const key=Object.keys(offsets)[step%Object.keys(offsets).length];
    if(key)offsets[key]={x:offsets[key].x+16*step,y:offsets[key].y};
    const warm=shape(layoutMap(servers,sites,{...options,offsets:{...offsets},kept:{...kept}}));
    forgetRoutes();
    assert.equal(warm,shape(layoutMap(servers,sites,{...options,offsets:{...offsets},kept:{...kept}})));
   }
  }
 }
});

test('on a big map with some cards moved no line takes a long way round while a short free path exists',()=>{
 const random=seeded(5);
 for(const layer of ['apps','backups']){
  const servers=Array.from({length:3},(_,i)=>({id:'s'+i,name:'srv'+i})),sites=Array.from({length:120},(_,i)=>({id:'a'+i,serverId:'s'+(i%3),name:'app'+i}));
  const options=layer==='backups'?{storage:[{id:'t0',name:'t0'},{id:'t1',name:'t1'}],backupOf:Object.fromEntries(sites.map((s,i)=>[s.id,'t'+(i%2)]))}:{};
  for(let round=0;round<4;round++){
   const auto=layoutMap(servers,sites,options),offsets={},kept={};
   for(const key of Object.keys(auto.keys))if(random()<0.05){offsets[key]={x:snapToGrid((random()-0.5)*600),y:snapToGrid((random()-0.5)*600)};if(random()<0.3)kept[key]=true}
   const l=layoutMap(servers,sites,{...options,offsets,kept});
   for(const {p,ends} of wires(l)){
    const a=p.points[0],b=p.points.at(-1),direct=Math.abs(a[0]-b[0])+Math.abs(a[1]-b[1]),length=p.points.slice(1).reduce((t,q,i)=>t+Math.abs(q[0]-p.points[i][0])+Math.abs(q[1]-p.points[i][1]),0);
    assert.ok(length<=3*direct+200,`${layer} round ${round} ${p.id}: ${Math.round(length)} px for ${Math.round(direct)} px`);
   }
  }
 }
});

test('a server line that starts under an overlapping card finds the short free path and does not fall to the bottom lane',()=>{
 const servers=Array.from({length:3},(_,i)=>({id:'s'+i,name:'srv'+i})),sites=Array.from({length:120},(_,i)=>({id:'a'+i,serverId:'s'+(i%3),name:'app'+i}));
 const options={storage:[{id:'t0',name:'t0'},{id:'t1',name:'t1'},{id:'t2',name:'t2'}],backupOf:Object.fromEntries(sites.map((s,i)=>[s.id,'t'+(i%3)]))};
 const offsets={"server:s0":{"x":-176,"y":-80},"server:s1":{"x":288,"y":32},"server:s2":{"x":-224,"y":-192},"site:a108":{"x":-32,"y":-16},"site:a15":{"x":-32,"y":-48},"site:a18":{"x":224,"y":32},"site:a24":{"x":-256,"y":-128},"site:a3":{"x":-64,"y":112},"site:a45":{"x":48,"y":256},"site:a48":{"x":-304,"y":112},"site:a63":{"x":-176,"y":208},"site:a75":{"x":-208,"y":48},"site:a100":{"x":-144,"y":272},"site:a109":{"x":-32,"y":240},"site:a52":{"x":272,"y":16},"site:a55":{"x":208,"y":-240},"site:a79":{"x":240,"y":-224},"site:a107":{"x":80,"y":240},"site:a11":{"x":-272,"y":-256},"site:a110":{"x":-288,"y":-256},"site:a119":{"x":112,"y":-96},"site:a20":{"x":32,"y":144},"site:a35":{"x":16,"y":32},"site:a47":{"x":-64,"y":64},"site:a53":{"x":48,"y":-48},"site:a74":{"x":0,"y":-208},"site:a86":{"x":112,"y":-224},"site:a95":{"x":-64,"y":64},"site:a98":{"x":-96,"y":-288},"storage:t2":{"x":112,"y":32}},kept={"server:s2":true,"site:a109":true,"site:a11":true,"site:a47":true,"site:a95":true};
 forgetRoutes();
 const l=layoutMap(servers,sites,{...options,offsets,kept});
 for(const id of ['a4','a115']){
  const p=l.paths.find(q=>q.id===id),a=p.points[0],b=p.points.at(-1),direct=Math.abs(a[0]-b[0])+Math.abs(a[1]-b[1]),length=p.points.slice(1).reduce((t,q,i)=>t+Math.abs(q[0]-p.points[i][0])+Math.abs(q[1]-p.points[i][1]),0);
  assert.ok(length<=3*direct+200,id+': '+Math.round(length)+' px for '+Math.round(direct)+' px');
 }
});

test('a drag frame costs about the same as the automatic layout even with every app held in place',()=>{
 const servers=Array.from({length:6},(_,i)=>({id:'s'+i,name:'srv'+i})),sites=Array.from({length:300},(_,i)=>({id:'a'+i,serverId:'s'+(i%6),name:'app'+i})),auto=layoutMap(servers,sites,{}),offsets={};
 auto.sites.forEach((n,i)=>{offsets['site:'+n.id]={x:((i*37)%11-5)*64,y:((i*53)%13-6)*48}});
 const kept=Object.fromEntries(Object.keys(offsets).map(k=>[k,true])),time=f=>{const runs=[];for(let i=0;i<9;i++){const t=performance.now();f(i);runs.push(performance.now()-t)}return runs.sort((a,b)=>a-b)[1]};
 layoutMap(servers,sites,{offsets,kept});
 const base=time(()=>layoutMap(servers,sites,{})),frame=time(i=>layoutMap(servers,sites,{offsets,kept,positions:{'server:s1':{x:400+i,y:300}}}));
 assert.ok(frame<base*4+3,`drag frame ${frame.toFixed(1)} ms against ${base.toFixed(1)} ms`);
});
