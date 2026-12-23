import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {idleStorageCheck} from './storage-check-fixture.js';

const browser=await chromium.launch({channel:process.env.TEST_BROWSER_CHANNEL||'chrome',headless:true});
const iso=minutes=>new Date(Date.now()-minutes*60000).toISOString(),BACKUP='backup-shop',NAME='Shop <b>one</b>';
const site=(id,name)=>({id,name,serverId:'old',config:{kind:'docker',containers:[id+'-web'],services:[],domains:[],healthUrl:'http://127.0.0.1:3200/',stagingRoot:'/var/lib/docknest',deliveryMode:'staged',composeFiles:[],configFiles:[]}});
const backup=(id,siteId)=>({id,siteId,capturedAt:iso(1500),createdAt:iso(1500),verified:true,size:5e8});
const lock={id:'job-lock',siteId:'shop',type:'backup',status:'recovery_required',stage:'recovery_required',createdAt:iso(60),error:'The connection to the server ended.',details:{}};
const appState=(attentionJob,extra={})=>({lastBackup:null,lastGoodBackup:null,hasCheckedBackup:true,locked:!!attentionJob,failedBackupJob:null,attentionJob,...extra});
const servers=[{id:'old',name:'Main host',status:'connected'},{id:'spare',name:'Spare host',status:'connected'}];
const REFUSED='Main host answered, so it is not gone. Nothing was restored. Choose Review recovery for this app.';
const UNPROVEN='DockNest could not prove that its own connection works, so Main host may only look gone. Nothing was restored.';
try{
 for(const width of [1440,390]){
  const phone=width===390,page=await browser.newPage({viewport:{width,height:phone?844:1100},reducedMotion:'reduce'}),errors=[],sent=[];
  const state={servers,sites:[site('shop',NAME),site('blog','Blog')],policies:[],audit:[],storage:{used:0,total:1e12},backups:[backup(BACKUP,'shop'),backup('backup-blog','blog')],jobs:[lock],backupStates:{shop:appState(lock),blog:appState(null)}};
  let role='admin',answer,release,connection='ok',progress={};
  const MOCKS={
   'auth/status':()=>({json:{authenticated:true,csrfToken:'fixture',user:{id:'admin',name:'Reviewer',role},serverTime:Date.now(),idleExpiresAt:Date.now()+1800000,absoluteExpiresAt:Date.now()+3600000}}),
   'auth/activity':()=>({json:{}}),'updates/progress':()=>({json:progress}),state:()=>({json:state}),'restore-tests/summary':()=>({json:{sites:[]}}),'storage-checks':()=>({json:idleStorageCheck}),
   [`backups/${BACKUP}/restore-plan`]:()=>({json:{plan:{serverId:'spare',mode:'new-copy',mappings:{},executable:true,blockers:[],warnings:[]},sources:[],source:null,...(connection===null?{}:{connection})}}),
   [`backups/${BACKUP}/restore`]:async()=>{await new Promise(resolve=>{release=resolve;});return answer;},
  };
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/**',async route=>{
   const request=route.request(),name=new URL(request.url()).pathname.replace(/^\/api\//,'');
   if(request.method()!=='GET'&&!name.startsWith('auth/'))sent.push([name,request.postDataJSON()]);
   return route.fulfill(MOCKS[name]?await MOCKS[name]():{status:404,json:{error:'not mocked'}});
  });
  const dialog=page.getByRole('dialog').first();
  const library=async()=>{
   await page.goto(process.env.TEST_BASE_URL||'http://127.0.0.1:5173');
   if(phone)await page.getByRole('button',{name:'Open navigation'}).click();
   await page.getByRole('navigation').getByRole('button',{name:'Backups',exact:true}).click();
   for(const group of await page.locator('.backup-group>summary').all())await group.click();
  };
  const menu=async id=>page.getByRole('button',{name:'More actions for backup '+id,exact:true}).click(),elsewhere=page.getByRole('menuitem',{name:/to another server$/});

  role='operator';await library();await menu(BACKUP);
  assert.equal(await elsewhere.count(),0,'an operator is not offered the restore');
  role='admin';await library();await menu('backup-blog');
  assert.equal(await elsewhere.count(),0,'an app that is not locked has the normal Restore');
  await page.keyboard.press('Escape');

  const openDialog=async()=>{await menu(BACKUP);await elsewhere.click();await dialog.getByText('Restore without the old server').waitFor();};
  await openDialog();
  assert.equal(await dialog.locator('.alert-warning b,.alert-warning bdi b').filter({hasText:'one'}).count(),0,'a name is text, never markup');
  assert.equal(await dialog.locator('.alert-warning bdi').first().innerText(),NAME);
  assert.match(await dialog.innerText(),/starts without public access.*could run in two places\. The old copy stays locked until Review recovery\./s);
  assert.deepEqual(await dialog.getByLabel('Target server').locator('option').allInnerTexts(),['Spare host'],'the old server is not a target');
  const doubt=dialog.getByText('DockNest could not double-check its own connection',{exact:true}),prepare=()=>dialog.getByRole('button',{name:'Prepare restore plan'}).click();
  await prepare();await dialog.getByRole('checkbox',{name:'I confirm that Main host is gone'}).waitFor();
  assert.equal(await doubt.count(),0,'a proven connection needs no extra words');
  const second=dialog.getByRole('checkbox',{name:/because DockNest could not double-check its own connection$/});
  for(const value of [null,'warn','confirm','ok']){connection=value;await dialog.getByRole('button',{name:'Cancel'}).click();await openDialog();assert.equal(await doubt.count(),0);await prepare();await dialog.getByRole('checkbox',{name:'I confirm that Main host is gone'}).waitFor();assert.equal(await doubt.count(),value==='ok'?0:1);assert.equal(await second.count(),value==='confirm'?1:0);}
  const confirm=dialog.getByRole('checkbox',{name:'I confirm that Main host is gone'}),field=dialog.getByLabel('Type the app name to confirm: '+NAME),go=dialog.getByRole('button',{name:'Confirm restore'});
  await field.fill(NAME);await go.click();
  assert.equal(sent.filter(([name])=>name.endsWith('/restore')).length,0,'nothing is sent before the server is confirmed gone');
  await confirm.check();
  const shots=process.env.SHOTS_DIR;
  if(shots)for(const theme of ['light','dark']){
   await page.evaluate(value=>{document.documentElement.dataset.theme=value;},theme);
   await dialog.getByText('Restore without the old server').scrollIntoViewIfNeeded();
   await page.screenshot({path:`${shots}/dialog-${theme}-${width}.png`,animations:'disabled'});
   await confirm.scrollIntoViewIfNeeded();await field.scrollIntoViewIfNeeded();
   await page.screenshot({path:`${shots}/dialog-confirm-${theme}-${width}.png`,animations:'disabled'});
  }
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),true);
  answer={status:409,json:{error:REFUSED}};await go.click();
  await dialog.getByRole('status').filter({hasText:'Checking that Main host does not answer'}).waitFor();
  assert.equal(await dialog.getByRole('button',{name:'Checking…'}).isDisabled(),true);
  if(shots)await page.screenshot({path:`${shots}/dialog-checking-${width}.png`,animations:'disabled'});
  release();await dialog.getByText(REFUSED).waitFor();
  assert.equal(await dialog.getByText('Checking that Main host').count(),0);
  answer={status:409,json:{error:UNPROVEN,code:'connection_unproven'}};await go.click();await dialog.getByRole('button',{name:'Checking…'}).waitFor();release();await dialog.getByText(UNPROVEN).waitFor();
  assert.equal(await confirm.isChecked(),true,'the first confirmation stays');assert.equal(await second.isChecked(),false);assert.equal(await doubt.count(),1);
  if(shots)for(const theme of ['light','dark']){await page.evaluate(value=>{document.documentElement.dataset.theme=value;},theme);await second.scrollIntoViewIfNeeded();await page.screenshot({path:`${shots}/dialog-second-${theme}-${width}.png`,animations:'disabled'});}
  const before=sent.length;await go.click();assert.equal(sent.length,before,'nothing is sent without the second confirmation');await second.check();
  answer={status:409,json:{error:REFUSED}};await go.click();await dialog.getByRole('button',{name:'Checking…'}).waitFor();
  progress={active:true,state:'installing',events:[]};await page.evaluate(()=>dispatchEvent(new Event('docknest:locked')));
  await page.getByRole('heading',{name:/^Updating DockNest/}).waitFor();assert.equal(await dialog.count(),0,'an update lock covers the dialog');
  release();progress={active:false,state:'idle',events:[]};await confirm.waitFor({timeout:12000});
  assert.equal(await page.getByRole('dialog').count(),1);await go.waitFor();assert.equal(await go.isEnabled(),true,'the check does not hang after the lock');
  assert.equal(await confirm.isChecked(),false,'after an update lock every confirmation is given again');assert.equal(await second.count(),1);
  const held=sent.length;await field.fill(NAME);await go.click();assert.equal(sent.length,held);await confirm.check();await second.check();
  answer={status:202,json:{id:'job-restore',restoreId:'restore'}};await go.click();
  await dialog.getByRole('button',{name:'Checking…'}).waitFor();release();await dialog.waitFor({state:'detached'});
  const requests=sent.filter(([name])=>name.endsWith('/restore')).map(([,body])=>body);
  assert.equal(requests.length,4);assert.deepEqual(requests.map(body=>body.connectionUnproven),[undefined,undefined,true,true]);
  for(const body of requests)assert.deepEqual([body.oldServerGone,body.confirmation,body.plan.serverId],[true,NAME,'spare']);

  state.backupStates.shop=appState(lock,{restoredCopy:{serverId:'spare',at:iso(5)}});await library();
  await page.locator('.recovery-row').getByRole('button',{name:'Review recovery',exact:true}).first().click();
  await dialog.getByText('A copy was restored to another server').waitFor();
  await dialog.getByText('choose Restore to another server in the menu of a backup').waitFor();
  assert.deepEqual(errors,[]);
  await page.close();
 }
 console.log('Old server gone checks passed: offered to administrators only, confirmed, checked and explained, desktop and phone.');
}finally{await browser.close();}
