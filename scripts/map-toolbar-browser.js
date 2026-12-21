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
 const boxes=await page.locator('.map-toolbar').evaluate(t=>{const r=t.getBoundingClientRect(),items=[...t.querySelectorAll('.map-layers,.map-tb-end>*')].filter(e=>e.offsetParent!==null&&!e.classList.contains('map-tb-sep')&&!e.classList.contains('sr-only')).map(e=>{const b=e.getBoundingClientRect();return {top:b.top,bottom:b.bottom,left:b.left,right:b.right}});return {height:r.height,left:r.left,right:r.right,items}});
 const mid=boxes.items.map(b=>(b.top+b.bottom)/2);
 assert.ok(Math.max(...mid)-Math.min(...mid)<=2,'everything in the toolbar shares one row: '+JSON.stringify(boxes));
 assert.ok(boxes.height<=48,'the toolbar is one row high: '+boxes.height);
 assert.ok(boxes.items.every(b=>b.right<=boxes.right+1&&b.left>=boxes.left-1),'nothing spills out of the toolbar: '+JSON.stringify(boxes));
};
const dragTo=async(page,siteId,serverName)=>{
 const src=await page.locator(`[data-port-site="${siteId}"]`).first().boundingBox(),t=await page.locator('.map-server',{hasText:serverName}).first().boundingBox();
 await page.mouse.move(src.x+src.width/2,src.y+src.height/2);await page.mouse.down();
 await page.mouse.move(t.x+t.width/2,t.y+t.height/2,{steps:6});await page.mouse.up();
};
const dragToEmpty=async(page,siteId)=>{
 const src=await page.locator(`[data-port-site="${siteId}"]`).first().boundingBox(),vp=await page.locator('.map-viewport').boundingBox();
 await page.mouse.move(src.x+src.width/2,src.y+src.height/2);await page.mouse.down();
 await page.mouse.move(src.x-40,Math.min(vp.y+vp.height-60,src.y+90),{steps:5});await page.mouse.up();
};
const movesOk=page=>page.route('**/api/moves**',r=>r.request().method()==='GET'?r.fulfill({json:{moves:[]}}):r.fulfill({json:{ok:true,verdict:'ready',blockers:[],warnings:[],notes:[]}}));
const wide=(page,selector)=>page.locator(selector).first().evaluate(e=>e.getBoundingClientRect().width>2);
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
   await hint.getByText('Click or tap apps to pick them, then choose Group them.').waitFor();
   await picture(page,'toolbar-1440-light-hint.png');
   await hint.getByRole('button',{name:'Cancel'}).click();
   assert.equal(await page.locator('.map-selbar').count(),0,'Cancel closes the hint');
   await page.waitForFunction(()=>document.activeElement?.textContent==='New group');
   await page.getByRole('button',{name:'New group'}).click();
   await page.locator('.map-selbar').waitFor();
   await page.locator(`.map-site[data-site="${ids.wiki}"]`).click();
   await page.locator('.map-selbar').getByText('1 app selected').waitFor();
   assert.equal(await page.locator('.map-panel').count(),0,'a plain click picks the app instead of opening it');
   assert.equal(await page.getByText('Click or tap apps').count(),0,'the hint turns into the normal bar');
   await page.locator(`.map-site[data-site="${ids.photos}"]`).focus();await page.keyboard.press('Enter');
   await page.locator('.map-selbar').getByText('2 apps selected').waitFor();
   await page.keyboard.press('Space');
   await page.locator('.map-selbar').getByText('1 app selected').waitFor();
   assert.equal(await page.locator('.map-panel').count(),0,'Enter and Space pick the app while grouping');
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


 for(const scheme of ['light','dark'])for(const width of [1440,1280,1100,1024,960,900,820,768]){
  if(scheme==='dark'&&width<1024)continue;
  const mock=createMock(),{context,page}=await openMap(browser,mock,{scheme,width,height:1000,errors,offOrigin,domains,alerts:true});
  await movesOk(page);
  await page.locator('.map-gframe').first().waitFor();
  const tag=`${scheme} ${width}`;
  await sameRow(page);await overflow(page);
  const names=width!==900;
  assert.equal(await wide(page,'.map-layers .map-layer-name'),names,tag+': tab names are '+(names?'visible':'icons only at 900 with the sidebar'));
  assert.equal(await wide(page,'.map-layers input[value=domains]+svg'),true,tag+': tab icons stay');
  await bar(page,`bar-${scheme}-${width}-clean.png`);
  await dragTo(page,ids.blog,'server-a');
  await page.getByRole('button',{name:'Save changes'}).waitFor();
  await page.getByRole('status').filter({hasText:'Unsaved changes'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'New group'}).count(),0,tag+': filter and New group make room while unsaved');
  assert.equal(await page.getByRole('button',{name:'More map actions'}).isVisible(),true);
  assert.equal(await page.getByRole('radio',{name:/Domains/}).count(),1,tag+': tabs keep their names');
  await sameRow(page);await overflow(page);
  assert.equal(await wide(page,'.map-layers .map-layer-name'),names,tag+': tab names while unsaved');
  assert.equal(await wide(page,'.map-unsaved .map-tb-lead'),true,tag+': the word Unsaved is visible');
  assert.equal(await page.locator('.map-unsaved .map-tb-extra').evaluate(e=>e.getBoundingClientRect().width>2),width>=1280,tag+': Unsaved changes in full only when there is room');
  assert.equal(await page.locator('.map-tb-end .primary span span').evaluate(e=>e.getBoundingClientRect().width>2),width>=1280,tag+': Save changes in full only when there is room');
  assert.equal(await page.locator('.map-tb-end .primary').innerText().then(t=>t.startsWith('Save')),true);
  await bar(page,`bar-${scheme}-${width}-unsaved.png`);
  if(scheme==='light'&&[1280,1024,900].includes(width))await picture(page,`page-${scheme}-${width}-unsaved.png`);
  await page.getByRole('button',{name:'Cancel',exact:true}).click();
  await page.waitForFunction(()=>document.activeElement?.classList.contains('map-viewport'));
  assert.equal(await page.getByRole('button',{name:'Save changes'}).count(),0);
  await dragToEmpty(page,ids.blog);
  await page.getByRole('status').filter({hasText:'Connect every app to a server to save'}).waitFor();
  await sameRow(page);await overflow(page);
  assert.equal(await wide(page,'.map-warn .map-tb-brief'),width<1280,tag+': short warning only when narrow');
  assert.equal(await wide(page,'.map-warn svg'),true);
  await bar(page,`bar-${scheme}-${width}-unconnected.png`);
  await context.close();
 }

 {
  const many=Array.from({length:50},(_,i)=>({id:`aaaaaaaa-0000-4000-8000-${String(i).padStart(12,'0')}`,name:'app-'+i,serverId:'a',config:{containers:[0],domains:[]}}));
  const mock=createMock();mock.groups=many.map((m,i)=>({id:'g-'+i,name:'Group '+i,siteIds:[m.id],updatedAt:'2026-12-01T00:00:00.000Z'}));
  const {context,page}=await openMap(browser,mock,{width:1440,height:1000,errors,offOrigin,sites:many});
  await page.getByRole('button',{name:'New group'}).waitFor();
  const button=page.getByRole('button',{name:'New group'});
  assert.equal(await button.getAttribute('aria-disabled'),'true','the group limit disables New group');
  const reason=await button.evaluate(e=>document.getElementById(e.getAttribute('aria-describedby'))?.textContent);
  assert.equal(reason,'You can have up to 50 groups.');
  await button.click({force:true});
  assert.equal(await page.locator('.map-selbar').count(),0,'a disabled New group opens nothing');
  assert.equal(await page.getByRole('dialog').count(),0);
  await bar(page,'bar-max-groups.png');
  await context.close();
 }
 {
  const mock=createMock(),{context,page}=await openMap(browser,mock,{role:'operator',width:1024,errors,offOrigin,domains,alerts:true});
  await page.locator('.map-site').first().waitFor();
  assert.equal(await page.getByRole('button',{name:'New group'}).count(),0,'operators cannot group');
  assert.equal(await page.locator('.map-layers .map-layer-name').first().evaluate(e=>e.getBoundingClientRect().width>2),true,'an operator at 1024 keeps the tab names');
  assert.equal(await page.getByRole('button',{name:'Undo',exact:true}).count(),0);
  await page.getByRole('button',{name:'More map actions'}).click();
  assert.deepEqual(await page.getByRole('menuitem').allInnerTexts(),['Export as PNG','Export as SVG']);
  await context.close();
 }
 assert.deepEqual(errors,[],'page errors');
 assert.deepEqual(offOrigin,[],'requests that left the origin');
 console.log('Map toolbar browser checks passed.');
}finally{await browser.close()}
