import {chromium} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import {createServer} from 'node:http';
import {MAINTENANCE_THEMES,maintenanceDefaults,maintenanceDefaultText} from '../shared/maintenance-design.js';
import {BACKGROUND_CHOICES,LOOK_CHOICES,MAINTENANCE_BLOCKS,startingLook} from '../shared/maintenance-look.js';
import {renderMaintenancePage} from '../shared/maintenance-page.js';
import {cleanLogo} from '../src/maintenance/logo.js';
const browser=await chromium.launch({channel:'chrome',headless:true});
await mkdir('docs/design/maintenance-system',{recursive:true});
try{
 const page=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'}),errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 let design={...maintenanceDefaults};
 const state={servers:[{id:'host',name:'Production'}],sites:[{id:'site',name:'Storefront',serverId:'host',config:{domains:['store.example.invalid'],healthUrl:'https://store.example.invalid/health'}}],backups:[],jobs:[],audit:[],policies:[],storage:{used:0,total:1e12}};
 await page.route('**/api/auth/activity',r=>r.fulfill({json:{}}));
 await page.route('**/api/auth/status',r=>r.fulfill({json:{authenticated:true,csrfToken:'fixture',user:{id:'admin',name:'Administrator',role:'admin'}}}));
 await page.route('**/api/state',r=>r.fulfill({json:{...state,maintenance:design}}));
 let saved;await page.route('**/api/maintenance',r=>{saved=r.request().postDataJSON();design={...saved};return r.fulfill({json:saved})});
 await page.addInitScript(()=>localStorage.setItem('docknest-theme','light'));
 await page.goto(process.env.TEST_BASE_URL||'http://127.0.0.1:5173');
 await page.getByRole('navigation').getByRole('button',{name:'Maintenance',exact:true}).click();
 const frame=page.frameLocator('iframe[title="Maintenance visitor preview"]');
 await frame.getByRole('heading',{name:maintenanceDefaults.title}).waitFor();
 assert.equal(await frame.locator('.picture').count(),1);
 assert.equal(await frame.locator('html').evaluate(()=>innerWidth),1100,'Desktop canvas has a real desktop viewport');
 const preview=page.getByRole('group',{name:'Visitor preview'});
 await page.getByRole('button',{name:'Desktop preview',exact:true}).focus();
 for(let step=0;step<40&&!(await preview.evaluate(box=>document.activeElement===box));step++)await page.keyboard.press('Tab');
 assert.equal(await preview.evaluate(box=>document.activeElement===box),true,'The preview can be reached with the keyboard');
 assert.notEqual(await preview.evaluate(box=>getComputedStyle(box).outlineStyle),'none','The preview shows a focus ring when it has the keyboard focus');
 await page.getByLabel('Page title',{exact:true}).fill('Prepared with care');
 await frame.getByRole('heading',{name:'Prepared with care'}).waitFor();
 await page.getByRole('button',{name:'Refresh dashboard'}).click();
 assert.equal(await page.getByLabel('Page title',{exact:true}).inputValue(),'Prepared with care','Refresh preserves unsaved edits');
 await page.getByRole('button',{name:'Reset changes',exact:true}).click();
 assert.equal(await page.getByLabel('Page title',{exact:true}).inputValue(),maintenanceDefaults.title);
 await page.getByRole('tab',{name:'Appearance'}).click();
 await page.getByRole('radio',{name:'Editorial',exact:true}).check();
 await page.getByLabel('Heading style').selectOption('bold');
 await page.getByRole('button',{name:'Save design',exact:true}).click();
 await page.getByRole('status').filter({hasText:'Maintenance design saved.'}).waitFor();
 assert.equal(saved.layout,'editorial');assert.equal(saved.theme,'light');assert.equal(saved.typeScale,'bold');
 await page.getByRole('button',{name:'Phone preview',exact:true}).click();
 assert.equal(await frame.locator('html').evaluate(()=>innerWidth),390,'Phone canvas uses 390px');
 assert.equal(await frame.locator('html').evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await page.getByRole('button',{name:'Desktop preview',exact:true}).click();
 await page.getByRole('tab',{name:'Content'}).click();await page.getByRole('button',{name:'Studio pause',exact:false}).click();
 await page.getByRole('button',{name:'Save design',exact:true}).click();
 let deploy=0;await page.route('**/api/sites/site/maintenance/deploy',r=>{deploy++;assert.deepEqual(r.request().postDataJSON(),{});return r.fulfill({json:{ok:true}})});
 await page.getByRole('button',{name:'Deploy page',exact:true}).click();await page.getByRole('status').filter({hasText:'Maintenance page published.'}).waitFor();assert.equal(deploy,1);
 let enabled;await page.route('**/api/sites/site/maintenance',r=>{enabled=r.request().postDataJSON();return r.fulfill({json:{ok:true}})});
 await page.getByRole('button',{name:'Enable',exact:true}).click();assert.equal(enabled,undefined,'Enable still needs confirmation');
 await page.getByRole('button',{name:'Confirm change',exact:true}).click();await page.getByRole('status').filter({hasText:'Maintenance change requested.'}).waitFor();assert.deepEqual(enabled,{enabled:true});
 await page.waitForFunction(()=>!document.querySelector('.nc-toast'));
 for(const theme of ['light']){if(theme==='dark')await page.getByRole('button',{name:'Switch to dark theme',exact:true}).click();
  for(const [width,height,suffix]of [[1440,1000,''],[390,844,'-mobile']]){await page.setViewportSize({width,height});await page.evaluate(()=>scrollTo(0,0));await page.screenshot({path:'docs/design/full-site-implemented/maintenance-'+theme+suffix+'.png',fullPage:true});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)}
 }
 const font='data:font/woff2;base64,'+(await readFile('public/fonts/Roboto-Latin.woff2')).toString('base64');
 const pictures=JSON.parse(await readFile('tests/fixtures/maintenance-logos.json','utf8')),logo='data:image/webp;base64,'+pictures.webpAlpha,contact={email:'hello@example.com',phone:'+1 555 0100',statusUrl:'https://status.example.com'};
 const visitor=await (await browser.newContext({reducedMotion:'reduce'})).newPage();visitor.on('pageerror',e=>errors.push(e.message));
 const show=async(design,options={})=>{await visitor.setContent(renderMaintenancePage({...maintenanceDefaults,...design},{interactive:false,font,logo,...options}));await visitor.evaluate(()=>document.fonts.ready)};
 const fits=async label=>assert.equal(await visitor.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'Visitor page fits: '+label);
 const loneWord=()=>visitor.evaluate(()=>{
  const lines=[];
  for(const box of document.querySelectorAll('h1,.message>span')){
   const text=document.createTreeWalker(box,NodeFilter.SHOW_TEXT).nextNode(),words=[...text.data.matchAll(/\S+/g)].map(word=>{const range=document.createRange();range.setStart(text,word.index);range.setEnd(text,word.index+word[0].length);return {top:Math.round(range.getBoundingClientRect().top),width:range.getBoundingClientRect().width,text:word[0]}});
   const last=words.filter(word=>word.top===words.at(-1).top),before=words[words.length-2];
   if(words.length>3&&last.length===1&&before.top!==last[0].top&&before.width+last[0].width<box.getBoundingClientRect().width*.8)lines.push(last[0].text);
  }
  return lines;
 });
 const texts={en:{...maintenanceDefaultText.en,businessName:'Harbor Lane Bakery'},he:{...maintenanceDefaultText.he,businessName:'מאפיית הנמל'}};
 for(const template of MAINTENANCE_THEMES)for(const mode of ['light','dark'])for(const language of ['en','he'])for(const plain of [false,true])for(const [width,height]of [[1280,800],[768,1024],[390,844],[320,640]]){
  const label=[template,mode,language,plain?'plain':'full',width].join(' ');
  await visitor.setViewportSize({width,height});await show({...texts[language],template,mode,...(plain?{businessName:''}:{...contact,logo:'a'.repeat(64)})});
  await fits(label);assert.deepEqual(await loneWord(),[],'No single word on the last line: '+label);
  const place=await visitor.evaluate(()=>{const box=name=>document.querySelector(name)?.getBoundingClientRect().toJSON();const thanks=document.querySelector('.last').getBoundingClientRect(),link=box('.powered');return {contact:box('.contact'),thanks:thanks.top,link,width:innerWidth,picture:document.querySelector('.logo img')?.naturalWidth}});
  if(width===1280||width===390)assert.deepEqual((await new AxeBuilder({page:visitor}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze()).violations.map(found=>found.id+' '+found.nodes[0].target),[],label);
  if(!plain){assert.ok(place.picture>0,'The logo shows: '+label);assert.ok(place.thanks-place.contact.bottom>=8,'The last line keeps away from the contact details: '+label)}
  if(width===1280&&language==='he'&&!['centered','minimal'].includes(template))assert.ok(place.link.left<place.width/3,'Powered by DockNest is at the far left in Hebrew: '+label);
 }
 const unusual={
  title:{title:'We are moving the whole shop, the kitchen and the booking system to a new home this weekend, and everything will be back online on Monday at nine'},
  word:{title:'Donaudampfschifffahrtselektrizitaetenhauptbetriebswerkbauunterbeamtengesellschaft',message:'x'.repeat(1000)},
  message:{message:'Orders placed before noon are safe and ship today. '.repeat(25).slice(0,1000),businessName:'Harbor Lane Bakery and Family Coffee House of the Old Northern Fishing Port 1928'},
  emoji:{title:'Back soon 👩‍💻',message:'Fresh bread at 7 🥐\nSee you 👨‍👩‍👧‍👦',businessName:'Bakery 🥖'},
  mixed:{title:'האתר Example Shop בתחזוקה',message:'אנחנו משדרגים.\nWe are upgrading. Back at 16:00.'},
  contact:{email:'a.very.long.address.for.the.whole.front.desk.team@reservations.harbor.example.com',statusUrl:'https://status.example.com/harbor-lane-bakery/incidents/2026/december/upgrade'},
 };
 for(const template of MAINTENANCE_THEMES)for(const [name,design]of Object.entries(unusual))for(const width of [1280,320]){await visitor.setViewportSize({width,height:700});await show({...contact,logo:'a'.repeat(64),...design,template});await fits([template,name,width].join(' '));if(name==='title'||name==='message')assert.deepEqual(await loneWord(),[],template+' '+name+' '+width)}
 for(const template of MAINTENANCE_THEMES)for(const [mode,width,height]of [['light',1440,900],['dark',390,844]]){await visitor.setViewportSize({width,height});await show({...texts.en,...contact,template,mode});await visitor.screenshot({path:'docs/design/maintenance-system/visitor-'+template+'-'+mode+'.png',fullPage:true})}
 const pictureData=await visitor.evaluate(()=>{const canvas=document.createElement('canvas'),draw=canvas.getContext('2d');canvas.width=640;canvas.height=400;for(let at=0;at<1000;at++){draw.fillStyle='hsl('+at*47%360+' 90% '+at*31%100+'%)';draw.fillRect(at%40*16,Math.floor(at/40)*16,16,16)}return canvas.toDataURL('image/jpeg',.8)});
 const backgrounds=[{type:'plain'},{type:'color',color:'accent'},{type:'color',color:'#FFFF00'},...BACKGROUND_CHOICES.direction.map(direction=>({type:'gradient',from:'#FF0000',to:'#00FF00',direction})),...BACKGROUND_CHOICES.shade.map(shade=>({type:'picture',focus:'center',shade,strength:60}))],turn=(list,at)=>list[at%list.length];
 const looks=LOOK_CHOICES.layout.flatMap((layout,row)=>LOOK_CHOICES.card.map((card,column)=>{const at=row*3+column;return {layout,card,width:turn(LOOK_CHOICES.width,at+row),corners:turn(LOOK_CHOICES.corners,at+row),font:turn(LOOK_CHOICES.font,at),size:turn(LOOK_CHOICES.size,at+column),button:turn(LOOK_CHOICES.button,at+row),background:turn(backgrounds,at),blocks:(at%2?MAINTENANCE_BLOCKS.toReversed():MAINTENANCE_BLOCKS).map(id=>({id,shown:true}))}}));
 const showLook=(look,design)=>show({...contact,logo:'a'.repeat(64),...design},{look,...(look.background.type==='picture'?{picture:'b'.repeat(64),pictureData}:{})});
 for(const look of [...looks,...MAINTENANCE_THEMES.map(startingLook)])for(const [mode,language]of [['light','en'],['dark','he']])for(const [width,height]of [[1280,800],[768,1024],[390,844],[320,640]]){
  const label=['own look',JSON.stringify(look),mode,language,width].join(' ');
  await visitor.setViewportSize({width,height});await showLook(look,{...texts[language],mode});await fits(label);assert.deepEqual(await loneWord(),[],'No single word on the last line: '+label);
  if(width===1280||width===390)assert.deepEqual((await new AxeBuilder({page:visitor}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze()).violations.map(found=>found.id+' '+found.nodes[0].target),[],label);
  assert.equal(await visitor.evaluate(()=>getComputedStyle(document.body).backgroundImage.includes('url(')),look.background.type==='picture',label);
  const boxes=await visitor.evaluate(()=>[...document.querySelectorAll('.copy>*,.columns>.picture,.last')].map(part=>part.getBoundingClientRect()).map(({left,top,right,bottom})=>({left,top,right,bottom})));
  for(const [at,one]of boxes.entries())for(const other of boxes.slice(at+1))assert.ok(one.right<=other.left+1||other.right<=one.left+1||one.bottom<=other.top+1||other.bottom<=one.top+1,'Nothing covers anything: '+label);
 }
 for(const look of looks)for(const [name,design]of Object.entries(unusual))for(const width of [1280,320]){await visitor.setViewportSize({width,height:700});await showLook(look,design);await fits([JSON.stringify(look),name,width].join(' '))}
 await show({mode:'auto'});const background=()=>visitor.evaluate(()=>getComputedStyle(document.body).backgroundColor),day=await background();await visitor.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});assert.notEqual(await background(),day,'Match device follows the visitor');
 await visitor.emulateMedia({colorScheme:'light',reducedMotion:'no-preference'});await show({template:'split'});
 const moving=visitor.locator('.picture .moving').first();assert.notEqual(await moving.evaluate(el=>getComputedStyle(el).animationName),'none');
 await visitor.emulateMedia({reducedMotion:'reduce'});assert.equal(await moving.evaluate(el=>getComputedStyle(el).animationName),'none');
 const pixels=(type,bytes)=>visitor.evaluate(async([type,data])=>{
  const image=await createImageBitmap(new Blob([Uint8Array.from(atob(data),letter=>letter.charCodeAt(0))],{type}),{colorSpaceConversion:'none',premultiplyAlpha:'none'}),canvas=new OffscreenCanvas(image.width,image.height),context=canvas.getContext('2d');
  context.drawImage(image,0,0);const hash=await crypto.subtle.digest('SHA-256',context.getImageData(0,0,image.width,image.height).data);return [image.width,image.height,...new Uint8Array(hash)].join();
 },[type,bytes.toString('base64')]);
 const site=createServer((request,response)=>{answers.push(request.method);const down=answers.filter(method=>method==='HEAD').length<2;response.writeHead(down?503:200,{'content-type':'text/html','cache-control':'no-store',...(answers.block?{'content-security-policy':"img-src 'self'"}:{})});response.end(request.method==='HEAD'?'':down?renderMaintenancePage({...maintenanceDefaults,businessName:'Harbor Lane Bakery',logo:'a'.repeat(64)},{font,logo}):'<h1>The shop is open</h1>')}),answers=[];
 await new Promise(done=>site.listen(0,'127.0.0.1',done));
 try{
  const address='http://127.0.0.1:'+site.address().port+'/cart?step=2#pay';
  await visitor.goto(address,{waitUntil:'load'}).catch(()=>{});
  for(const name of ['jpeg','jpegMetadata','jpegProgressive','jpegGray','webpLossy','webpLossless','webpAlpha','webpMetadata']){const bytes=Buffer.from(pictures[name],'base64'),clean=cleanLogo(bytes);assert.equal(await pixels(clean.type,clean.bytes),await pixels(clean.type,bytes),'Cleaning keeps every pixel: '+name)}
  const requests=[];visitor.on('request',request=>requests.push(request.url()));
  answers.length=0;answers.block=true;await visitor.clock.install();await visitor.goto('about:blank');await visitor.goto(address);
  await visitor.getByText('Harbor Lane Bakery').waitFor();assert.equal(await visitor.locator('.logo img').evaluate(image=>image.naturalWidth),0,'A website rule that blocks the logo leaves the name');
  await visitor.clock.runFor(20000);await visitor.waitForTimeout(200);assert.equal(await visitor.getByRole('heading',{name:maintenanceDefaults.title}).count(),1,'The page stays while the app is down');
  await visitor.clock.runFor(20000);await visitor.getByRole('heading',{name:'The shop is open'}).waitFor();assert.equal(visitor.url(),address,'The visitor stays at the same address');
  assert.deepEqual(answers.filter(method=>!['GET','HEAD'].includes(method)),[]);assert.ok(requests.filter(url=>!url.startsWith('data:')&&url!=='about:blank').every(url=>url.startsWith('http://127.0.0.1:')),'The page asks no other server');
 }finally{await new Promise(done=>{site.close(done);site.closeAllConnections()})}
 for(const hash of ['','#','#x'])for(const way of ['check','button'])for(const answer of [200,204]){
  const seen=[],label=['form',hash,way,answer].join(' ');let down=true;
  const shop=createServer((request,response)=>{
   if(request.url==='/form')return response.setHeader('content-type','text/html').end(`<form method="post" action="/pay${hash}"><button>Pay</button></form>`);
   if(request.url!=='/pay')return response.writeHead(404).end();
   seen.push(request.method);response.writeHead(down?503:answer,{'content-type':'text/html','cache-control':'no-store'});response.end(request.method==='HEAD'||(!down&&answer===204)?'':down?renderMaintenancePage(maintenanceDefaults):'<h1>The shop is open</h1>');
  });
  await new Promise(done=>shop.listen(0,'127.0.0.1',done));
  const tab=await (await browser.newContext()).newPage(),base='http://127.0.0.1:'+shop.address().port;
  try{
   await tab.addInitScript(()=>{window.setInterval=work=>{window.checkNow=work}});await tab.goto(base+'/form');await tab.getByRole('button',{name:'Pay'}).click();await tab.getByRole('heading',{name:maintenanceDefaults.title}).waitFor();assert.deepEqual(seen,['POST'],label);
   down=false;if(way==='button')await tab.getByRole('button',{name:'Try again'}).click();else await tab.evaluate(()=>{setTimeout(window.checkNow,0)});
   if(answer===200)await tab.getByRole('heading',{name:'The shop is open'}).waitFor();else{for(let wait=0;wait<50&&!seen.includes('GET')&&seen.filter(method=>method==='POST').length<2;wait++)await tab.waitForTimeout(100);await tab.waitForTimeout(300)}
   assert.equal(seen.includes('HEAD'),way==='check',label);assert.deepEqual(seen.filter(method=>method!=='HEAD'),['POST','GET'],'A form is never sent twice: '+label);assert.equal(tab.url(),base+'/pay'+hash,'The visitor is at the right address: '+label);
  }finally{await tab.context().close();shop.closeAllConnections();await new Promise(done=>shop.close(done))}
 }
 assert.deepEqual(errors,[]);
 console.log('Maintenance studio passed: real desktop/phone canvas, live copy, draft preservation, reset, persisted layout/theme/type, eight visitor designs in light and dark, designs of your own on every kind of background, English and Hebrew at four widths, unusual texts, unchanged logo pixels, automatic reload, forms never sent twice, existing deployment and confirmation requests.');
}finally{await browser.close()}
