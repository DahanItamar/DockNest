import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {launch,openMap,createMock,ids,shots} from './groups-notes-fixture.js';

if(shots)await mkdir(shots,{recursive:true});
const errors=[],offOrigin=[];
const picture=async(page,name)=>{if(shots)await page.screenshot({path:path.join(shots,name)})};
const bar=async(page,name)=>{if(shots)await page.locator('.map-toolbar').screenshot({path:path.join(shots,name)})};
const domains=[ids.wiki,ids.photos,ids.media,ids.shop].map(id=>({domain:'app-'+id.slice(0,2)+'.example.invalid',serverId:'a',siteId:id,hops:null,worst:'unknown',checkedAt:null,trigger:null}));
const browser=await launch();
const sameRow=async page=>{
 const boxes=await page.locator('.map-toolbar').evaluate(t=>{const r=t.getBoundingClientRect(),items=[...t.querySelectorAll('.map-layers,.map-gfilter,.map-tb-end>button,.map-tb-end>.map-unsaved,.map-tb-end>.overflow-menu')].filter(e=>e.offsetParent!==null).map(e=>{const b=e.getBoundingClientRect();return {top:b.top,bottom:b.bottom,right:b.right}});return {height:r.height,right:r.right,items}});
 const mid=boxes.items.map(b=>(b.top+b.bottom)/2);
 assert.ok(Math.max(...mid)-Math.min(...mid)<=2,'everything in the toolbar shares one row: '+JSON.stringify(boxes));
 assert.ok(boxes.height<=48,'the toolbar is one row high: '+boxes.height);
 assert.ok(boxes.items.every(b=>b.right<=boxes.right+1),'nothing spills out of the toolbar');
};
const overflow=async page=>{const o=await page.evaluate(()=>({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth}));assert.ok(o.sw<=o.cw,'no horizontal overflow')};

try{
 for(const [scheme,width] of [['light',1440],['dark',1440],['light',1024]]){
  const mock=createMock(),{context,page}=await openMap(browser,mock,{scheme,width,height:1300,errors,offOrigin,domains,alerts:true});
  await page.locator('.map-gframe').first().waitFor();
  const tag=scheme+' '+width;
  assert.deepEqual(await page.locator('.map-layers label').allInnerTexts(),['Apps','Backups','Domains','Alerts'],tag+': four layers in order');
  await sameRow(page);await overflow(page);
  assert.equal(await page.getByRole('combobox',{name:'Show group'}).isVisible(),true,tag+': group filter');
  assert.equal(await page.getByRole('button',{name:'New group'}).isEnabled(),true,tag+': New group is always there');
  for(const name of ['Undo','Redo']){const b=page.getByRole('button',{name,exact:true});assert.equal(await b.isDisabled(),true,tag+': '+name+' starts disabled');assert.equal(await b.getAttribute('title'),name)}
  assert.equal(await page.getByRole('button',{name:'Save changes'}).count(),0,tag+': Save is hidden when clean');
  assert.equal(await page.getByText('Unsaved changes').count(),0);
  assert.equal(await page.locator('.map-toolbar .link-action').count(),0,tag+': no underlined links in the toolbar');
  await picture(page,`toolbar-${width}-${scheme}.png`);
  await bar(page,`toolbar-${width}-${scheme}-bar.png`);

  if(width===1440&&scheme==='light'){
   const more=page.getByRole('button',{name:'More map actions'});
   await more.focus();await page.keyboard.press('Enter');
   const menu=page.getByRole('menu',{name:'More map actions'});await menu.waitFor();
   assert.deepEqual(await menu.getByRole('menuitem').allInnerTexts(),['Tidy up','Export as PNG','Export as SVG']);
   await page.waitForFunction(()=>document.activeElement?.textContent==='Tidy up');
   await page.keyboard.press('ArrowDown');await page.waitForFunction(()=>document.activeElement?.textContent==='Export as PNG');
   await page.keyboard.press('ArrowUp');await page.waitForFunction(()=>document.activeElement?.textContent==='Tidy up');
   await picture(page,'toolbar-1440-light-more.png');await bar(page,'toolbar-1440-light-more-bar.png');
   await page.keyboard.press('Escape');await menu.waitFor({state:'detached'});
   await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='More map actions');
   const [download]=await Promise.all([page.waitForEvent('download'),(async()=>{await more.click();await page.getByRole('menuitem',{name:'Export as SVG'}).click()})()]);
   assert.match(download.suggestedFilename(),/\.svg$/);

   await page.getByRole('combobox',{name:'Show group'}).focus();
   await page.keyboard.press('Tab');await page.waitForFunction(()=>document.activeElement?.textContent==='New group');
   await page.keyboard.press('Tab');await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='More map actions');

   await page.getByRole('button',{name:'New group'}).click();
   const hint=page.locator('.map-selbar');
   await hint.getByText('Hold Shift and click apps, then choose Group them.').waitFor();
   await picture(page,'toolbar-1440-light-hint.png');
   await hint.getByRole('button',{name:'Cancel'}).click();
   assert.equal(await page.locator('.map-selbar').count(),0,'Cancel closes the hint');
   await page.getByRole('button',{name:'New group'}).click();
   await page.locator('.map-selbar').waitFor();
   await page.locator(`.map-site[data-site="${ids.wiki}"]`).click({modifiers:['Shift']});
   await page.locator('.map-selbar').getByText('1 app selected').waitFor();
   assert.equal(await page.getByText('Hold Shift and click apps').count(),0,'the hint turns into the normal bar');
   await page.locator(`.map-site[data-site="${ids.blog}"]`).click({modifiers:['Shift']});
   await page.locator('.map-selbar').getByText('2 apps selected').waitFor();
   await page.getByRole('button',{name:'New group'}).click();
   const dialog=page.getByRole('dialog',{name:'New group'});
   await dialog.getByText(/2 apps: /).waitFor();
   await dialog.getByRole('button',{name:'Cancel'}).click();
   await page.keyboard.press('Escape');
   assert.equal(await page.locator('.map-selbar').count(),0);
   await page.getByRole('button',{name:'New group'}).click();
   await page.keyboard.press('Escape');
   assert.equal(await page.locator('.map-selbar').count(),0,'Escape closes the hint');

   await page.getByRole('radio',{name:'Domains'}).check({force:true});
   await page.getByRole('button',{name:'New group'}).click();
   await page.locator('.map-selbar').waitFor();
   assert.equal(await page.getByRole('radio',{name:'Apps'}).isChecked(),true,'New group goes back to the Apps layer');
  }
  await context.close();
 }

 {
  const mock=createMock(),{context,page}=await openMap(browser,mock,{role:'operator',errors,offOrigin});
  await page.locator('.map-site').first().waitFor();
  assert.equal(await page.getByRole('button',{name:'New group'}).count(),0,'operators cannot group');
  assert.equal(await page.getByRole('button',{name:'Undo',exact:true}).count(),0);
  await page.getByRole('button',{name:'More map actions'}).click();
  assert.deepEqual(await page.getByRole('menuitem').allInnerTexts(),['Export as PNG','Export as SVG']);
  await context.close();
 }
 assert.deepEqual(errors,[],'page errors');
 assert.deepEqual(offOrigin,[],'requests that left the origin');
 console.log('Map toolbar browser checks passed.');
}finally{await browser.close()}
