import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import {launch,openMap,shots} from './groups-notes-fixture.js';
import {downMock,sites,servers,domains,storage,views,ids,hebrew,fleet,fleetView} from './map-down-fixture.js';

if(shots)await mkdir(shots,{recursive:true});
const errors=[],offOrigin=[],network='Basement NAS is not on a server that DockNest knows. Add it as a server with the same address as the storage and scan it, or check by hand which machine holds it.',browser=await launch();
const picture=async(page,name)=>{if(shots)await page.screenshot({path:path.join(shots,name+'.png')})};
const reply=view=>route=>route.fulfill({json:view()});
const open=async(answer,options={},mock)=>{
 const view=await openMap(browser,mock||downMock(),{width:1280,height:900,sites:sites(),servers,domains,storage,alerts:true,errors,offOrigin,...options}),asked=[];
 view.asked=asked;view.answer=answer;
 await view.page.route('**/api/impact?*',route=>{asked.push(new URL(route.request().url()).search);assert.equal(route.request().method(),'GET');return view.answer(route,asked.length)});
 await view.page.locator(view.page.viewportSize().width<768?'.map-list':'.map-site').first().waitFor();
 return view;
};
const node=(page,key)=>page.locator(`[data-node="${key}"]`);
const panel=page=>page.locator('.map-panel');
const link=scope=>scope.getByRole('button',{name:'See what you would lose'});
const down=async(page,key='server:a')=>{await node(page,key).click();await link(panel(page)).click()};
const title=(page,text)=>panel(page).getByRole('heading',{level:2,name:text,exact:true}).waitFor();
const rowsOf=(scope,name)=>scope.locator('section',{has:scope.page().getByRole('heading',{level:3,name,exact:true})}).locator('.map-down-list li');
const texts=rows=>rows.evaluateAll(list=>list.map(li=>[...li.querySelectorAll('.row-open-text>*')].map(e=>e.textContent)));
const focused=page=>page.evaluate(()=>document.activeElement?.textContent);
const axe=async(page,name,include='.map-panel')=>{
 const {violations}=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).include(include).analyze();
 assert.deepEqual(violations.map(v=>v.id+' '+v.nodes.map(n=>n.target.join(' ')).join(', ')),[],name);
};
const tallShot=async(page,name)=>{
 if(!shots)return;
 const size=page.viewportSize(),extra=await panel(page).locator('.map-panel-body').evaluate(e=>e.scrollHeight-e.clientHeight);
 await page.setViewportSize({width:size.width,height:size.height+extra+40});await page.waitForTimeout(300);
 await picture(page,name);
 await page.setViewportSize(size);
};

try{
 for(const scheme of ['light','dark']){
  const {context,page,asked}=await open(reply(views.server),{scheme}),stored=()=>page.evaluate(()=>JSON.stringify(Object.entries(localStorage).sort()));
  const before=await stored();
  await node(page,'server:a').focus();await page.keyboard.press('Enter');
  await panel(page).getByRole('heading',{level:3,name:'If this goes down'}).waitFor();
  assert.equal(asked.length,0,'nothing is checked before you ask');
  await picture(page,'01a-server-panel-entry-'+scheme);
  await link(panel(page)).focus();await page.keyboard.press('Enter');
  await title(page,'If atlas goes down');
  assert.deepEqual(asked,['?kind=server&id=a']);
  assert.equal(await focused(page),'If atlas goes down','the heading of the new view gets the focus');
  await panel(page).getByText('2 recoverable, 2 at risk, 2 lost, 1 unknown').waitFor();
  assert.equal(await page.locator('.map-server.lit',{hasText:'atlas'}).count(),1,'the server stays selected');
  assert.deepEqual(await texts(rowsOf(panel(page),'Apps')),[
   ['Ledger','Lost','Never backed up.'],
   ['customer-orders-and-invoicing-archive-for-all-branches','Lost','Every backup is on this machine.'],
   ['Shop DB','At risk','Backed up 5 hours ago. Kept on Main S3.','This app uses a fixed IP address, so DockNest cannot restore it automatically.','Restore never tested.'],
   [hebrew,'At risk','Backed up 8 hours ago. Kept on Main S3.','Needs Ledger, which would be lost.','Needs Shop DB, which DockNest cannot restore right now.','Needs Photos, and DockNest does not know whether Photos can be restored.','The last restore test failed.','Uses redis-cache, which no app backs up.'],
   ['Photos','Unknown','DockNest cannot tell whether Basement NAS is on this machine.',network],
   ['Shop','Recoverable','Backed up 4 hours ago. Kept on Main S3. Restore tested 3 days ago.'],
   ['Wiki','Recoverable','Backed up 2 hours ago. Kept on Main S3. Restore tested 3 days ago, not recent.']]);
  assert.deepEqual(await texts(rowsOf(panel(page),'Apps on other servers with backups here')),[['Blog','On boreas','At risk','Backed up 10 hours ago. Kept on Main S3.','Restore never tested.']]);
  await panel(page).getByText('1 app on other servers may also keep its backups on this machine. Check by hand where it keeps them.').waitFor();
  assert.deepEqual(await panel(page).locator('.map-down-steps>li').allInnerTexts().then(list=>list.map(text=>text.split('\n').filter(Boolean))),[['Shop DB'],['Shop'],['Restore together','Wiki','Photos'],[hebrew,'Needs Ledger, which would be lost.','Needs Shop DB, which DockNest cannot restore right now.','Needs Photos, and DockNest does not know whether Photos can be restored.']]);
  assert.equal(await panel(page).getByText('2 removed apps are not listed.').count(),1);
  await axe(page,'server '+scheme);
  await picture(page,'01b-server-lost-'+scheme);
  await tallShot(page,'01c-server-lost-whole-panel-'+scheme);
  assert.equal(await stored(),before,'the view saves nothing');
  await page.keyboard.press('Escape');
  await panel(page).waitFor({state:'detached'});
  await page.waitForFunction(()=>document.activeElement?.dataset.node==='server:a');
  await context.close();
 }

 for(const scheme of ['light','dark']){
  const {context,page,asked}=await open(route=>reply(route.request().url().includes('kind=storage')?views.storage:views.serverB)(route),{scheme});
  await page.getByRole('radio',{name:'Backups'}).check({force:true});
  await down(page,'storage:s3');
  await title(page,'If Main S3 goes down');
  await panel(page).getByText('2 recoverable, 4 at risk, 1 unknown').waitFor();
  assert.equal(await panel(page).getByText(/\d lost/).count(),0,'a storage view never counts lost apps');
  await panel(page).getByText('New backups fail until you choose another main destination.').waitFor();
  const seen=await texts(rowsOf(panel(page),'Apps'));
  assert.deepEqual(seen.slice(0,2),[['Wiki','On boreas','At risk','The app is not affected, but no backup would be left.'],['customer-orders-and-invoicing-archive-for-all-branches','On atlas','At risk','The app is not affected, but no backup would be left.']]);
  assert.deepEqual(seen.slice(3,5),[[hebrew,'On atlas','At risk','Another backup is on Basement NAS, from yesterday.','The other backup is on the same machine.'],['Photos','On atlas','Unknown','DockNest cannot tell whether Basement NAS is separate.',network]]);
  assert.equal(await page.locator('.map-storage.lit').count(),1,'the storage stays selected');
  await axe(page,'storage '+scheme);
  await picture(page,'04a-storage-lost-'+scheme);
  await tallShot(page,'04b-storage-lost-whole-panel-'+scheme);
  await panel(page).getByRole('button',{name:'See what losing that server means'}).click();
  await title(page,'If boreas goes down');
  await panel(page).getByText('This order may be incomplete.').waitFor();
  assert.deepEqual(asked,['?kind=storage&id=s3','?kind=server&id=b']);
  await page.getByRole('radio',{name:'Apps'}).check({force:true});
  await panel(page).waitFor({state:'detached'});
  await context.close();
 }

 for(const [view,name,lines] of [
  ['here','02-docknest-here-no-kit',['DockNest itself','DockNest runs on this server, so you would lose it too.','Opening this backup needs a recovery kit, and DockNest knows of none outside this machine.','Save a new kit to storage outside this machine on the Self Backup page, then check again.']],
  ['unknown','03a-docknest-unknown',['DockNest could not confirm which machine it runs on.','Scan your servers, then check again.','DockNest cannot tell whether Main S3 is on this machine.']]]){
  const {context,page}=await open(reply(views[view]));
  await down(page);
  for(const line of lines)await panel(page).getByText(line).first().waitFor();
  assert.equal(await panel(page).getByText('Scan your servers, then check again.').count(),view==='unknown'?1:0,'the way out is said once');
  const count=await panel(page).locator('.map-down-count').boundingBox(),notice=await panel(page).locator('.alert-panel').boundingBox(),first=await rowsOf(panel(page),'Apps').first().boundingBox();
  assert.ok(count.y<notice.y&&notice.y<first.y,'DockNest itself comes right under the counts');
  await axe(page,view);
  await picture(page,name+'-light');
  if(view==='unknown'){const note=panel(page).getByText('Links between these apps are not known. Scan this server for a better order.');await note.scrollIntoViewIfNeeded();await panel(page).locator('.map-panel-body').evaluate(e=>{e.scrollTop=e.scrollHeight});await picture(page,'03b-links-not-scanned-light')}
  await context.close();
 }

 {
  let release;const waiting=new Promise(resolve=>{release=resolve});
  const view=await open(async route=>{await waiting;return reply(views.server)(route)}),{context,page,asked}=view;
  await down(page);
  await panel(page).getByText('Checking backups…').waitFor();
  await picture(page,'05a-loading-light');
  await page.keyboard.press('Escape');await panel(page).waitFor({state:'detached'});
  view.answer=reply(views.empty);
  await down(page,'server:b');await title(page,'If boreas goes down');
  await panel(page).getByText('No apps on this server.').waitFor();
  release();await page.waitForTimeout(200);
  assert.equal(await panel(page).getByText('Ledger').count(),0,'a late reply is ignored');
  await picture(page,'05c-empty-light');
  for(const [status,text,again] of [[500,'This could not be checked.','Try again'],[429,'Too many checks. Try again in a minute.','Try again'],[404,'This was removed.',null]]){
   view.answer=route=>route.fulfill({status,json:{error:'Internal detail'}});
   await panel(page).getByRole('button',{name:/^(Check|Try) again$/}).click();
   await panel(page).getByText(text).waitFor();
   assert.equal(await page.getByText('Internal detail').count(),0);
   assert.equal(await panel(page).getByRole('button',{name:'Try again'}).count(),again?1:0);
   assert.equal(await page.evaluate(()=>!!document.activeElement?.closest('.map-panel')),true,'the focus stays in the panel');
   if(status===500){await axe(page,'error');await picture(page,'05b-error-light')}
  }
  assert.equal(asked.length,5);
  await context.close();
 }

 {
  const view=await open(reply(views.server)),{context,page,asked}=view;
  await down(page);await panel(page).getByText('Checked just now').waitFor();
  view.answer=reply(views.here);
  await panel(page).getByRole('button',{name:'Check again',exact:true}).click();
  await panel(page).getByText('DockNest itself').waitFor();
  await page.waitForTimeout(1500);
  assert.equal(asked.length,2,'nothing is asked again by itself');
  await rowsOf(panel(page),'Apps').filter({hasText:'Shop DB'}).getByRole('button').click();
  await title(page,'Shop DB');
  await page.keyboard.press('Escape');
  await down(page);
  await panel(page).getByRole('button',{name:/shop\.example\.invalid/}).click();
  await title(page,'shop.example.invalid');
  await page.keyboard.press('Escape');
  await page.getByRole('radio',{name:'Backups'}).check({force:true});
  view.answer=reply(views.joined);
  await down(page);await panel(page).getByText('1 recoverable, 1 at risk, 1 lost, 1 unknown').waitFor();
  assert.deepEqual(await texts(rowsOf(panel(page),'Apps')),[['Shop','Lost','Every backup is on this machine.'],['Blog','On boreas','Recoverable','Backed up 4 hours ago. Kept on Main S3. Restore tested 3 days ago.'],
   ['Just added','On boreas','Unknown','DockNest cannot tell whether Basement NAS is on this machine.','Basement NAS is behind Cloudflare, which hides its machine. Check by hand which machine holds it.'],
   ['Ledger','At risk','Backed up 4 hours ago. Kept on Main S3.','This app needs recovery first, and that needs the server that is down. If the server is gone for good, open Backups and choose Restore to another server in the menu of a backup.','This backup leaves out storage that must be reattached first.','The recovery kit is on Kit drive, which needs sign-in.','The recovery kit is not checked.']],'every counted app has its row');
  await panel(page).getByText('Two servers share one SSH key. Check by hand which one runs DockNest.').waitFor();
  await rowsOf(panel(page),'Apps').filter({hasText:'Just added'}).getByRole('button').click();
  await page.waitForFunction(()=>[...document.querySelectorAll('.map-live')].some(e=>e.textContent==='Just added was removed.'));
  await title(page,'If atlas goes down');await panel(page).getByRole('button',{name:'Close'}).click();
  view.answer=reply(views.emptyStorage);await down(page,'storage:nas');
  await panel(page).getByText('No app keeps backups here.').waitFor();
  await context.close();
 }

 {
  const {context,page}=await open(reply(views.server));
  const exported=async()=>{await page.getByRole('button',{name:'More map actions'}).click();const [file]=await Promise.all([page.waitForEvent('download'),page.getByRole('menuitem',{name:'Export as SVG'}).click()]);return readFile(await file.path(),'utf8')};
  const plain=await exported();
  await down(page);await panel(page).getByText('2 removed apps are not listed.').waitFor();
  assert.equal(await exported(),plain,'the view is never exported');
  await panel(page).getByRole('button',{name:'Close'}).click();
  const from=await page.locator(`[data-port-site="${ids.ledger}"]`).first().boundingBox(),to=await page.locator('.map-server',{hasText:'boreas'}).boundingBox();
  await page.mouse.move(from.x+from.width/2,from.y+from.height/2);await page.mouse.down();await page.mouse.move(to.x+to.width/2,to.y+to.height/2,{steps:6});await page.mouse.up();
  await page.getByRole('button',{name:'Save changes'}).waitFor();
  await down(page);
  await panel(page).getByText('You have an unsaved move. This view shows the saved setup.').waitFor();
  await picture(page,'unsaved-move-down');
  await page.getByRole('button',{name:'Save changes'}).waitFor();
  await context.close();
 }

 {
  const collapsed=page=>page.locator('.map-gcollapsed').count(),canvas=page=>page.locator('.map-canvas').evaluate(e=>e.style.transform);
  const layerIs=(page,name)=>page.getByRole('radio',{name}).isChecked(),done=page=>page.getByRole('button',{name:'Done',exact:true});
  const box=page=>page.getByRole('combobox',{name:'Find on the map'});
  const find=async(page,text)=>{await page.keyboard.press('/');await box(page).fill(text);await page.keyboard.press('Enter');await page.waitForTimeout(200)};
  const leave=async page=>{await panel(page).getByRole('button',{name:'Close'}).click();await panel(page).waitFor({state:'detached'});await page.waitForTimeout(200)};
  const back=async page=>{await panel(page).getByRole('button',{name:'Close'}).click();await title(page,'If atlas goes down');await page.waitForTimeout(200)};
  const pick=(page,name)=>rowsOf(panel(page),'Apps').filter({has:page.getByText(name,{exact:true})}).getByRole('button').click();
  const gone=async page=>{await page.getByRole('button',{name:/refresh/i}).first().click();await page.waitForFunction(()=>[...document.querySelectorAll('.map-live')].some(e=>e.textContent==='atlas was removed.'))};
  const together=async(name,run)=>{
   const fleetNow=[...servers],apps=sites(),names=[...domains],{context,page}=await open(route=>reply(route.request().url().includes('kind=storage')?views.storage:route.request().url().endsWith('id=b')?views.serverB:views.server)(route),{servers:fleetNow,sites:apps,domains:names});
   await page.getByRole('button',{name:'Group menu for Media'}).click();await page.getByRole('menuitem',{name:'Collapse group'}).click();await page.locator('.map-gcollapsed').waitFor();await page.waitForTimeout(200);
   const stored=()=>page.evaluate(()=>JSON.stringify(Object.entries(localStorage).sort())),kept=await stored(),at=await canvas(page);
   const drop=()=>{fleetNow.splice(0,1);apps.splice(0,apps.length,...apps.filter(app=>app.serverId!=='a'))};
   try{await run({page,drop,apps,names,same:async()=>{assert.equal(await collapsed(page),1,'the group is closed again');assert.equal(await layerIs(page,'Apps'),true,'the layer is back');assert.equal(await canvas(page),at,'the position is back');assert.equal(await stored(),kept,'nothing is saved')}})}
   catch(error){error.message=name+': '+error.message;throw error}
   await context.close();
  };

  await together('a row opens an app in a closed group',async({page,same})=>{
   await down(page);await pick(page,'Photos');await title(page,'Photos');await page.waitForTimeout(200);
   assert.equal(await collapsed(page),0,'the group is open while you look');
   const app=await node(page,'site:'+ids.photos).boundingBox(),side=await panel(page).boundingBox(),area=await page.locator('.map-viewport').boundingBox();
   assert.ok(app.x>=area.x&&app.x+app.width<=side.x&&app.y>=area.y&&app.y+app.height<=area.y+area.height,'the app is in view beside the panel');
   await back(page);await same();await leave(page);await same();
   assert.equal(await page.evaluate(()=>document.activeElement!==document.body),true,'the focus is not lost');
  });
  await together('a row opens a domain on another layer',async({page,same})=>{
   await down(page);await panel(page).getByRole('button',{name:/shop\.example\.invalid/}).click();await title(page,'shop.example.invalid');
   assert.equal(await layerIs(page,'Domains'),true);assert.equal(await node(page,'domain:shop.example.invalid').count(),1);
   await page.keyboard.press('Escape');await title(page,'If atlas goes down');await page.waitForTimeout(200);await same();await leave(page);await same();
  });
  await together('a row that is already in view changes nothing',async({page,same})=>{
   await down(page);await pick(page,'Ledger');await title(page,'Ledger');await same();await leave(page);await same();
  });
  await together('a row outside the group filter',async({page})=>{
   const filter=page.locator('.map-gfilter select');
   await filter.selectOption('g-client');await down(page);await pick(page,'Ledger');await title(page,'Ledger');
   assert.equal(await filter.inputValue(),'all');assert.equal(await node(page,'site:'+ids.ledger).count(),1);
   await back(page);assert.equal(await filter.inputValue(),'g-client');
  });
  await together('find from an opened row, then Done',async({page,same})=>{
   await down(page);await pick(page,'Photos');await title(page,'Photos');
   await find(page,'ledger');assert.equal(await panel(page).count(),0);
   await done(page).click();await title(page,'If atlas goes down');await same();
   assert.equal(await page.locator('.map-server.lit',{hasText:'atlas'}).count(),1);
  });
  await together('find from the view, then Done or Escape',async({page,same})=>{
   for(const end of [()=>done(page).click(),()=>page.keyboard.press('Escape')]){
    await down(page);await find(page,'photos');assert.equal(await panel(page).count(),0);assert.equal(await collapsed(page),0);
    await end();await title(page,'If atlas goes down');await same();await leave(page);await same();
   }
  });
  await together('the view during a temporary view, Done first',async({page,same})=>{
   await find(page,'photos');await down(page);await title(page,'If atlas goes down');assert.equal(await collapsed(page),0);
   await done(page).click();await page.waitForTimeout(200);await title(page,'If atlas goes down');await same();
   assert.equal(await box(page).count(),0);await leave(page);await same();
  });
  await together('the view during a temporary view, Close first',async({page,same})=>{
   await find(page,'photos');await down(page);await title(page,'If atlas goes down');
   await leave(page);assert.equal(await collapsed(page),0,'the temporary view stays');
   await done(page).click();await page.waitForTimeout(200);await same();assert.equal(await panel(page).count(),0);
  });
  await together('a row during a temporary view',async({page,same})=>{
   await find(page,'photos');await down(page);await pick(page,'Ledger');await title(page,'Ledger');
   assert.equal(await box(page).count(),0,'one thing at a time');assert.equal(await page.locator('.map-site.found',{hasText:'Ledger'}).count(),1);
   await leave(page);await same();
  });
  await together('a found storage, its details, the view and its server',async({page,same})=>{
   await find(page,'main s3');assert.equal(await layerIs(page,'Backups'),true);
   await page.getByRole('button',{name:'Open details'}).click();await link(panel(page)).click();await title(page,'If Main S3 goes down');
   assert.equal(await layerIs(page,'Backups'),true,'the layer stays while you look');
   await panel(page).getByRole('button',{name:'See what losing that server means'}).click();await title(page,'If boreas goes down');
   await leave(page);await same();
  });
  await together('the server is removed while its view is open',async({page,drop})=>{
   await down(page);await title(page,'If atlas goes down');drop();await gone(page);
   assert.equal(await panel(page).count(),0);
   assert.equal(await page.evaluate(()=>!!document.activeElement?.closest('.map-root,header')),true,'the focus is not lost');
   await down(page,'server:b');await title(page,'If boreas goes down');
  });
  await together('the server is removed during a temporary view',async({page,drop})=>{
   await find(page,'blog');await down(page);await title(page,'If atlas goes down');drop();await gone(page);
   assert.equal(await panel(page).count(),0);await done(page).click();await box(page).waitFor({state:'detached'});assert.equal(await panel(page).count(),0);
  });
  await together('a found server is removed while its view is open',async({page,drop})=>{
   await find(page,'atlas');await page.getByRole('button',{name:'Open details'}).click();await link(panel(page)).click();await title(page,'If atlas goes down');
   drop();await gone(page);assert.equal(await panel(page).count(),0);assert.equal(await done(page).count(),0);
  });
  const removed=async(page,name)=>{await page.getByRole('button',{name:/refresh/i}).first().click();await page.waitForFunction(text=>[...document.querySelectorAll('.map-live')].some(e=>e.textContent===text),name+' was removed.');assert.equal(await panel(page).count(),0);assert.equal(await page.evaluate(()=>!!document.activeElement?.closest('.map-root,header')),true,'the focus is not lost')};
  await together('a server is removed while its own panel is open',async({page,drop})=>{await node(page,'server:a').click();await title(page,'atlas');drop();await removed(page,'atlas')});
  await together('an app is removed while its own panel is open',async({page,apps})=>{await node(page,'site:'+ids.ledger).click();await title(page,'Ledger');apps.splice(apps.findIndex(app=>app.id===ids.ledger),1);await removed(page,'Ledger')});
  await together('a domain is removed while its own panel is open',async({page,names,apps})=>{await page.getByRole('radio',{name:'Domains'}).check({force:true});await node(page,'domain:shop.example.invalid').click();await title(page,'shop.example.invalid');names.splice(2,1);apps.find(app=>app.id===ids.shop).config.domains=[];await removed(page,'shop.example.invalid')});
  {
   const nodes=[{id:'n1',name:'Night alerts',provider:'webhook'}],{context,page}=await open(reply(views.server),{alerts:{nodes}});
   await page.clock.install();await page.reload();await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Map',exact:true}).click();await page.getByRole('radio',{name:'Alerts'}).check({force:true});
   await node(page,'alert:n1').click();await title(page,'Night alerts');nodes.length=0;await page.clock.runFor(31000);
   await page.waitForFunction(()=>[...document.querySelectorAll('.map-live')].some(e=>e.textContent==='Night alerts was removed.'));assert.equal(await panel(page).count(),0);
   await context.close();
  }
  await together('a server is removed after find closed its view',async({page,drop})=>{
   await down(page);await title(page,'If atlas goes down');await find(page,'blog');drop();
   await page.getByRole('button',{name:/refresh/i}).first().click();await node(page,'server:a').waitFor({state:'detached'});
   await done(page).click();await page.waitForTimeout(200);assert.equal(await panel(page).count(),0,'a removed server does not come back');
  });
 }

 {
  const {context,page}=await open(reply(views.operator),{role:'operator'});
  await down(page);
  await panel(page).getByText('This depends on the recovery kit. Ask an administrator.').first().waitFor();
  await panel(page).getByText('Ask an administrator to scan your servers, then check again.').waitFor();
  assert.equal(await panel(page).getByText('DockNest itself').count(),0);
  assert.equal(await panel(page).getByText('Scan your servers, then check again.',{exact:true}).count(),0);
  await axe(page,'operator');
  await picture(page,'06-operator-light');
  await context.close();
  const viewer=await open(reply(views.server),{role:'viewer'});
  await node(viewer.page,'server:a').click();await panel(viewer.page).waitFor();
  assert.equal(await link(panel(viewer.page)).count(),0,'a role that may not ask sees no link');
  await viewer.context.close();
 }

 {
  const many=fleet(300),mock=downMock();mock.groups=[];mock.state=null;
  const {context,page}=await open(reply(()=>fleetView(many)),{sites:many,domains:null},mock);
  await node(page,'server:a').focus();await page.keyboard.press('Enter');
  const took=await link(panel(page)).evaluate(async button=>{const start=performance.now();button.click();while(document.querySelectorAll('.map-down-list li').length<300)await new Promise(resolve=>requestAnimationFrame(resolve));document.body.offsetHeight;return performance.now()-start});
  assert.ok(took<2000,'300 apps show quickly: '+Math.round(took)+' ms');
  await panel(page).getByText('75 recoverable, 75 at risk, 75 lost, 75 unknown').waitFor();
  assert.ok(await panel(page).locator('.map-panel-body').evaluate(e=>e.scrollHeight>e.clientHeight));
  await context.close();
 }

 for(const scheme of ['light','dark'])for(const [kind,view,name] of [['server','server','11a-phone-server-lost'],['storage','storage','11d-phone-storage-lost']]){
  const {context,page}=await open(reply(views[view]),{width:390,height:844,scheme,touch:true}),label=kind==='server'?'atlas':'Main S3';
  if(kind==='storage')await page.getByRole('radio',{name:'Backups'}).check({force:true});
  await page.locator('.map-list').getByRole('button',{name:new RegExp(label)}).first().click();
  const entry=page.getByRole('dialog',{name:label,exact:true});await entry.waitFor();
  await link(entry).click();
  const sheet=page.getByRole('dialog',{name:`If ${label} goes down`});await sheet.getByText('Checked just now').waitFor();
  assert.equal(await sheet.getByRole('heading',{level:2}).evaluate(e=>e===document.activeElement),true);
  const edges=await sheet.evaluate(dialog=>{const at=e=>{const box=e.getBoundingClientRect(),style=getComputedStyle(e);return [box.left+parseFloat(style.paddingLeft),box.right-parseFloat(style.paddingRight)]};const foot=dialog.querySelector('.map-panel-foot');return {body:at(dialog.querySelector('.map-dialog-body')),foot:[foot.firstElementChild.getBoundingClientRect().left,at(foot.lastElementChild)[1]]}});
  assert.deepEqual(edges.foot.map(Math.round),edges.body.map(Math.round),'the footer lines up with the content');
  for(const target of [rowsOf(sheet,'Apps').first().getByRole('button'),sheet.getByRole('button',{name:'Check again',exact:true})])assert.ok((await target.boundingBox()).height>=44,'touch targets are 44 px');
  assert.ok((await sheet.evaluate(e=>e.scrollWidth-e.clientWidth))<=0,'no sideways scrolling');
  await axe(page,'phone '+kind+' '+scheme,'.map-dialog');
  await picture(page,name+'-'+scheme);
  await sheet.getByRole('button',{name:'Close'}).click();
  await sheet.waitFor({state:'detached'});
  await context.close();
 }
 assert.deepEqual(errors,[],'page errors');
 assert.deepEqual(offOrigin,[],'requests that left the origin');
 console.log('Map "If this goes down" browser checks passed.');
}finally{await browser.close()}
