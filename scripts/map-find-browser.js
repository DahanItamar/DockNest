import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import {launch,openMap,shots} from './groups-notes-fixture.js';
import {findMock,findSites,fleet,hebrew,ids,scenario} from './map-find-fixture.js';
import {viewChecks} from './map-find-view-checks.js';

if(shots)await mkdir(shots,{recursive:true});
const errors=[],offOrigin=[];
const browser=await launch();
const picture=async(page,name)=>{if(shots)await page.screenshot({path:path.join(shots,name+'.png')})};
const open=async(options={},mock)=>{
 const sites=options.sites||findSites(),held=mock||findMock(sites);
 const view=await openMap(browser,held,{width:1280,height:900,sites,servers:fleet,errors,offOrigin,...scenario,...options});
 await view.page.locator(view.page.viewportSize().width<768?'.map-list':'.map-site').first().waitFor();
 return view;
};
const stored=page=>page.evaluate(()=>JSON.stringify(Object.entries(localStorage).sort()));
const canvas=page=>page.locator('.map-canvas').evaluate(e=>e.style.transform);
const box=page=>page.getByRole('combobox',{name:'Find on the map'});
const matches=page=>page.getByRole('listbox',{name:'Matches'});
const layerChecked=(page,name)=>page.getByRole('radio',{name}).isChecked();
const find=async(page,text)=>{await page.keyboard.press('/');await box(page).waitFor();await box(page).fill(text)};
const done=page=>page.getByRole('button',{name:'Done',exact:true});
const attention=page=>page.getByRole('button',{name:/needs? attention$/});
const collapse=async(page,name)=>{await page.getByRole('button',{name:'Group menu for '+name}).click();await page.getByRole('menuitem',{name:'Collapse group'}).click();await page.locator('.map-gcollapsed').waitFor()};
const axe=async(page,name)=>{
 const {violations}=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).include('.map-find,.map-find-phone,.map-tb-end').analyze();
 assert.deepEqual(violations.map(v=>v.id+' '+v.nodes.map(n=>n.target.join(' ')).join(', ')),[],name);
};
const overlap=async(page,selector)=>{
 const node=await page.locator(selector).first().boundingBox(),find=await page.locator('.map-find').boundingBox(),view=await page.locator('.map-viewport').boundingBox();
 assert.ok(node.x>=find.x+find.width&&node.x+node.width<=view.x+view.width&&node.y>=view.y&&node.y+node.height<=view.y+view.height,'the match is in view beside the box: '+JSON.stringify({node,find,view}));
};

try{
 {
  const {context,page}=await open();
  await collapse(page,'Media');
  const before={stored:await stored(page),canvas:await canvas(page)};
  await page.locator('.map-viewport').focus();
  await page.keyboard.press('/');
  await box(page).waitFor();
  assert.equal(await box(page).evaluate(e=>e===document.activeElement),true,'slash focuses the find box');
  await page.getByText('Type a name.').waitFor();
  await box(page).fill('wiki');
  const options=matches(page).getByRole('option');
  assert.deepEqual(await options.locator('.map-caption').allInnerTexts(),['App on server-a','App on server-b','Domain of wiki'],'two apps with one name are told apart by their server');
  assert.equal(await box(page).getAttribute('aria-expanded'),'true');
  assert.equal(await box(page).getAttribute('aria-activedescendant'),await options.first().getAttribute('id'));
  await page.keyboard.press('ArrowDown');
  assert.equal(await options.nth(1).getAttribute('aria-selected'),'true');
  assert.equal(await box(page).getAttribute('aria-activedescendant'),await options.nth(1).getAttribute('id'));
  await axe(page,'results');
  await picture(page,'08a-find-same-name');
  await box(page).fill(hebrew.split(' ')[1]);
  assert.deepEqual(await options.locator('.map-name').allInnerTexts(),[hebrew]);
  await picture(page,'08b-find-hebrew');
  await box(page).fill('zzzz');
  await page.getByText('Nothing on the map matches "zzzz".').waitFor();
  assert.equal(await box(page).getAttribute('aria-expanded'),'false');
  await picture(page,'08c-find-no-match');
  await page.keyboard.press('Escape');
  assert.equal(await box(page).inputValue(),'','the first Escape clears the text');
  await page.keyboard.press('Escape');
  await box(page).waitFor({state:'detached'});
  await page.waitForFunction(()=>document.activeElement?.classList.contains('map-viewport'));

  await find(page,'photos');
  await page.keyboard.press('Enter');
  await page.getByText('Opened the group Media.').waitFor();
  await page.waitForFunction(id=>document.activeElement?.dataset.node==='site:'+id,ids.photos);
  await overlap(page,`[data-node="site:${ids.photos}"]`);
  assert.equal(await page.locator('.map-gcollapsed').count(),0);
  assert.equal(await stored(page),before.stored,'showing a match writes nothing');
  await axe(page,'match');
  await picture(page,'09a-match-opens-group');
  await page.keyboard.press('Escape');
  await page.locator('.map-gcollapsed').waitFor();
  await box(page).waitFor({state:'detached'});
  assert.equal(await canvas(page),before.canvas,'Escape restores the position');
  assert.equal(await stored(page),before.stored);

  await find(page,'main s3');
  await page.keyboard.press('Enter');
  await page.getByText('Showing the Backups layer.').waitFor();
  assert.equal(await layerChecked(page,'Backups'),true);
  await page.locator('[data-node="storage:s3"]').waitFor();
  await overlap(page,'[data-node="storage:s3"]');
  await picture(page,'09b-match-changes-layer');
  await done(page).click();
  assert.equal(await layerChecked(page,'Apps'),true,'Done goes back to the layer you were on');
  assert.equal(await canvas(page),before.canvas);
  assert.equal(await stored(page),before.stored,'localStorage is unchanged after Done');

  await find(page,'photos');await page.keyboard.press('Enter');
  await page.getByRole('button',{name:'Open details'}).click();
  await page.locator('.map-panel h2',{hasText:'photos'}).waitFor();
  assert.equal(await page.locator('.map-gcollapsed').count(),0,'the view stays while the details are open');
  await page.locator('.map-panel').getByRole('button',{name:'Close'}).click();
  await page.locator('.map-gcollapsed').waitFor();
  assert.equal(await stored(page),before.stored);

  await find(page,'photos');await page.keyboard.press('Enter');
  await page.getByText('Opened the group Media.').waitFor();
  const at=await page.locator('.map-viewport').boundingBox();
  await page.mouse.move(at.x+at.width-200,at.y+40);await page.mouse.down();await page.mouse.move(at.x+at.width-280,at.y+90,{steps:4});await page.mouse.up();
  const panned=await canvas(page);
  await done(page).click();
  await page.locator('.map-gcollapsed').waitFor();
  assert.equal(await canvas(page),panned,'after a pan the position stays');

  await find(page,'main s3');await page.keyboard.press('Enter');
  await page.getByRole('radio',{name:'Domains'}).check({force:true});
  await done(page).click();
  assert.equal(await layerChecked(page,'Domains'),true,'a layer you choose yourself is kept');

  await page.locator('.map-panel-body,.map-find').first().waitFor({state:'detached'});
  await page.getByRole('button',{name:'New group'}).click();
  await page.locator('.map-selbar').waitFor();
  await page.keyboard.press('Escape');
  await page.locator(`.map-site[data-site="${ids.media}"],.map-gcollapsed`).first().waitFor();
  await page.locator('.map-server').first().focus();await page.keyboard.press('Enter');
  await page.locator('.map-panel').waitFor();
  await page.locator('.map-panel').evaluate(e=>{const input=document.createElement('input');input.id='typing';e.querySelector('.map-panel-body').append(input)});
  await page.locator('#typing').focus();
  await page.keyboard.press('/');
  assert.equal(await page.locator('#typing').inputValue(),'/','slash types in an input');
  assert.equal(await box(page).count(),0);
  await page.locator('.map-panel').getByRole('button',{name:'Close'}).click();
  await page.getByRole('button',{name:'More map actions'}).click();
  await page.keyboard.press('/');
  assert.equal(await box(page).count(),0,'slash does nothing while a menu is open');
  await context.close();
 }

 for(const [name,check] of viewChecks({open,stored,canvas,box,matches,layerChecked,find,done,attention,collapse})){
  await check().catch(error=>{error.message=name+': '+error.message;throw error});
 }

 {
  const {context,page}=await open();
  const button=attention(page);
  await button.waitFor();
  await page.waitForFunction(()=>document.querySelector('.map-tb-attention')?.textContent==='7 need attention');
  const before={stored:await stored(page),canvas:await canvas(page)};
  await picture(page,'07-toolbar-1280');
  await button.focus();await page.keyboard.press('Enter');
  const step=page.getByRole('group',{name:'Needs attention'});
  await step.waitFor();
  const seen=[],marks={
   'server-c':'.map-server.attention','blog':`[data-node="site:${ids.blog}"] .map-badge.warn`,'shop':`[data-node="site:${ids.shop}"] .map-badge.warn`,
   'Office drive':'[data-node="storage:drive"] .status','blog.example.invalid':'[data-node="domain:blog.example.invalid"] .map-badge.dom-failed',
   'shop.example.invalid':'[data-node="domain:shop.example.invalid"] .map-badge.dom-needs-review','Team chat':'[data-node="alert:al1"] .map-badge.warn'};
  const next=step.getByRole('button',{name:'Next'});
  assert.equal(await next.evaluate(e=>e===document.activeElement),true,'focus starts on Next');
  for(let at=1;at<=7;at++){
   await step.getByText(`${at} of 7`).waitFor();
   const name=await step.locator('.map-name').innerText();
   await page.locator(marks[name]).waitFor();
   seen.push([name,...await step.locator('.map-find-reason').allInnerTexts()]);
   await axe(page,'step '+at);
   await picture(page,'10-attention-step-'+at);
   if(at<7){await next.focus();await page.keyboard.press('Enter')}
  }
  assert.deepEqual(seen,[['server-c','Needs attention'],['shop','Needs recovery'],['blog','Last backup failed'],['Office drive','Needs sign-in'],['blog.example.invalid','Failed'],['shop.example.invalid','Needs review'],['Team chat','Needs a connection']]);
  assert.equal(await next.isDisabled(),true);
  assert.equal(await page.evaluate(()=>!!document.activeElement&&document.activeElement!==document.body),true,'focus is not lost on the last step');
  await page.keyboard.press('Escape');
  await step.waitFor({state:'detached'});
  assert.equal(await layerChecked(page,'Apps'),true);
  assert.equal(await canvas(page),before.canvas);
  assert.equal(await stored(page),before.stored);
  await page.waitForFunction(()=>document.activeElement?.classList.contains('map-tb-attention'));

  const src=await page.locator(`[data-port-site="${ids.wiki}"]`).first().boundingBox(),target=await page.locator('.map-server',{hasText:'server-b'}).boundingBox();
  await page.mouse.move(src.x+src.width/2,src.y+src.height/2);await page.mouse.down();await page.mouse.move(target.x+target.width/2,target.y+target.height/2,{steps:6});await page.mouse.up();
  await page.getByRole('button',{name:'Save changes'}).waitFor();
  assert.equal(await attention(page).count(),0,'the attention button is hidden during an unsaved move');
  await find(page,'main s3');await page.keyboard.press('Enter');
  await picture(page,'unsaved-move-find');
  await done(page).click();
  await page.getByRole('status').filter({hasText:'Unsaved changes'}).waitFor();
  await page.getByRole('button',{name:'Save changes'}).waitFor();
  await context.close();
 }

 {
  const {context,page}=await open();
  await page.locator(`.map-site[data-site="${ids.wiki}"]`).click();
  const panel=page.locator('.map-panel');
  await panel.getByRole('button',{name:/Add note|Edit note/}).click();
  await panel.locator('textarea').fill('Keep this text');
  await page.getByRole('button',{name:'Find on the map (/)'}).click();
  const ask=page.getByRole('dialog',{name:'Discard the note changes?'});
  await ask.getByRole('button',{name:'Keep editing'}).click();
  assert.equal(await panel.locator('textarea').inputValue(),'Keep this text','finding does not lose a note');
  assert.equal(await box(page).count(),0,'the find box waits for the answer about the note');
  await context.close();
 }

 {
  const many=Array.from({length:300},(_,i)=>({id:`aaaaaaaa-0000-4000-8000-${String(i).padStart(12,'0')}`,name:'service-'+String(i).padStart(3,'0'),serverId:'a',config:{containers:[0],domains:[]}}));
  const mock=findMock(many);mock.groups=[];
  const {context,page}=await open({sites:many,domains:null},mock);
  await page.keyboard.press('/');await box(page).waitFor();
  const took=await box(page).evaluate(async input=>{
   const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set,times=[];
   for(const text of ['s','se','ser','serv','servi','servic','service']){const start=performance.now();set.call(input,text);input.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(r=>setTimeout(r,0));document.body.offsetHeight;times.push(performance.now()-start)}
   return times.sort((a,b)=>a-b)[3];
  });
  assert.ok(took<2000,'a key press stays usable with 300 apps: '+Math.round(took)+' ms');
  assert.equal(await matches(page).getByRole('option').count(),30);
  await page.getByText('270 more. Type more to narrow it down.').waitFor();
  await box(page).fill('service-299');await page.keyboard.press('Enter');
  await overlap(page,'[data-node="site:aaaaaaaa-0000-4000-8000-000000000299"]');
  await context.close();
 }

 for(const width of [1440,1280,1024,900,768]){
  const {context,page}=await open({width,height:760,scheme:'light'});
  await attention(page).waitFor();
  const shown=selector=>page.locator(selector).first().evaluate(e=>e.getBoundingClientRect().width>2);
  const bar=await page.locator('.map-toolbar').boundingBox();
  assert.ok(bar.height<=48,width+': one toolbar row, got '+bar.height);
  assert.equal(await shown('.map-tb-attention-words'),width>=1280,width+': attention words');
  assert.equal(await shown('.map-layers label:not(.selected) .map-layer-name'),width>=1280,width+': other layer names');
  for(const name of ['Apps','Backups','Domains','Alerts']){assert.equal(await page.getByRole('radio',{name}).count(),1,width+': '+name+' keeps its name');assert.equal(await page.locator('.map-layers label[title="'+name+'"]').count(),1)}
  assert.equal(await page.getByRole('button',{name:'New group'}).getAttribute('title'),'New group');
  assert.ok((await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth))<=0,width+': no sideways scrolling');
  await picture(page,'07-toolbar-'+width);
  await context.close();
 }

 for(const scheme of ['light','dark']){
  const {context,page}=await open({scheme});
  await find(page,'main s3');await page.keyboard.press('Enter');
  await page.getByText('Showing the Backups layer.').waitFor();
  await axe(page,'layer match '+scheme);
  if(scheme==='dark')await picture(page,'09b-match-changes-layer-dark');
  await context.close();
 }

 for(const scheme of ['light','dark']){
  const {context,page}=await open({width:390,height:844,scheme,touch:true});
  const field=box(page);
  await field.waitFor();
  const before=await stored(page);
  await attention(page).waitFor();
  await page.waitForFunction(()=>document.querySelector('.map-find-phone .map-tb-attention, .map-find-phone > button')?.textContent==='7 need attention');
  const tall=async(locator,what)=>assert.ok((await locator.boundingBox()).height>=44,what+' is a 44 px target');
  await tall(attention(page),'the attention button');
  await field.fill('wiki');
  await matches(page).getByRole('option').first().waitFor();
  assert.equal(await page.locator('.map-list').count(),0,'results replace the list');
  await tall(matches(page).getByRole('option').first(),'a result');
  assert.equal(await field.getAttribute('type'),'text','no browser search clear button');
  await tall(page.getByRole('button',{name:'Clear'}),'Clear');
  await axe(page,'phone results '+scheme);
  await picture(page,'11b-phone-find-'+scheme);
  await matches(page).getByRole('option').first().click();
  const sheet=page.getByRole('dialog',{name:'wiki'});
  await sheet.waitFor();
  await picture(page,'11b-phone-sheet-'+scheme);
  await sheet.getByRole('button',{name:'Close'}).click();
  await page.getByRole('button',{name:'Clear'}).click();
  await page.locator('.map-list').waitFor();
  await attention(page).click();
  const list=page.getByRole('list',{name:'Needs attention'});
  assert.equal(await list.getByRole('button').count(),7);
  await tall(list.getByRole('button').first(),'an attention row');
  await axe(page,'phone attention '+scheme);
  await picture(page,'11c-phone-attention-'+scheme);
  await list.getByRole('button',{name:/Office drive/}).click();
  await page.getByRole('dialog',{name:'Office drive'}).getByRole('button',{name:'Close'}).click();
  await attention(page).click();
  await field.fill('media');
  await matches(page).getByRole('option',{name:/Group, 2 apps/}).click();
  await page.waitForFunction(()=>document.activeElement?.closest('[data-group="g-media"]'));
  assert.equal(await stored(page),before,'nothing is saved on a phone');
  assert.ok((await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth))<=0,'no sideways scrolling');
  await context.close();
 }

 for(const width of [1280,768]){
  const {context,page}=await open({width});
  const place=()=>page.evaluate(()=>{
   const view=document.querySelector('.map-viewport'),on=document.activeElement,card=on.closest('[data-node]')||on,a=view.getBoundingClientRect(),b=card.getBoundingClientRect(),panel=document.querySelector('.map-panel')?.getBoundingClientRect();
   return {name:card.dataset.node||on.getAttribute('aria-label'),onMap:!!on.closest('.map-canvas'),inside:b.left>=a.left&&b.top>=a.top&&b.right<=(panel?panel.left:a.right)&&b.bottom<=a.bottom,shown:card.contains(document.elementFromPoint((b.left+b.right)/2,(b.top+b.bottom)/2)),scrolled:[view.scrollLeft,view.scrollTop]};
  });
  const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await page.locator('.map-viewport').focus();
  for(let i=0;i<4;i++)await page.keyboard.press('+');
  const seen=[];
  for(const step of ['Tab','Shift+Tab']){
   for(let i=0;i<40;i++){
    await page.keyboard.press(step);await settle();
    const at=await place();
    if(!at.onMap){if(seen.length)break;continue}
    seen.push(at.name);
    assert.deepEqual([at.inside,at.shown,at.scrolled],[true,true,[0,0]],step+' shows the focused card: '+at.name);
   }
   if(step==='Tab')assert.ok(seen.filter(name=>name.startsWith('site:')).length>=7,'every card was reached: '+seen);
  }
  const card=page.locator('[data-node="server:b"]');
  await card.focus();await settle();
  await page.keyboard.press('Enter');await page.locator('.map-panel').waitFor();
  const kept=await canvas(page);
  await page.keyboard.press('Escape');await page.locator('.map-panel').waitFor({state:'detached'});
  await page.waitForFunction(()=>document.activeElement?.dataset.node==='server:b');await settle();
  assert.equal(await canvas(page),kept,'closing the panel keeps the view');
  const view=await page.locator('.map-viewport').boundingBox();
  await page.locator('.map-viewport').focus();
  while((await card.boundingBox()).x<view.x+view.width-90)await page.keyboard.press('ArrowLeft');
  while((await card.boundingBox()).y<view.y+20)await page.keyboard.press('ArrowUp');
  const cut=await canvas(page),edge=await card.boundingBox();
  assert.ok(edge.x+edge.width>view.x+view.width,'the card is cut off');
  await page.mouse.click(edge.x+12,edge.y+edge.height/2);await page.locator('.map-panel').waitFor();await settle();
  assert.equal(await canvas(page),cut,'a click never moves the map');
  await context.close();
 }

 {
  const {context,page}=await open({role:'operator'});
  await find(page,'main s3');
  await page.getByText('Nothing on the map matches "main s3".').waitFor();
  await context.close();
 }
 assert.deepEqual(errors,[],'page errors');
 assert.deepEqual(offOrigin,[],'requests that left the origin');
 console.log('Map find browser checks passed.');
}finally{await browser.close()}
