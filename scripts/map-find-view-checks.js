import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {findMock,findSites,ids} from './map-find-fixture.js';

const opened='Opened the group Media.';

export function viewChecks({open,stored,canvas,box,matches,layerChecked,find,done,attention,collapse}){
 const node=id=>`[data-node="site:${id}"]`;
 const filter=page=>page.locator('.map-gfilter select').first().inputValue();
 const settle=page=>page.waitForTimeout(350);
 const show=async(page,text)=>{await find(page,text);await page.keyboard.press('Enter');await settle(page)};
 const refresh=async page=>{await page.getByRole('button',{name:/refresh/i}).first().click();await page.waitForTimeout(900)};
 const dragServer=async(page,by)=>{const b=await page.locator('.map-server').first().boundingBox();await page.mouse.move(b.x+20,b.y+20);await page.mouse.down();await page.mouse.move(b.x+20,b.y+20+by,{steps:5});await page.mouse.up();await page.waitForTimeout(500)};
 const exported=async page=>{
  await page.getByRole('button',{name:'More map actions'}).click();
  const note=await page.locator('[role=menu]').evaluate(e=>e.parentElement.innerText.replace(/\s+/g,' '));
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('menuitem',{name:'Export as SVG'}).click()]);
  return {note,svg:await readFile(await download.path(),'utf8')};
 };
 const chosen=async(page,value)=>{await page.locator('.map-gfilter select').selectOption(value);await settle(page)};

 return [
  ['export during a group match holds only that group',async()=>{
   const {context,page}=await open();
   await chosen(page,'g-client');const byHand=await exported(page);await chosen(page,'all');
   await show(page,'client a');
   assert.equal(await filter(page),'g-client');
   const match=await exported(page);
   assert.match(match.note,/Export saves only the Client A group/);
   assert.equal(match.svg,byHand.svg,'the file is the one the filter gives');
   assert.doesNotMatch(match.svg,/photos/);
   await settle(page);
   assert.equal(await filter(page),'g-client','the view stays after the export');
   await context.close();
  }],
  ['export holds exactly the layer, groups and filter on the screen',async()=>{
   const {context,page}=await open(),radio=name=>page.getByRole('radio',{name}).check({force:true}).then(()=>settle(page));
   const opened=(await exported(page)).svg;
   await radio('Backups');const backups=(await exported(page)).svg;await radio('Apps');
   assert.notEqual(backups,opened);
   await show(page,'main s3');assert.equal((await exported(page)).svg,backups,'a temporary layer');await done(page).click();await settle(page);
   await collapse(page,'Media');assert.notEqual((await exported(page)).svg,opened);
   await show(page,'photos');assert.equal((await exported(page)).svg,opened,'a group opened for the match');
   await context.close();
  }],
  ['an export is what you saw at the click, whatever you do next',async()=>{
   for(const [act,then] of [['Done',page=>done(page).click()],['Escape',page=>page.keyboard.press('Escape')],['a filter',page=>page.locator('.map-gfilter select').selectOption('g-client')]]){
    const {context,page}=await open();
    await page.emulateMedia({reducedMotion:'no-preference'});
    await show(page,'main s3');await page.waitForTimeout(500);
    await page.getByRole('button',{name:'More map actions'}).click();
    const waiting=page.waitForEvent('download',{timeout:5000}).catch(()=>null);
    await page.getByRole('menuitem',{name:'Export as SVG'}).click();await then(page);
    const file=await waiting;assert.ok(file,act+': there is a file');
    const svg=await readFile(await file.path(),'utf8');
    for(const name of ['Main S3','Media','Client A'])assert.ok(svg.includes(name),act+': '+name);
    await context.close();
   }
  }],
  ['export with a saved client filter and a match in another client says all groups',async()=>{
   const {context,page}=await open();
   const all=(await exported(page)).svg;
   await chosen(page,'g-client');
   await show(page,'photos');
   const match=await exported(page);
   assert.match(match.note,/Export saves all groups, as shown now/);
   assert.equal(match.svg,all);
   await context.close();
  }],
  ['widening a phone during a group match keeps the map and offers Done',async()=>{
   for(const saved of [null,'g-client']){
    const {context,page}=await open({width:390,height:760,touch:true});
    if(saved)await page.locator('.map-gfilter-list select').selectOption(saved);
    await box(page).fill('media');
    await matches(page).getByRole('option',{name:/Group, 2 apps/}).click();
    await settle(page);
    await page.setViewportSize({width:844,height:700});await settle(page);
    assert.equal(await page.locator('.map-viewport').count(),1,'the map is there');
    if(saved){
     await done(page).click();await settle(page);
     assert.equal(await filter(page),saved);
    }
    await page.setViewportSize({width:390,height:760});await settle(page);
    assert.equal(await page.locator('.map-list').count(),1);
    await context.close();
   }
  }],
  ['narrowing during a match or the walker says what is shown beside Done',async()=>{
   for(const start of [page=>show(page,'blog'),async page=>{await attention(page).click();await settle(page)}]){
    const {context,page}=await open({width:844,height:700});
    await start(page);
    await page.setViewportSize({width:390,height:844});await settle(page);
    assert.match(await page.locator('.map-find-shownline [role=status]').innerText(),/^Showing /);
    await page.setViewportSize({width:844,height:700});await settle(page);
    await done(page).click();
    await page.locator('.map-find').waitFor({state:'detached'});
    await context.close();
   }
  }],
  ['Done gives back the exact position after an earlier drag',async()=>{
   for(const text of ['blog','main s3']){
    const {context,page}=await open();
    await dragServer(page,-100);
    for(let turn=0;turn<2;turn++){
     const before=await canvas(page);
     await show(page,text);
     await done(page).click();await settle(page);
     assert.equal(await canvas(page),before,text+' turn '+turn);
    }
    await context.close();
   }
  }],
  ['opening find closes the details panel, and Done brings it and the selection back',async()=>{
   const {context,page}=await open({width:900,height:800});
   await page.locator(`.map-site[data-site="${ids.wiki}"]`).focus();await page.keyboard.press('Enter');
   await page.locator('.map-panel h2',{hasText:'wiki'}).waitFor();
   await page.getByRole('button',{name:'Find on the map (/)'}).click();await settle(page);
   assert.equal(await page.locator('.map-panel').count(),0,'the panel does not cover the box');
   assert.equal(await box(page).evaluate(e=>{const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width-4,r.y+r.height/2))}),true);
   await box(page).fill('blog');await page.keyboard.press('Enter');await settle(page);
   await done(page).click();await settle(page);
   await page.locator('.map-panel h2',{hasText:'wiki'}).waitFor();
   assert.equal(await page.locator(node(ids.wiki)+'.lit').count(),1,'the selection is back');
   await context.close();
  }],
  ['a found app that is removed ends the view and is said to be removed',async()=>{
   for(const state of ['search','details','phone']){
    const sites=findSites(),options=state==='phone'?{width:390,height:760,touch:true,sites}:{sites};
    const {context,page}=await open(options,findMock(sites));
    const drop=()=>sites.splice(sites.findIndex(x=>x.id===ids.photos),1);
    if(state==='phone'){
     await page.locator('.map-gfilter-list select').selectOption('g-client');
     await box(page).fill('media');await matches(page).getByRole('option',{name:/Group, 2 apps/}).click();await settle(page);
     sites.splice(0,sites.length,...sites.filter(x=>x.name!=='photos'));
    }else{
     await chosen(page,'g-client');await show(page,'photos');
     if(state==='details'){await page.getByRole('button',{name:'Open details'}).click();await page.locator('.map-panel').waitFor()}
     drop();
    }
    await refresh(page);
    if(state!=='phone'){
     await page.getByText('photos was removed.').waitFor();
     assert.equal(await page.locator('.map-find').count(),0,state);
     assert.equal(await page.locator('.map-panel').count(),0,state);
     assert.equal(await filter(page),'g-client',state);
    }
    await context.close();
   }
  }],
  ['the walker says a removed item was removed, not solved',async()=>{
   const sites=findSites(),{context,page}=await open({sites},findMock(sites));
   await attention(page).click();
   const step=page.getByRole('group',{name:'Needs attention'});
   await step.getByRole('button',{name:'Next'}).click();await step.getByText('2 of 7').waitFor();
   assert.equal(await step.locator('.map-name').innerText(),'shop');
   sites.splice(sites.findIndex(x=>x.id===ids.shop),1);
   await refresh(page);
   await page.getByText('shop was removed.').waitFor();
   assert.equal(await page.getByText('No longer needs attention.').count(),0);
   assert.equal(await step.count(),0);
   await context.close();
  }],
  ['a layer chosen by hand drops its sentence, and Escape or new text restores the view first',async()=>{
   const {context,page}=await open();
   await show(page,'main s3');
   await page.getByRole('radio',{name:'Domains'}).check({force:true});await settle(page);
   assert.equal(await page.getByText('Showing the Backups layer.').count(),0);
   await done(page).click();
   assert.equal(await layerChecked(page,'Domains'),true);
   await page.getByRole('radio',{name:'Apps'}).check({force:true});await settle(page);
   await find(page,'main s3');await matches(page).getByRole('option').first().click();await settle(page);
   await page.keyboard.press('Escape');await settle(page);
   assert.equal(await layerChecked(page,'Apps'),true,'one Escape after a mouse pick restores');
   await find(page,'client a');await matches(page).getByRole('option').first().click();await settle(page);
   assert.equal(await filter(page),'g-client');
   await box(page).fill('zzz');await settle(page);
   assert.equal(await filter(page),'all','new text restores the earlier view');
   assert.equal(await box(page).count(),1);
   await context.close();
  }],
  ['slash works from a radio or a button',async()=>{
   const {context,page}=await open();
   await page.locator('.map-layers input:checked').focus();
   await page.keyboard.press('/');await settle(page);
   assert.equal(await box(page).count(),1,'from a layer radio');
   await context.close();
  }],
  ['keys of an input method do not act on the find box',async()=>{
   const {context,page}=await open();
   await find(page,'blog');
   await box(page).evaluate(e=>{for(const key of ['Enter','Escape','Escape'])e.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,isComposing:true}))});
   await settle(page);
   assert.equal(await box(page).count(),1);
   assert.equal(await box(page).inputValue(),'blog');
   assert.equal(await page.getByRole('button',{name:'Open details'}).count(),0);
   await context.close();
  }],
  ['the found node carries the focus ring',async()=>{
   for(const scheme of ['light','dark']){
    const {context,page}=await open({scheme});
    const ring=()=>page.locator(node(ids.blog)).evaluate(e=>{const s=getComputedStyle(e),probe=document.createElement('i');probe.style.color='var(--dn-focus-color)';e.append(probe);const want=getComputedStyle(probe).color;probe.remove();return [s.outlineStyle,s.outlineWidth,s.outlineColor===want]});
    await find(page,'blog');await matches(page).getByRole('option').first().click();await settle(page);
    assert.deepEqual(await ring(),['solid','2px',true],scheme+' mouse');
    await done(page).click();
    await show(page,'blog');
    assert.deepEqual(await ring(),['solid','2px',true],scheme+' keyboard');
    await context.close();
   }
  }],
  ['a search that starts right after Done keeps the focus on a slow computer',async()=>{
   const {context,page}=await open();
   await find(page,'blog');await matches(page).getByRole('option').first().click();await settle(page);
   await page.evaluate(()=>{
    const start=window.setTimeout,stop=window.clearTimeout,held=new Map();
    window.setTimeout=(run,ms,...rest)=>{if(ms)return start(run,ms,...rest);held.set(-held.size-1,run);return -held.size};
    window.clearTimeout=id=>held.delete(id)||stop(id);
    window.runHeld=()=>{for(const run of held.values())run();held.clear()};
   });
   await done(page).click();await find(page,'blog');
   await page.evaluate(()=>window.runHeld());
   assert.equal(await box(page).evaluate(e=>e===document.activeElement),true,'the find box keeps the focus');
   await page.keyboard.press('Enter');
   await page.locator(node(ids.blog)+'.found:focus').waitFor();
   await context.close();
  }],
  ['positions of a collapsed group survive the temporary view',async()=>{
   const {context,page}=await open();
   await collapse(page,'Media');
   const b=await page.locator('.map-gcollapsed').boundingBox();
   await page.mouse.move(b.x+25,b.y+25);await page.mouse.down();await page.mouse.move(b.x+25,b.y+145,{steps:5});await page.mouse.up();await settle(page);
   const before=await stored(page);
   assert.match(before,/group/);
   await show(page,'photos');
   assert.equal(await stored(page),before,'during');
   await done(page).click();await settle(page);
   assert.equal(await stored(page),before,'after');
   await context.close();
  }],
  ['a fixed item drops its old reason in the walker',async()=>{
   const sites=findSites(),mock=findMock(sites),{context,page}=await open({sites},mock);
   await attention(page).click();
   const step=page.getByRole('group',{name:'Needs attention'});
   await step.getByRole('button',{name:'Next'}).click();await step.getByText('2 of 7').waitFor();
   await step.getByText('Needs recovery').waitFor();
   mock.state.backupStates[ids.shop]={...mock.state.backupStates[ids.shop],locked:false,attentionJob:null};
   await refresh(page);
   await step.getByText('No longer needs attention.').waitFor();
   assert.equal(await step.getByText('Needs recovery').count(),0);
   await context.close();
  }],
  ['Done gives back the panel and selection after one or more matches',async()=>{
   const ways={match:async page=>show(page,'blog'),'two matches':async page=>{await show(page,'blog');await show(page,'photos')},walker:async page=>{await attention(page).click();await settle(page)},'two steps':async page=>{await attention(page).click();await page.getByRole('button',{name:'Next'}).click();await settle(page)},'walker, then a match':async page=>{await attention(page).click();await settle(page);await show(page,'blog')}};
   for(const [name,way] of Object.entries(ways)){
    const {context,page}=await open({width:1440}),lit=()=>page.evaluate(()=>[...document.querySelectorAll('[data-node].lit')].map(n=>n.dataset.node).sort());
    await page.locator(node(ids.wiki)).focus();await page.keyboard.press('Enter');await page.locator('.map-panel').waitFor();await page.mouse.move(5,5);await settle(page);
    const before=await lit();
    await way(page);await done(page).click();await page.mouse.move(5,5);await settle(page);
    assert.deepEqual([await page.locator('.map-panel h2').allInnerTexts(),await lit()],[['wiki'],before],name);
    await context.close();
   }
  }],
  ['a dragged node stays under the pointer during a match',async()=>{
   const {context,page}=await open();
   await show(page,'blog');
   const at=await canvas(page),b=await page.locator(node(ids.blog)).boundingBox();
   await page.mouse.move(b.x+25,b.y+25);await page.mouse.down();await page.mouse.move(b.x-15,b.y+105,{steps:8});
   assert.equal(await canvas(page),at);
   await page.mouse.up();await settle(page);
   assert.equal(await canvas(page),at);
   await context.close();
  }],
  ['a click on the found item opens its details without covering the box, and closing them ends the view',async()=>{
   for(const width of [900,1024]){
    const {context,page}=await open({width,height:900}),before=await canvas(page);
    await page.locator(node(ids.wiki)).focus();await page.keyboard.press('Enter');await page.locator('.map-panel h2',{hasText:'wiki'}).waitFor();
    await show(page,'blog');
    const b=await page.locator(node(ids.blog)).boundingBox();await page.mouse.click(b.x+25,b.y+25);
    await page.locator('.map-panel h2',{hasText:'blog'}).waitFor();
    assert.equal(await page.locator('.map-find').count(),0);
    await page.locator('.map-panel').getByRole('button',{name:'Close'}).click();
    await page.locator('.map-panel h2',{hasText:'wiki'}).waitFor();await settle(page);
    assert.equal(await canvas(page),before);
    assert.equal(await page.evaluate(()=>document.activeElement!==document.body),true,'the focus is not lost');
    await page.locator('.map-panel').getByRole('button',{name:'Close'}).click();await settle(page);
    assert.equal(await page.locator('.map-panel').count(),0);
    await context.close();
   }
  }],
  ['Done after a resize fits the new size when the map was at home',async()=>{
   const seen=[];
   for(const match of [false,true]){
    const {context,page}=await open({width:1440,height:900});
    if(match)await show(page,'blog');
    await page.setViewportSize({width:900,height:700});await settle(page);
    if(match){await done(page).click();await settle(page)}
    seen.push(await canvas(page));await context.close();
   }
   assert.equal(seen[1],seen[0]);
  }],
  ['slash during the walker gives the view back before the search starts',async()=>{
   const {context,page}=await open(),before=await canvas(page);
   await attention(page).click();
   for(let i=0;i<3;i++)await page.getByRole('button',{name:'Next'}).click();
   await settle(page);assert.equal(await layerChecked(page,'Backups'),true);
   await page.locator('.map-viewport').focus();await page.keyboard.press('/');await settle(page);
   assert.equal(await layerChecked(page,'Apps'),true);assert.equal(await canvas(page),before);
   assert.equal(await box(page).inputValue(),'');
   await context.close();
  }],
 ];
}
