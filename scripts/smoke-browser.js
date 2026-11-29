import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { prepareServerKey, serverReportCommand } from '../src/server-onboarding.js';
import { LEGACY_BACKUP_DEFAULTS, previewRuns } from '../src/backup-defaults.js';
const baseUrl = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const screenshotDir = process.env.TEST_SCREENSHOT_DIR || 'data/screenshots';
const browser = await chromium.launch({ channel: process.env.TEST_BROWSER_CHANNEL || 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
const problems = [];
page.on('pageerror', error => problems.push(error.message));
await mkdir(screenshotDir, { recursive: true });
try {
  await page.route('**/api/auth/status',route=>route.fulfill({json:{authenticated:false,setupRequired:false}}));
  await page.goto(baseUrl);
  await page.getByRole('heading', { name: 'Sign in' }).waitFor();
  await page.getByLabel('Password', { exact: true }).waitFor();

  assert.equal(await page.locator('input').count(), 1, 'Step one has only the password input');assert.equal(await page.getByRole('button',{name:'Continue',exact:true}).count(),1);
  assert.equal(await page.locator('.auth-page .brand-image').evaluateAll(images=>images.length>0&&images.every(image=>image.alt==='DockNest'&&/\/brand\/logo-teal-(light|dark)-600-/.test(image.getAttribute('src')))),true,'Login shows the full-colour accent logo with an accessible name');
  assert.equal(await page.locator('.auth-page .brand-lockup small').count(),0,'The app-header tagline is not shown on the sign-in screens');
  assert.equal(await page.locator('.brand-image').count(),2,'Panel logo and phone logo');
  assert.equal(await page.locator('.alert,.alert-panel').count(),0,'No alert box on the sign-in page');
  assert.equal(await page.title(),'DockNest — Backup & Restore for Self-Hosted Apps');
  const assetLinks=await page.locator('link[rel="icon"],link[rel="alternate icon"],link[rel="apple-touch-icon"],link[rel="manifest"]').evaluateAll(links=>links.map(x=>x.href));
  const appManifest=await(await page.request.get(await page.locator('link[rel="manifest"]').getAttribute('href').then(href=>new URL(href,baseUrl).href))).json();
  for(const asset of [...assetLinks,...appManifest.icons.map(x=>new URL(x.src,baseUrl).href),baseUrl+'/brand/logo.png',baseUrl+'/brand/mark.png']){
    const response=await page.request.get(asset);assert.equal(response.status(),200,asset+' must be served');assert.match(response.headers()['content-type'],/image|manifest|json/,asset+' must not return the SPA fallback');
  }
  async function checkContrast(){
    const failures=await page.evaluate(()=>{
      const styles=getComputedStyle(document.documentElement);
      function luminance(token){const hex=styles.getPropertyValue('--'+token).trim().replace('#','');const rgb=[0,2,4].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;}
      return [['text-primary','surface',4.5],['text-secondary','background',4.5],['text-muted','surface',4.5],['text-muted','surface-muted',4.5],['primary-foreground','button-primary',4.5],['primary-foreground','button-primary-hover',4.5],['link','surface',4.5],['link','accent-soft',4.5],['success','success-surface',4.5],['warning','warning-surface',4.5],['error','error-surface',4.5],['info','info-surface',4.5],['border-control','surface',3],['border-control','surface-muted',3],['focus-ring','background',3],['focus-ring','surface',3]].flatMap(([a,b,min])=>{const l=[luminance(a),luminance(b)].sort((x,y)=>y-x),ratio=(l[0]+.05)/(l[1]+.05);return ratio>=min?[]:[a+'/'+b+': '+ratio.toFixed(2)];});
    });
    assert.deepEqual(failures,[],'Semantic rendered palette must meet contrast targets');
  }
  await checkContrast();
  await page.evaluate(async()=>{await Promise.race([Promise.allSettled(document.getAnimations().map(a=>a.finished)),new Promise(resolve=>setTimeout(resolve,500))]);});
await page.screenshot({ path:path.join(screenshotDir,'setup-desktop.png'), fullPage: true, animations: 'disabled' });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'Setup must fit mobile viewport');
  await page.evaluate(async()=>{await Promise.race([Promise.allSettled(document.getAnimations().map(a=>a.finished)),new Promise(resolve=>setTimeout(resolve,500))]);});
  await page.screenshot({ path:path.join(screenshotDir,'setup-mobile.png'), fullPage: true, animations: 'disabled' });
  await page.setViewportSize({width:1440,height:960});
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await page.evaluate(()=>getComputedStyle(document.body).transitionDuration),'0s','Reduced motion disables fallback transitions');
    await page.emulateMedia({reducedMotion:'no-preference'});
  // Isolated browser-only empty fixtures exercise UI navigation without creating an administrator.
  await page.route('**/api/auth/status', route => route.fulfill({ json: { authenticated: true, setupRequired: false, csrfToken: 'fixture', user: { name: 'Administrator', role: 'admin', email: 'ui-test@example.org' }, serverTime: Date.now(), idleExpiresAt: Date.now()+1800000, absoluteExpiresAt: Date.now()+28800000 } }));
  await page.route('**/api/access', route => route.fulfill({ json: { users: [], security: { idleMinutes: 30, absoluteHours: 8, invitationMinutes: 15 } } }));
  await page.route('**/api/auth/activity', route => route.fulfill({ json: { serverTime: Date.now(), idleExpiresAt: Date.now()+1800000, absoluteExpiresAt: Date.now()+28800000 } }));
  let fixtureServers=[],fixtureSites=[],fixturePolicies=[];
  await page.route('**/api/state', route => route.fulfill({ json: { servers: fixtureServers, sites: fixtureSites, policies: fixturePolicies, backups: [], jobs: [], restores: [], audit: [], storage: { used: 0, total: 1000000 }, maintenance: { title: 'Briefly under maintenance', message: 'We will be back shortly.', color: '#147d73' } } }));
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.reload();
  await page.locator('.dash-metrics').waitFor();
  await page.evaluate(async()=>{await Promise.race([Promise.allSettled(document.getAnimations().map(a=>a.finished)),new Promise(resolve=>setTimeout(resolve,500))]);});
  await page.screenshot({ path:path.join(screenshotDir,'dashboard-desktop.png'), fullPage: true, animations: 'disabled' });
  await page.getByRole('navigation').getByRole('button',{name:'Servers',exact:true}).click();
  // Wizard requests stay inside browser fixtures; no real remote connection or key installation occurs.
  const prepared = await prepareServerKey();
  // Backup defaults as a fresh install has them (nothing saved), and the schedule preview computed like the server does.
  await page.route('**/api/settings/backup-defaults', route => route.fulfill({json:{...LEGACY_BACKUP_DEFAULTS,saved:false}}));
  await page.route('**/api/settings/backup-defaults/preview', route => route.fulfill({json:previewRuns(route.request().postDataJSON())}));
  await page.route('**/api/servers/onboarding', route => route.fulfill({json:{reportCommand:serverReportCommand}}));
  await page.route('**/api/servers/prepare-key', route => route.fulfill({json:prepared}));
  let saved = 0;
  await page.route('**/api/servers/connect', route => {
    const body=route.request().postDataJSON();
    assert.equal(body.host,'server.example.org');
    assert.equal(body.username,'root');
    assert.equal(body.note,'Production WordPress');
    assert.equal(body.hostKey,'ab'.repeat(32));
    assert.equal(body.privateKey,prepared.privateKey);
    saved++;
    return route.fulfill({status:201,json:{id:'fixture-server',name:'Fixture Ubuntu',status:'connected'}});
  });
  for(const mode of ['existing','new']){
    await page.getByRole('button',{name:'Add server',exact:true}).click();
    const dialog=page.getByRole('dialog');
    await dialog.getByLabel('Server name',{exact:true}).fill('Fixture Ubuntu');
    await dialog.getByLabel('Server note (optional)',{exact:true}).fill('Production WordPress');
    await dialog.getByLabel('IP address or hostname',{exact:true}).fill('server.example.org');
    await dialog.getByRole('button',{name:'Continue',exact:true}).click();
    if(mode==='existing'){
      await dialog.getByLabel('SSH key option').selectOption('existing');
      await dialog.getByLabel('Select SSH private key file').setInputFiles({name:'fixture_key',mimeType:'text/plain',buffer:Buffer.from(prepared.privateKey)});
    }
    else{
      await dialog.getByLabel('SSH key option').selectOption('new');
      await dialog.getByRole('button',{name:'Create dedicated key',exact:true}).click();
      await dialog.getByRole('button',{name:'Dedicated key ready',exact:true}).waitFor();
    }
    await dialog.getByRole('button',{name:'Continue',exact:true}).click();
    await dialog.getByLabel('Paste the JSON result from your server').fill(JSON.stringify({version:1,hostname:'fixture',username:'root',uid:0,dockerInstalled:true,hostKeys:[{algorithm:'ssh-ed25519',fingerprint:'ab'.repeat(32)}]}));
    await dialog.getByRole('button',{name:'Read server result'}).click();
    if(mode==='new'){
      await page.evaluate(async()=>{await Promise.race([Promise.allSettled(document.getAnimations().map(a=>a.finished)),new Promise(resolve=>setTimeout(resolve,500))]);});
  await page.screenshot({path:path.join(screenshotDir,'server-wizard-desktop.png'),fullPage:true,animations:'disabled'});
      await page.setViewportSize({width:390,height:844});
      if(!await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))console.log(await page.evaluate(()=>[...document.querySelectorAll('body *')].filter(el=>el.getBoundingClientRect().right>innerWidth+1).map(el=>({tag:el.tagName,class:String(el.className),width:Math.round(el.getBoundingClientRect().width),right:Math.round(el.getBoundingClientRect().right)})).slice(0,12)));
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'Wizard fits mobile');
      await page.evaluate(async()=>{await Promise.race([Promise.allSettled(document.getAnimations().map(a=>a.finished)),new Promise(resolve=>setTimeout(resolve,500))]);});
  await page.screenshot({path:path.join(screenshotDir,'server-wizard-mobile.png'),fullPage:true,animations:'disabled'});
      await page.setViewportSize({width:1440,height:960});
    }
    await dialog.getByRole('button',{name:'Test connection & save'}).click();
    await dialog.getByRole('heading',{name:'Fixture Ubuntu is connected'}).waitFor();
    if(mode==='new'){
      await page.route('**/api/servers/fixture-server/discover',route=>route.fulfill({json:{containers:[{name:'first-site',image:'app:latest',state:{status:'running'}}]}}));
      await dialog.getByRole('button',{name:'Add an app',exact:true}).click();
      await dialog.getByRole('button',{name:'Select app first-site',exact:true}).click();
      assert.equal(await dialog.getByRole('button',{name:'Continue',exact:true}).isEnabled(),true,'A standalone site can be selected without technical controls');
      assert.equal(await dialog.getByLabel('Source server').inputValue(),'fixture-server','Successful connection hands off the chosen server');
      await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
    }else await dialog.getByRole('button',{name:'Done',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
  }
  assert.equal(saved,2,'Existing and dedicated key paths both submit verified connection details');
  // Site discovery and save are browser fixtures; no containers are stopped or backed up.
  fixtureServers=[{id:'host-one',name:'Production'},{id:'host-two',name:'Other server'}];
  await page.route('**/api/servers/host-one/details',route=>{
    assert.equal(route.request().method(),'PATCH');
    assert.deepEqual(route.request().postDataJSON(),{name:'DemoBlog_srv',note:'DemoBlog production'});
    fixtureServers=fixtureServers.map(server=>server.id==='host-one'?{...server,...route.request().postDataJSON()}:server);
    return route.fulfill({json:fixtureServers[0]});
  });
  await page.getByRole('button',{name:'Refresh dashboard'}).click();
  await page.getByRole('navigation').getByRole('button',{name:'Servers',exact:true}).click();
  await page.getByRole('article',{name:'Production',exact:true}).getByRole('button',{name:/^Edit details/}).click();
  const detailsDialog=page.getByRole('dialog');
  await detailsDialog.getByLabel('Server name',{exact:true}).fill('DemoBlog_srv');
  await detailsDialog.getByLabel('Server note (optional)',{exact:true}).fill('DemoBlog production');
  await detailsDialog.getByRole('button',{name:'Save details',exact:true}).click();
  await detailsDialog.waitFor({state:'hidden'});
  await page.getByRole('article',{name:'DemoBlog_srv',exact:true}).getByText('DemoBlog production',{exact:true}).waitFor();
  let discoveryFailed=true,createdSites=0;
  await page.route('**/api/servers/host-one/discover',route=>route.fulfill({json:{containers:[{webHints:{healthUrls:['http://127.0.0.1:8080/'],domains:[]},backupConfiguration:{composeFiles:['/srv/shop/docker-compose.yml'],configFiles:['/srv/shop/.env'],directory:'/srv/shop',manager:'dockge'},temporaryMemoryFolders:['/tmp'],name:'shop',image:'shop:latest',state:{status:'running'},labels:{'com.docker.compose.project':'shop'},mounts:[{type:'volume',destination:'/data'}]},{name:'shop-db',image:'postgres:17',state:'running',labels:{'com.docker.compose.project':'shop'}},{name:'blog',image:'blog:latest',state:'running'}]}}));
  await page.route('**/api/servers/host-two/discover',route=>discoveryFailed?route.fulfill({status:502,json:{error:'The server is unavailable. Retry the connection.'}}):route.fulfill({json:{containers:[]}}));
  await page.route('**/api/sites',route=>{
    const body=route.request().postDataJSON();
    assert.equal(body.serverId,'host-one');assert.equal(body.name,'My shop');
    assert.deepEqual(body.config.containers,['shop','shop-db']);
    assert.equal(body.config.stagingRoot,'/var/lib/docknest');
    assert.deepEqual(body.config.domains,['shop.example.org']);
    assert.deepEqual(body.config.composeFiles,['/srv/shop/docker-compose.yml']);
    assert.deepEqual(body.config.configFiles,['/srv/shop/.env','/srv/shop/config/app.json']);
    assert.deepEqual(body.config.temporaryMemoryFolders,[{container:'shop',destination:'/tmp'}]);
    assert.equal(body.config.exclusiveSourcesConfirmed,true);assert.equal(body.config.cleanShutdownConfirmed,true);assert.equal(body.config.externalReferencesConfirmed,true);
    fixtureSites=[{id:'fixture-site',...body}];
    createdSites++;return route.fulfill({status:201,json:{id:'fixture-site'}});
  });
  await page.getByRole('button',{name:'Refresh dashboard'}).click();
  await page.getByRole('navigation').getByRole('button',{name:'Apps & Schedules'}).click();
  await page.getByRole('button',{name:'Add app',exact:true}).click();
  const siteDialog=page.getByRole('dialog');
  assert.equal(await siteDialog.getByRole('button',{name:'Continue',exact:true}).isDisabled(),true);
  await siteDialog.getByLabel('Source server').selectOption('host-one');
  // A stack a manager runs names it on its card (docs/site-setup.md); a plain container does not.
  await siteDialog.getByRole('region',{name:'shop',exact:true}).getByText('Managed by Dockge',{exact:true}).waitFor();
  assert.equal(await siteDialog.getByRole('region',{name:'blog',exact:true}).getByText(/Managed by/).count(),0);
  await siteDialog.getByRole('button',{name:'Select app shop',exact:true}).click();
  assert.equal(await siteDialog.getByRole('checkbox',{name:'Include shop-db',exact:true}).isVisible(),false,'Service controls stay collapsed during site selection');
  await siteDialog.getByRole('button',{name:'Select app blog',exact:true}).click();
  assert.equal(await siteDialog.getByRole('checkbox',{name:'Include shop-db',exact:true,includeHidden:true}).isChecked(),false,'Choosing another site replaces the prior project');
  await siteDialog.getByRole('button',{name:'Select app shop',exact:true}).click();
  await siteDialog.getByText('Review services in shop',{exact:true}).click();
  assert.equal(await siteDialog.getByRole('checkbox',{name:'Include shop-db',exact:true}).isChecked(),true);
  await siteDialog.getByRole('checkbox',{name:'Include shop-db',exact:true}).uncheck();
  await siteDialog.getByRole('checkbox',{name:'Include shop-db',exact:true}).check();
  await siteDialog.getByText('Review services in shop',{exact:true}).click();
  await page.screenshot({path:path.join(screenshotDir,'site-selection-desktop.png'),fullPage:true,animations:'disabled'});
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'Site selection fits mobile');
  await page.screenshot({path:path.join(screenshotDir,'site-selection-mobile.png'),fullPage:true,animations:'disabled'});
  await page.setViewportSize({width:1440,height:960});
  await siteDialog.getByRole('button',{name:'Continue',exact:true}).click();
  assert.equal(await siteDialog.getByLabel('App name',{exact:true}).inputValue(),'shop','Container name becomes the site name');
  await siteDialog.getByText(/^Managed by Dockge\. DockNest reads this stack's Compose file/).waitFor();
  assert.equal(await siteDialog.getByLabel('Compose project files (one absolute path per line)',{exact:true}).inputValue(),'/srv/shop/docker-compose.yml','Detected Compose path is filled in');
  assert.equal(await siteDialog.getByLabel('Environment and other configuration files (one absolute path per line)',{exact:true}).inputValue(),'/srv/shop/.env','Detected .env is included without exposing its content');
  await page.route('**/api/servers/host-one/project-files?**',route=>{
    const path=new URL(route.request().url()).searchParams.get('path');
    return route.fulfill({json:path==='/srv/shop/config'?{directory:path,parent:'/srv/shop',entries:[{name:'app.json',path:path+'/app.json',kind:'file',selectable:true}]}:{directory:'/srv/shop',parent:null,entries:[{name:'config',path:'/srv/shop/config',kind:'directory',selectable:false},{name:'.env',path:'/srv/shop/.env',kind:'file',selectable:true}]}});
  });
  await siteDialog.getByRole('button',{name:'Browse configuration files',exact:true}).click();
  await siteDialog.getByRole('button',{name:'Open folder config',exact:true}).click();
  await siteDialog.getByRole('button',{name:'Select file app.json',exact:true}).click();
  assert.ok((await siteDialog.getByLabel('Environment and other configuration files (one absolute path per line)',{exact:true}).inputValue()).includes('/srv/shop/config/app.json'),'Tree navigation adds the chosen file path');
  assert.equal(await siteDialog.getByLabel('Shutdown profile').isVisible(),false,'Optional configuration is collapsed by default');
  await siteDialog.getByText('Advanced backup settings',{exact:true}).click();
  await siteDialog.getByLabel('Domains (comma separated)').fill('https://shop.example.org/catalog/');
  await siteDialog.getByText('Advanced backup settings',{exact:true}).click();
  await siteDialog.getByLabel('App name',{exact:true}).fill('My shop');
  await siteDialog.getByRole('button',{name:'Continue',exact:true}).click();
  await siteDialog.getByRole('heading',{name:'Backup plan'}).waitFor(); // Issue #314: the plan has its own step.
  await siteDialog.getByRole('button',{name:'Continue',exact:true}).click();
  await siteDialog.getByRole('checkbox',{name:/reviewed external dependencies/}).check();
  await siteDialog.getByRole('checkbox',{name:/normal stop/}).check();
  await siteDialog.getByRole('checkbox',{name:/No containers or processes/}).check();
  await siteDialog.getByRole('button',{name:'Back',exact:true}).click();
  await siteDialog.getByRole('button',{name:'Back',exact:true}).click();
  assert.equal(await siteDialog.getByLabel('App name',{exact:true}).inputValue(),'My shop','Back preserves edited settings');
  await siteDialog.getByText('Advanced backup settings',{exact:true}).click();
  assert.equal(await siteDialog.getByLabel('Domains (comma separated)').inputValue(),'shop.example.org','Advanced settings survive navigation');
  await siteDialog.getByText('Advanced backup settings',{exact:true}).click();
  await siteDialog.getByRole('button',{name:'Continue',exact:true}).click();
  await siteDialog.getByRole('button',{name:'Continue',exact:true}).click();
  let maintenanceSetups=0;
  await page.route('**/api/sites/fixture-site/maintenance/setup',route=>{assert.equal(route.request().method(),'POST');maintenanceSetups++;return route.fulfill({json:{configured:true,files:['/etc/nginx/sites-enabled/shop']}});});
  assert.equal(await siteDialog.getByRole('checkbox',{name:/Show a maintenance page during backups/}).isChecked(),true,'New Docker sites set up the maintenance page by default');
  await siteDialog.getByRole('button',{name:'Add app',exact:true}).click();
  await siteDialog.waitFor({state:'hidden'});assert.equal(createdSites,1);
  assert.equal(maintenanceSetups,1,'Adding the site sets up its maintenance page once');
  await page.getByText('App added with its maintenance page, tested on your domain. Backups run every day at 02:00, Jerusalem time.').waitFor();
  await page.route('**/api/sites/fixture-site',route=>{
    if(route.request().method()==='DELETE'){fixtureSites=[];fixturePolicies=[];return route.fulfill({json:{id:'fixture-site',removed:true,backupsPreserved:true}});}
    assert.equal(route.request().method(),'PATCH');const body=route.request().postDataJSON();assert.equal(body.name,'My shop edited');
    assert.deepEqual(body.config.containers,['shop','shop-db']);assert.deepEqual(body.config.composeFiles,['/srv/shop/docker-compose.yml']);
    assert.deepEqual(body.config.configFiles,['/srv/shop/.env','/srv/shop/config/app.json']);assert.equal(body.config.externalReferencesConfirmed,true);
    assert.deepEqual(body.config.temporaryMemoryFolders,[{container:'shop',destination:'/tmp'}]);
    fixtureSites=[{id:'fixture-site',...body}];return route.fulfill({json:fixtureSites[0]});
  });
  await page.getByRole('button',{name:/^Edit configuration/}).click();
  assert.equal(await siteDialog.getByLabel('App name',{exact:true}).inputValue(),'My shop','Editing opens saved site details');
  await siteDialog.getByLabel('App name',{exact:true}).fill('My shop edited');
  await siteDialog.getByRole('button',{name:'Continue',exact:true}).click();
  await siteDialog.getByRole('checkbox',{name:/reviewed external dependencies/}).check();
  await siteDialog.getByRole('button',{name:'Save configuration',exact:true}).click();await siteDialog.waitFor({state:'hidden'});
  // The saved app now owns shop and shop-db, so the wizard hides them; the next wizard checks run without it.
  const savedSites=fixtureSites;fixtureSites=[];await page.getByRole('button',{name:'Refresh dashboard'}).click();
  await page.getByRole('button',{name:'Add app',exact:true}).click();
  await siteDialog.getByLabel('Source server').selectOption('host-one');
  await siteDialog.getByRole('button',{name:'Select app shop',exact:true}).click();
  await siteDialog.getByText('Review services in shop',{exact:true}).click();
  assert.equal(await siteDialog.getByRole('checkbox',{name:'Include shop-db',exact:true}).isChecked(),true,'Compose project selects its database');
  await siteDialog.getByRole('checkbox',{name:'Include shop-db',exact:true}).uncheck();
  await siteDialog.getByRole('checkbox',{name:'Include shop-db',exact:true}).check();
  await siteDialog.getByText('My app needs a custom selection',{exact:true}).click();
  await siteDialog.getByLabel('Docker container (app)').selectOption('shop');
  await siteDialog.getByLabel('Source server').selectOption('host-two');
  await siteDialog.getByRole('alert').getByText('The server is unavailable. Retry the connection.',{exact:true}).waitFor();
  assert.equal(await siteDialog.getByRole('button',{name:'Continue',exact:true}).isDisabled(),true,'A failed server switch cannot reuse a previous selection');
  discoveryFailed=false;await siteDialog.getByRole('button',{name:'Retry container discovery'}).click();
  await siteDialog.getByText(/No Docker containers found/).waitFor();
  assert.equal(await siteDialog.getByRole('button',{name:'Continue',exact:true}).isDisabled(),true,'Empty discovery cannot create a site');
  await siteDialog.getByRole('button',{name:'Cancel',exact:true}).click();
  fixtureSites=savedSites;await page.getByRole('button',{name:'Refresh dashboard'}).click();
  let expectedSchedule='45 23 * * *';
  // The Backup schedule dialog reads the app's backup type (issue #314); this app makes full backups.
  await page.route('**/api/sites/fixture-site/incremental',route=>route.fulfill({json:{siteId:'fixture-site',enabled:false,interval:6,fullNext:false,fullNextReason:null,fullNextMessage:null,available:true}}));
  await page.route('**/api/sites/fixture-site/policy',route=>{
    const body=route.request().postDataJSON();assert.equal(body.schedule,expectedSchedule);assert.equal(body.timezone,'Asia/Jerusalem');
    fixturePolicies=[{siteId:'fixture-site',...body}];return route.fulfill({json:fixturePolicies[0]});
  });
  await page.getByRole('button',{name:/^More actions for /}).first().click();await page.getByRole('menuitem',{name:'Schedule'}).click();await page.getByRole('dialog').getByRole('checkbox',{name:'Automatic backups'}).check();await page.getByRole('dialog').locator('.choice-disclose').click();
  const scheduleDialog=page.getByRole('dialog');
  // One schedule editor (web/schedule-editor.jsx): frequency tabs, a time field and the next runs.
  assert.equal(await scheduleDialog.getByRole('radio',{name:'Daily'}).isChecked(),true);
  await scheduleDialog.getByLabel('Time',{exact:true}).fill('23:45');
  await scheduleDialog.locator('.bd-preview b',{hasText:'Every day at 23:45'}).waitFor();
  await scheduleDialog.getByRole('list',{name:'Next runs'}).waitFor();
  assert.equal(await scheduleDialog.getByRole('list',{name:'Next runs'}).getByRole('listitem').count(),3,'The preview lists the next three runs');
  await page.screenshot({path:path.join(screenshotDir,'schedule-desktop.png'),fullPage:true,animations:'disabled'});
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'Schedule fits mobile');
  await page.screenshot({path:path.join(screenshotDir,'schedule-mobile.png'),fullPage:true,animations:'disabled'});
  await page.setViewportSize({width:1440,height:960});
  await scheduleDialog.getByRole('button',{name:'Save schedule',exact:true}).click();
  await scheduleDialog.waitFor({state:'hidden'});
  await page.getByRole('button',{name:/^More actions for /}).first().click();await page.getByRole('menuitem',{name:'Schedule'}).click();await page.getByRole('dialog').getByRole('checkbox',{name:'Automatic backups'}).check();await page.getByRole('dialog').locator('.choice-disclose').click();
  assert.equal(await scheduleDialog.getByLabel('Time',{exact:true}).inputValue(),'23:45','Saved 24-hour time survives reopening');
  expectedSchedule='15 9 * * 5';
  await scheduleDialog.getByRole('radio',{name:'Weekly'}).check();
  await scheduleDialog.getByRole('button',{name:'Mon',exact:true}).click();
  await scheduleDialog.getByRole('button',{name:'Fri',exact:true}).click();
  await scheduleDialog.getByLabel('Time',{exact:true}).fill('09:15');
  await scheduleDialog.locator('.bd-preview b',{hasText:'Every Friday at 09:15'}).waitFor();
  await scheduleDialog.getByRole('button',{name:'Save schedule',exact:true}).click();await scheduleDialog.waitFor({state:'hidden'});
  await page.getByRole('button',{name:/^More actions for /}).first().click();await page.getByRole('menuitem',{name:'Schedule'}).click();await page.getByRole('dialog').getByRole('checkbox',{name:'Automatic backups'}).check();await page.getByRole('dialog').locator('.choice-disclose').click();
  expectedSchedule='0 9-17 * * 1-5';
  await scheduleDialog.getByRole('radio',{name:'Cron'}).check();
  await scheduleDialog.getByLabel('Cron expression',{exact:true}).fill(expectedSchedule);
  await scheduleDialog.locator('.bd-preview b',{hasText:'Custom: '+expectedSchedule}).waitFor();
  await scheduleDialog.getByRole('button',{name:'Save schedule',exact:true}).click();await scheduleDialog.waitFor({state:'hidden'});
  await page.getByRole('button',{name:/^More actions for /}).first().click();await page.getByRole('menuitem',{name:'Schedule'}).click();await page.getByRole('dialog').getByRole('checkbox',{name:'Automatic backups'}).check();await page.getByRole('dialog').locator('.choice-disclose').click();
  assert.equal(await scheduleDialog.getByRole('radio',{name:'Cron'}).isChecked(),true,'Unrecognized schedules remain custom rather than silently changing');
  assert.equal(await scheduleDialog.getByLabel('Cron expression',{exact:true}).inputValue(),expectedSchedule);
  await scheduleDialog.getByRole('button',{name:'Cancel',exact:true}).click();
  await page.route('**/api/sites/fixture-site/readiness',route=>route.fulfill({json:{ready:false,readOnly:true,checks:[{name:'Containers and configuration files',ok:true,message:'Ready'},{name:'Maintenance proxy and website',ok:false,message:'Deploy the maintenance page and integrate it with the source proxy.'}]}}));
  await page.getByRole('button',{name:/^More actions for /}).first().click();await page.getByRole('menuitem',{name:'Check readiness'}).click();
  await page.getByRole('dialog').getByRole('heading',{name:'Setup needs attention',exact:true}).waitFor();
  await page.getByRole('dialog').getByText('Deploy the maintenance page and integrate it with the source proxy.',{exact:true}).waitFor();
  await page.getByRole('dialog').getByRole('button',{name:'Done',exact:true}).click();
  await page.getByRole('button',{name:/^More actions for /}).first().click();await page.getByRole('menuitem',{name:'Remove app'}).click();
  const removeDialog=page.getByRole('dialog');
  await removeDialog.getByText(/Existing backup files and history will be kept/).waitFor();
  await removeDialog.getByRole('button',{name:'Cancel',exact:true}).click();
  await page.getByRole('button',{name:/^More actions for /}).first().click();await page.getByRole('menuitem',{name:'Remove app'}).click();
  await removeDialog.getByRole('button',{name:'Remove app',exact:true}).click();await removeDialog.waitFor({state:'hidden'});
  await page.getByRole('heading',{name:'Choose the apps to protect',exact:true}).waitFor();
  let storageFixture=[];
  await page.route('**/api/storage-report',route=>route.fulfill({json:{generatedAt:new Date().toISOString(),storages:[],sites:[],totals:{packages:0,bytes:0,estimateUpToBytes:0,estimateUpToPercent:0},growth:{days:30,points:[],fromBytes:0,toBytes:0,changeBytes:0},method:''}}));
  await page.route('**/api/storage-targets',route=>route.fulfill({json:{targets:storageFixture,activeTargetId:storageFixture[0]?.id}}));
  await page.route('**/api/storage-targets/connect',route=>{
    const body=route.request().postDataJSON();
    assert.equal(body.authType,'password');assert.equal(body.port,22);assert.equal(body.capacityBytes,undefined);
    assert.equal(body.host,'u000000.your-storagebox.de');assert.equal(body.username,'u000000');
    assert.ok(!body.privateKey);
    storageFixture=[{id:'storage-fixture',name:body.name,host:body.host,port:body.port,username:body.username,root:body.root,auth_type:'password',capacity_bytes:1e12,hasCredential:true}];
    return route.fulfill({status:201,json:storageFixture[0]});
  });
  await page.getByRole('navigation').getByRole('button',{name:'Storage',exact:true}).click();
  await page.getByRole('button',{name:'Add storage destination'}).click();
  for(const label of ['Destination name','Hostname','Username'])assert.equal(await page.getByLabel(label,{exact:true}).inputValue(),'','Connection details start blank');
  await page.getByLabel('Destination name',{exact:true}).fill('Hetzner Storage Box');
  await page.getByLabel('Hostname',{exact:true}).fill('u000000.your-storagebox.de');
  await page.getByLabel('Username',{exact:true}).fill('u000000');
  await page.getByLabel('Sign-in method').selectOption('ssh-key');
  await page.getByLabel('SSH private key').waitFor();
  assert.equal(await page.getByLabel('Password',{exact:true}).count(),0,'SSH auth does not keep a hidden password field');
  await page.getByLabel('Sign-in method').selectOption('password');
  await page.getByLabel('Password',{exact:true}).fill('fixture-only-not-a-real-password');
  await page.getByLabel('Host fingerprint').fill('ab'.repeat(32));
  await page.getByRole('button',{name:'Test & connect'}).click();
  await page.getByRole('heading',{name:'Hetzner Storage Box',exact:true}).waitFor();await page.locator('.storage-card .status-success',{hasText:'Used for new backups'}).waitFor();
  assert.equal(await page.getByLabel('Password',{exact:true}).count(),0,'Successful connection discards the password input');
  await page.route('**/api/storage-targets/storage-fixture/tree',route=>route.fulfill({json:{root:'/home/docknest',managedRoot:'/home/docknest/BACKUP',limited:false,recovery:{folder:'docknest-recovery',files:[{id:'manager-fixture',createdAt:'2026-10-03T12:13:14Z',size:1024,filename:'docknest_fixture.dkit',relativePath:'BACKUP/docknest-recovery/docknest_fixture.dkit',downloadable:true}]},servers:[{id:'host-one',name:'Production',sites:[{id:'fixture-site',name:'Shop',days:[{date:'2026-10-01',backups:[{id:'fixture-backup',capturedAt:'2026-10-01T20:30:00Z',size:1024*1024,pinned:false,verified:true,filename:'backup_2026-10-01_20-30-00Z--fixture-backup.tar.gz.enc',relativePath:'BACKUP/production--host-one/shop--fixture-site/backup_2026-10-01_20-30-00Z--fixture-backup.tar.gz.enc'}]}]}]}]}}));
  await page.getByRole('button',{name:/^More actions for /}).first().click();await page.getByRole('menuitem',{name:'Browse backup folders'}).click();
  await page.getByText('Server: Production',{exact:true}).waitFor();
  await page.getByText('backup_2026-10-01_20-30-00Z--fixture-backup.tar.gz.enc',{exact:true}).waitFor();
  assert.equal(await page.locator('.backup-tree').getByRole('link',{name:'Download recovery kit'}).getAttribute('href'),'/api/self-backup/download');
  assert.equal(await page.locator('.backup-tree').getByRole('link',{name:'Encrypted backup'}).getAttribute('href'),'/api/backups/fixture-backup/download');
  assert.equal(await page.locator('.backup-tree').getByRole('button',{name:'Download full ZIP fixture-backup'}).count(),1);
  await page.screenshot({path:path.join(screenshotDir,'storage-desktop.png'),fullPage:true,animations:'disabled'});
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'Storage tree fits mobile');
  await page.screenshot({path:path.join(screenshotDir,'storage-mobile.png'),fullPage:true,animations:'disabled'});
  await page.setViewportSize({width:1440,height:960});
  for (const name of ['Servers', 'Apps & Schedules', 'Backups', 'Jobs', 'Maintenance', 'Audit', 'Storage', 'Access']) {
    await page.getByRole('navigation').getByRole('button', { name, exact: true }).click();
    await page.locator('#content h1').waitFor();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'Dashboard must fit mobile viewport');
  await page.evaluate(async()=>{await Promise.race([Promise.allSettled(document.getAnimations().map(a=>a.finished)),new Promise(resolve=>setTimeout(resolve,500))]);});
  await page.screenshot({ path:path.join(screenshotDir,'dashboard-mobile.png'), fullPage: true, animations: 'disabled' });
  assert.deepEqual(problems, [], 'No uncaught browser errors');
  const setupPage=await browser.newPage();
  await page.setViewportSize({width:1440,height:960});
  await page.route('**/api/access/invitations',route=>route.fulfill({status:403,json:{error:'Verify identity',code:'REAUTH_REQUIRED'}}));
  await page.getByRole('navigation').getByRole('button',{name:'Access',exact:true}).click();
  await page.locator('input[name="name"]').fill('QA operator');
  await page.getByRole('button',{name:'Create invitation',exact:true}).click();
  const identity=page.locator('.reauth-panel');await identity.waitFor();
  const action=await identity.getByRole('button',{name:'Verify identity',exact:true}).boundingBox();
  const field=await identity.locator('input[name="password"]').boundingBox();
  assert.ok(action.y>=field.y+field.height+20,'Identity action is separated from input fields');
  await page.screenshot({path:path.join(screenshotDir,'access-actions-desktop.png'),fullPage:true,animations:'disabled'});
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'Access actions fit mobile');
  await page.screenshot({path:path.join(screenshotDir,'access-actions-mobile.png'),fullPage:true,animations:'disabled'});
  let setupVerified=false;
  await setupPage.route('**/api/auth/status',route=>route.fulfill({json:{setupRequired:!setupVerified,authenticated:setupVerified,csrfToken:'fixture',user:{name:'QA',role:'admin'},serverTime:Date.now()}}));
  await setupPage.route('**/api/state',route=>route.fulfill({json:{servers:[],sites:[],jobs:[],backups:[],policies:[],audit:[],storage:{}}}));
  await setupPage.route('**/api/auth/setup',route=>{
    const body=route.request().postDataJSON();assert.equal(body.name,'QA');assert.equal(body.email,'qa@example.invalid');assert.equal(body.setupToken,'fixture-only-token');
    return route.fulfill({status:201,json:{enrollmentRequired:true,challenge:'fixture-challenge',qrDataUrl:'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg"/%3E',secret:'fixture-only-secret',recoveryCodes:['fixture-recovery-code']}});
  });
  await setupPage.route('**/api/auth/verify',route=>{assert.equal(route.request().postDataJSON().challenge,'fixture-challenge');setupVerified=true;return route.fulfill({json:{csrfToken:'fixture',user:{name:'QA',role:'admin'}}});});
  await setupPage.goto(baseUrl);
  await setupPage.getByRole('heading',{name:'Sign in',exact:true}).waitFor();
  assert.equal(await setupPage.getByText(/set-admin-password\.ps1/).count(),0,'Login never displays the removed Windows setup instructions');
  assert.equal(await setupPage.getByRole('button',{name:'Continue',exact:true}).isEnabled(),true,'First-run continue is clickable');
  await setupPage.getByRole('button',{name:'Continue',exact:true}).click();
  await setupPage.getByRole('heading',{name:'Set up DockNest',exact:true}).waitFor();
  await setupPage.getByLabel('Administrator name').fill('QA');await setupPage.getByLabel('Administrator email').fill('qa@example.invalid');
  await setupPage.getByLabel('Setup token').fill('fixture-only-token');await setupPage.getByLabel('System password',{exact:true}).fill('fixture-password');await setupPage.getByLabel('Confirm system password').fill('fixture-password');
  await setupPage.getByRole('button',{name:'Continue setup'}).click();
  await setupPage.getByRole('heading',{name:'Connect your authenticator'}).waitFor();
  await setupPage.getByRole('checkbox',{name:'I saved my recovery codes securely.'}).check();
  await setupPage.getByLabel('Authenticator code').fill('123456');await setupPage.getByRole('button',{name:'Confirm administrator'}).click();
  await setupPage.locator('.dash-metrics').waitFor();
  assert.ok(setupVerified,'Separate administrator enrollment confirms the factor before opening the dashboard');
  await setupPage.close();
  console.log('Browser smoke passed: setup desktop/mobile, eight dashboard views, responsive layout, no uncaught errors.');
} finally { await browser.close(); }
