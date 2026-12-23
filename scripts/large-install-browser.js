import './require-dist.js';
import {chromium} from '@playwright/test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';

const APPS=320,MINUTE=60_000;
const freePort=await new Promise((resolve,reject)=>{const probe=createServer();probe.once('error',reject);probe.listen(0,'127.0.0.1',()=>{const {port}=probe.address();probe.close(()=>resolve(port))})});
const base='http://127.0.0.1:'+freePort,dir=await mkdtemp(path.join(tmpdir(),'docknest-large-install-'));
Object.assign(process.env,{DATA_DIR:dir,BACKUP_DIR:path.join(dir,'backups'),BACKUP_STORAGE:'local',MASTER_KEY_FILE:path.join(dir,'master.key'),SETUP_TOKEN_FILE:path.join(dir,'setup.token'),SECURE_COOKIES:'false',NODE_ENV:'test',APP_ORIGIN:base});
await mkdir(process.env.BACKUP_DIR,{recursive:true});await writeFile(process.env.MASTER_KEY_FILE,randomBytes(32).toString('base64'));
const {app}=await import('../src/server.js');
const {db}=await import('../src/db.js');
const {digest}=await import('../src/crypto.js');

const now=()=>new Date().toISOString();
const server=name=>{const serverId=randomUUID();db.prepare("INSERT INTO servers(id,name,host,port,username,private_key,host_key,status,capabilities,created_at) VALUES(?,?,?,?,?,?,?,'connected',?,?)").run(serverId,name,'192.0.2.'+(10+name.length),22,'root','fixture','0'.repeat(64),JSON.stringify({freeBytes:80*1024**3,cpus:4}),now());return serverId;};
const live=server('Large-host-1'),spare=server('Spare-host');
const sites=[];
for(let index=0;index<APPS;index++){
 const siteId=randomUUID(),jobId=randomUUID(),backupId=randomUUID(),name=`app-${String(index).padStart(3,'0')}.example.com`;
 db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId,live,name,JSON.stringify({containers:[name.split('.')[0]+'-web']}),now());
 db.prepare("INSERT INTO policies VALUES (?,1,'0 2 * * *','UTC',7,?)").run(siteId,new Date(Date.now()+6*3600000).toISOString());
 db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,started_at,finished_at) VALUES(?,?,'backup','completed','completed',?,?,?)").run(jobId,siteId,now(),now(),now());
 db.prepare('INSERT INTO backups VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(backupId,siteId,jobId,now(),path.join(dir,backupId+'.enc'),4096,'a'.repeat(64),JSON.stringify({kind:'docker',containers:[]}),0,1,now());
 sites.push({siteId,backupId});
}
const daysAgo=days=>new Date(Date.now()-days*86400000).toISOString();
const addJob=(siteId,status,at,error=null)=>{const jobId=randomUUID();db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,started_at,finished_at,error) VALUES(?,?,'backup',?,?,?,?,?,?)").run(jobId,siteId,status,status,at,at,at,error);return jobId;};
const ageBackup=({siteId,backupId},days)=>{db.prepare('UPDATE backups SET captured_at=?,created_at=? WHERE id=?').run(daysAgo(days),daysAgo(days),backupId);db.prepare('UPDATE jobs SET created_at=?,started_at=?,finished_at=? WHERE site_id=?').run(daysAgo(days),daysAgo(days),daysAgo(days),siteId);};
ageBackup(sites[0],40);
ageBackup(sites[1],50);addJob(sites[1].siteId,'failed',daysAgo(40),'Synthetic failure.');
db.exec('BEGIN');
for(let index=0;index<1100;index++){
 const at=new Date(Date.now()-(index+1)*60000).toISOString(),backupId=randomUUID(),jobId=addJob(sites[5].siteId,'completed',at);
 db.prepare('INSERT INTO backups VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(backupId,sites[5].siteId,jobId,at,path.join(dir,backupId+'.enc'),4096,'a'.repeat(64),JSON.stringify({kind:'docker',containers:[]}),0,1,at);
}
db.exec('COMMIT');
const restoreTest=({siteId,backupId},{result=null,startedAt=null,step=null,cleanup=null})=>{const testId=randomUUID();db.prepare("INSERT INTO restore_tests(id,site_id,backup_id,backup_captured_at,server_id,trigger,limits,created_by,created_at,started_at,finished_at,result,step,cleanup) VALUES(?,?,?,?,?,'manual','{}','fixture',?,?,?,?,?,?)").run(testId,siteId,backupId,now(),spare,now(),startedAt,result?now():null,result,step,cleanup);return testId;};
for(const index of [1,2])restoreTest(sites[index],{result:'passed',cleanup:'done'});
restoreTest(sites[4],{result:'failed',cleanup:'done'});
const active=restoreTest(sites[3],{startedAt:now(),step:'restore_copy'});
const userId=randomUUID(),token=randomBytes(32).toString('base64url');
db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(userId,userId+'@example.invalid','fixture','fixture','[]',now(),'Fixture admin','admin');
db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token),userId,randomBytes(16).toString('hex'),Date.now()+3600000,Date.now(),Date.now(),Date.now());
db.prepare('INSERT INTO update_preferences(id,check_enabled,decided_by,decided_at) VALUES(1,0,?,?)').run(userId,now());

const listener=app.listen(freePort,'127.0.0.1');await new Promise((resolve,reject)=>{listener.once('listening',resolve);listener.once('error',reject)});
const browser=await chromium.launch({channel:process.env.TEST_BROWSER_CHANNEL||'chrome',headless:true});
const calls=[],errors=[];
const summaryCalls=()=>calls.filter(c=>c.path==='/api/restore-tests/summary').length;
const perApp=()=>calls.filter(c=>/^\/api\/sites\/[^/]+\/restore-tests$/.test(c.path)&&c.method==='GET');
const minute=async(page,ms=MINUTE)=>{for(let spent=0;spent<ms;spent+=5000){await page.clock.runFor(5000);await page.waitForTimeout(25)}await page.waitForLoadState('networkidle')};
const setHidden=(page,hidden)=>page.evaluate(value=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>value});Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>value?'hidden':'visible'});document.dispatchEvent(new Event('visibilitychange'))},hidden);
try{
 const context=await browser.newContext({viewport:{width:1440,height:900}});
 await context.addCookies([{name:'dbm_session',value:token,url:base}]);
 const page=await context.newPage();
 page.on('pageerror',e=>errors.push(e.message));
 page.on('response',response=>{const url=new URL(response.url());if(url.pathname.startsWith('/api/'))calls.push({path:url.pathname,method:response.request().method(),status:response.status()})});
 await page.clock.install();
 await page.goto(base+'/');
 await page.locator('.berry-sidebar').waitFor();
 await page.locator('.dash-site',{hasText:'app-003.example.com'}).locator('.dash-site-latest',{hasText:'Testing now'}).waitFor();
 await page.waitForLoadState('networkidle');
 const onLoad=summaryCalls(),perAppOnLoad=perApp().length;
 assert.equal((await page.locator('.dash-site',{hasText:'app-003.example.com'}).locator('.dash-site-latest').textContent()).trim(),'Testing now');
 assert.match((await page.locator('.dash-site',{hasText:'app-004.example.com'}).locator('.dash-site-latest').textContent()).trim(),/^Failed/);
 assert.match((await page.locator('.dash-site',{hasText:'app-001.example.com'}).locator('.dash-site-latest').textContent()).trim(),/^Passed/);
 assert.equal((await page.locator('.dash-site',{hasText:'app-000.example.com'}).locator('.dash-site-latest').textContent()).trim(),'Not tested');
 assert.equal(await page.locator('.dash-metric strong').first().innerText(),`${APPS} / ${APPS}`,'an app counts as covered when newer backups of a busy app fill the list');
 assert.match(await page.locator('.dash-sites .alert-panel').first().innerText(),/1 app needs attention[\s\S]*Synthetic failure\./,'a failed backup stays visible when newer jobs of a busy app fill the list');
 await page.locator('.dash-site',{hasText:'app-000.example.com'}).locator('summary').click();
 assert.match(await page.locator('.dash-site[open] .dash-history-empty').innerText(),/^The last recovery point is from .+ Only the newest recovery points of all apps are listed here\.$/);
 let before=summaryCalls(),total=calls.length;
 await minute(page);
 assert.deepEqual(calls.filter(c=>c.status===429).map(c=>c.path).slice(0,5),[],'no request hit the rate limit in the first minute');
 assert.equal(onLoad,1,'one summary request on load');
 assert.equal(perAppOnLoad,0,'no request per app on load');
 const activeMinute=summaryCalls()-before;
 assert.ok(activeMinute>=10&&activeMinute<=13,`a running test polls about every 5 s: ${activeMinute} in a minute`);
 assert.ok(calls.length-total<=60,`bounded requests per minute while a test runs: ${calls.length-total}`);

 db.prepare("UPDATE restore_tests SET result='passed',finished_at=?,cleanup='done' WHERE id=?").run(now(),active);
 await minute(page,10_000);
 before=summaryCalls();total=calls.length;
 await minute(page);
 const idleMinute=summaryCalls()-before;
 assert.match((await page.locator('.dash-site',{hasText:'app-003.example.com'}).locator('.dash-site-latest').textContent()).trim(),/^Passed/);
 assert.ok(idleMinute>=1&&idleMinute<=3,`with no running test the summary polls every 30 s: ${idleMinute} in a minute`);
 assert.ok(calls.length-total<=40,`bounded requests per idle minute: ${calls.length-total}`);

 await setHidden(page,true);
 before=summaryCalls();
 await minute(page,2*MINUTE);
 assert.equal(summaryCalls()-before,0,'no summary requests while the tab is hidden');
 await setHidden(page,false);
 await minute(page,1000);
 assert.equal(summaryCalls()-before,1,'one summary request when the tab is shown again');

 for(const name of ['Apps & Schedules','Map']){
  await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name,exact:true}).click();
  await minute(page,30_000);
 }
 await page.locator('.map-layers label',{hasText:'Backups'}).click();
 const cardText=name=>page.locator('.map-site',{hasText:name}).first().innerText();
 assert.match(await cardText('app-000.example.com'),/Backed up 1 month ago/,'the Map keeps the last backup of a quiet app');
 assert.match(await cardText('app-001.example.com'),/Last backup failed/,'the Map keeps the failed backup of a quiet app');
 assert.match(await cardText('app-005.example.com'),/Backed up (just now|\d+ minutes? ago)/);
 assert.equal(perApp().length,0,'no restore test request per app on any page');
 const limited=calls.filter(c=>c.status===429);
 assert.deepEqual(limited,[],'no request hit the rate limit');
 assert.deepEqual(errors,[],'no page errors');
 console.log(`Large install browser suite passed: ${APPS} apps, ${calls.length} API requests in about 5 simulated minutes, none rate limited.`);
 await context.close();
}finally{await browser.close();listener.close();await rm(dir,{recursive:true,force:true}).catch(()=>{});}
process.exit(0);
