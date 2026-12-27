import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {launch,openMap,createMock,ids,shots,latest,dayOffset,baseSites} from './groups-notes-fixture.js';

if(shots)await mkdir(shots,{recursive:true});
const errors=[],offOrigin=[];
const picture=async(page,name)=>{if(shots)await page.screenshot({path:path.join(shots,name)})};
const openApp=async(page,id,narrow)=>{
 if(narrow){await page.locator(`button[aria-label^="Details for ${id}"]`).first().click();return page.getByRole('dialog')}
 await page.locator(`.map-site[data-site="${ids[id]}"]`).focus();await page.keyboard.press('Enter');
 const panel=page.locator('.map-panel');await panel.getByRole('heading',{name:id,exact:true}).waitFor();return panel;
};
const noOverflow=async(page,label)=>{const o=await page.evaluate(()=>({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth}));assert.ok(o.sw<=o.cw,label+': horizontal overflow')};
const seed=(mock,key,text,reviewBy)=>{mock.notes[ids[key]]={text,reviewBy,updatedAt:'2026-11-01T10:00:00.000Z'}};
const headerFlag=panel=>panel.locator('.map-problems .status',{hasText:'Needs review'}),noteFlag=panel=>panel.locator('.map-note-meta').getByText('Needs review',{exact:true});
const browser=await launch();

try{
 for(const [scheme,width,height] of [['light',1280,1100],['dark',1280,1100],['light',390,844],['dark',390,844]]){
  const narrow=width<900,L=`${scheme} ${width}`;
  const mock=createMock();
  seed(mock,'photos','Family photo library.\nAsk the person who set up the share before changing the storage.',dayOffset(-20));
  seed(mock,'shop','Runs the shop. Payment keys are in the password manager, not here.',dayOffset(90));
  const {context,page}=await openMap(browser,mock,{scheme,width,height,touch:narrow,errors,offOrigin});
  await page.locator(narrow?'.map-list':'.map-site').first().waitFor();

  if(narrow){
   assert.equal(await page.locator('.map-review-flag').count(),1,L+': one needs-review label in the list');
   assert.equal(await page.getByRole('button',{name:/^Details for photos.*Needs review/}).count(),1);
  }else{
   const flagged=page.locator(`.map-site[data-site="${ids.photos}"]`);
   assert.equal(await flagged.locator('.map-review-flag').textContent(),'Needs review');
   assert.match(await flagged.getAttribute('aria-label'),/Needs review\./);
   assert.equal(await page.locator('.map-review-flag').count(),1,L+': only the late note is flagged');
   assert.equal(await page.locator('[role="alert"]').count(),0,L+': never an alert');
  }

  let panel=await openApp(page,'photos',narrow);
  await panel.getByRole('heading',{name:'Notes'}).waitFor();
  assert.equal(await panel.locator('.map-note-text').textContent(),'Family photo library.\nAsk the person who set up the share before changing the storage.');
  await headerFlag(panel).waitFor();
  await noteFlag(panel).waitFor();
  await panel.getByText(/Review by/).waitFor();
  assert.equal(await panel.getByRole('button',{name:'Mark as reviewed'}).count(),1);
  await picture(page,`notes-panel-${width}-${scheme}.png`);
  await noOverflow(page,L+' panel');

  await panel.getByRole('button',{name:'Mark as reviewed'}).click();
  const edit=panel.locator('.map-note-edit');
  await edit.getByText('Plain text. Not for passwords; use the sealed login note.').waitFor();
  assert.equal(await edit.getByLabel('Note').inputValue(),'Family photo library.\nAsk the person who set up the share before changing the storage.');
  const date=await edit.getByLabel('Review by').inputValue();
  assert.ok(date>dayOffset(150)&&date<dayOffset(210),L+': the date moves about six months ahead: '+date);
  assert.equal(await edit.getByLabel('Review by').getAttribute('min'),dayOffset(0));assert.equal(await edit.getByLabel('Review by').getAttribute('max'),latest());
  await picture(page,`notes-edit-${width}-${scheme}.png`);

  await edit.getByRole('button',{name:'In 3 months'}).click();
  assert.ok((await edit.getByLabel('Review by').inputValue())>dayOffset(80));
  await edit.getByRole('button',{name:'No date'}).click();
  assert.equal(await edit.getByLabel('Review by').inputValue(),'');
  await edit.getByRole('button',{name:'In a year'}).click();

  const tooLong='x'.repeat(4001);
  await edit.getByLabel('Note').fill(tooLong);
  await edit.getByText('4,001 of 4,000').waitFor();
  await edit.getByText('Use up to 4,000 characters.').waitFor();
  assert.equal(await edit.getByRole('button',{name:'Save note'}).isDisabled(),true);
  await edit.getByLabel('Note').fill('Keys:\n'+'-'.repeat(5)+'BEGIN OPENSSH PRIVATE KEY'+'-'.repeat(5)+'\nabc');
  await edit.getByText('This looks like a private key. Keys do not belong in notes.').waitFor();
  assert.equal(await edit.getByRole('button',{name:'Save note'}).isDisabled(),true);
  await edit.getByLabel('Note').fill('');
  await edit.getByText('Write the note before choosing a review date.').waitFor();
  await edit.getByRole('button',{name:'No date'}).click();

  const hostile='# Title\n[click](https://example.invalid) <script>window.__xss=1</script> <img src=x onerror="window.__xss=2"> "q" \'s\' & שלום';
  assert.equal(await edit.getByLabel('Note').getAttribute('dir'),'auto',L+': the note editor follows the text direction');
  await edit.getByLabel('Note').fill(hostile);
  await edit.getByRole('button',{name:'In 6 months'}).click();
  await edit.getByRole('button',{name:'Save note'}).click();
  await panel.locator('.map-note-text').waitFor();
  assert.equal(await panel.locator('.map-note-text').textContent(),hostile);
  assert.equal(await panel.locator('.map-note-text').getAttribute('dir'),'auto',L+': the saved note follows the text direction');
  assert.equal(await panel.locator('.map-note-text a, .map-note-text img, .map-note-text script, .map-note-text h1').count(),0,L+': plain text only');
  assert.equal(await page.evaluate(()=>window.__xss),undefined);
  const sent=mock.noteWrites.at(-1);
  assert.deepEqual(Object.keys(sent.body).sort(),['expectedUpdatedAt','reviewBy','text']);
  assert.equal(sent.body.expectedUpdatedAt,'2026-11-01T10:00:00.000Z');assert.equal(sent.body.text,hostile);assert.ok(sent.body.reviewBy>dayOffset(150));
  await headerFlag(panel).waitFor({state:'detached'});
  assert.equal(await noteFlag(panel).count(),0,L+': saving a future date clears the label beside the date');
  assert.equal(await panel.getByText('Needs review',{exact:true}).count(),0,L+': and in the panel header, without a reload');
  assert.equal(await panel.getByRole('button',{name:'Mark as reviewed'}).count(),0);

  mock.failNext={status:409,json:{error:'This note was changed by someone else. Reload to see the latest.',code:'STALE'}};
  await panel.getByRole('button',{name:'Edit note'}).click();
  await panel.locator('.map-note-edit').getByLabel('Note').fill('Mine');
  await panel.getByRole('button',{name:'Save note'}).click();
  await panel.getByText('This note was changed by someone else. Cancel to see the latest version.').waitFor();
  await panel.getByRole('button',{name:'Cancel'}).click();
  assert.equal(await panel.locator('.map-note-text').textContent(),hostile,L+': Cancel shows the saved note');

  await panel.getByRole('button',{name:'Edit note'}).click();
  await panel.locator('.map-note-edit').getByLabel('Note').fill('');
  await panel.locator('.map-note-edit').getByRole('button',{name:'No date'}).click();
  await panel.getByRole('button',{name:'Save note'}).click();
  await panel.getByText('No note yet. Not for passwords; use the sealed login note.').waitFor();
  assert.equal(mock.notes[ids.photos],undefined,L+': an empty note without a date deletes it');
  await context.close();
 }

 {
  const mock=createMock();seed(mock,'photos','Ask Dana.',dayOffset(-3));
  const {context,page}=await openMap(browser,mock,{role:'operator',height:1100,errors,offOrigin});
  await page.locator('.map-site').first().waitFor();
  let panel=await openApp(page,'photos',false);
  await panel.locator('.map-note-text').waitFor();
  await headerFlag(panel).waitFor();
  await noteFlag(panel).waitFor();
  assert.equal(await panel.getByRole('button',{name:'Edit note'}).count(),0,'operators only read');
  assert.equal(await panel.getByRole('button',{name:'Mark as reviewed'}).count(),0);
  await page.keyboard.press('Escape');
  panel=await openApp(page,'wiki',false);
  await panel.getByRole('heading',{name:'wiki'}).waitFor();
  assert.equal(await panel.getByRole('heading',{name:'Notes'}).count(),0,'no empty Notes section for operators');
  assert.equal(mock.noteWrites.length,0);
  await context.close();
 }

 {
  const {context,page}=await openMap(browser,createMock(),{role:'operator',height:1100,errors,offOrigin});
  await page.locator('.map-site').first().waitFor();
  await page.evaluate(()=>{const real=window.setTimeout;window.setTimeout=(work,ms,...rest)=>real(work,ms||400,...rest)});
  const focused=()=>page.evaluate(()=>document.activeElement?.dataset?.site??null);
  await openApp(page,'photos',false);await page.keyboard.press('Escape');await page.locator('.map-panel').waitFor({state:'detached'});
  await page.waitForFunction(id=>document.activeElement?.dataset?.site===id,ids.photos);
  await openApp(page,'photos',false);await page.keyboard.press('Escape');await page.locator('.map-panel').waitFor({state:'detached'});
  await page.locator(`.map-site[data-site="${ids.wiki}"]`).focus();await page.waitForTimeout(800);
  assert.equal(await focused(),ids.wiki,'closing a panel does not take the focus away from the app you went to next');
  await context.close();
 }

 {
  const mock=createMock();
  const {context,page}=await openMap(browser,mock,{height:1100,errors,offOrigin});
  await page.locator('.map-site').first().waitFor();
  const panel=await openApp(page,'wiki',false);
  await panel.getByText('No note yet. Not for passwords; use the sealed login note.').waitFor();
  await panel.getByRole('button',{name:'Add note'}).click();
  await panel.getByLabel('Note').fill('Hello');
  await panel.getByRole('button',{name:'Save note'}).click();
  await panel.locator('.map-note-text').waitFor();
  assert.equal(await panel.locator('.map-note-meta').count(),0,'no date, no date line');
  assert.equal(mock.noteWrites.at(-1).body.reviewBy,null);
  assert.equal(mock.noteWrites.at(-1).body.expectedUpdatedAt,null);
  await context.close();
 }
 for(const [scheme,width,height] of [['light',1280,1100],['dark',1280,1100],['light',390,844],['dark',390,844]]){
  const narrow=width<900,L=`${scheme} ${width}`;
  const mock=createMock();
  const {context,page}=await openMap(browser,mock,{scheme,width,height,touch:narrow,errors,offOrigin});
  await page.locator(narrow?'.map-list':'.map-site').first().waitFor();
  const ask=page.getByRole('dialog',{name:'Discard the note changes?'}),keep=ask.getByRole('button',{name:'Keep editing'});
  const field=page.locator('.map-note-edit textarea'),text='Restore order: database first, then web.';
  const panel=await openApp(page,'wiki',narrow);
  await panel.getByRole('button',{name:'Add note'}).click();
  await field.fill(text);
  const kept=async what=>{
   await ask.waitFor({timeout:4000});
   assert.equal(await keep.evaluate(e=>e===document.activeElement),true,L+' '+what+': Keep editing has the focus');
   await page.keyboard.press('Enter');
   await ask.waitFor({state:'detached'});
   assert.equal(await field.inputValue(),text,L+' '+what+': the note is still there');
   await page.waitForFunction(()=>document.activeElement?.matches('.map-note-edit textarea'),null,{timeout:4000});
  };
  await page.keyboard.press('Escape');
  await ask.waitFor({timeout:4000});
  await picture(page,`notes-discard-${width}-${scheme}.png`);
  await noOverflow(page,L+' discard');
  await page.keyboard.press('Escape');
  await ask.waitFor({state:'detached'});
  assert.equal(await field.inputValue(),text,L+': Escape on the question keeps editing');
  await field.focus();await page.keyboard.press('Escape');await kept('Escape again');
  await (narrow?page.locator('.map-sheet-close').getByRole('button',{name:'Close'}):page.locator('.map-panel-head').getByRole('button',{name:'Close'})).click();await kept('Close');
  if(!narrow){
   await page.locator(`.map-site[data-site="${ids.photos}"]`).click();await kept('another app');
   await page.locator('[data-node="server:a"]').click();await kept('a server');
   await page.getByRole('radio',{name:'Backups',exact:true}).check({timeout:2000}).catch(()=>{});await kept('a layer');
   await page.locator(`.map-site[data-site="${ids.wiki}"]`).click();
   assert.equal(await ask.count(),0,L+': the same app asks nothing');
   assert.equal(await field.inputValue(),text);
   await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Jobs',exact:true}).click();
   await ask.waitFor({timeout:4000});
   await keep.click();
   assert.equal(await field.inputValue(),text,L+': the page stays');
   await page.locator(`.map-site[data-site="${ids.photos}"]`).click();
   await ask.getByRole('button',{name:'Discard changes'}).click();
   await page.locator('.map-panel').getByRole('heading',{name:'photos',exact:true}).waitFor();
  }else{
   await page.keyboard.press('Escape');await ask.getByRole('button',{name:'Discard changes'}).click();
   await page.getByRole('dialog').waitFor({state:'detached'});
  }
  await openApp(page,'media',narrow);
  await page.getByRole('button',{name:'Add note'}).click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  assert.equal(await ask.count(),0,L+': nothing changed, no question');
  assert.equal(await page.locator(narrow?'dialog[open]':'.map-panel').count(),0,L+': the panel closed');
  assert.equal(mock.noteWrites.length,0);
  await context.close();
 }
 {
  const mock=createMock(),{context,page}=await openMap(browser,mock,{height:1100,errors,offOrigin});
  await page.locator('.map-site').first().waitFor();
  const panel=await openApp(page,'wiki',false);
  await panel.getByRole('button',{name:/^Move to/}).click();
  await page.getByRole('dialog').getByRole('button',{name:/server-b/}).click();
  const save=page.getByRole('button',{name:'Save changes'});
  await save.waitFor();
  const nav=name=>page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name,exact:true}).click();
  const ask=page.getByRole('dialog',{name:'Leave without saving the move?'});
  await nav('Jobs');
  await ask.waitFor({timeout:4000});
  await picture(page,'move-leave.png');
  assert.equal(await ask.getByRole('button',{name:'Keep editing'}).evaluate(e=>e===document.activeElement),true);
  await page.keyboard.press('Enter');
  assert.equal(await save.count(),1,'the move is still pending');
  await nav('Map');
  assert.equal(await ask.count(),0,'staying on the Map asks nothing');
  await nav('Jobs');await ask.getByRole('button',{name:'Discard changes'}).click();
  await page.locator('.jobs-page').waitFor();
  await nav('Map');await page.locator('.map-site').first().waitFor();
  assert.equal(await save.count(),0);
  await nav('Jobs');
  await page.locator('.jobs-page').waitFor();
  await context.close();
 }
 {
  const mock=createMock(),targets={activeTargetId:'t1',targets:[{id:'t1',name:'disk-one',kind:'local',status:'connected'}]};
  const {context,page}=await openMap(browser,mock,{height:1100,errors,offOrigin,storage:targets,alerts:true});
  await page.locator('.map-site').first().waitFor();
  const panel=await openApp(page,'wiki',false);
  await panel.getByRole('button',{name:/^Move to/}).click();
  await page.getByRole('dialog').getByRole('button',{name:/server-b/}).click();
  const save=page.getByRole('button',{name:'Save changes'});await save.waitFor();
  const ask=page.getByRole('dialog',{name:'Leave without saving the move?'}),side=page.locator('.map-panel');
  const stays=async what=>{
   await ask.waitFor({timeout:4000}).catch(()=>assert.fail(what+': no question about the pending move'));
   await ask.getByRole('button',{name:'Keep editing'}).click();
   assert.equal(await save.count(),1,what+': the move is still pending');
  };
  await page.locator('[data-node="server:a"]').click();
  await side.getByRole('button',{name:'Open server'}).click();await stays('Open server');
  await openApp(page,'media',false);
  await side.getByRole('button',{name:'Open app'}).click();await stays('Open app');
  await page.locator('[data-node="storage:t1"]').count()||await page.getByRole('radio',{name:'Backups',exact:true}).check();
  await page.locator('[data-node="storage:t1"]').click();
  await side.getByRole('button',{name:'Open storage'}).click();await stays('Open storage');
  await side.getByRole('button',{name:'Close'}).click();
  await page.getByRole('button',{name:'Add to the map'}).click();
  await side.getByRole('button',{name:/^Backup storage/}).click();await stays('Add storage');
  if(!await side.count())await page.getByRole('button',{name:'Add to the map'}).click();
  await side.getByRole('button',{name:/^Connections/}).click();await stays('Connections');
  await page.getByRole('button',{name:'Sign out'}).click();await stays('sign out');
  await page.evaluate(()=>{location.hash='#/update-center'});await stays('update center link');
  assert.equal(await page.evaluate(()=>location.hash),'');
  const asked=[];page.on('dialog',d=>{asked.push(d.type());d.dismiss()});
  await page.reload({timeout:1500}).catch(()=>{});
  assert.deepEqual(asked,['beforeunload'],'reload asks while the move is pending');
  await page.getByRole('button',{name:'Cancel',exact:true}).click();
  await page.reload();await page.locator('.berry-sidebar').waitFor();
  assert.deepEqual(asked,['beforeunload'],'nothing unsaved, no question on reload');
  await context.close();
 }
 {
  const mock=createMock(),{context,page}=await openMap(browser,mock,{height:1100,errors,offOrigin});
  await page.locator('.map-site').first().waitFor();
  const panel=await openApp(page,'wiki',false),field=page.locator('.map-note-edit textarea'),text='Restore order: database first, then web.';
  await panel.getByRole('button',{name:'Add note'}).click();await field.fill(text);
  const ask=page.getByRole('dialog',{name:'Discard the note changes?'});
  const stays=async what=>{
   await ask.waitFor({timeout:6000}).catch(()=>assert.fail(what+': no question about the note'));
   await ask.getByRole('button',{name:'Keep editing'}).click();
   assert.equal(await field.inputValue(),text,what+': the note is still there');
  };
  await page.setViewportSize({width:600,height:900});await field.waitFor({timeout:5000});
  assert.equal(await field.inputValue(),text,'the note survives a narrow window');
  await page.setViewportSize({width:1280,height:1100});await field.waitFor({timeout:5000});
  assert.equal(await field.inputValue(),text,'and the way back');
  mock.state={sites:[]};await field.waitFor({state:'detached',timeout:9000});
  mock.state=null;await field.waitFor({timeout:9000}).catch(()=>assert.fail('the note is lost when the app is missing from one refresh'));
  assert.equal(await field.inputValue(),text);
  const asked=[];page.on('dialog',d=>{asked.push(d.type());d.dismiss()});
  await page.goBack({timeout:1500}).catch(()=>{});
  assert.deepEqual(asked,['beforeunload'],'the back button asks while the note is unsaved');
  await field.click();
  await page.reload({timeout:1500}).catch(()=>{});
  assert.deepEqual(asked,['beforeunload','beforeunload'],'so does reload');
  await page.getByRole('button',{name:'Sign out'}).click();await stays('sign out');
  await page.evaluate(()=>{location.hash='#/update-center'});await stays('update center link');
  mock.state={notifications:{unread:0,recent:[]}};await page.waitForTimeout(5600);
  mock.state={notifications:{unread:6,recent:[1,2,3,4,5,6].map(i=>({id:'n'+i,severity:'error',title:'Backup failed '+i,body:'x',createdAt:new Date().toISOString(),link:null}))}};
  await page.locator('.nc-more').click({timeout:9000});await stays('the +N more button');
  assert.equal(mock.noteWrites.length,0);
  await context.close();
 }
 {
  const mock=createMock(),{context,page}=await openMap(browser,mock,{height:1100,errors,offOrigin});
  await page.route('**/api/sites/*/note',async route=>{if(route.request().method()!=='GET')await new Promise(resolve=>setTimeout(resolve,900));await route.fallback()});
  await page.locator('.map-site').first().waitFor();
  const panel=await openApp(page,'wiki',false),ask=page.getByRole('dialog',{name:'Discard the note changes?'});
  await panel.getByRole('button',{name:'Add note'}).click();await page.locator('.map-note-edit textarea').fill('Saved while asked');
  await page.getByRole('button',{name:'Save note'}).click();
  await page.locator('.map-panel-head').getByRole('button',{name:'Close'}).click();
  await ask.waitFor({timeout:4000});
  await page.locator('.map-panel .map-note-text').waitFor({timeout:5000});
  await ask.waitFor({state:'detached',timeout:3000}).catch(()=>assert.fail('the question stays after the note was saved'));
  assert.equal(await page.locator('.map-panel').count(),1);
  await context.close();
 }
 for(const [scheme,width,height] of [['light',1280,1100],['dark',390,844]]){
  const narrow=width<900,mock=createMock(),{context,page}=await openMap(browser,mock,{scheme,width,height,touch:narrow,errors,offOrigin});
  await page.locator(narrow?'.map-list':'.map-site').first().waitFor();
  await openApp(page,'wiki',narrow);await page.getByRole('button',{name:'Add note'}).click();
  const text='Line one of the note.\n<b>not markup</b> שלום';
  await page.locator('.map-note-edit textarea').fill(text);
  mock.state={sites:baseSites().filter(s=>s.id!==ids.wiki)};
  await page.locator('.map-note-edit').waitFor({state:'detached',timeout:9000});
  await page.evaluate(()=>{location.hash='#/update-center'});
  const ask=page.getByRole('dialog',{name:'Discard the note changes?'});await ask.waitFor();
  const copy=ask.getByRole('textbox',{name:'Your note'});
  assert.equal(await copy.count(),1,'the text of a note whose app is gone can be copied');
  assert.equal(await copy.inputValue(),text);
  assert.equal(await copy.getAttribute('readonly'),'');
  assert.equal(await ask.getByRole('button',{name:'Keep editing'}).evaluate(e=>e===document.activeElement),true);
  await picture(page,`note-app-gone-${width}-${scheme}.png`);
  await noOverflow(page,'gone app '+width);
  await context.close();
 }
 for(const clean of [false,true]){
  const mock=createMock(),{context,page}=await openMap(browser,mock,{width:390,height:844,touch:true,errors,offOrigin});
  await page.locator('.map-list').waitFor();
  const field=page.locator('.map-note-edit textarea');
  await openApp(page,'wiki',true);await page.getByRole('button',{name:'Add note'}).click();
  if(!clean)await field.fill('Draft');
  for(let i=0;i<6;i++){await page.keyboard.press('Escape');await page.waitForTimeout(150)}
  assert.equal(await page.locator('dialog.map-dialog').count(),await page.locator('dialog.map-dialog[open]').count(),'no dialog is left closed but kept');
  if(clean)await openApp(page,'photos',true);
  else{
   const ask=page.getByRole('dialog',{name:'Discard the note changes?'});
   if(await ask.count())await ask.getByRole('button',{name:'Keep editing'}).click();
   assert.equal(await field.isVisible(),true,'the panel is still open with the note');
   assert.equal(await field.inputValue(),'Draft');
  }
  await context.close();
 }
 for(const [width,state] of [[1280,'idle'],[390,'idle'],[1280,'succeeded'],[1280,'rolled_back'],[1280,'link'],[1280,'not_changed']]){
  const narrow=width<900,mock=createMock(),{context,page}=await openMap(browser,mock,{width,height:900,touch:narrow,errors,offOrigin});
  let progress={active:true,state:'running',phase:'preflight',to:'9.9.9',events:[],updatedAt:new Date().toISOString()};
  await page.route('**/api/updates/progress',route=>route.fulfill({json:progress}));
  if(state==='rolled_back')await page.route('**/api/updates',route=>route.fulfill({json:{state:'ready',offer:{update:true}}}));
  await page.locator(narrow?'.map-list':'.map-site').first().waitFor();
  await openApp(page,'wiki',narrow);await page.getByRole('button',{name:'Add note'}).click();
  const field=page.locator('.map-note-edit textarea'),text='Typed before the update started.',ask=page.getByRole('dialog',{name:'Discard the note changes?'});
  await field.fill(text);
  await page.evaluate(()=>dispatchEvent(new Event('docknest:locked')));
  await page.getByRole('heading',{name:/^Updating DockNest/}).waitFor();
  assert.equal(await field.isVisible(),false);
  await page.locator('.progress-view summary').click({timeout:3000});
  await noOverflow(page,'update lock '+width);
  await picture(page,`update-lock-${state}-${width}.png`);
  if(state==='link')await page.evaluate(()=>{location.hash='#/update-center'});
  progress={...progress,active:false,state:state==='link'?'idle':state,events:[]};
  if(state==='succeeded'){
   await page.getByRole('heading',{name:/^DockNest is running/}).waitFor({timeout:9000});
   await page.getByText('You have changes that are not saved.').waitFor();
   assert.equal(await page.locator('.live>span').evaluate(line=>{const range=document.createRange();range.selectNodeContents(line);return new Set([...range.getClientRects()].map(box=>Math.round(box.bottom))).size}),1,'the time an update took is on one line');
   const asked=[];page.on('dialog',d=>{asked.push(d.type());d.dismiss()});
   await page.getByRole('button',{name:'Reload DockNest'}).click();await page.waitForTimeout(300);
   assert.deepEqual(asked,['beforeunload'],'reload asks while the note is unsaved');
   await picture(page,'update-lock-unsaved.png');
   await page.getByRole('button',{name:'Back to DockNest'}).click();
  }
  if(state==='link'){
   await ask.waitFor({timeout:9000}).catch(()=>assert.fail('a link opened during the lock drops the note without asking'));
   await ask.getByRole('button',{name:'Keep editing'}).click();
   assert.equal(await page.evaluate(()=>location.hash),'');
  }
  if(state==='not_changed')await page.getByRole('button',{name:'Back to DockNest'}).click({timeout:9000});
  if(state==='rolled_back'){
   await page.getByRole('button',{name:'Retry update'}).click({timeout:9000});
   await ask.waitFor({timeout:4000});await ask.getByRole('button',{name:'Keep editing'}).click();
  }
  await field.waitFor({timeout:9000}).catch(()=>assert.fail('the update lock drops the note: '+width+' '+state));
  assert.equal(await field.inputValue(),text,'the note survives an update lock: '+width+' '+state);
  await page.getByRole('button',{name:'Save note'}).click();
  await page.locator('.map-note-text').waitFor();
  assert.equal(mock.notes[ids.wiki].text,text);
  const older=page.locator('.alert-panel').filter({hasText:'This page is older than DockNest'});
  assert.equal(await older.count(),state==='succeeded'?1:0,'only a finished update asks for a reload: '+state);
  if(state==='succeeded'){
   await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Jobs',exact:true}).click();await page.locator('.jobs-page').waitFor();
   await noOverflow(page,'older page');await picture(page,'older-page.png');
   await older.getByRole('button',{name:'Reload DockNest'}).click();
   await older.waitFor({state:'detached',timeout:9000});await page.locator('.berry-sidebar').waitFor();
   assert.equal(await older.count(),0,'the notice goes with the reload');
  }
  await context.close();
 }
 assert.deepEqual(errors,[],'page errors');
 assert.deepEqual(offOrigin,[],'requests that left the origin');
 console.log('App notes browser checks passed.');
}finally{await browser.close()}
