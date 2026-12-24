import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {idleStorageCheck} from './storage-check-fixture.js';

const browser=await chromium.launch({channel:process.env.TEST_BROWSER_CHANNEL||'chrome',headless:true});
const iso=minutes=>new Date(Date.now()-minutes*60000).toISOString(),REASON='Review the recovery first.';
const site=(id,name)=>({id,name,serverId:'host',config:{kind:'docker',containers:[id+'-web'],services:[{container:id+'-web',engine:'generic',sqliteFiles:['/data/'+id+'.db'],sqliteVersion:'3.45.1'}],domains:[id+'.example.invalid'],healthUrl:'http://127.0.0.1:3200/',stagingRoot:'/var/lib/docknest',deliveryMode:'staged',composeFiles:['/srv/'+id+'/compose.yml'],configFiles:[]}});
const lock={id:'job-lock',siteId:'shop',type:'backup',status:'recovery_required',stage:'recovery_required',createdAt:iso(60),error:'The app did not answer after the backup.'};
const failed={id:'job-failed',siteId:'shop',type:'backup',status:'failed',stage:'preflight',createdAt:iso(300),error:'SQLite database file is missing or not a regular file: /data/shop.db',details:{}};
const tested={id:'job-test',siteId:'shop',type:'restore-test',status:'completed',stage:'completed',createdAt:iso(400),details:{testId:'T1',step:'clean_up'}};
const backup=siteId=>({id:'backup-'+siteId,siteId,capturedAt:iso(1500),createdAt:iso(1500),verified:true,size:5e8});
const keys={state:'red',keys:[{ruleId:'laravel-app-key',app:'Laravel',name:'APP_KEY',location:'file:/srv/app/.env',fingerprint:'3a9c71e2',backupId:'bk',status:'missing',reasonCode:'not-included',reason:'The file is not one of the files this app backs up.'}],changed:[{item:'/srv/app/compose.yml',kind:'file',firstSeenAt:iso(90)}],knownGood:{at:iso(9000),source:'safe-edit'}};
const launch={launchedAt:iso(120),removeUntil:iso(-600)},damaged=siteId=>({backupId:'backup-'+siteId,siteId,siteName:siteId==='shop'?'Shop':'Blog',serverName:'Main host',targetId:'box',targetName:'Backup box',role:'main',state:'damaged',capturedAt:iso(1500),size:5e8});
const state={servers:[{id:'host',name:'Main host',status:'connected'},{id:'spare',name:'Spare host',status:'connected'}],sites:[site('shop','Shop'),site('blog','Blog')].map(item=>({...item,keys,launch:{...launch,id:'launch-'+item.id}})),policies:['shop','blog'].map(siteId=>({siteId,enabled:true,schedule:'0 2 * * *',timezone:'UTC',retention:7})),audit:[],storage:{used:0,total:1e12},backups:[backup('shop'),backup('blog')],jobs:[lock,failed,tested]};
const card={settings:{enabled:true,cadence:'weekly',serverId:'spare',allowLiveServer:false},last:null,active:null,tests:[]};
const MOCKS={
 'auth/status':()=>({authenticated:true,csrfToken:'fixture',user:{id:'admin',name:'Reviewer',role:'admin'},serverTime:Date.now(),idleExpiresAt:Date.now()+1800000,absoluteExpiresAt:Date.now()+3600000}),
 'auth/activity':()=>({}),'updates/progress':()=>({}),state:()=>state,
 'servers/host/discover':()=>({containers:['shop-web','blog-web'].map(name=>({name,image:name,state:'running'})),staticSites:[]}),
 'servers/host/folders':()=>({folders:[]}),
 'sites/shop/restore-tests':()=>card,'restore-tests/summary':()=>({sites:[]}),
 'storage-checks':()=>({...idleStorageCheck,problems:{count:2,items:['shop','blog'].map(damaged)}}),
 'restore-tests/T1':()=>({id:'T1',siteId:'shop',state:'finished',result:'passed',totalSeconds:250,steps:[]}),
};
try{
 for(const width of [1440,390]){
  const phone=width===390,page=await browser.newPage({viewport:{width,height:phone?844:1100},reducedMotion:'reduce'}),errors=[],writes=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/**',route=>{
   const request=route.request(),name=new URL(request.url()).pathname.replace(/^\/api\//,'');
   if(request.method()!=='GET'&&!name.startsWith('auth/'))writes.push(request.method()+' '+name);
   return MOCKS[name]?route.fulfill({json:MOCKS[name]()}):route.fulfill({status:404,json:{error:'not mocked'}});
  });
  await page.goto(process.env.TEST_BASE_URL||'http://127.0.0.1:5173');
  const dialog=page.getByRole('dialog').first(),go=async name=>{if(phone)await page.getByRole('button',{name:'Open navigation'}).click();await page.getByRole('navigation').getByRole('button',{name,exact:true}).click();};
  const shot=async name=>{assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),true,name+' fits the page');if(process.env.SHOTS_DIR)await page.screenshot({path:`${process.env.SHOTS_DIR}/locked-${name}-${width}.png`,animations:'disabled'});};
  const close=()=>page.getByRole('button',{name:'Close dialog'}).click();
  const review=async scope=>{await scope.getByRole('button',{name:'Review recovery',exact:true}).click();await dialog.getByText('Why it is locked: '+lock.error).waitFor();await close();};
  const refused=async button=>{assert.equal(await button.isDisabled(),true);assert.equal(await button.getAttribute('title'),REASON);};

  const shop=page.locator('.dash-site',{hasText:'Shop'}),blog=page.locator('.dash-site',{hasText:'Blog'});
  await shop.locator('summary').click();await blog.locator('summary').click();
  await blog.getByRole('button',{name:'Run test'}).waitFor();
  assert.equal(await blog.getByRole('button',{name:'Restore backup backup-blog'}).getAttribute('title'),'Restore backup backup-blog');
  assert.equal(await blog.getByRole('button',{name:'Restore backup backup-blog'}).isEnabled(),true);
  await shop.getByRole('button',{name:'Review recovery',exact:true}).waitFor();
  assert.equal(await shop.getByRole('button',{name:'Run test'}).count(),0,'no test is offered for a locked app');
  await refused(shop.getByRole('button',{name:'Restore backup backup-shop'}));
  await shop.scrollIntoViewIfNeeded();await shot('overview');await review(shop);

  await go('Apps & Schedules');
  const app=page.locator('.site-card',{hasText:'Shop'}),other=page.locator('.site-card',{hasText:'Blog'});
  await app.getByText(REASON,{exact:true}).waitFor();
  assert.equal(await app.getByRole('button',{name:'Edit Shop with Safe Edit'}).count(),0,'a change that is always refused is not offered');
  assert.equal(await app.getByRole('button',{name:'Edit history for Shop'}).isEnabled(),true);
  assert.equal(await other.getByRole('button',{name:'Edit Blog with Safe Edit'}).isEnabled(),true);
  await app.getByRole('button',{name:'More actions for Shop'}).click();
  for(const name of ['Check readiness','Remove app'])await refused(page.getByRole('menuitem',{name}));
  for(const name of ['Schedule','Restore tests'])assert.equal(await page.getByRole('menuitem',{name}).isEnabled(),true,name+' stays, the server allows it');
  await shot('menu');
  await page.getByRole('menuitem',{name:'Restore tests'}).click();
  await dialog.getByText(REASON).waitFor();
  assert.equal(await dialog.getByRole('button',{name:'Run test'}).count(),0);
  assert.equal(await dialog.getByRole('button',{name:'Save',exact:true}).isEnabled(),true,'the test settings can still be saved');
  await shot('restore-tests');await review(dialog);
  await app.getByRole('button',{name:'Edit configuration for Shop'}).click();
  await dialog.getByText('You can look at these settings, but not save them. '+REASON).waitFor();
  await shot('settings');
  await dialog.getByRole('button',{name:'Continue'}).click();
  const next=dialog.getByRole('button',{name:'Continue'});if(await next.count())await next.click();
  await dialog.getByRole('button',{name:'Review recovery',exact:true}).waitFor();
  assert.equal(await dialog.getByRole('button',{name:'Save configuration'}).count(),0,'a save that is always refused is not offered');
  await shot('settings-review');await review(dialog);

  await go('Backups');
  for(const group of await page.locator('.backup-group>summary').all())await group.click();
  const row=id=>page.locator('.recovery-row').filter({has:page.getByRole('button',{name:'More actions for backup '+id})});
  await row('backup-blog').getByRole('button',{name:'Restore backup backup-blog'}).waitFor();
  assert.equal(await row('backup-shop').getByRole('button',{name:/^Restore/}).count(),0,'a restore that is always refused is not offered');
  await row('backup-shop').scrollIntoViewIfNeeded();await shot('backups');await review(row('backup-shop'));

  await go('Jobs');
  const job=text=>page.getByRole('row').filter({hasText:text}).filter({has:page.getByRole('button',{name:'View job'})});
  await job('Failed').first().getByRole('button',{name:'View job'}).click();
  await dialog.getByText(failed.error).waitFor();
  assert.equal(await dialog.getByRole('button',{name:'Back up now'}).count(),0);
  await refused(dialog.getByRole('button',{name:'Remove path'}));
  assert.match(await dialog.locator('.dn-next').innerText(),/^Next step\s+Review the recovery first\./);
  await dialog.getByRole('button',{name:'Review recovery',exact:true}).scrollIntoViewIfNeeded();
  await shot('job');await review(dialog);
  await job('Restore test').first().getByRole('button',{name:'View job'}).click();
  await dialog.getByRole('button',{name:'Refresh'}).waitFor();
  assert.equal(await dialog.getByRole('button',{name:'Run again'}).count(),0);
  await review(dialog);

  await go('Map');
  const panel=phone?page.getByRole('dialog').filter({has:page.locator('#map-panel-title')}):page.locator('.map-panel'),action=name=>panel.getByRole('button',{name,exact:true}),REFUSED=['Mark as known-good','Add file','Remove launch','Move to…','Edit'];
  const details=async name=>{if(phone)await page.getByRole('button',{name:new RegExp('^Details for '+name+',')}).click();else{await page.locator('.map-site',{hasText:name}).focus();await page.keyboard.press('Enter');}await panel.getByRole('heading',{name,exact:true}).waitFor();};
  await details('Blog');for(const name of REFUSED)assert.equal(await action(name).isEnabled(),true,name+' is offered for an app that is not locked');
  await page.keyboard.press('Escape');await panel.waitFor({state:'detached'});
  if(phone){await page.getByRole('button',{name:'More actions for Shop'}).click();await page.getByRole('menuitem',{name:'Review recovery'}).waitFor();assert.equal(await page.getByRole('menuitem',{name:'Move to…'}).count(),0);await page.keyboard.press('Escape');}
  await details('Shop');await panel.getByText(REASON+' Until then, this app cannot be moved or changed.').waitFor();
  for(const name of REFUSED)assert.equal(await action(name).count(),0,name+' is always refused, so it is not offered');
  await shot('map');await action('Review recovery').click();await page.getByText('Why it is locked: '+lock.error).waitFor();await close();
  await page.keyboard.press('Escape');

  await go('Storage');
  await page.getByRole('button',{name:'Back up again: Blog'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Back up again: Shop'}).count(),0);
  await page.getByRole('button',{name:'Review recovery: Shop'}).scrollIntoViewIfNeeded();await shot('storage');
  await page.getByRole('button',{name:'Review recovery: Shop'}).click();await dialog.getByText('Why it is locked: '+lock.error).waitFor();await close();
  assert.deepEqual(writes,[],'nothing was sent to the server');
  assert.deepEqual(errors,[]);
  await page.close();
 }
 console.log('Locked app checks passed: refused actions offer the review or say why, allowed ones stay, desktop and phone.');
}finally{await browser.close();}
