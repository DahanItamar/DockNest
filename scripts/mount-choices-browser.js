import {chromium} from '@playwright/test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';

const browser=await chromium.launch({channel:process.env.TEST_BROWSER_CHANNEL||'chrome',headless:true});
const SHOTS='data/mount-choices-verification',ROOT='/var/lib/docker-backup-manager/external-restore';
const places=(container,destination)=>[{container,destination,readOnly:false}];
const folder=(source,container,destination,extra={})=>{const filesystem=extra.filesystem||'ext4';return {source,type:'bind',destinations:places(container,destination),filesystem,network:false,choice:'include',suggestedChoice:'include',canInclude:true,canExclude:true,reason:null,excludedInside:[],changed:null,confirm:{filesystem,destinations:[{container,destination}]},...extra};};
const config=folder('/opt/gallery/config','gallery-web','/config');
const media=folder('/mnt/demo/media','gallery-web','/media',{filesystem:'nfs4',network:true,choice:null,suggestedChoice:'external',canInclude:false});
const cache=folder('/opt/gallery/cache','gallery-web','/cache',{suggestedChoice:'temporary'});
const data=folder('/opt/gallery/db','gallery-db','/var/lib/postgresql/data',{canExclude:false,reason:'Used by a database, required'});
const all=[config,media,cache,data];
const entry=(item,mode,reason)=>({source:item.source,path:item.source,reason,mode,confirmed:item.confirm});
const child={source:config.source,path:config.source+'/thumbs',reason:'Made again by the app'};
const stored=[entry(media,'external','Kept on the media server'),child];
const galleryConfig=extra=>({kind:'docker',containers:['gallery-web','gallery-db'],composeFiles:['/srv/gallery/compose.yml'],configFiles:[],domains:['gallery.example.org'],healthUrl:'http://127.0.0.1:3200/',stagingRoot:'/var/lib/docknest',deliveryMode:'staged',...extra});
const gallery=extra=>({id:'gallery',serverId:'host',name:'Demo Gallery',config:galleryConfig(extra)});
const iso=new Date(Date.now()-90*60000).toISOString();
const manifest={containers:[{id:'a',name:'/gallery-web',image:'demo/gallery',mounts:[{type:'bind',destination:'/media'}]}],excludedPaths:[stored[0],entry(cache,'temporary','Made again by the app'),{...child,requiredForRestore:true},null,{path:7}]};
const backup={id:'demo-recovery-1',siteId:'gallery',capturedAt:iso,createdAt:iso,verified:true,size:671e6,checksum:'7a1c'.repeat(16),manifest};
const plain={...backup,id:'demo-recovery-2',manifest:{containers:manifest.containers}};

async function open({sites=[],backups=[],folders=()=>({folders:all}),planFor,readiness,width=1280,theme='light'}={}){
 const page=await browser.newPage({viewport:{width,height:width<500?844:900},reducedMotion:'reduce'}),context={page,errors:[],saved:[],folderRequests:[],plans:[]};
 page.on('pageerror',error=>context.errors.push(error.message));
 await page.addInitScript(theme=>{localStorage.setItem('docknest-theme',theme);localStorage.setItem('docknest-theme:user:admin',theme);},theme);
 const state={servers:[{id:'host',name:'Content host'}],sites,policies:[],jobs:[],audit:[],backups,storage:{used:0,total:1e12}};
 const docker=['gallery-web','gallery-db'].map(name=>({name,image:name,state:'running',labels:{'com.docker.compose.project':'gallery'},backupConfiguration:{composeFiles:['/srv/gallery/compose.yml'],configFiles:[]},webHints:{healthUrls:['http://127.0.0.1:3200/'],domains:['gallery.example.org']}}));
 await page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url()),name=url.pathname.replace(/^\/api\//,''),json=(body,status=200)=>route.fulfill({status,json:body});
  if(name==='auth/status')return json({authenticated:true,csrfToken:'fixture',user:{id:'admin',name:'Reviewer',role:'admin'},serverTime:Date.now(),idleExpiresAt:Date.now()+1800000,absoluteExpiresAt:Date.now()+28800000});
  if(name==='auth/activity'||name==='updates/progress')return json({});
  if(name==='state')return json(state);
  if(name==='servers/host/discover')return json({containers:docker,staticSites:[]});
  if(name==='servers/host/folders'){context.folderRequests.push(url.search);const answer=await folders(url.searchParams,context.folderRequests.length);return json(answer,answer.error?500:200);}
  if(name==='sites'&&request.method()==='POST'){const body=request.postDataJSON();context.saved.push(body);return json({id:'gallery',...body});}
  if(name==='sites/gallery'&&request.method()==='PATCH'){const body=request.postDataJSON();context.saved.push(body);state.sites=[{id:'gallery',...body}];return json(state.sites[0]);}
  if(name==='sites/gallery/readiness')return json(readiness);
  if(name.endsWith('/restore-plan')){const body=request.postDataJSON();context.plans.push(body);return json({plan:planFor(body,name)});}
  return json({error:'not mocked'},404);
 });
 await page.goto(process.env.TEST_BASE_URL||'http://127.0.0.1:5176');
 context.dialog=page.getByRole('dialog');
 context.go=async route=>{if(width<900)await page.getByRole('button',{name:/menu|navigation/i}).first().click();await page.getByRole('navigation').getByRole('button',{name:route,exact:true}).click();};
 context.button=name=>context.dialog.getByRole('button',{name,exact:true});
 context.choice=source=>context.dialog.getByLabel('Backup choice for '+source,{exact:true});
 context.shot=async name=>{assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,name+' page width');assert.equal(await page.evaluate(()=>[...document.querySelectorAll('dialog')].every(dialog=>dialog.scrollWidth<=dialog.clientWidth+1)),true,name+' dialog width');await page.screenshot({path:`${SHOTS}/${name}-${width}-${theme}.png`});};
 context.done=async()=>{assert.deepEqual(context.errors,[]);await page.close();};
 return context;
}
const startAdd=async c=>{await c.go('Apps & Schedules');await c.page.getByRole('button',{name:'Add app',exact:true}).click();await c.button('Select app gallery').click();await c.button('Continue').click();};
const startEdit=async c=>{await c.go('Apps & Schedules');await c.page.getByRole('button',{name:/^Edit configuration for/}).click();};
const toReview=async c=>{for(let at=0;at<3&&!await c.dialog.getByRole('heading',{name:'Review your app'}).count();at++)await c.button('Continue').click();await c.dialog.getByRole('heading',{name:'Review your app'}).waitFor();};
const confirmReview=async c=>{for(const name of [/reviewed external dependencies/,/normal stop/,/No containers or processes outside/])await c.dialog.getByRole('checkbox',{name}).check();};
const save=async(c,label)=>{await confirmReview(c);await c.button(label).click();await c.dialog.waitFor({state:'hidden'});return c.saved.at(-1).config;};
const values=select=>select.locator('option').evaluateAll(options=>options.map(option=>option.value));
const centre=locator=>locator.evaluate(node=>node.scrollIntoView({block:'center'}));

try{
 await mkdir(SHOTS,{recursive:true});

 let c=await open();await startAdd(c);
 await c.choice(media.source).waitFor();
 assert.equal(await c.choice(media.source).inputValue(),'');
 assert.deepEqual(await values(c.choice(media.source)),['','external','temporary']);
 assert.equal(await c.choice(cache.source).inputValue(),'include','a suggestion is not applied by itself');
 assert.equal(await c.choice(data.source).count(),0);await c.dialog.getByText('Used by a database, required',{exact:true}).waitFor();
 assert.doesNotMatch(c.folderRequests.at(-1),/siteId/);
 await centre(c.dialog.getByRole('heading',{name:'Folders'}));await c.shot('01-folders-suggested');
 await c.page.setViewportSize({width:390,height:844});await centre(c.choice(media.source));await c.page.screenshot({path:SHOTS+'/01-folders-suggested-390-light.png'});await centre(c.button('Use external storage'));await c.page.screenshot({path:SHOTS+'/01-folders-warning-390-light.png'});await c.page.setViewportSize({width:1280,height:900});
 await c.button('Use external storage').click();await c.choice(cache.source).selectOption('temporary');
 await centre(c.dialog.getByRole('heading',{name:'Folders'}));await c.shot('02-folders-confirmed');
 await toReview(c);
 await c.dialog.getByText('Left out of backups',{exact:true}).waitFor();
 assert.deepEqual(await c.dialog.locator('.hint li').allTextContents(),[media.source+': External storage',cache.source+': Temporary data']);
 let sent=await save(c,'Add app');
 assert.deepEqual(sent.mountExclusions,[entry(media,'external','Kept on its own storage'),entry(cache,'temporary','Made again by the app')]);
 assert.equal(sent.mountExclusionsConfirmed,true);await c.done();

 c=await open();await startAdd(c);await c.choice(media.source).waitFor();await toReview(c);
 assert.deepEqual(await c.dialog.locator('.hint li').allTextContents(),[media.source+': Not chosen yet']);
 sent=await save(c,'Add app');assert.equal(sent.mountExclusions,undefined);assert.equal(sent.mountExclusionsConfirmed,undefined);await c.done();

 const listed=[{...config,excludedInside:[child.path]},{...media,choice:'external'},cache,data];
 for(const confirmed of [true,false]){
  c=await open({sites:[gallery({mountExclusions:stored,mountExclusionsConfirmed:confirmed})],folders:()=>({folders:listed})});await startEdit(c);
  await c.choice(media.source).waitFor();assert.equal(await c.choice(media.source).inputValue(),'external');
  assert.match(c.folderRequests.at(-1),/siteId=gallery/);
  assert.equal(await c.choice(config.source).inputValue(),'include','a folder with parts left out stays included until the person picks');
  await toReview(c);sent=await save(c,'Save configuration');
  assert.deepEqual(sent.mountExclusions,stored);assert.equal(sent.mountExclusionsConfirmed,confirmed);await c.done();
 }

 c=await open({sites:[gallery({mountExclusions:[child],mountExclusionsConfirmed:false})],folders:()=>({folders:[{...config,excludedInside:[child.path]},media]})});await startEdit(c);
 await c.dialog.getByText('Parts inside are left out',{exact:true}).waitFor();await c.choice(media.source).selectOption('external');await toReview(c);
 const parts=c.dialog.getByRole('checkbox',{name:/The parts inside folders in this list/});await parts.waitFor();assert.equal(await parts.isChecked(),false);
 await confirmReview(c);await c.button('Save configuration').click();assert.equal(c.saved.length,0,'older parts need a confirmation of their own');
 await parts.check();await c.button('Save configuration').click();await c.dialog.waitFor({state:'hidden'});
 assert.deepEqual([c.saved[0].config.mountExclusions,c.saved[0].config.mountExclusionsConfirmed],[[child,entry(media,'external','Kept on its own storage')],true]);await c.done();

 c=await open({sites:[gallery({mountExclusions:[child],mountExclusionsConfirmed:false})],folders:()=>({folders:[{...config,excludedInside:[child.path]},cache]})});await startEdit(c);
 await c.choice(config.source).selectOption('external');await c.dialog.getByText('Replaces the parts left out inside',{exact:true}).waitFor();await c.shot('02-folders-replace');
 await toReview(c);assert.equal(await c.dialog.getByRole('checkbox',{name:/The parts inside folders in this list/}).count(),0);
 sent=await save(c,'Save configuration');assert.deepEqual([sent.mountExclusions,sent.mountExclusionsConfirmed],[[entry(config,'external','Kept on its own storage')],true]);await c.done();

 const moved={...media,filesystem:'cifs',choice:'external',confirm:{filesystem:'cifs',destinations:media.confirm.destinations},changed:'The folder /mnt/demo/media changed after you chose External storage for it.'};
 for(const again of [false,true]){
  c=await open({sites:[gallery({mountExclusions:[stored[0]],mountExclusionsConfirmed:true})],folders:()=>({folders:[config,moved]})});await startEdit(c);
  await c.choice(media.source).waitFor();assert.equal(await c.choice(media.source).inputValue(),'');
  await c.dialog.getByText('Choose this folder again',{exact:true}).waitFor();
  if(again){await c.button('Keep external storage').click();assert.equal(await c.choice(media.source).inputValue(),'external');}
  await toReview(c);sent=await save(c,'Save configuration');
  assert.deepEqual(sent.mountExclusions,[again?{...stored[0],confirmed:moved.confirm}:stored[0]]);await c.done();
 }

 let failing=true;
 c=await open({sites:[gallery({mountExclusions:stored,mountExclusionsConfirmed:true})],folders:()=>failing?{error:'The server did not answer.'}:{folders:listed}});await startEdit(c);
 await c.dialog.getByText('Folders could not be loaded',{exact:true}).waitFor();await c.dialog.getByText('Saved choices are kept.').waitFor();
 assert.equal(await c.dialog.locator('table').count(),0);
 await toReview(c);sent=await save(c,'Save configuration');assert.deepEqual(sent.mountExclusions,stored);
 await c.page.getByRole('button',{name:/^Edit configuration for/}).click();await c.button('Retry folders').waitFor();failing=false;await c.button('Retry folders').click();
 assert.equal(await c.choice(media.source).inputValue(),'external');await c.done();

 c=await open({folders:()=>({folders:[]})});await startAdd(c);await c.dialog.getByLabel('Application health URL').waitFor();
 await c.dialog.getByRole('heading',{name:'Folders'}).waitFor({state:'detached'});assert.equal(await c.dialog.locator('table').count(),0);await c.done();

 let release;const held=new Promise(resolve=>{release=resolve;});
 c=await open({folders:async(query,at)=>{if(at===2){await held;return {folders:[folder('/opt/gallery/stale','gallery-web','/stale')]};}return {folders:query.get('containers')==='gallery-web'?[media,cache]:all};}});
 await startAdd(c);await c.choice(cache.source).selectOption('temporary');
 const include=async checked=>{await c.button('Back').click();const review=c.dialog.getByText('Review services in gallery',{exact:true});if(!await c.dialog.getByLabel('Include gallery-db').isVisible())await review.click();await c.dialog.getByLabel('Include gallery-db').setChecked(checked);await c.button('Continue').click();};
 await include(false);await c.dialog.getByText('Loading folders…',{exact:true}).waitFor();
 await include(true);await c.choice(config.source).waitFor();
 const late=c.page.waitForResponse(response=>response.url().includes('/folders?containers=gallery-web')&&!response.url().includes('gallery-db'));release();await late;
 await c.page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,50)));
 assert.equal(await c.choice('/opt/gallery/stale').count(),0,'a late answer does not replace a newer one');
 assert.equal(await c.choice(cache.source).inputValue(),'temporary','the choice survives the reload');await c.done();

 for(const [width,theme] of [[1280,'light'],[390,'light'],[1280,'dark'],[390,'dark']]){
  const readiness={ready:false,checkedAt:iso,checks:[{name:'Containers and configuration files',ok:true,message:'Ready'},{name:'Network folders',ok:false,message:'Network folder /mnt/demo/media (nfs4) needs a choice, because DockNest does not copy it.',folders:[media.source]},{name:'Backup storage connection',ok:true,message:'Storage is reachable.'}]};
  const planFor=(body,name)=>{
   const references=body.mappings.externalReadOnly||[],attached=references[0]?.source;
   const base={serverId:'host',mode:'new-copy',mappings:body.mappings};
   if(name.includes('demo-recovery-2'))return {...base,externalFolders:[],temporaryFolders:[],blockers:[],executable:true};
   return {...base,externalFolders:[{path:media.source,filesystem:'nfs4',destinations:media.confirm.destinations,attachedFrom:attached||null,empty:!!attached}],temporaryFolders:[{path:cache.source,destinations:cache.confirm.destinations}],blockers:attached?[]:['External storage is not connected: '+media.source+'.'],executable:!!attached};
  };
  c=await open({width,theme,sites:[gallery({mountExclusions:stored,mountExclusionsConfirmed:true})],backups:[backup,plain],folders:()=>({folders:listed}),readiness,planFor});
  await startEdit(c);await c.choice(media.source).waitFor();await centre(c.dialog.getByRole('heading',{name:'Folders'}));await c.shot('02-folders-edit');
  await c.choice(media.source).focus();assert.equal(await c.choice(media.source).evaluate(node=>node===document.activeElement),true);await c.button('Cancel').click();
  await c.page.getByRole('button',{name:'More actions for Demo Gallery'}).click();await c.page.getByRole('menuitem',{name:'Check readiness'}).click();
  await c.button('Choose folders').waitFor();await c.shot('03-readiness');
  await c.button('Choose folders').click();await c.dialog.getByRole('heading',{name:'Edit app configuration'}).waitFor();await c.choice(media.source).waitFor();
  await c.page.waitForFunction(()=>{const title=document.activeElement;if(title?.id!=='mt-title')return false;const box=title.getBoundingClientRect();return document.elementFromPoint(box.left+4,box.top+box.height/2)===title;});await c.shot('03-readiness-folders');await c.button('Cancel').click();
  await c.go('Backups');await c.page.locator('.backup-group summary').click();
  await c.page.getByRole('button',{name:'Backup details demo-recovery-1'}).click();
  const section=c.dialog.locator('.dn-card',{has:c.page.getByRole('heading',{name:'Not in this backup'})});
  assert.equal(await section.locator('.dn-rec-row').count(),3);await centre(section);await c.shot('04-backup-details');await c.button('Close dialog').click();
  const restore=c.page.getByRole('button',{name:'Restore backup demo-recovery-1',exact:true});
  await restore.click();await c.button('Prepare restore plan').click();
  const field=c.dialog.getByLabel('Folder for gallery-web · /media'),go=c.button('Confirm restore');
  await field.waitFor();assert.equal(await go.isDisabled(),true);
  await c.dialog.getByText('Starts empty: gallery-web · /cache',{exact:true}).waitFor();
  assert.equal(await c.dialog.getByText('External folders',{exact:true}).count(),0);
  await centre(field);await c.shot('05-restore-reattach');
  await field.fill(ROOT+'/media');assert.equal(await go.isDisabled(),true);await field.press('Enter');
  await c.dialog.getByText('Attached storage is empty',{exact:true}).waitFor();
  assert.deepEqual(c.plans.at(-1).mappings,{externalReadOnly:[{capturedPath:media.source,source:ROOT+'/media'}]});
  assert.equal(await go.isEnabled(),true);assert.equal(await field.inputValue(),ROOT+'/media');
  await centre(field);await c.shot('05-restore-attached');
  await field.fill(ROOT+'/other');assert.equal(await go.isDisabled(),true,'an unchecked folder cannot be restored');
  await c.button('Cancel').click();
  await c.page.reload();await c.go('Backups');await c.page.locator('.backup-group summary').click();
  await c.page.getByRole('button',{name:'Restore backup demo-recovery-2',exact:true}).click();await c.button('Prepare restore plan').click();
  await c.button('Confirm restore').waitFor();assert.equal(await c.button('Confirm restore').isEnabled(),true);
  assert.equal(await c.dialog.locator('.mt-restore').count(),0);assert.equal(await c.dialog.getByText(/External folders|Temporary folders/).count(),0);
  await c.button('Cancel').click();
  await c.done();
 }
 console.log('Folder choices passed: add, undecided, unchanged edit, changed, load failure, no folders, late answer, readiness link, backup details and restore at 1280 and 390 in light and dark.');
}finally{await browser.close();}
