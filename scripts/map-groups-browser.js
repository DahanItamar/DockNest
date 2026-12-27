import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import path from 'node:path';
import {launch,openMap,createMock,ids,shots,baseSites,servers} from './groups-notes-fixture.js';

if(shots)await mkdir(shots,{recursive:true});
const errors=[],offOrigin=[];
const picture=async(page,name)=>{if(shots)await page.screenshot({path:path.join(shots,name)})};
const nodeBox=(page,id)=>page.locator(`.map-site[data-site="${id}"]`).evaluate(e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}});
const frameBox=(page,name)=>page.getByRole('group',{name:new RegExp('^Group '+name+',')}).first().evaluate(e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}});
const inside=(inner,outer)=>inner.x>=outer.x-1&&inner.y>=outer.y-1&&inner.x+inner.w<=outer.x+outer.w+1&&inner.y+inner.h<=outer.y+outer.h+1;
const storedView=page=>page.evaluate(()=>JSON.parse(localStorage.getItem('docknest-map-groups:u1')||'null'));
const noOverflow=async(page,label)=>{const o=await page.evaluate(()=>({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth}));assert.ok(o.sw<=o.cw,label+': horizontal overflow')};
const solidMenu=async(menu,label)=>{
  {
   const state=await menu.evaluate(e=>{
    const list=e.closest('.overflow-menu-list'),bg=getComputedStyle(list).backgroundColor,box=list.getBoundingClientRect();
    const items=[...e.querySelectorAll('[role=menuitem]')].map(i=>{const r=i.getBoundingClientRect(),top=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return i.contains(top)});
    let faded=1;for(let n=list;n;n=n.parentElement)faded*=Number(getComputedStyle(n).opacity);
    return {bg,items,faded,scale:list.getBoundingClientRect().width/list.offsetWidth,inView:box.left>=0&&box.top>=0&&box.right<=innerWidth&&box.bottom<=innerHeight,inCanvas:!!list.closest('.map-canvas')};
   });
   assert.ok(!/rgba\(.*,\s*0(\.\d+)?\)$/.test(state.bg)&&state.bg!=='transparent','the group menu has an opaque background ('+state.bg+')');
   assert.ok(state.items.length===3&&state.items.every(Boolean),label+': every menu item is the topmost element at its centre');
   assert.equal(state.faded,1,'the menu is not dimmed by a parent');
   assert.ok(Math.abs(state.scale-1)<0.01&&!state.inCanvas,'the menu is outside the map canvas and not scaled '+JSON.stringify(state));
   assert.ok(state.inView,'the menu stays inside the window');
  }
};
const browser=await launch();

try{
 for(const scheme of ['light','dark']){
  const mock=createMock(),{context,page}=await openMap(browser,mock,{scheme,height:1300,errors,offOrigin});
  await page.locator('.map-gframe').first().waitFor();
  assert.equal(await page.locator('.map-gframe').count(),2,scheme+': two frames');
  const media=await frameBox(page,'Media'),client=await frameBox(page,'Client A');
  assert.ok(inside(await nodeBox(page,ids.photos),media)&&inside(await nodeBox(page,ids.media),media),scheme+': Media frame wraps photos and media');
  assert.ok(inside(await nodeBox(page,ids.shop),client)&&inside(await nodeBox(page,ids.shopDb),client),scheme+': Client A frame wraps shop and shop-db');
  assert.ok(!inside(await nodeBox(page,ids.wiki),media)&&!inside(await nodeBox(page,ids.wiki),client),scheme+': wiki is in no frame');
  assert.ok(media.y+media.h<=client.y||client.y+client.h<=media.y,scheme+': frames do not overlap');
  assert.ok(await page.getByRole('group',{name:'Group Media, 2 apps'}).isVisible());
  await picture(page,'groups-desktop-'+scheme+'.png');

  await page.getByRole('button',{name:'Group menu for Client A'}).click();
  const menu=page.getByRole('menu',{name:'Group menu for Client A'});
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(),['Rename group','Collapse group','Remove group']);
  await page.locator('.overflow-menu-note',{hasText:'Removing a group never removes its apps.'}).waitFor();
  await solidMenu(menu,scheme);
  await picture(page,'groups-menu-'+scheme+'.png');
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'Zoom out'}).click();await page.getByRole('button',{name:'Zoom out'}).click();
  await page.getByRole('button',{name:'Group menu for Client A'}).click();
  await solidMenu(page.getByRole('menu',{name:'Group menu for Client A'}),scheme+' zoomed out');
  await picture(page,'groups-menu-zoomed-out-'+scheme+'.png');
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('button',{name:'Group menu for Client A'}).evaluate(e=>e===document.activeElement),true,'focus returns to the menu button');
  {
   const button=page.getByRole('button',{name:'Group menu for Client A'}),list=page.getByRole('menu',{name:'Group menu for Client A'}),canvas=page.locator('.map-canvas');
   const moved=()=>canvas.evaluate(e=>e.style.transform);
   await button.click();
   const before=await moved();
   for(const key of ['ArrowDown','ArrowUp','End','Home'])await page.keyboard.press(key);
   assert.equal(await moved(),before,scheme+': arrow keys inside the menu do not pan the map');
   assert.equal(await list.getByRole('menuitem').first().evaluate(e=>e===document.activeElement),true);
   await page.keyboard.press('Tab');
   assert.equal(await page.evaluate(()=>document.activeElement!==document.body&&!document.activeElement.matches('.skip')&&!!document.activeElement.closest('.map-root')),true,scheme+': Tab leaves the menu next to its button, not at the top of the page');
   assert.equal(await list.count(),0);
   await button.click();
   const box=await list.boundingBox();
   await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
   await page.mouse.wheel(0,3);
   await page.evaluate(()=>window.dispatchEvent(new Event('scroll')));
   await page.waitForTimeout(100);
   assert.equal(await list.count(),1,scheme+': a wheel over the menu and a tiny scroll keep it open');
   const view=await page.locator('.map-viewport').boundingBox();
   await page.mouse.move(view.x+60,view.y+view.height-60);
   await page.mouse.wheel(0,120);
   await list.waitFor({state:'detached'});
   await button.click();
   await page.getByRole('button',{name:'Group menu for Media'}).click();
   assert.equal(await list.count(),0,scheme+': opening a second menu closes the first');
   assert.equal(await page.getByRole('menu').count(),1);
   await page.keyboard.press('Escape');
  }
  await page.getByRole('button',{name:'Zoom in'}).click();await page.getByRole('button',{name:'Zoom in'}).click();
  await page.getByRole('button',{name:'Group menu for Client A'}).click();
  await page.mouse.click(5,300);
  assert.equal(await page.getByRole('menu',{name:'Group menu for Client A'}).count(),0,'a click outside closes the menu');
  await page.keyboard.press('Escape');

  await page.getByRole('button',{name:'Group menu for Media'}).click();
  await page.getByRole('menuitem',{name:'Collapse group'}).click();
  const shut=page.locator('.map-gcollapsed');
  await shut.waitFor();
  assert.equal(await shut.count(),1);assert.match(await shut.getAttribute('aria-label'),/^Media, 2 apps, collapsed\./);
  assert.equal(await shut.locator('.map-gcount').textContent(),'2');
  assert.equal(await page.locator(`.map-site[data-site="${ids.photos}"]`).count(),0,'members are replaced by one node');
  assert.equal(await page.locator('.map-gframe').count(),1);
  assert.deepEqual((await storedView(page)).collapsed,['g-media'],'the collapse is remembered per user in this browser');
  await picture(page,'groups-collapsed-'+scheme+'.png');
  await page.reload();await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Map',exact:true}).click();
  await page.locator('.map-gcollapsed').waitFor();
  await page.locator('.map-gcollapsed').focus();await page.keyboard.press('Enter');
  await page.locator(`.map-site[data-site="${ids.photos}"]`).waitFor();
  assert.equal(await page.locator('.map-gcollapsed').count(),0);
  assert.equal(await storedView(page),null,'nothing is stored when nothing is collapsed');

  await page.getByLabel('Show group').selectOption('g-media');
  await page.waitForFunction(()=>document.querySelectorAll('.map-site.dim').length===4);
  assert.equal(await page.locator(`.map-site[data-site="${ids.photos}"].dim`).count(),0);
  assert.equal(await page.locator(`.map-site[data-site="${ids.wiki}"].dim`).count(),1);
  assert.equal(await page.locator('.map-gframe.dim').count(),1,'the other frame dims');
  assert.equal((await storedView(page)).filter,'g-media');
  await page.getByRole('button',{name:'Group menu for Client A'}).click();
  await solidMenu(page.getByRole('menu',{name:'Group menu for Client A'}),scheme+' dimmed group');
  await picture(page,'groups-menu-dimmed-'+scheme+'.png');
  await page.keyboard.press('Escape');
  await picture(page,'groups-filter-'+scheme+'.png');
  await page.getByLabel('Show group').selectOption('none');
  await page.waitForFunction(()=>document.querySelectorAll('.map-site.dim').length===4&&!document.querySelector('.map-site[data-site="11111111-1111-4111-8111-111111111111"].dim'));
  assert.equal(await page.locator('.map-gframe.dim').count(),2,'both frames dim when only ungrouped apps are shown');
  await page.getByLabel('Show group').selectOption('all');
  await page.waitForFunction(()=>document.querySelectorAll('.map-site.dim').length===0);
  await context.close();
 }

 {
  const mock=createMock(),{context,page}=await openMap(browser,mock,{height:1300,errors,offOrigin});
  await page.locator('.map-gframe').first().waitFor();
  await page.locator(`.map-site[data-site="${ids.wiki}"]`).click({modifiers:['Shift']});
  await page.locator(`.map-site[data-site="${ids.blog}"]`).click({modifiers:['Shift']});
  const bar=page.locator('.map-selbar');
  await bar.getByText('2 apps selected').waitFor();
  assert.equal(await page.locator('.map-site.picked').count(),2);
  assert.equal(await page.locator('.map-panel').count(),0,'a shift-click does not open a panel');
  await bar.getByRole('button',{name:'Group them'}).click();
  const dialog=page.getByRole('dialog',{name:'New group'});
  await dialog.getByText('2 apps: wiki, blog').waitFor();
  assert.equal(await dialog.getByLabel('Group name').evaluate(element=>element===document.activeElement),true,'the group name field has the first focus');
  await picture(page,'groups-new-dialog.png');
  {const box=await dialog.boundingBox(),body=await dialog.locator('.map-dialog-body').evaluate(e=>e.scrollHeight),foot=await dialog.locator('.map-dialog-foot').evaluate(e=>e.getBoundingClientRect().height);assert.ok(box.height<=body+foot+2,'the New group dialog is sized to its content, not 600px tall ('+box.height+' for '+(body+foot)+')')}
  await dialog.getByLabel('Group name').fill('media');
  await dialog.getByText('A group with that name already exists.').waitFor();
  assert.equal(await dialog.getByRole('button',{name:'Create group'}).isDisabled(),true);
  await dialog.getByLabel('Group name').fill('  Team <b>"x"</b> \u202e  ');
  await dialog.getByRole('button',{name:'Create group'}).click();
  await dialog.waitFor({state:'detached'});
  const made=mock.groups.find(g=>g.name.startsWith('Team'));
  assert.equal(made.name,'Team <b>"x"</b>');assert.deepEqual(made.siteIds,[ids.wiki,ids.blog]);
  assert.equal(await page.locator('.map-selbar').count(),0);
  await page.getByRole('group',{name:/^Group Team <b>"x"<\/b>, 1 app$/}).first().waitFor();
  assert.equal(await page.locator('.map-gframe b').count(),0,'the name is text, not markup');
  assert.equal(await page.locator('.map-gframe script').count(),0);

  await page.keyboard.press('Escape');
  await page.mouse.move(5,5);
  const a=await nodeBox(page,ids.photos),b=await nodeBox(page,ids.media);
  await page.keyboard.down('Shift');
  await page.mouse.move(Math.min(a.x,b.x)-6,Math.min(a.y,b.y)-6);await page.mouse.down();
  await page.mouse.move(Math.max(a.x+a.w,b.x+b.w)+6,Math.max(a.y+a.h,b.y+b.h)+6,{steps:6});
  assert.equal(await page.locator('.map-marquee').count(),1,'a drag box shows while selecting');
  await page.mouse.up();await page.keyboard.up('Shift');
  await page.locator('.map-selbar').getByText(/apps? selected/).waitFor();
  assert.ok(await page.locator('.map-site.picked').count()>=2);
  await page.getByRole('button',{name:'Clear selection'}).click();
  assert.equal(await page.locator('.map-selbar').count(),0);

  await page.getByRole('button',{name:'Group menu for Media'}).click();
  await page.getByRole('menuitem',{name:'Rename group'}).click();
  const rename=page.getByRole('dialog',{name:'Rename group'});
  await rename.getByLabel('Group name').fill('Family media');
  await rename.getByRole('button',{name:'Save name'}).click();
  await rename.waitFor({state:'detached'});
  await page.getByRole('group',{name:'Group Family media, 2 apps'}).first().waitFor();

  await page.getByRole('button',{name:'Group menu for Family media'}).click();
  await page.getByRole('menuitem',{name:'Remove group'}).click();
  const toast=page.locator('.map-undo');
  await toast.getByText('Family media is removed. Its apps are untouched.').waitFor();
  assert.equal(await page.locator(`.map-site[data-site="${ids.photos}"]`).count(),1,'the apps stay on the map');
  assert.equal(mock.groups.some(g=>g.name==='Family media'),false);
  await picture(page,'groups-undo-toast.png');
  await toast.getByRole('button',{name:'Undo'}).click();
  await page.getByRole('group',{name:'Group Family media, 2 apps'}).first().waitFor();
  assert.equal(mock.writes.at(-1).body.keepExisting,true);

  mock.failNext={status:409,json:{error:'This group was changed by someone else. Reload to see the latest.',code:'STALE'}};
  await page.getByRole('button',{name:'Group menu for Client A'}).click();
  await page.getByRole('menuitem',{name:'Remove group'}).click();
  await page.locator('.map-live').getByText(/changed by someone else/).waitFor();
  assert.equal(mock.groups.some(g=>g.name==='Client A'),true,'a stale change removes nothing');

  await page.locator(`.map-site[data-site="${ids.blog}"]`).focus();await page.keyboard.press('Enter');
  const panel=page.locator('.map-panel');
  await panel.getByLabel('Group').selectOption({label:'Client A'});
  await page.locator('.map-live').getByText('blog is in Client A.').waitFor();
  assert.ok(mock.groups.find(g=>g.name==='Client A').siteIds.includes(ids.blog));
  await panel.getByLabel('Group').selectOption('');
  await page.locator('.map-live').getByText('blog is not in a group.').waitFor();
  await panel.getByLabel('Group').selectOption({label:'New group…'});
  await page.getByRole('dialog',{name:'New group'}).getByText('1 app: blog').waitFor();
  await page.getByRole('dialog',{name:'New group'}).getByRole('button',{name:'Cancel'}).click();

  await page.getByRole('button',{name:'More map actions'}).click();
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('menuitem',{name:'Export as SVG'}).click()]);
  const svg=await (await import('node:fs/promises')).readFile(await download.path(),'utf8');
  assert.match(svg,/stroke-dasharray="6 4"/);assert.ok(svg.includes('Family media')&&svg.includes('Client A'));assert.ok(!svg.includes('<b>'),'the exported names are escaped');
  await context.close();
 }

 {
  const mock=createMock(),{context,page}=await openMap(browser,mock,{role:'operator',height:1300,errors,offOrigin});
  await page.locator('.map-gframe').first().waitFor();
  await page.getByRole('button',{name:'Group menu for Media'}).click();
  assert.deepEqual(await page.getByRole('menu',{name:'Group menu for Media'}).getByRole('menuitem').allTextContents(),['Collapse group'],'operators only change their own view');
  await page.keyboard.press('Escape');
  await page.locator(`.map-site[data-site="${ids.wiki}"]`).click({modifiers:['Shift']});
  assert.equal(await page.locator('.map-selbar').count(),0,'operators cannot make groups');
  await page.keyboard.press('Escape');
  await page.locator(`.map-site[data-site="${ids.photos}"]`).focus();await page.keyboard.press('Enter');
  await page.locator('.map-panel').waitFor();
  assert.equal(await page.locator('.map-panel').getByLabel('Group').count(),0);
  assert.equal(mock.writes.length,0);
  await context.close();
 }

 for(const scheme of ['light','dark']){
  const allButPhotos=Object.values(ids).filter(siteId=>siteId!==ids.photos).map(siteId=>({id:'bk-'+siteId,siteId,capturedAt:new Date().toISOString(),verified:1}));
  const mock=createMock(),{context,page}=await openMap(browser,mock,{width:390,height:844,scheme,touch:true,errors,offOrigin,backups:allButPhotos});
  await page.locator('.map-list').waitFor();
  const rows=await page.getByRole('button',{name:/^Details for (media|photos),/}).evaluateAll(list=>list.map(e=>e.getAttribute('aria-label').split(',')[0]));
  assert.deepEqual(rows,['Details for media','Details for photos'],'the app with the problem is the second of its group');
  const heads=await page.locator('.map-list-sub').allTextContents();
  assert.ok(heads.some(t=>/Not in a group/.test(t))&&heads.some(t=>/Media/.test(t))&&heads.some(t=>/Client A/.test(t)),scheme+': group headings '+heads);
  await noOverflow(page,scheme+' list');
  await picture(page,'groups-phone-'+scheme+'.png');
  const media=page.locator('.map-list-sub button',{hasText:'Media'});
  assert.equal(await media.getAttribute('aria-expanded'),'true');
  await media.click();
  assert.equal(await media.getAttribute('aria-expanded'),'false');
  assert.match(await media.locator('.map-caption.warn').innerText(),/apps?, collapsed$/,'a collapsed group keeps the warning of its apps');
  assert.equal(await media.locator('.map-caption.warn svg').count(),1);
  assert.match(await media.getAttribute('aria-label'),/At least one app needs attention\./);
  await picture(page,'groups-phone-collapsed-'+scheme+'.png');
  assert.equal(await page.getByRole('button',{name:/^Details for photos/}).count(),0,'a collapsed group hides its rows');
  assert.deepEqual((await storedView(page)).collapsed,['g-media']);
  await media.click();
  await page.getByLabel('Show group').selectOption('g-client');
  assert.equal(await page.getByRole('button',{name:/^Details for wiki/}).count(),0,'the filter hides apps that are not members');
  assert.equal(await page.getByRole('button',{name:/^Details for shop,/}).count(),1);
  assert.equal(await page.getByRole('region',{name:'server-b'}).count(),0,'servers with no matching app are hidden');
  await page.getByLabel('Show group').selectOption('all');
  await page.getByRole('button',{name:/^Details for wiki/}).click();
  const panel=page.getByRole('dialog');
  await panel.getByLabel('Group').selectOption({label:'Media'});
  await page.getByRole('dialog').getByLabel('Group').evaluate(el=>el.value).then(v=>assert.equal(v,'g-media'));
  assert.ok(mock.groups.find(g=>g.name==='Media').siteIds.includes(ids.wiki));
  mock.failNext={status:500,json:{error:'The group could not be saved right now.'}};
  await panel.getByLabel('Group').selectOption('');
  await panel.getByRole('alert').getByText('The group could not be saved right now.').waitFor();
  assert.equal(await panel.getByLabel('Group').evaluate(el=>el.value),'g-media','the group stays as it was after a failed save');
  mock.groups.find(g=>g.name==='Media').updatedAt='2026-12-02T00:00:00.000Z';
  await panel.getByLabel('Group').selectOption('');
  await panel.getByRole('alert').getByText(/changed by someone else/).waitFor();
  await panel.getByLabel('Group').selectOption('');
  await page.waitForFunction(()=>!document.querySelector('[role=dialog] [role=alert]'));
  assert.ok(!mock.groups.find(g=>g.name==='Media').siteIds.includes(ids.wiki),'the next change goes through after the reload');
  await noOverflow(page,scheme+' sheet');
  await context.close();
 }
 {
  const mock=createMock();mock.groups=[{id:'g-solo',name:'Solo',siteIds:[ids.wiki],updatedAt:'2026-12-01T00:00:00.000Z'}];
  const {context,page}=await openMap(browser,mock,{height:1300,errors,offOrigin});
  await page.locator('.map-gframe').first().waitFor();
  await page.locator(`.map-site[data-site="${ids.wiki}"]`).focus();await page.keyboard.press('Enter');
  await page.locator('.map-panel').getByLabel('Group').selectOption('');
  await page.getByText('Solo is removed. Its apps are untouched.').waitFor();
  assert.equal(mock.groups.length,0,'the last app leaving removes the group');
  await page.locator('.map-undo').getByRole('button',{name:'Undo'}).click();
  await page.locator('.map-gframe').first().waitFor();
  assert.deepEqual(mock.groups.map(g=>[g.name,g.siteIds]),[['Solo',[ids.wiki]]]);
  await context.close();
 }

 {
  const mock=createMock();mock.groups=[{id:'g-solo',name:'Solo',siteIds:[ids.wiki],updatedAt:'2026-12-01T00:00:00.000Z'}];
  const {context,page}=await openMap(browser,mock,{width:390,height:844,touch:true,errors,offOrigin});
  await page.locator('.map-list').waitFor();
  await page.getByRole('button',{name:/^Details for wiki/}).click();
  await page.getByRole('dialog').getByLabel('Group').selectOption('');
  await page.getByRole('dialog').getByRole('button',{name:'Close'}).click();
  await page.getByText('Solo is removed. Its apps are untouched.').waitFor();
  await page.locator('.map-undo').getByRole('button',{name:'Undo'}).click();
  await page.locator('.map-list-sub button',{hasText:'Solo'}).waitFor();
  assert.deepEqual(mock.groups.map(g=>[g.name,g.siteIds]),[['Solo',[ids.wiki]]]);
  await context.close();
 }
 {
  const mock=createMock();mock.groups=[{id:'g-solo',name:'Solo',siteIds:[ids.wiki],updatedAt:'2026-12-01T00:00:00.000Z'},{id:'g-other',name:'Other',siteIds:[ids.photos],updatedAt:'2026-12-01T00:00:00.000Z'}];
  const {context,page}=await openMap(browser,mock,{height:1300,errors,offOrigin});
  await page.locator('.map-gframe').first().waitFor();
  await page.locator(`.map-site[data-site="${ids.wiki}"]`).focus();await page.keyboard.press('Enter');
  await page.locator('.map-panel').getByLabel('Group').selectOption({label:'Other'});
  await page.locator('.map-undo').getByRole('button',{name:'Undo'}).click();
  await page.locator('.map-live').getByText('Solo is back.').waitFor();
  assert.deepEqual(mock.groups.map(g=>[g.name,g.siteIds]).sort(),[['Other',[ids.photos]],['Solo',[ids.wiki]]]);
  await context.close();
 }

 {
  const mock=createMock();mock.groups=[{id:'g-solo',name:'Solo',siteIds:[ids.wiki],updatedAt:'2026-12-01T00:00:00.000Z'},{id:'g-other',name:'Other',siteIds:[ids.photos],updatedAt:'2026-12-01T00:00:00.000Z'}];
  const {context,page}=await openMap(browser,mock,{width:390,height:844,touch:true,errors,offOrigin});
  await page.locator('.map-list').waitFor();
  await page.getByRole('button',{name:/^Details for wiki/}).click();
  await page.getByRole('dialog').getByLabel('Group').selectOption({label:'Other'});
  await page.getByRole('dialog').getByRole('button',{name:'Close'}).click();
  await page.locator('.map-undo').getByRole('button',{name:'Undo'}).click();
  await page.locator('.map-list-sub button',{hasText:'Solo'}).waitFor();
  assert.deepEqual(mock.groups.map(g=>[g.name,g.siteIds]).sort(),[['Other',[ids.photos]],['Solo',[ids.wiki]]]);
  await context.close();
 }

 {
  const mock=createMock();mock.groups.push({id:'g-evil',name:'<img src=x onerror="window.__xss=1"> "q" \'s\' & שלום',siteIds:[ids.wiki,ids.blog],updatedAt:'2026-12-01T00:00:00.000Z'});
  const {context,page}=await openMap(browser,mock,{height:1300,errors,offOrigin});
  await page.locator('.map-gframe').first().waitFor();
  assert.equal(await page.locator('.map-gframe img').count(),0);
  assert.equal(await page.evaluate(()=>window.__xss),undefined);
  assert.ok((await page.locator('.map-gname').allTextContents()).some(t=>t.startsWith('<img src=x')),'hostile names show as plain text');
  for(const dir of await page.locator('.map-gname').evaluateAll(list=>list.map(e=>e.getAttribute('dir'))))assert.equal(dir,'auto','group names follow the text direction');
  await context.close();
 }
 for(const bundled of [false,true]){
  const mock=createMock(),stamped='2026-12-01T00:00:00.000Z',how=bundled?'bundled ':'';
  mock.groups=[{id:'g-media',name:'Media',siteIds:[ids.photos,ids.media],updatedAt:stamped},{id:'g-client',name:'Client A',siteIds:[ids.shop,ids.shopDb,ids.blog],updatedAt:stamped}];
  const keptOn={photos:'t-media',media:'t-media',shop:'t-client',blog:'t-client',wiki:'t-client'};
  const sites=baseSites().map(s=>{const key=Object.keys(ids).find(k=>ids[k]===s.id);return keptOn[key]?{...s,storage:{mainTargetId:keptOn[key]}}:s});
  const storage={activeTargetId:'t-media',targets:[{id:'t-media',name:'disk-media',kind:'local',status:'connected',capacity_bytes:5*1024**4,trackedBytes:3*1024**3},{id:'t-client',name:'disk-clientside',kind:'local',status:'connected'}]};
  const fleet=[{...servers[0],appLinks:{checkedAt:stamped,links:[{appIds:[ids.photos,ids.shop],kind:'volume',via:'uploads'}]}},servers[1]];
  const channel=(id,name)=>({id,name,provider:'ntfy'}),rule=(id,channelId,sourceKind,sourceId)=>({id,channelId,sourceKind,sourceId,events:[],enabled:true});
  const alerts={nodes:[channel('c-media','ops-media'),channel('c-client','clientside-mail'),channel('c-server','clientside-onserver'),channel('c-nest','clientside-ondocknest')],rules:[
   rule('r1','c-media','site',ids.photos),rule('r2','c-client','site',ids.shop),rule('r3','c-client','server','b'),rule('r4','c-server','server','a'),rule('r5','c-nest','docknest',null),
   ...(bundled?[rule('r6','c-client','site',ids.wiki),rule('r7','c-client','site',ids.blog),rule('r8','c-client','site',ids.shopDb),rule('r9','c-server','site',ids.shop)]:[])]};
  const domains=sites.map(s=>({domain:s.config.domains[0],siteId:s.id,serverId:s.serverId}));
  const {context,page}=await openMap(browser,mock,{height:1300,errors,offOrigin,sites,servers:fleet,storage,alerts,domains});
  await page.locator('.map-gframe').first().waitFor();
  await page.getByLabel('Show group').selectOption('g-media');
  const others=['wiki','shop','blog','server-b','Client A','disk-clientside','clientside-','Whole installation',' free',' stored','TB','tabler-icon-trash'];
  const exported=async()=>{
   await page.getByRole('button',{name:'More map actions'}).click();
   const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('menuitem',{name:'Export as SVG'}).click()]);
   const raw=await readFile(await download.path(),'utf8');
   return decodeURIComponent(raw);
  };
  for(const [layer,present] of [['Apps',['photos','media']],['Backups',['photos','media','disk-media']],['Domains',['photos','media','photos.example.invalid']],['Alerts',['photos','media','ops-media']]]){
   await page.getByRole('radio',{name:layer,exact:true}).check();
   await page.locator('.map-site').first().waitFor();
   const svg=await exported();
   for(const name of others)assert.ok(!svg.includes(name),how+layer+': the filtered export names '+name);
   for(const name of [...present,'Media','server-a','2 apps'])assert.ok(svg.includes(name),how+layer+': the filtered export keeps '+name);
   assert.ok(!svg.includes('5 apps'),how+layer+': the server counts only the exported apps');
  }
  await page.getByRole('button',{name:'More map actions'}).click();
  await page.locator('.overflow-menu-note',{hasText:'Export saves only the Media group'}).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('radio',{name:'Apps',exact:true}).check();
  await page.getByRole('button',{name:'Group menu for Media'}).click();await page.getByRole('menuitem',{name:'Collapse group'}).click();
  await page.locator('.map-gcollapsed').waitFor();
  for(const layer of ['Apps','Alerts']){
   await page.getByRole('radio',{name:layer,exact:true}).check();
   await page.locator('.map-gcollapsed').waitFor();
   const shut=await exported();
   for(const name of [...others,'photos'])assert.ok(!shut.includes(name),how+'collapsed '+layer+': the filtered export names '+name);
   assert.ok(shut.includes('2 apps, collapsed')&&shut.includes('Media'));
   if(layer==='Alerts')assert.ok(shut.includes('ops-media'),how+'collapsed: the channel of a collapsed app stays');
  }
  await page.getByRole('radio',{name:'Apps',exact:true}).check();
  await page.getByLabel('Show group').selectOption('none');
  const loose=await exported();
  for(const name of ['photos','media','shop','blog','server-b','Client A','Media'])assert.ok(!loose.includes('>'+name)&&!loose.includes(name+'.example'),how+'not in a group: the export names '+name);
  assert.ok(loose.includes('>wiki<'));
  await context.close();
 }
 {
  const mock=createMock();mock.listFails=true;
  const {context,page}=await openMap(browser,mock,{height:1100,errors:[],offOrigin});
  await page.evaluate(()=>localStorage.setItem('docknest-map-groups:u1',JSON.stringify({collapsed:[],filter:'g-media'})));
  await page.reload();await page.locator('.berry-sidebar').waitFor();
  await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Map',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'Groups could not be loaded.'}).waitFor();
  const add=page.getByRole('button',{name:'New group'});
  assert.equal(await add.getAttribute('aria-disabled'),'true','New group waits for the groups');
  await add.click({force:true});
  await page.locator(`.map-site[data-site="${ids.photos}"]`).click({modifiers:['Shift']});
  assert.equal(await page.getByRole('dialog').count()+await page.getByRole('button',{name:/^Group /}).count(),0);
  await page.locator(`.map-site[data-site="${ids.photos}"]`).focus();await page.keyboard.press('Enter');
  const field=page.locator('.map-panel .map-gfield select');
  assert.equal(await field.isDisabled(),true);
  assert.equal(await field.evaluate(e=>e.options[e.selectedIndex].text),'Not known');
  await page.locator('.map-panel').getByText('Groups are not loaded, so the group cannot be shown or changed.').waitFor();
  await picture(page,'groups-not-loaded-panel.png');
  await page.keyboard.press('Escape');
  let downloads=0;page.on('download',()=>downloads++);
  await page.getByRole('button',{name:'More map actions'}).click();
  await page.getByRole('menuitem',{name:'Export as SVG'}).click();
  await page.locator('.map-live').getByText('Nothing was exported. The saved group filter cannot be applied until groups are loaded.').waitFor({timeout:4000});
  await picture(page,'groups-export-refused.png');
  assert.equal(downloads,0);
  mock.listFails=false;
  await page.getByRole('button',{name:'Try again'}).click();
  await page.locator('.map-gframe').first().waitFor();
  assert.equal(await add.getAttribute('aria-disabled'),null);
  assert.equal(await page.getByLabel('Show group').inputValue(),'g-media','the saved filter applies');
  await context.close();
 }
 {
  const mock=createMock(),{context,page}=await openMap(browser,mock,{height:1300,errors,offOrigin});
  await page.locator('.map-gframe').first().waitFor();
  const gone=name=>{mock.groups=mock.groups.filter(g=>g.name!==name)},frame=name=>page.getByRole('group',{name:new RegExp('^Group '+name+',')});
  gone('Client A');
  await page.getByRole('button',{name:'Group menu for Client A'}).click();await page.getByRole('menuitem',{name:'Rename group'}).click();
  const dialog=page.getByRole('dialog',{name:'Rename group'});
  await dialog.getByLabel('Group name').fill('Client B');await dialog.getByRole('button',{name:'Save name'}).click();
  await page.locator('.map-live').getByText('That group was already removed.').waitFor({timeout:5000});
  await frame('Client A').waitFor({state:'detached'});
  assert.equal(await page.getByRole('dialog').count(),0);
  mock.groups=createMock().groups;
  await page.getByRole('button',{name:'Refresh dashboard'}).click();
  await frame('Client A').waitFor({timeout:5000});
  gone('Client A');
  await page.getByRole('button',{name:'Group menu for Client A'}).click();await page.getByRole('menuitem',{name:'Remove group'}).click();
  await page.locator('.map-live').getByText('That group was already removed.').waitFor({timeout:5000});
  await frame('Client A').waitFor({state:'detached'});
  gone('Media');
  await page.getByRole('button',{name:'Refresh dashboard'}).click();
  await frame('Media').waitFor({state:'detached',timeout:5000});
  await context.close();
 }
 for(const [scheme,width,height] of [['light',1280,1100],['dark',390,844]]){
  const mock=createMock();mock.listFails=true;
  const {context,page}=await openMap(browser,mock,{scheme,width,height,errors:[],offOrigin});
  const message=page.getByRole('alert').filter({hasText:'Groups could not be loaded.'});
  await message.waitFor({timeout:5000});
  await picture(page,`groups-failed-${width}-${scheme}.png`);
  await noOverflow(page,'groups failed '+width);
  const retry=message.getByRole('button',{name:'Try again'});
  await retry.focus();
  mock.listFails=false;await page.keyboard.press('Enter');
  await message.waitFor({state:'detached'});
  await page.locator(width<900?'.map-list-sub':'.map-gframe').first().waitFor();
  assert.equal(await page.evaluate(()=>document.activeElement===document.body),false,'focus stays on the page after Try again');
  mock.listFails=true;
  await page.getByRole('button',{name:'Refresh dashboard'}).click();
  await message.waitFor({timeout:5000});
  assert.ok(await page.locator(width<900?'.map-list-sub':'.map-gframe').count()>0,'groups already loaded stay');
  await context.close();
 }
 {
  const mock=createMock(),backups=[{id:'bk1',siteId:ids.photos,capturedAt:new Date().toISOString(),size:1024}];
  const {context,page}=await openMap(browser,mock,{role:'operator',height:1300,errors,offOrigin,backups,storage:{targets:[]}});
  await page.locator('.map-site').first().waitFor();
  const open=async id=>{const card=page.locator(`.map-site[data-site="${id}"]`),name=await card.locator('.map-name').innerText(),own=page.locator('.map-panel',{has:page.getByRole('heading',{name,exact:true})});await card.focus();await page.keyboard.press('Enter');await own.waitFor();return own};
  let panel=await open(ids.photos);
  const value=async()=>panel.locator('.map-defs > div',{hasText:'Backup storage'}).locator('dd').textContent();
  assert.equal(await value(),'Not shown here');
  await picture(page,'operator-storage-panel.png');
  await page.keyboard.press('Escape');
  panel=await open(ids.wiki);
  assert.equal(await value(),'Not backed up yet');
  await page.keyboard.press('Escape');
  await page.getByRole('radio',{name:'Backups',exact:true}).check();
  await page.getByText('Backups layer: each app shows its last backup. Where backups are kept is not shown here.').waitFor();
  assert.equal(await page.getByText('Lines go to where the backup is kept.').count(),0);
  await context.close();
 }
 assert.deepEqual(errors,[],'page errors');
 assert.deepEqual(offOrigin,[],'requests that left the origin');
 console.log('Map groups browser checks passed.');
}finally{await browser.close()}
