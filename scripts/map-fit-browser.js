import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {launch,openMap,createMock,shots,servers} from './groups-notes-fixture.js';

if(shots)await mkdir(shots,{recursive:true});
const errors=[],offOrigin=[];
const id=n=>String(n).padStart(8,'0')+'-0000-4000-8000-000000000000';
const names=['wiki','photos','media','shop','shop-db','blog','mail','notes','files','ledger'];
const placement=[0,0,0,0,1,1,1,2,2,2];
const sites=names.map((name,i)=>({id:id(i+1),name,serverId:['a','b','c'][placement[i]],config:{containers:[name+'-web',name+'-db'],domains:[name+'.example.invalid']}}));
const many=[...sites,...Array.from({length:30},(_,i)=>({id:id(i+11),name:'app-'+(i+1),serverId:['a','b','c'][i%3],config:{containers:['app-'+(i+1)+'-web'],domains:['app-'+(i+1)+'.example.invalid']}}))];
const scaleOf=page=>page.locator('.map-canvas').evaluate(e=>new DOMMatrixReadOnly(getComputedStyle(e).transform).a);
const nodes=page=>page.evaluate(()=>[...document.querySelectorAll('.map-server,.map-site,.map-storage')].map(e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}}));
const extra={id:'c',name:'server-c',host:'c.example.invalid',port:22,username:'root',status:'connected',capabilities:{freeBytes:30*1024**3}};
const scenarios=[
 {label:'small',width:1440,height:1100,fleet:[servers[0]],list:sites.slice(0,4),all:true},
 {label:'three-servers',width:1440,height:1100,fleet:[...servers,extra],list:sites,all:true},
 {label:'three-servers',width:1900,height:1200,fleet:[...servers,extra],list:sites,all:true},
 {label:'large',width:1900,height:1200,fleet:[...servers,extra],list:many},
 {label:'large',width:1440,height:1100,fleet:[...servers,extra],list:many}
];
const inside=(b,v)=>b.x>=v.x-1&&b.y>=v.y-1&&b.x+b.w<=v.x+v.width+1&&b.y+b.h<=v.y+v.height+1;
const browser=await launch();
try{
 for(const {label,width,height,fleet,list,all} of scenarios){
  const tag=`${label} ${width}x${height}`;
  const mock=createMock();mock.groups=[{id:'g-split',name:'Split group',siteIds:[id(1),id(5),id(6)].filter(x=>list.some(site=>site.id===x)),updatedAt:'2026-12-01T00:00:00.000Z'}].filter(g=>g.siteIds.length);
  const {context,page}=await openMap(browser,mock,{width,height,sites:list,errors,offOrigin,servers:fleet});
  await page.locator('.map-site').first().waitFor();
  {
   const view=await page.locator('.map-viewport').boundingBox();
   for(const box of await nodes(page)){
    assert.ok(box.x>=view.x-1&&box.y>=view.y-1,`${tag}: the first view has no app or server above or left of the map (${box.x-view.x}, ${box.y-view.y})`);
   }
   for(const target of await page.locator('.map-server,.map-site').all()){
    const b=await target.boundingBox();
    if(!inside({x:b.x,y:b.y,w:b.width,h:b.height},view))continue;
    const reachable=await target.evaluate(element=>{const r=element.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return !!hit&&element.contains(hit)});
    assert.ok(reachable,`${tag}: every node in the first view can be clicked`);
   }
  }
  await page.getByRole('button',{name:'Fit to screen'}).click();
  if(shots)await page.screenshot({path:path.join(shots,`map-fit-${label}-${width}.png`)});
  if(label!=='small'){
   assert.equal(await page.getByRole('group',{name:'Group Split group, 2 apps'}).count(),1,`${tag}: the frame with two apps says so`);
   assert.equal(await page.getByRole('group',{name:'Group Split group, 1 app'}).count(),1,`${tag}: the frame with one app says so`);
  }
  const viewport=await page.locator('.map-viewport').boundingBox(),k=await scaleOf(page),all_=await nodes(page);
  assert.ok(k>=0.64,`${tag}: app names stay at least 9px (scale ${k})`);
  const everything=all_.every(b=>inside(b,viewport));
  if(all)assert.ok(everything,`${tag}: a small map fits completely`);
  if(!everything){
   const first=await page.locator('.map-server').first().boundingBox(),left=Math.min(...all_.map(b=>b.x)),top=Math.min(...all_.map(b=>b.y));
   assert.ok(inside({x:first.x,y:first.y,w:first.width,h:first.height},viewport),`${tag}: the first server is in view`);
   assert.ok(left-viewport.x<=60&&top-viewport.y<=60,`${tag}: when the map is too big to fit, its top left corner is in view (${left-viewport.x}, ${top-viewport.y})`);
   await page.getByText(/Part of the map is out of view/).waitFor();
  }
  const toolbar=await page.locator('.map-toolbar').boundingBox();
  assert.ok(toolbar.y+toolbar.height<=viewport.y+1,`${tag}: the toolbar sits above the map`);
  for(const [index,name] of list.map(site=>site.name).entries()){
   const target=page.locator(`.map-site[data-site="${list[index].id}"]`);
   const box=await target.boundingBox();
   if(!inside({x:box.x,y:box.y,w:box.width,h:box.height},viewport))continue;
   const reachable=await target.evaluate(element=>{const r=element.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return !!hit&&element.contains(hit)});
   assert.ok(reachable,`${tag}: ${name} is not covered by the toolbar or another element`);
   await target.click();
   await page.locator('.map-panel').getByRole('heading',{name,exact:true,level:2}).waitFor();
   await page.keyboard.press('Escape');
  }
  await context.close();
 }
 {
  const huge=Array.from({length:128},(_,i)=>({id:id(i+100),name:'app-'+String(i).padStart(3,'0'),serverId:i%2?'b':'a',config:{containers:['c'],domains:[]}}));
  for(const [width,height,list] of [[1280,900,huge],[390,844,huge],[1280,900,sites.slice(0,4)]]){
   const mock=createMock();mock.groups=[];
   const {context,page}=await openMap(browser,mock,{width,height,sites:list,errors,offOrigin});
   const narrow=width<900,first=narrow?page.locator('.map-list-head').first():page.locator('.map-server').first();
   await first.waitFor();
   const seen=async when=>{
    const view=narrow?{x:0,y:0,width,height}:await page.locator('.map-viewport').boundingBox(),box=await first.boundingBox();
    assert.ok(box.x>=view.x&&box.y>=view.y&&box.x+box.width<=view.x+view.width&&box.y+box.height<=view.y+view.height,`${list.length} apps ${width} ${when}: the first server is in view (${Math.round(box.x-view.x)}, ${Math.round(box.y-view.y)})`);
   };
   await seen('at first');
   if(!narrow){
    assert.ok(await scaleOf(page)>=0.64,'readable zoom');
    await page.getByRole('button',{name:'Fit to screen'}).click();await seen('after Fit to screen');
    assert.ok(await scaleOf(page)>=0.64,'readable zoom after fit');
    if(list.length===4){
     const b=await nodes(page),view=await page.locator('.map-viewport').boundingBox();
     assert.ok(b.every(x=>inside(x,view)),'a small map still fits completely');
    }
   }
   if(shots)await page.screenshot({path:path.join(shots,`map-first-server-${list.length}-${width}.png`)});
   await context.close();
  }
 }
 {
  const fleet60=Array.from({length:60},(_,i)=>({id:id(i+400),name:'app-'+String(i).padStart(3,'0'),serverId:i%2?'b':'a',config:{containers:['c'],domains:[]}}));
  const mock=createMock();mock.groups=[];
  const {context,page}=await openMap(browser,mock,{width:1280,height:900,sites:fleet60,errors,offOrigin});
  const server=page.locator('.map-server').first();await server.waitFor();
  const at=async()=>{const b=await server.boundingBox();return [Math.round(b.x),Math.round(b.y)]};
  const seen=async when=>{const view=await page.locator('.map-viewport').boundingBox(),b=await server.boundingBox();assert.ok(inside({x:b.x,y:b.y,w:b.width,h:b.height},view),`60 apps ${when}: the first server is in view (${Math.round(b.x-view.x)}, ${Math.round(b.y-view.y)})`)};
  await seen('before the drag');
  const before=await at(),view=await page.locator('.map-viewport').boundingBox();
  let card=null;
  for(const candidate of await page.locator('.map-site').all()){const b=await candidate.boundingBox();if(inside({x:b.x,y:b.y,w:b.width,h:b.height},view)){card=candidate;break}}
  const b=await card.boundingBox();
  await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.mouse.move(-900,-2600,{steps:12});
  assert.deepEqual(await at(),before,'the view does not move during a drag');
  await page.mouse.up();await page.waitForTimeout(300);
  const place=await card.evaluate(e=>[parseFloat(e.style.left),parseFloat(e.style.top)]);
  assert.ok(place[0]<0&&place[1]<0,'the card is left of and above the origin: '+place);
  assert.deepEqual(await at(),before,'the view is not moved after a drag');
  await page.getByRole('button',{name:'Fit to screen'}).click();await seen('after Fit to screen');
  await page.reload();await page.locator('.berry-sidebar').waitFor();
  await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Map',exact:true}).click();
  await server.waitFor();await page.waitForTimeout(300);
  await seen('on the first view with a saved card');
  if(shots)await page.screenshot({path:path.join(shots,'map-first-server-moved-card.png')});
  await context.close();
 }
 for(const count of [4,12])for(const width of [1280,900]){
  const some=Array.from({length:count},(_,i)=>({id:id(i+600),name:'app-'+String(i).padStart(3,'0'),serverId:i%2?'b':'a',config:{containers:['c'],domains:[]}}));
  const mock=createMock();mock.groups=[];
  const {context,page}=await openMap(browser,mock,{width,height:900,sites:some,errors,offOrigin});
  const canvas=page.locator('.map-canvas');await page.locator('.map-site').first().waitFor();
  const settled=async()=>{await page.waitForTimeout(6800);return (await canvas.getAttribute('style')).match(/-?[\d.]+/g).map(Number)};
  const reopened=async()=>{await page.reload();await page.locator('.berry-sidebar').waitFor();await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Map',exact:true}).click();await page.locator('.map-site').first().waitFor();return settled()};
  const same=(a,b,what)=>assert.ok(a.every((v,i)=>Math.abs(v-b[i])<(i<2?3:0.01)),`${count} apps ${width}: ${what} re-centres after a drag: ${a} instead of ${b}`);
  const drag=async(dx,dy)=>{const b=await page.locator('.map-site').first().boundingBox();await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width/2+dx,b.y+b.height/2+dy,{steps:8});await page.mouse.up()};
  await drag(90,-200);
  await page.getByRole('radio',{name:'Backups',exact:true}).check();
  const layered=await settled();
  same(layered,await reopened(),'a layer change');
  await drag(90,130);
  await page.setViewportSize({width:width===900?960:width-60,height:840});
  const resized=await settled();
  same(resized,await reopened(),'a window resize');
  await context.close();
 }
}finally{await browser.close()}
assert.deepEqual(errors,[],'no page errors');
assert.deepEqual(offOrigin,[],'no off-origin requests');
console.log('Map fit checks passed.');
