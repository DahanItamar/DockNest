import {chromium} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {app,fixture,mount} from './maintenance-fixture.js';
import {MAINTENANCE_THEMES} from '../shared/maintenance-design.js';
import {MAINTENANCE_BLOCKS,startingLook,writeDesignFile} from '../shared/maintenance-look.js';

const base=process.env.TEST_BASE_URL||'http://127.0.0.1:5173';
const browser=await chromium.launch({channel:'chrome',headless:true});
const errors=[],pictures=JSON.parse(await readFile(new URL('../tests/fixtures/maintenance-logos.json',import.meta.url),'utf8'));
async function open(width,height,data=fixture(),options={}){
 const page=await (await browser.newContext({viewport:{width,height},reducedMotion:'reduce'})).newPage();
 page.on('pageerror',error=>errors.push(error.message));
 const calls=await mount(page,data,options);
 await page.goto(base);
 const menu=page.getByRole('button',{name:'Open navigation',exact:true});
 await page.getByRole('navigation').first().waitFor({state:'attached'});
 if(await menu.isVisible())await menu.click();
 await page.getByRole('navigation').getByRole('button',{name:'Maintenance',exact:true}).click();
 await page.getByRole('tab',{name:'Apps',exact:true}).waitFor();
 return {page,calls,data};
}
const emptySandbox=async(page,label)=>{await page.locator('iframe').first().waitFor();const values=await page.locator('iframe').evaluateAll(list=>list.map(frame=>frame.getAttribute('sandbox')));assert.ok(values.every(value=>value===''),'Every preview has an empty sandbox: '+label+' '+JSON.stringify(values))};
const main=page=>page.locator('.mt-bar-buttons .mt-main.primary');
const pick=(page,name)=>page.getByRole('option',{name:new RegExp('^'+name)}).click();
const tab=(page,name)=>page.getByRole('tab',{name,exact:true}).click();
const accessible=async(page,label)=>assert.deepEqual((await new AxeBuilder({page}).exclude('iframe').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze()).violations.map(found=>found.id+' '+found.nodes[0].target),[],label);
const fitsWidth=async(page,label)=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'No sideways scroll: '+label);
const settled=page=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(done,100)))));
async function wholePage(page,title,label,fits){
 const frame=page.locator('iframe[title="'+title+'"]');
 await frame.waitFor();
 await page.frameLocator('iframe[title="'+title+'"]').locator('.powered').waitFor();
 await settled(page);
 assert.equal(await frame.getAttribute('sandbox'),'','The preview sandbox allows nothing: '+label);
 const outer=await frame.evaluate(element=>{const own=element.getBoundingClientRect(),box=element.closest('.mt-page').getBoundingClientRect(),glass=element.closest('.mt-browser').getBoundingClientRect();return {cut:own.bottom-box.bottom,side:own.right-box.right,spill:box.bottom-glass.bottom}});
 assert.ok(outer.cut<=1&&outer.side<=1&&outer.spill<=1,'The whole screen is in its frame: '+label+' '+JSON.stringify(outer));
 const inner=await (await (await frame.elementHandle()).contentFrame()).evaluate(()=>{const root=document.scrollingElement;root.scrollTop=root.scrollHeight;const end={content:root.scrollHeight,view:innerHeight,wide:root.scrollWidth-innerWidth,last:document.querySelector('.powered').getBoundingClientRect().bottom};root.scrollTop=0;return end});
 assert.equal(await (await (await frame.elementHandle()).contentFrame()).evaluate(()=>[...document.querySelectorAll('a')].every(link=>link.tabIndex===-1&&getComputedStyle(link).pointerEvents==='none')),true,'Nothing in the preview can be clicked or reached with Tab: '+label);
 assert.ok(inner.last<=inner.view+1&&inner.wide<=0,'The last line can be reached: '+label+' '+JSON.stringify(inner));
 if(fits)assert.ok(inner.content<=inner.view+1,'An ordinary page shows without scrolling: '+label+' '+JSON.stringify(inner));
}
function states(){
 const data=fixture();
 const job={id:'j2',action:'on'};
 const more=[
  app('broken','Setup broke','not_set_up',{setupError:'failed'}),
  app('stuck','Stuck','on',{onSince:new Date().toISOString(),holder:'manual',endError:'unhealthy',endTries:3}),
  app('slow','Turning','ready',{request:'on',requestedAt:new Date().toISOString(),job}),
  app('queue','Queued','ready',{request:'on',requestedAt:new Date().toISOString(),waiting:'backup'}),
  app('making','Setting up','not_set_up',{job:{id:'j3',action:'setup'}}),
 ];
 data.apps.push(...more);
 data.sites.push(...more.map(item=>({id:item.siteId,name:item.name,serverId:'host',config:{domains:[item.siteId+'.example.com']}})));
 data.jobs.push({id:'j2',siteId:'slow',type:'maintenance',status:'running',createdAt:new Date().toISOString()});
 return data;
}
async function everyButton(width,height){
 const {page,data}=await open(width,height,states(),{handle:({path})=>path.startsWith('/jobs/')?{json:{status:'running'}}:null});
 const sizes=[];
 for(const item of data.apps){
  await page.locator('.mt-options [role=option]').filter({hasText:item.name}).first().click();
  if(await main(page).count()){
   const box=await main(page).boundingBox(),bar=await page.locator('.mt-bar-buttons').boundingBox();
   sizes.push({name:item.name,text:await main(page).innerText(),width:Math.round(box.width),height:Math.round(box.height),full:Math.abs(box.width-bar.width)<=1,busy:await main(page).isDisabled()});
  }
  await fitsWidth(page,item.name+' '+width);
  if(width<700)await page.getByRole('button',{name:'Apps',exact:true}).click();
 }
 assert.ok(sizes.length>=8&&sizes.some(size=>size.busy),'Buttons and busy buttons were measured: '+JSON.stringify(sizes));
 for(const size of sizes){
  assert.equal(size.height,width<=768?44:40,JSON.stringify(size));
  if(width<700)assert.equal(size.full,true,JSON.stringify(size));else assert.equal(size.width,112,JSON.stringify(size));
 }
 await page.context().close();
}
async function filters(){
 for(const width of [700,768,1023]){
  const {page}=await open(width,900);
  const seen=await page.locator('.mt-filters').evaluate(box=>({tops:[...box.children].map(button=>Math.round(button.getBoundingClientRect().top)),spill:box.scrollWidth-box.clientWidth}));
  assert.equal(new Set(seen.tops).size,1,'The filters stay on one line: '+width);assert.ok(seen.spill<=0,'The filters fit: '+width+' '+seen.spill);
  await page.context().close();
 }
 const data=fixture();
 for(let at=0;at<190;at++){const id='many'+at;data.apps.push(app(id,'App '+at,'not_set_up'));data.sites.push({id,name:'App '+at,serverId:'host',config:{domains:[id+'.example.com']}})}
 for(const width of [390,700,768,1280]){
  const {page}=await open(width,900,data);
  const over=await page.locator('.mt-filters').evaluate(box=>Math.max(...[...box.children].map(button=>button.getBoundingClientRect().right))-box.getBoundingClientRect().right);
  assert.ok(over<=0.5,'Large counts stay inside the list: '+width+' '+over);
  await page.context().close();
 }
}
async function designsFail(){
 for(const [path,width] of [['/maintenance/custom',1280],['/maintenance/designs',1280],['/clients',390]]){
  let fails=2;
  const {page,calls}=await open(width,900,fixture(),{handle:asked=>asked.method==='GET'&&asked.path===path&&fails-->0?{status:500,json:{error:'The server could not complete the request.'}}:null});
  const failed=page.getByRole('alert').filter({hasText:'The designs could not be loaded'}),again=failed.getByRole('button',{name:'Try again',exact:true});
  await pick(page,'Booking');
  await again.waitFor();
  assert.equal(await failed.count(),1,'The preview says why it is empty: '+path);
  await fitsWidth(page,'designs failed '+width);
  if(width<700)await page.getByRole('button',{name:'Apps',exact:true}).click();
  for(const name of ['Text and brand','Designs']){await tab(page,name);await again.waitFor();assert.equal(await page.getByText('Loading designs').count(),0,name+' does not load for ever')}
  await accessible(page,'designs failed');
  await again.click();await page.waitForFunction(()=>!document.querySelector('.empty-state.is-loading'));await again.waitFor();
  await again.click();await page.getByRole('heading',{name:'My designs'}).waitFor();
  assert.equal(await failed.count(),0);
  await tab(page,'Text and brand');await page.getByLabel('Title',{exact:true}).waitFor();
  await tab(page,'Apps');if(width<700)await pick(page,'Booking');
  await page.locator('iframe[title="What visitors see on Booking"]').waitFor();
  assert.deepEqual(calls,[]);
  await page.context().close();
 }
}
async function alertLine(){
 for(const role of ['admin','operator']){
  let asked=0;
  const {page}=await open(1280,900,fixture(),{role,handle:({path})=>{if(path!=='/alerts')return null;asked++;return role==='admin'?null:{status:403,json:{error:'Administrator access required.'}}}});
  const problems=[];page.on('console',message=>{if(message.type()==='error')problems.push(message.text())});
  await pick(page,'Booking');await main(page).click();await page.locator('.mt-confirm select').selectOption('30');
  await page.getByText('DockNest checks the app first.').waitFor();await settled(page);
  assert.equal(await page.getByText('No alert line sends this yet.').count(),role==='admin'?1:0);
  assert.deepEqual([asked,problems],[role==='admin'?1:0,[]],'An operator does not ask for the alerts');
  await page.context().close();
 }
}
async function previews(width,height){
 const long={title:'We are moving the whole shop, the kitchen and the booking system to a new home this weekend and will be back on Monday',message:'Orders placed before noon are safe and ship today. '.repeat(20).slice(0,1000),businessName:'Harbor Lane Bakery and Family Coffee House of the Old Northern Fishing Port'};
 const blocks=MAINTENANCE_BLOCKS.map(id=>({id,shown:true}));
 const cases=[];
 for(const theme of MAINTENANCE_THEMES)for(const [name,text]of Object.entries({plain:{},long}))cases.push({label:theme+' '+name,design:{template:theme,custom:null,...text},look:null});
 for(const layout of ['center','side','columns','bottom'])cases.push({label:'own '+layout,design:{...long},look:{...startingLook('centered'),layout,size:'large',blocks}});
 for(const item of cases){
  const data=fixture();
  Object.assign(data.designs.shared,item.design);
  if(item.look)data.custom[0].look=item.look;
  const {page}=await open(width,height,data);
  await pick(page,'Booking');
  await wholePage(page,'What visitors see on Booking',item.label+' '+width,item.label.endsWith(' plain'));
  if(width>=700){await page.getByRole('radio',{name:'Phone'}).check({force:true});await wholePage(page,'What visitors see on Booking',item.label+' phone '+width,false)}
  await page.context().close();
 }
}
async function turnOnAndPublish(){
 const {page,calls}=await open(1280,900,fixture(),{handle:({method,path})=>method==='POST'&&path.endsWith('/maintenance')?{json:{id:'j9'}}:path.startsWith('/jobs/')?{json:{status:'running'}}:null});
 await pick(page,'Booking');
 await main(page).click();
 assert.equal(await page.locator('.mt-confirm select').inputValue(),'');
 assert.equal(await page.getByText('DockNest checks the app first.').count(),0);
 await page.locator('.mt-confirm select').selectOption('30');
 await page.getByText('DockNest checks the app first.').waitFor();
 await page.locator('.mt-confirm select').selectOption('');
 await page.getByRole('button',{name:'Cancel',exact:true}).click();
 assert.equal(calls.some(call=>call.path==='/sites/booking/maintenance'),false,'Cancel sends nothing');
 await main(page).click();await main(page).click();
 await page.waitForFunction(()=>!document.querySelector('.mt-confirm'));
 await page.waitForFunction(()=>document.activeElement!==document.body);
 assert.deepEqual(calls.find(call=>call.path==='/sites/booking/maintenance').body,{enabled:true});
 assert.equal(await page.getByRole('button',{name:'Open anyway'}).count(),0);
 await page.getByRole('button',{name:'Publish to all apps',exact:true}).click();
 await page.getByRole('dialog').getByRole('button',{name:'Publish',exact:true}).click();
 await page.getByRole('dialog').getByRole('list',{name:'Result for each app'}).waitFor();
 assert.equal(calls.filter(call=>call.path==='/maintenance/publish').length,1);
 await accessible(page,'publish dialog');
 await page.context().close();
}
async function ways(){
 const data=fixture();
 Object.assign(data.apps.find(item=>item.siteId==='shop'),{canOpenAnyway:true});
 for(const role of ['admin','operator']){
  const {page,calls}=await open(390,844,data,{role,handle:({method,path})=>method==='POST'&&path==='/sites/shop/maintenance'?{json:{id:'j8'}}:path.startsWith('/jobs/')?{json:{status:'running'}}:null});
  await pick(page,'Shop');
  assert.deepEqual(await page.locator('.mt-bar-buttons button').evaluateAll(list=>list.slice(0,2).map(button=>button.textContent)),['Turn off','Open anyway'],'Turn off comes first on a phone');
  await page.getByRole('button',{name:'Open anyway',exact:true}).click();
  assert.equal(calls.some(call=>call.path==='/sites/shop/maintenance'),false,'Open anyway asks first');
  assert.equal(await page.evaluate(()=>document.activeElement.textContent),'Cancel','Open anyway starts on Cancel');
  await page.getByRole('dialog').getByRole('button',{name:'Open anyway'}).click();
  await page.getByRole('dialog').waitFor({state:'detached'});
  assert.deepEqual(calls.find(call=>call.path==='/sites/shop/maintenance').body,{enabled:false,openAnyway:true});
  await page.context().close();
 }
}
async function removeUnreachable(){
 const {page,calls}=await open(1280,900,fixture(),{handle:({method,path,body})=>method==='DELETE'&&path==='/sites/shop'?body?.maintenancePageMayStay?{json:{id:'shop',removed:true}}:{status:409,json:{error:'Turn maintenance off first.',code:'maintenance_on',serverUnreachable:true}}:null});
 await page.getByRole('navigation').getByRole('button',{name:'Apps & Schedules',exact:true}).click();
 await page.getByRole('button',{name:'More actions for Shop',exact:true}).click();
 await page.getByRole('menuitem',{name:'Remove app'}).click();
 const dialog=page.getByRole('dialog');
 await dialog.getByRole('button',{name:'Remove app'}).click();
 await dialog.getByText('The server cannot be reached').waitFor();
 await dialog.getByText('shop.example.com').waitFor();
 assert.equal(await dialog.getByRole('button',{name:'Remove app'}).isDisabled(),true);
 await accessible(page,'remove an app on a server that cannot be reached');
 await dialog.getByLabel('I understand the page may still be there').check();
 await dialog.getByRole('button',{name:'Remove app'}).click();
 await dialog.waitFor({state:'detached'});
 assert.deepEqual(calls.filter(call=>call.method==='DELETE').map(call=>call.body),[null,{maintenancePageMayStay:true}]);
 await page.context().close();
}
const ANSWERS='The server of this app answers again, so turn maintenance off first. If the app does not pass its checks, you can then open it anyway.';
const held=body=>body?.maintenancePageMayStay?{status:409,json:{error:ANSWERS,code:'maintenance_on',serverUnreachable:false}}:{status:409,json:{error:'Turn maintenance off first.',code:'maintenance_on',serverUnreachable:true}};
async function removeAnswersAgain(){
 const {page}=await open(1280,900,fixture(),{handle:({method,path,body})=>method==='DELETE'&&path==='/sites/shop'?held(body):null});
 await page.getByRole('navigation').getByRole('button',{name:'Apps & Schedules',exact:true}).click();
 await page.getByRole('button',{name:'More actions for Shop',exact:true}).click();
 await page.getByRole('menuitem',{name:'Remove app'}).click();
 const dialog=page.getByRole('dialog');
 await dialog.getByRole('button',{name:'Remove app'}).click();
 await dialog.getByLabel('I understand the page may still be there').check();
 await dialog.getByRole('button',{name:'Remove app'}).click();
 await dialog.getByText(ANSWERS).waitFor();
 assert.equal(await dialog.getByText('The server cannot be reached').count(),0);
 assert.equal(await dialog.getByRole('checkbox').count(),0);
 await page.context().close();
}
async function moveHeld(){
 const data=fixture();
 Object.assign(data.sites.find(item=>item.id==='shop').config,{containers:['shop'],healthUrl:'http://127.0.0.1:8080',composeFiles:['/srv/shop/compose.yml']});
 let answers=false;
 const {page,calls}=await open(1280,900,data,{handle:({method,path,body,data})=>{
  if(path==='/state')return {json:{servers:[{id:'host',name:'Production'},{id:'spare',name:'Spare'}],sites:data.sites,jobs:[],backups:[],audit:[],policies:[],storage:{used:0,total:1e12},maintenance:{}}};
  if(path.endsWith('/folders'))return {json:{folders:[]}};
  if(path.endsWith('/discover'))return {json:{containers:[{name:'shop',webHints:{healthUrls:['http://127.0.0.1:8080'],domains:['shop.example.com']}}],staticSites:[]}};
  if(method==='PATCH'&&path==='/sites/shop')return body?.maintenancePageMayStay&&!answers?{json:{id:'shop'}}:held(body);
  return null;
 }});
 const dialog=page.getByRole('dialog'),save=dialog.getByRole('button',{name:'Save configuration'});
 const toReview=async()=>{for(let at=0;at<3&&!await save.count();at++)await dialog.getByRole('button',{name:'Continue'}).click()};
 const move=async()=>{
  await page.getByRole('navigation').getByRole('button',{name:'Apps & Schedules',exact:true}).click();
  await page.getByRole('button',{name:'Edit configuration for Shop',exact:true}).click();
  await dialog.getByRole('button',{name:'Back'}).click();
  await dialog.getByLabel('Source server').selectOption('spare');
  await dialog.getByRole('button',{name:/shop/}).first().click();
  await dialog.getByRole('button',{name:'Continue'}).click();
  assert.equal(await dialog.getByLabel('Public website URL').inputValue(),'https://shop.example.com','Changing the server keeps the public address');
  await toReview();
  for(const box of await dialog.getByRole('checkbox').all())await box.check();
  await save.click();
  await dialog.getByText('The server cannot be reached').waitFor();
  assert.equal(await save.isDisabled(),true);
  await dialog.getByLabel('I understand the page may still be there').check();
 };
 await move();
 await accessible(page,'move an app off a server that cannot be reached');
 await save.click();
 await dialog.waitFor({state:'detached'});
 assert.deepEqual(calls.filter(call=>call.method==='PATCH').map(call=>Boolean(call.body.maintenancePageMayStay)),[false,true]);
 answers=true;
 await move();
 await save.click();
 await dialog.getByText(ANSWERS).waitFor();
 assert.equal(await dialog.getByText('The server cannot be reached').count(),0);
 await dialog.getByRole('button',{name:'Cancel'}).click();
 await page.getByRole('button',{name:'Add app',exact:true}).first().click();
 await dialog.getByLabel('Source server').selectOption('spare');
 await dialog.getByRole('button',{name:/shop/}).first().click();
 await dialog.getByRole('button',{name:'Continue'}).click();
 const address=dialog.getByLabel('Public website URL');for(let at=0;at<2&&!await address.count();at++)await dialog.getByRole('button',{name:'Continue'}).click();
 assert.equal(await dialog.getByLabel('Public website URL').inputValue(),'https://shop.example.com','A new app gets the suggested address');
 await page.context().close();
}
async function longGroups(){
 for(const [width,height]of [[1280,900],[390,844]]){
  const data=fixture(),extra=Array.from({length:60},(_,at)=>app('extra'+at,'Extra '+at,'ready'));
  data.apps.push(...extra);data.sites.push(...extra.map(item=>({id:item.siteId,name:item.name,serverId:'host',config:{domains:[item.siteId+'.example.com']}})));
  const {page}=await open(width,height,data),options=page.getByRole('option'),more=page.getByRole('button',{name:'Show 50 more'});
  await more.waitFor();
  assert.equal(await page.locator('[role=listbox] button:not([role=option])').count(),0,'A list of apps holds only apps: '+width);
  assert.equal(await page.getByRole('listbox',{name:'Ready'}).getByRole('option').count(),50);
  const before=await options.count(),last=page.getByRole('listbox',{name:'Ready'}).getByRole('option').last();
  await accessible(page,'a long list of apps '+width);
  if(width>=700){
   await last.click();await page.keyboard.press('Tab');
   assert.equal(await more.evaluate(button=>button===document.activeElement),true,'Show more comes right after its apps');
   await page.keyboard.press('Shift+Tab');await page.keyboard.press('ArrowDown');
   assert.equal(await page.evaluate(()=>document.activeElement.textContent.startsWith('Wiki')),true,'The arrow keys go on to the next group');
  }
  await more.click();
  assert.equal(await options.count(),before+14);
  assert.equal(await more.count(),0);
  await page.context().close();
 }
}
async function focusRings(){
 for(const [width,height]of [[1280,900],[390,844]]){
  const {page}=await open(width,height),search=page.getByRole('searchbox',{name:'Find an app'});
  const ringed=locator=>locator.evaluate(element=>getComputedStyle(element).outlineStyle!=='none');
  const rings=async(control,wrapper)=>{await control.focus();return [await ringed(wrapper),await ringed(control)]};
  await search.waitFor();await settled(page);
  assert.equal(await search.evaluate(element=>element===document.activeElement),false,'The search box is not focused on load: '+width);
  assert.deepEqual(await rings(search,page.locator('.mt-search')),[true,false],'The search box has one ring, on its box: '+width);
  await tab(page,'Text and brand');
  const title=page.getByLabel('Title',{exact:true});
  assert.deepEqual(await rings(title,page.locator('label.field').filter({has:title})),[false,true],'A field has one ring, on the field: '+width);
  const logo=page.locator('.mt-drop input[type=file]');
  await logo.focus();await page.keyboard.press('Shift+Tab');await page.keyboard.press('Tab');
  assert.equal(await ringed(page.locator('label.mt-drop')),true,'A hidden file input shows its ring on the button: '+width);
  const all=page.getByRole('radio',{name:'All apps'});
  await all.focus();
  assert.equal(await ringed(page.locator('.mt-segment label').filter({has:all})),true,'A hidden radio shows its ring on the segment: '+width);
  const tabTo=async locator=>{await locator.focus();await page.keyboard.press('Shift+Tab');await page.keyboard.press('Tab')};
  const outline=locator=>locator.evaluate(element=>{const style=getComputedStyle(element);return [style.outlineStyle,style.outlineWidth,style.outlineColor,style.outlineOffset].join(' ')});
  const swatch=page.locator('.mt-swatches button[aria-pressed=true]');
  await all.focus();
  const resting=await outline(swatch);
  await tabTo(swatch);
  assert.notEqual(await outline(swatch),resting,'The selected accent color shows when it has the keyboard focus: '+width);
  await tab(page,'Designs');
  const card=page.locator('.mt-gallery li').first(),shot=card.locator('.mt-shot');
  await tabTo(shot);
  assert.deepEqual([await ringed(card),await ringed(shot)],[true,false],'A design preview shows its ring around the card: '+width);
  await page.getByRole('button',{name:'New design',exact:true}).click();
  const theme=page.getByRole('combobox',{name:/^Theme/});
  await tabTo(theme);
  assert.deepEqual([await ringed(page.getByRole('dialog').locator('label.field').filter({has:theme})),await ringed(theme)],[false,true],'A dialog field has one ring, on the field: '+width);
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({state:'detached'});
  const menu=page.getByRole('button',{name:'Open navigation',exact:true});
  if(await menu.isVisible())await menu.click();
  await page.getByRole('navigation').getByRole('button',{name:'Servers',exact:true}).click();
  assert.deepEqual(await rings(page.getByRole('textbox',{name:'Filter Servers'}),page.locator('.filter-bar')),[true,false],'The page filter has one ring, on its bar: '+width);
  await page.context().close();
 }
}
async function operator(){
 const {page}=await open(1280,900,fixture(),{role:'operator'});
 await pick(page,'Wiki');
 await page.getByText('An administrator can set it up.').first().waitFor();
 assert.equal(await page.getByRole('button',{name:'Set up',exact:true}).count(),0);
 await page.context().close();
}
async function designs(){
 const data=fixture();
 data.custom.push({...data.custom[0],id:'22222222-2222-4333-8444-555555555555',name:'Broken one',look:null,usedBy:{scopes:[],apps:[]}});
 for(let at=0;at<48;at++)data.custom.push({...data.custom[0],id:'33333333-2222-4333-8444-'+String(at).padStart(12,'0'),name:'Spare '+at,usedBy:{scopes:[],apps:[]}});
 let conflict=true;
 const {page,calls}=await open(1280,900,data,{handle:({method,path,body,data})=>{
  if(method==='PUT'&&path.startsWith('/maintenance/custom/')&&conflict){conflict=false;return {status:409,json:{error:'This design was changed by someone else.',code:'DESIGN_CHANGED'}}}
  if(method==='POST'&&path==='/maintenance/custom')return {json:{design:{...data.custom[0],...body,id:'44444444-2222-4333-8444-555555555555',revision:1,usedBy:{scopes:[],apps:[]}}}};
  return null;
 }});
 await tab(page,'Designs');
 await page.getByText('This design cannot be read. Start it again or delete it.').waitFor();
 assert.equal(await page.getByRole('button',{name:'Use for: Broken one'}).count(),0);
 assert.equal(await page.getByRole('button',{name:'New design'}).isDisabled(),true,'No more than 50 designs');
 const theme=page.getByRole('button',{name:'Preview Quiet',exact:true});
 await theme.click();
 const full=page.getByRole('dialog',{name:'Quiet'});
 await full.getByText('You have 50 designs. Delete one first, then you can customize this theme.').waitFor();
 assert.equal(await page.locator('.mt-editor').count(),0,'The editor does not open at the limit');
 await page.keyboard.press('Escape');await full.waitFor({state:'detached'});
 await page.waitForSelector('iframe');await settled(page);
 const frames=await page.locator('iframe').evaluateAll(list=>list.map(frame=>frame.getAttribute('sandbox')));
 assert.ok(frames.length>0&&frames.length<30,'Only visible previews are drawn: '+frames.length);
 assert.ok(frames.every(value=>value===''),'Every preview has an empty sandbox');
 await page.getByRole('button',{name:'More for Evening counter',exact:true}).click();
 await page.getByText("A downloaded file holds the design's name and its background picture, but no texts, logo or contact details.").waitFor();
 await page.getByRole('menuitem',{name:'Edit'}).click();
 await tab(page,'Blocks');
 await page.getByText('Hiding the button also hides the line about checking automatically.').waitFor();
 await page.getByLabel('Design name').fill('Night counter');
 await page.getByRole('navigation').getByRole('button',{name:'Jobs',exact:true}).click();
 await page.getByRole('button',{name:'Keep editing'}).click();
 assert.equal(await page.getByLabel('Design name').inputValue(),'Night counter');
 await accessible(page,'editor');
 await emptySandbox(page,'editor');
 assert.equal(await page.locator('.mt-canvas .mt-browser').evaluate(box=>box.getBoundingClientRect().height<=innerHeight-200),true,'The editor preview fits the window');
 await page.getByRole('button',{name:'Save design'}).click();
 await page.getByText('This design was changed by someone else').waitFor();
 assert.equal(await page.getByLabel('Design name').inputValue(),'Night counter','A conflict keeps the changes');
 assert.equal(calls.find(call=>call.method==='PUT').body.revision,1);
 data.custom.splice(2);
 await page.getByRole('button',{name:'Save a copy'}).click();
 await page.getByText('This design was changed by someone else').waitFor({state:'detached'});
 assert.equal(calls.filter(call=>call.method==='POST'&&call.path==='/maintenance/custom').length,1);
 await page.getByRole('button',{name:'Designs',exact:true}).click();
 await page.getByRole('button',{name:'Import',exact:true}).click();
 const file=writeDesignFile({name:'Evening counter',base:'letter',look:startingLook('letter')});
 await page.locator('dialog input[type=file]').setInputFiles({name:'design.json',mimeType:'application/json',buffer:Buffer.from(typeof file==='string'?file:JSON.stringify(file))});
 assert.equal(await page.getByRole('dialog').getByLabel('Name').inputValue(),'Evening counter (2)');
 await page.getByRole('button',{name:'Add to My designs'}).click();
 await page.getByRole('dialog').waitFor({state:'detached'});
 assert.equal(calls.filter(call=>call.method==='POST'&&call.path==='/maintenance/custom').length,2);
 await page.context().close();
}
async function htmlImport(){
 const data=fixture(),page_={lang:'en',dir:'',class:'',id:'',style:'',css:'',body:[['h1',{},['Winter break']],['p',{},['{{contact}}']]]};
 const {page,calls}=await open(1280,900,data,{handle:({method,path,body})=>{
  if(path==='/maintenance/html/check')return {json:{page:page_,removed:{scripts:2,forms:1},placeholders:[]}};
  if(method==='POST'&&path==='/maintenance/html')return {json:{design:{...data.custom[0],id:'55555555-2222-4333-8444-555555555555',kind:'html',name:body.name,look:null,usedBy:undefined},removed:{}}};
  return null;
 }});
 await tab(page,'Designs');
 await page.getByRole('button',{name:'Import',exact:true}).click();
 const dialog=page.getByRole('dialog');
 await dialog.getByRole('radio',{name:/Your own HTML page/}).check({force:true});
 await dialog.locator('input[type=file]').setInputFiles({name:'huge.html',mimeType:'text/html',buffer:Buffer.alloc(600*1024+1,'a')});
 await dialog.getByText('This file is too large. An HTML file has at most 600 KB.').waitFor();
 assert.equal(calls.length,calls.filter(call=>call.path!=='/maintenance/html/check').length,'A large file is not sent');
 for(const buffer of [Buffer.from(Object.values(pictures)[0],'base64'),Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0]),Buffer.alloc(3000,0x81)])]){
  await dialog.locator('input[type=file]').setInputFiles({name:'photo.html',mimeType:'text/html',buffer});
  await dialog.getByText('This is not an HTML page.').waitFor({timeout:5000});
  assert.equal(await dialog.getByRole('button',{name:'Add to My designs'}).isDisabled(),true,'A picture cannot be added');
 }
 assert.equal(calls.length,0,'A picture is not sent');
 await dialog.locator('input[type=file]').setInputFiles({name:'Winter page.html',mimeType:'text/html',buffer:Buffer.from('<!doctype html><body><h1>Winter break</h1><script>x()</script><p>{{contact}}</p>')});
 await dialog.getByText('2 scripts').waitFor();
 await dialog.getByText('1 form').waitFor();
 await dialog.getByText('This page has its own text.').waitFor();
 assert.equal(await dialog.getByLabel('Name').inputValue(),'Winter page');
 await page.frameLocator('dialog iframe').getByRole('heading',{name:'Winter break'}).waitFor();
 assert.equal(await dialog.locator('iframe').getAttribute('sandbox'),'');
 await accessible(page,'html import');
 await dialog.getByRole('button',{name:'Add to My designs'}).click();
 await dialog.waitFor({state:'detached'});
 assert.equal(calls.find(call=>call.method==='POST'&&call.path==='/maintenance/html').body.page.body[0][0],'body');
 await page.context().close();
}
async function htmlDesign(){
 const data=fixture(),own={lang:'en',dir:'',class:'',id:'',style:'',css:'',body:[['h1',{},['Winter break']]]};
 data.custom.push({...data.custom[0],id:'66666666-2222-4333-8444-555555555555',name:'Winter',kind:'html',look:null,usedBy:{scopes:[],apps:[]}});
 for(const role of ['admin','operator']){
  const {page,calls}=await open(1280,900,data,{role,handle:({method,path})=>path.startsWith('/maintenance/custom/6666')&&method!=='DELETE'?{json:{design:{...data.custom[1],page:own}}}:null});
  await tab(page,'Designs');
  await page.getByText('Your HTML page · Not used yet').waitFor();
  await page.frameLocator('iframe[title="Winter"]').getByRole('heading',{name:'Winter break'}).waitFor();
  await page.getByRole('button',{name:'More for Winter',exact:true}).click();
  assert.deepEqual(await page.getByRole('menuitem').allInnerTexts(),['Preview','Rename',...(role==='admin'?['Replace file']:[]),'Download','Delete']);
  await page.getByRole('menuitem',{name:'Rename'}).click();
  await page.getByRole('dialog').getByLabel('Name').fill('Winter two');
  await page.getByRole('dialog').getByRole('button',{name:'Rename'}).click();
  await page.getByRole('dialog').waitFor({state:'detached'});
  assert.deepEqual(calls.find(call=>call.method==='PUT').body,{name:'Winter two',revision:1});
  if(role==='operator'){await page.getByRole('button',{name:'Import',exact:true}).click();assert.equal(await page.getByRole('radio',{name:/Your own HTML page/}).count(),0,'Operators import design files only')}
  await page.context().close();
 }
}
async function previewBar(){
 for(const [width,height]of [[1280,900],[390,844]]){
  const {page}=await open(width,height);
  await tab(page,'Designs');
  await page.getByRole('button',{name:'Edit Evening counter'}).click();
  const bar=page.locator('.mt-canvas .mt-devices'),frame=page.locator('iframe[title="Design preview"]');
  await frame.waitFor();
  assert.deepEqual((await new AxeBuilder({page}).exclude('iframe').withRules(['heading-order']).analyze()).violations.map(found=>found.nodes[0].target),[],'The headings of the editor have no gap');
  assert.equal((await bar.innerText()).trim(),'','Only icons: '+width);
  await page.waitForFunction(()=>Math.abs(document.querySelector('.mt-canvas .mt-devices').getBoundingClientRect().width-document.querySelector('.mt-canvas .mt-browser').getBoundingClientRect().width)<=1);
  const parts=await bar.evaluate(box=>{const own=box.getBoundingClientRect(),seen=box.parentElement.querySelector('.mt-browser').getBoundingClientRect(),targets=[...box.querySelectorAll('label,button')].map(item=>item.getBoundingClientRect());return {left:targets[0].left-seen.left,right:seen.right-targets.at(-1).right,middles:new Set(targets.map(item=>Math.round(item.top+item.height/2))).size,small:Math.min(...targets.map(item=>Math.min(item.width,item.height))),tall:own.height}});
  assert.ok(Math.abs(parts.left)<=6&&Math.abs(parts.right)<=2&&parts.middles===1,'One row on the edges of the window: '+width+' '+JSON.stringify(parts));
  if(width<700){assert.ok(parts.small>=44,'Touch targets: '+JSON.stringify(parts));assert.ok((await frame.boundingBox()).width>=280,'The phone preview is large enough to read')}
  await page.getByRole('radio',{name:width<700?'Desktop':'Phone'}).check({force:true});
  const theme=await page.locator('html').getAttribute('data-theme'),before=await frame.getAttribute('srcdoc');
  await page.getByRole('button',{name:'Show in dark'}).click();
  await page.getByRole('button',{name:'Show in light'}).waitFor();
  await page.waitForFunction(old=>document.querySelector('iframe[title="Design preview"]').srcdoc!==old,before);
  assert.equal(await page.locator('html').getAttribute('data-theme'),theme,'DockNest keeps its own theme');
  assert.equal(await page.getByRole('button',{name:'Save design'}).isDisabled(),false);
  assert.equal(await page.getByRole('button',{name:'Undo changes'}).isDisabled(),true,'The design is not changed');
  await fitsWidth(page,'preview bar '+width);
  await page.context().close();
 }
 const {page}=await open(1280,900);
 await tab(page,'Text and brand');
 assert.equal(await page.getByLabel('Language',{exact:true}).count(),0);
 for(const name of ['Desktop','Phone'])await page.getByRole('radio',{name}).waitFor({state:'attached'});
 assert.equal((await page.getByRole('radiogroup',{name:'Screen size'}).innerText()).trim(),'');
 await tab(page,'Apps');
 assert.equal((await page.getByRole('radiogroup',{name:'Screen size'}).innerText()).trim(),'');
 await page.context().close();
}
async function textAndBrand(){
 const {page,calls}=await open(1280,900,fixture(),{handle:({method,path,body})=>method==='PUT'&&path==='/maintenance/designs/shared'?{json:{design:body}}:null});
 await tab(page,'Text and brand');
 await page.getByLabel('Title',{exact:true}).fill('Back at noon');
 await page.waitForFunction(()=>document.querySelector('iframe[title="Text and brand preview"]')?.srcdoc.includes('>Back at noon</h1>'));
 await accessible(page,'text and brand');
 await emptySandbox(page,'text and brand');
 await page.getByRole('button',{name:'Save',exact:true}).click();
 await page.getByText(/^Saved\./).waitFor();
 assert.equal(calls.find(call=>call.method==='PUT').body.title,'Back at noon');
 await page.context().close();
}
async function saveThenFail(){
 let fails=false;
 const {page,calls}=await open(1280,900,fixture(),{handle:({method,path,body,data})=>{
  if(method==='GET'&&path==='/maintenance/designs'&&fails)return {status:500,json:{error:'The server could not complete the request.'}};
  if(method==='PUT'&&path==='/maintenance/designs/shared'){fails=true;return {json:{design:body}}}
  if(method==='PUT'&&path.startsWith('/maintenance/custom/')){fails=true;return {json:{design:{...data.custom[0],...body,revision:body.revision+1}}}}
  return null;
 }});
 const failed=page.getByRole('alert').filter({hasText:'The designs could not be loaded'}),title=page.getByLabel('Title',{exact:true}),save=page.getByRole('button',{name:'Save',exact:true});
 await tab(page,'Text and brand');
 await title.fill('Back at noon');await save.click();
 await page.getByText(/^Saved\./).waitFor();await failed.waitFor();
 assert.equal(await title.inputValue(),'Back at noon','The form holds what was saved');
 await page.getByLabel('Message').fill('See you then.');await save.click();
 await page.waitForFunction(()=>document.querySelector('.mt-fields button[type=submit]').disabled);
 assert.deepEqual(calls.filter(call=>call.method==='PUT').map(call=>call.body.title),['Back at noon','Back at noon'],'The next save keeps the saved title');
 await tab(page,'Apps');await pick(page,'Booking');await failed.waitFor();
 assert.equal(await failed.count(),1,'The preview says that the designs were not loaded again');
 await page.waitForFunction(()=>document.querySelector('iframe[title="What visitors see on Booking"]')?.srcdoc.includes('>Back at noon</h1>'));
 await accessible(page,'preview with an error');
 await tab(page,'Designs');
 await page.getByRole('button',{name:'Edit Evening counter',exact:true}).click();
 await page.getByLabel('Design name').fill('Morning counter');await page.getByRole('button',{name:'Save design'}).click();
 await page.getByText(/^Saved/).first().waitFor();
 await page.locator('.mt-editbar').getByRole('button',{name:'Designs',exact:true}).click();
 await page.getByRole('button',{name:'Edit Morning counter',exact:true}).click();
 await page.getByLabel('Design name').fill('Night counter');await page.getByRole('button',{name:'Save design'}).click();
 await page.getByText(/^Saved/).first().waitFor();
 assert.deepEqual(calls.filter(call=>call.path.startsWith('/maintenance/custom/')).map(call=>call.body.revision),[1,2],'A saved design is opened as it was saved');
 await page.context().close();
}
async function gallery(){
 const {page}=await open(1440,900);
 await tab(page,'Designs');
 const cards=page.locator('.mt-gallery').last().locator(':scope>li');
 await cards.first().waitFor();
 const tops=await cards.evaluateAll(list=>list.map(card=>Math.round(card.getBoundingClientRect().top)));
 assert.equal(tops.length,9);
 assert.deepEqual([...new Set(tops)].map(top=>tops.filter(value=>value===top).length),[3,3,3],'Three full rows of designs on a desktop');
 await page.locator('.mt-gallery').last().getByRole('button',{name:/^Use for/}).first().click();
 await page.getByRole('dialog').waitFor();
 await accessible(page,'use a design for');
 await page.context().close();
}
async function layouts(){
 for(const [width,height]of [[1440,900],[1024,768],[768,1024],[390,844],[320,640]])for(const theme of ['light','dark']){
  const {page}=await open(width,height);
  if(await page.locator('html').getAttribute('data-theme')!==theme)await page.getByRole('button',{name:'Switch to '+theme+' theme'}).click();
  for(const name of ['Apps','Designs','Text and brand']){
   await tab(page,name);await settled(page);await fitsWidth(page,[name,width,theme].join(' '));
   if(width===1440||width===390)await accessible(page,[name,width,theme].join(' '));
  }
  await page.context().close();
 }
}
try{
 await everyButton(1280,900);
 await everyButton(390,844);
 await everyButton(768,1024);
 await filters();
 await designsFail();
 await alertLine();
 await previews(1280,900);
 await previews(390,844);
 await turnOnAndPublish();
 await longGroups();
 await focusRings();
 await operator();
 await ways();
 await removeUnreachable();
 await removeAnswersAgain();
 await moveHeld();
 await gallery();
 await designs();
 await htmlImport();
 await htmlDesign();
 await textAndBrand();
 await saveThenFail();
 await previewBar();
 await layouts();
 assert.deepEqual(errors,[]);
 console.log('Maintenance page passed: main button size in every state, whole-page previews for every theme, turn on, publish, operator, designs, conflict, import, HTML import, text and brand, five widths in light and dark.');
}finally{await browser.close()}
