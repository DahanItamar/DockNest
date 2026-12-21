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
const scaleOf=page=>page.locator('.map-canvas').evaluate(e=>new DOMMatrixReadOnly(getComputedStyle(e).transform).a);
const nodes=page=>page.evaluate(()=>[...document.querySelectorAll('.map-server,.map-site,.map-storage')].map(e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}}));
const browser=await launch();
try{
 for(const [width,height] of [[1900,1200],[1440,1100]]){
  const mock=createMock();mock.groups=[{id:'g-split',name:'Split group',siteIds:[id(1),id(5),id(6)],updatedAt:'2026-12-01T00:00:00.000Z'}];
  const {context,page}=await openMap(browser,mock,{width,height,sites,errors,offOrigin,servers:[...servers,{id:'c',name:'server-c',host:'c.example.invalid',port:22,username:'root',status:'connected',capabilities:{freeBytes:30*1024**3}}]});
  await page.locator('.map-site').first().waitFor();
  await page.locator('.map-gframe').first().waitFor();
  await page.getByRole('button',{name:'Fit to screen'}).click();
  if(shots)await page.screenshot({path:path.join(shots,`map-fit-${width}.png`)});
  assert.equal(await page.getByRole('group',{name:'Group Split group, 2 apps'}).count(),1,`${width}: the frame with two apps says so`);
  assert.equal(await page.getByRole('group',{name:'Group Split group, 1 app'}).count(),1,`${width}: the frame with one app says so`);
  const viewport=await page.locator('.map-viewport').boundingBox(),k=await scaleOf(page);
  assert.ok(k>=0.4,`${width}: fit stays legible (${k})`);
  for(const b of await nodes(page))assert.ok(b.x>=viewport.x-1&&b.y>=viewport.y-1&&b.x+b.w<=viewport.x+viewport.width+1&&b.y+b.h<=viewport.y+viewport.height+1,`${width}: every node is inside the map after Fit to screen (${JSON.stringify(b)} in ${JSON.stringify(viewport)})`);
  const toolbar=await page.locator('.map-toolbar').boundingBox();
  assert.ok(toolbar.y+toolbar.height<=viewport.y+1,`${width}: the toolbar sits above the map`);
  for(const [index,name] of names.entries()){
   const target=page.locator(`.map-site[data-site="${id(index+1)}"]`);
   const reachable=await target.evaluate(element=>{const r=element.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return !!hit&&element.contains(hit)});
   assert.ok(reachable,`${width}: ${name} is not covered by the toolbar or another element`);
   await target.click();
   await page.locator('.map-panel').getByRole('heading',{name,exact:true,level:2}).waitFor();
   await page.keyboard.press('Escape');
  }
  await context.close();
 }
}finally{await browser.close()}
assert.deepEqual(errors,[],'no page errors');
assert.deepEqual(offOrigin,[],'no off-origin requests');
console.log('Map fit checks passed.');
