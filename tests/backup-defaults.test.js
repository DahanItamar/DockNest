import { listenAllowed } from './listen-allowed.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const directory=await mkdtemp(join(tmpdir(),'docknest-defaults-'));
Object.assign(process.env,{DATA_DIR:directory,BACKUP_DIR:join(directory,'backups'),BACKUP_STORAGE:'local',MASTER_KEY_FILE:join(directory,'master.key'),SETUP_TOKEN_FILE:join(directory,'setup.token'),SECURE_COOKIES:'false',NODE_ENV:'test',APP_ORIGIN:'http://127.0.0.1:3000'});
await writeFile(process.env.MASTER_KEY_FILE,randomBytes(32).toString('base64'));
const {app}=await import('../src/server.js');
const {db,id}=await import('../src/db.js');
const {digest}=await import('../src/crypto.js');
const {newAppPolicy}=await import('../src/backup-defaults.js');
const server = await listenAllowed(app);
test.after(()=>server.close());
const base=`http://127.0.0.1:${server.address().port}/api`,csrf='fixture-csrf',host=id();
function session(role){
 const user=id(),token=randomBytes(32).toString('base64url');
 db.prepare("INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)").run(user,role+'-'+user+'@example.invalid','fixture','fixture','[]',new Date().toISOString(),'QA',role);
 db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token),user,csrf,Date.now()+3600000,Date.now(),Date.now(),Date.now());
 return (route,options={})=>fetch(base+route,{...options,headers:{Cookie:'dbm_session='+token,Origin:process.env.APP_ORIGIN,'x-csrf-token':csrf,'Content-Type':'application/json',...options.headers}});
}
const admin=session('admin'),operator=session('operator');
db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(host,'QA','localhost',22,'root','fixture','0'.repeat(64),new Date().toISOString());
const addApp=async name=>{const r=await admin('/sites',{method:'POST',body:JSON.stringify({serverId:host,name,config:{containers:[name]}})});assert.equal(r.status,201);return db.prepare('SELECT * FROM policies WHERE site_id=?').get((await r.json()).id);};

test('with nothing saved, a new app gets the values of earlier releases with its schedule on',async()=>{
 const read=await (await operator('/settings/backup-defaults')).json();
 const old={schedule:'0 2 * * *',timezone:'Asia/Jerusalem',retention:7};
 assert.deepEqual(read,{startAs:'full',full:old,incremental:{...old,interval:6},saved:false});
 const policy=await addApp('legacy-app');
 assert.deepEqual({enabled:policy.enabled,schedule:policy.schedule,timezone:policy.timezone,retention:policy.retention},{enabled:1,schedule:'0 2 * * *',timezone:'Asia/Jerusalem',retention:7});
 assert.ok(Date.parse(policy.next_run)>Date.now());
});
test('only an administrator saves defaults, and bad values are refused',async()=>{
 const good={schedule:'30 3 * * 0',timezone:'America/Chicago',retention:14,enabled:true};
 assert.equal((await operator('/settings/backup-defaults',{method:'PUT',body:JSON.stringify(good)})).status,403);
 for(const bad of [{...good,timezone:'Mars/Olympus'},{...good,schedule:'not a cron'},{...good,schedule:'0 2 * * * *'},{...good,retention:0},{...good,retention:1001},{...good,extra:1}]){
  assert.equal((await admin('/settings/backup-defaults',{method:'PUT',body:JSON.stringify(bad)})).status,400,JSON.stringify(bad));
 }
 const saved=await admin('/settings/backup-defaults',{method:'PUT',body:JSON.stringify(good)});assert.equal(saved.status,200);
 assert.deepEqual(await saved.json(),{startAs:'full',full:{schedule:good.schedule,timezone:good.timezone,retention:good.retention},incremental:{schedule:'0 2 * * *',timezone:'Asia/Jerusalem',retention:7,interval:6},saved:true});
 assert.ok(db.prepare("SELECT 1 FROM audit_events WHERE action='settings.backup_defaults'").get());
});
test('a new app starts with the saved defaults and an existing app does not change',async()=>{
 const before=db.prepare("SELECT p.* FROM policies p JOIN sites s ON s.id=p.site_id WHERE s.name='legacy-app'").get();
 const policy=await addApp('defaults-app');
 assert.equal(policy.enabled,1);assert.equal(policy.schedule,'30 3 * * 0');assert.equal(policy.timezone,'America/Chicago');assert.equal(policy.retention,14);
 assert.ok(Date.parse(policy.next_run)>Date.now());
 assert.deepEqual(db.prepare('SELECT * FROM policies WHERE site_id=?').get(before.site_id),before);
});
test('the next run follows the chosen time zone',()=>{
 db.prepare("INSERT INTO settings VALUES('backup_defaults',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({schedule:'0 2 * * *',timezone:'America/Chicago',retention:7,enabled:true}));
 const at=new Date('2026-07-01T12:00:00Z');
 assert.equal(newAppPolicy(db,at).nextRun,'2026-07-02T07:00:00.000Z');
 db.prepare("UPDATE settings SET value='{broken' WHERE key='backup_defaults'").run();
 assert.equal(newAppPolicy(db,at).timezone,'Asia/Jerusalem');
});

test('the schedule builder round-trips every frequency and leaves anything else as custom cron',async()=>{
 const {parseSchedule,scheduleCron,describeCron}=await import('../web/backup-defaults-schedule.js');
 for(const [cron,frequency,text] of [['5 * * * *','hourly','Every hour, at 5 past'],['0 */6 * * *','hourly','Every 6 hours, on the hour'],['0 2 * * *','daily','Every day at 02:00'],['30 3 * * 0','weekly','Every Sunday at 03:30'],['0 1 * * 1,3,5','weekly','Every Monday, Wednesday and Friday at 01:00'],['0 1 * * 1,2,3,4,5','weekly','Weekdays at 01:00'],['45 4 15 * *','monthly','Monthly on the 15th at 04:45'],['15 1 * * 1-5','custom','Custom: 15 1 * * 1-5'],['0 2 31 * *','custom','Custom: 0 2 31 * *']]){
  const state=parseSchedule(cron);
  assert.equal(state.frequency,frequency,cron);assert.equal(scheduleCron(state),cron,cron);assert.equal(describeCron(cron),text,cron);
 }
 assert.equal(scheduleCron({...parseSchedule('0 2 * * 7'),frequency:'weekly'}),'0 2 * * 0');
});
test('the preview lists the next runs and refuses a bad schedule',async()=>{
 const {previewRuns}=await import('../src/backup-defaults.js');
 assert.deepEqual(previewRuns({schedule:'30 3 * * 0',timezone:'America/Chicago'},3,new Date('2026-11-28T12:00:00Z')).runs,['2026-11-29T09:30:00.000Z','2026-12-06T09:30:00.000Z','2026-12-13T09:30:00.000Z']);
 assert.deepEqual(previewRuns({schedule:'not a cron',timezone:'UTC'}),{valid:false,runs:[]});
 assert.throws(()=>previewRuns({schedule:'0 2 * * *',timezone:'Mars/Olympus'}));
 assert.equal((await operator('/settings/backup-defaults/preview',{method:'POST',body:JSON.stringify({schedule:'0 2 * * *',timezone:'UTC'})})).status,200);
 assert.equal((await admin('/settings/backup-defaults/preview',{method:'POST',body:JSON.stringify({schedule:'0 2 * * *',timezone:'UTC'})})).status,200);
});

test('a schedule chosen in Add app wins over the defaults, and a bad one saves nothing',async()=>{
 const before=db.prepare('SELECT COUNT(*) AS n FROM sites').get().n;
 const bad=await admin('/sites',{method:'POST',body:JSON.stringify({serverId:host,name:'bad-policy',config:{containers:['bad-policy']},policy:{schedule:'nope',timezone:'UTC',retention:3,enabled:true}})});
 assert.equal(bad.status,400);assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sites').get().n,before);
 const r=await admin('/sites',{method:'POST',body:JSON.stringify({serverId:host,name:'chosen-app',config:{containers:['chosen-app']},policy:{schedule:'0 */6 * * *',timezone:'Europe/London',retention:3,enabled:false}})});
 assert.equal(r.status,201);
 const policy=db.prepare('SELECT * FROM policies WHERE site_id=?').get((await r.json()).id);
 assert.deepEqual({enabled:policy.enabled,schedule:policy.schedule,timezone:policy.timezone,retention:policy.retention,next_run:policy.next_run},{enabled:0,schedule:'0 */6 * * *',timezone:'Europe/London',retention:3,next_run:null});
});

test('a weekly schedule with no day is refused, never saved as Monday',async()=>{
 const {parseSchedule,scheduleCron}=await import('../web/backup-defaults-schedule.js');
 const empty=scheduleCron({...parseSchedule('30 3 * * 0'),days:[]});
 assert.notEqual(empty.split(/s+/).length,5);
 const site=db.prepare("SELECT site_id FROM policies LIMIT 1").get().site_id,before=db.prepare('SELECT * FROM policies WHERE site_id=?').get(site);
 const r=await admin('/sites/'+site+'/policy',{method:'POST',body:JSON.stringify({enabled:true,schedule:empty,timezone:'UTC',retention:7})});
 assert.equal(r.status,400);assert.deepEqual(db.prepare('SELECT * FROM policies WHERE site_id=?').get(site),before);
});

const incrementalRow=siteId=>db.prepare('SELECT enabled,interval,force_full FROM site_incremental WHERE site_id=?').get(siteId);
const policyRow=siteId=>(({enabled,schedule,timezone,retention})=>({enabled,schedule,timezone,retention}))(db.prepare('SELECT * FROM policies WHERE site_id=?').get(siteId));
const createApp=async(request,body)=>{const r=await request('/sites',{method:'POST',body:JSON.stringify({serverId:host,...body})});assert.equal(r.status,201,await r.clone().text());return (await r.json()).id;};
const putDefaults=async body=>{const r=await admin('/settings/backup-defaults',{method:'PUT',body:JSON.stringify(body)});assert.equal(r.status,200,await r.clone().text());return r.json();};
const fullSet={schedule:'0 2 * * *',timezone:'UTC',retention:7},incSet={schedule:'0 */6 * * *',timezone:'Europe/London',retention:30,interval:2};
const both={startAs:'full',full:fullSet,incremental:incSet};
const staticConfig=root=>({kind:'static',documentRoot:root,containers:[]});

test('defaults saved by 3.0.3 or 3.0.4 read as Full with those values; their schedule switch no longer applies',async()=>{
 db.prepare("INSERT INTO settings VALUES('backup_defaults',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({schedule:'30 3 * * 0',timezone:'America/Chicago',retention:14,enabled:false}));
 const old={schedule:'30 3 * * 0',timezone:'America/Chicago',retention:14};
 assert.deepEqual(await (await operator('/settings/backup-defaults')).json(),{startAs:'full',full:old,incremental:{...old,interval:6},saved:true});
 const site=await createApp(admin,{name:'upgrade-app',config:{containers:['upgrade-app']}});
 assert.deepEqual(policyRow(site),{enabled:1,...old});assert.equal(incrementalRow(site),undefined);
 const wizard=await createApp(admin,{name:'upgrade-wizard',config:{containers:['upgrade-wizard']},policy:{schedule:'0 1 * * *',timezone:'UTC',retention:3,enabled:false}});
 assert.deepEqual(policyRow(wizard),{enabled:0,schedule:'0 1 * * *',timezone:'UTC',retention:3});assert.equal(incrementalRow(wizard),undefined);
});
test('both sets round-trip, mirror the per-app limits and refuse bad values',async()=>{
 const bad=[{...both,startAs:'diff'},{...both,full:{...fullSet,interval:2}},{...both,incremental:{...incSet,interval:0}},{...both,incremental:{...incSet,interval:31}},{...both,incremental:{...incSet,interval:2.5}},
  {...both,incremental:{...fullSet}},{...both,incremental:{...incSet,schedule:'nope'}},{...both,full:{...fullSet,timezone:'Mars/Olympus'}},{...both,full:{...fullSet,retention:0}},{...both,extra:1},{startAs:'full',full:fullSet}];
 for(const body of bad) assert.equal((await admin('/settings/backup-defaults',{method:'PUT',body:JSON.stringify(body)})).status,400,JSON.stringify(body));
 assert.equal((await operator('/settings/backup-defaults',{method:'PUT',body:JSON.stringify(both)})).status,403);
 for(const interval of [1,30]) assert.equal((await putDefaults({...both,incremental:{...incSet,interval}})).incremental.interval,interval);
 assert.deepEqual(await putDefaults(both),{...both,saved:true});
 assert.deepEqual(await (await operator('/settings/backup-defaults')).json(),{...both,saved:true});
 const audit=db.prepare("SELECT detail FROM audit_events WHERE action='settings.backup_defaults' ORDER BY rowid DESC LIMIT 1").get();
 assert.deepEqual(JSON.parse(audit.detail),{startAs:'full',full:fullSet,incremental:incSet});
 assert.deepEqual(await putDefaults({...both,enabled:false}),{...both,saved:true});
 assert.deepEqual(await putDefaults({schedule:'0 4 * * *',timezone:'UTC',retention:9,enabled:false}),{startAs:'full',full:{schedule:'0 4 * * *',timezone:'UTC',retention:9},incremental:incSet,saved:true});
});
test('a new app gets the set of the type new apps start as, and existing apps do not change',async()=>{
 await putDefaults(both);
 const fullApp=await createApp(admin,{name:'starts-full',config:{containers:['starts-full']}});
 assert.deepEqual(policyRow(fullApp),{enabled:1,...fullSet});assert.equal(incrementalRow(fullApp),undefined);
 const fullBefore=db.prepare('SELECT * FROM policies WHERE site_id=?').get(fullApp);
 await putDefaults({...both,startAs:'incremental'});
 const incApp=await createApp(admin,{name:'starts-incremental',config:{containers:['starts-incremental']}});
 assert.deepEqual(policyRow(incApp),{enabled:1,schedule:incSet.schedule,timezone:incSet.timezone,retention:incSet.retention});
 assert.deepEqual({...incrementalRow(incApp)},{enabled:1,interval:2,force_full:3});
 assert.ok(db.prepare("SELECT 1 FROM audit_events WHERE action='site.incremental_update' AND target=?").get(incApp));
 const incBefore={...incrementalRow(incApp)},incPolicy=db.prepare('SELECT * FROM policies WHERE site_id=?').get(incApp);
 await putDefaults({...both,full:{...fullSet,retention:99},incremental:{...incSet,interval:9,retention:99}});
 assert.deepEqual(db.prepare('SELECT * FROM policies WHERE site_id=?').get(fullApp),fullBefore);
 assert.deepEqual(db.prepare('SELECT * FROM policies WHERE site_id=?').get(incApp),incPolicy);assert.deepEqual({...incrementalRow(incApp)},incBefore);
});
test('Add app picks a type and changes its values for that app only, never the defaults',async()=>{
 await putDefaults(both);
 const choice={type:'incremental',schedule:'15 1 * * *',timezone:'UTC',retention:5,enabled:false,interval:30};
 const site=await createApp(admin,{name:'chosen-incremental',config:{containers:['chosen-incremental']},policy:choice});
 assert.deepEqual(policyRow(site),{enabled:0,schedule:'15 1 * * *',timezone:'UTC',retention:5});assert.equal(incrementalRow(site).interval,30);
 const full=await createApp(admin,{name:'chosen-full',config:{containers:['chosen-full']},policy:{...choice,type:'full',interval:undefined}});
 assert.equal(incrementalRow(full),undefined);
 assert.deepEqual(await (await admin('/settings/backup-defaults')).json(),{...both,saved:true});
 const before=db.prepare('SELECT COUNT(*) AS n FROM sites').get().n;
 for(const policy of [{...choice,interval:31},{...choice,type:'differential'},{...choice,schedule:'nope'},{...choice,extra:1}]){
  const r=await admin('/sites',{method:'POST',body:JSON.stringify({serverId:host,name:'chosen-bad',config:{containers:['chosen-bad']},policy})});
  assert.equal(r.status,400,JSON.stringify(policy));
 }
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sites').get().n,before);
});
test('only an administrator chooses the type; an operator gets the default type with their schedule',async()=>{
 await putDefaults({...both,startAs:'incremental'});
 const site=await createApp(operator,{name:'operator-app',config:{containers:['operator-app']},policy:{type:'full',schedule:'0 5 * * *',timezone:'UTC',retention:4,enabled:true}});
 assert.deepEqual(policyRow(site),{enabled:1,schedule:'0 5 * * *',timezone:'UTC',retention:4});
 assert.deepEqual({...incrementalRow(site)},{enabled:1,interval:2,force_full:3});
});
test('a static site is always Full, with the Full set, whatever the defaults or the request say',async()=>{
 await putDefaults({...both,startAs:'incremental'});
 const site=await createApp(admin,{name:'static-default',config:staticConfig('/var/www/example.org')});
 assert.deepEqual(policyRow(site),{enabled:1,...fullSet});assert.equal(incrementalRow(site),undefined);
 const chosen=await createApp(admin,{name:'static-chosen',config:staticConfig('/var/www/example.net'),policy:{type:'incremental',...incSet,enabled:true}});
 assert.equal(incrementalRow(chosen),undefined);
});
test('a backup of an app with incremental backups is named by its kind where it is reported',async()=>{
 const {backupKindText}=await import('../src/incremental.js'),{messageFor}=await import('../src/alerts/events.js'),{kindLabel}=await import('../web/incremental/model.js');
 assert.equal(backupKindText('full',0,4),'Full backup');
 assert.equal(backupKindText('incremental',3,4),'Incremental backup (3 of 4)');
 assert.equal(kindLabel({backupKind:'incremental',chainPosition:2,chainInterval:6}),'Incremental backup (2 of 6)');
 assert.equal(kindLabel({backupKind:'full',chainPosition:0,chainInterval:6}),'Full backup');
 assert.equal(messageFor({type:'backup.succeeded',siteName:'Wiki',serverName:'Server 1',kind:'Incremental backup (3 of 4)'}),'Incremental backup (3 of 4) finished: Wiki on Server 1.');
 assert.equal(messageFor({type:'backup.succeeded',siteName:'Wiki',serverName:'Server 1'}),'Backup finished: Wiki on Server 1.');
});
test('Automatic backups off: the scheduler skips the app, Back up now still works, and on again it is scheduled',async()=>{
 const {tickScheduler}=await import('../src/engine.js');
 await putDefaults({...both,startAs:'incremental'});
 const site=await createApp(admin,{name:'paused-app',config:{containers:['paused-app']},policy:{type:'incremental',schedule:'0 * * * *',timezone:'UTC',retention:5,enabled:false,interval:3}});
 const jobs=()=>db.prepare("SELECT id,status FROM jobs WHERE site_id=? AND type='backup'").all(site);
 assert.deepEqual(policyRow(site),{enabled:0,schedule:'0 * * * *',timezone:'UTC',retention:5});
 assert.equal(db.prepare('SELECT next_run FROM policies WHERE site_id=?').get(site).next_run,null);
 assert.deepEqual({...incrementalRow(site)},{enabled:1,interval:3,force_full:3});
 tickScheduler(new Date(Date.now()+3*3600000));
 assert.deepEqual(jobs(),[],'a paused app is never scheduled');
 const now=await admin('/sites/'+site+'/backup',{method:'POST',body:'{}'});
 assert.equal(now.status,202,'Back up now works while paused');assert.equal(jobs().length,1);
 db.prepare("UPDATE jobs SET status='completed',finished_at=? WHERE site_id=?").run(new Date().toISOString(),site);
 const on=await admin('/sites/'+site+'/policy',{method:'POST',body:JSON.stringify({enabled:true,schedule:'0 * * * *',timezone:'UTC',retention:5})});
 assert.equal(on.status,200);
 const next=db.prepare('SELECT next_run FROM policies WHERE site_id=?').get(site).next_run;assert.ok(next);
 tickScheduler(new Date(Date.parse(next)+1000));
 assert.equal(jobs().filter(job=>job.status==='queued').length,1,'scheduled again once on');
 db.prepare("UPDATE jobs SET status='completed',finished_at=? WHERE site_id=?").run(new Date().toISOString(),site);
});
test('the app Backup schedule stores exactly its type and values: Full, then Incremental again',async()=>{
 const site=await createApp(admin,{name:'switch-app',config:{containers:['switch-app']},policy:{type:'incremental',...incSet,enabled:true}});
 assert.equal((await admin('/sites/'+site+'/incremental',{method:'PUT',body:JSON.stringify({enabled:false,interval:2})})).status,200);
 assert.equal((await admin('/sites/'+site+'/policy',{method:'POST',body:JSON.stringify({enabled:true,...fullSet})})).status,200);
 assert.deepEqual(policyRow(site),{enabled:1,...fullSet});assert.deepEqual({...incrementalRow(site)},{enabled:0,interval:2,force_full:0});
 assert.equal((await admin('/sites/'+site+'/incremental',{method:'PUT',body:JSON.stringify({enabled:true,interval:9})})).status,200);
 assert.deepEqual({...incrementalRow(site)},{enabled:1,interval:9,force_full:3});
 assert.deepEqual(await (await admin('/settings/backup-defaults')).json(),{...both,startAs:'incremental',saved:true});
});
test('backups at the same time: one by default, only an administrator changes it, and only 1 to 4 is accepted',async()=>{
 db.prepare("DELETE FROM settings WHERE key='parallel_jobs'").run();
 assert.deepEqual(await (await operator('/settings/parallel-jobs')).json(),{maxJobs:1});
 assert.equal((await operator('/settings/parallel-jobs',{method:'PUT',body:JSON.stringify({maxJobs:2})})).status,403);
 for(const bad of [{maxJobs:0},{maxJobs:5},{maxJobs:1.5},{maxJobs:'2'},{},{maxJobs:2,extra:1}])assert.equal((await admin('/settings/parallel-jobs',{method:'PUT',body:JSON.stringify(bad)})).status,400,JSON.stringify(bad));
 assert.equal(db.prepare("SELECT 1 FROM settings WHERE key='parallel_jobs'").get(),undefined);
 const saved=await admin('/settings/parallel-jobs',{method:'PUT',body:JSON.stringify({maxJobs:3})});assert.equal(saved.status,200);
 assert.deepEqual(await saved.json(),{maxJobs:3});
 assert.deepEqual(await (await admin('/settings/parallel-jobs')).json(),{maxJobs:3});
 assert.ok(db.prepare("SELECT 1 FROM audit_events WHERE action='settings.parallel_jobs' AND json_extract(detail,'$.maxJobs')=3").get());
 db.prepare("DELETE FROM settings WHERE key='parallel_jobs'").run();
});
test('saved defaults with a time zone this server does not know are refused for a new app, not swapped in silence',async()=>{
 db.prepare("INSERT INTO settings VALUES('backup_defaults',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({startAs:'full',full:{schedule:'0 2 * * *',timezone:'Mars/Olympus_Mons',retention:7},incremental:{schedule:'0 2 * * *',timezone:'UTC',retention:7,interval:6}}));
 const refused=await admin('/sites',{method:'POST',body:JSON.stringify({serverId:host,name:'zone-default-app',config:{containers:['zone-default-app']}})});
 assert.equal(refused.status,400);
 assert.match((await refused.json()).error,/time zone this server does not know/);
 assert.equal(db.prepare("SELECT 1 FROM sites WHERE name='zone-default-app'").get(),undefined);
 const chosen=await createApp(admin,{name:'zone-chosen-app',config:{containers:['zone-chosen-app']},policy:{schedule:'0 1 * * *',timezone:'UTC',retention:3,enabled:true}});
 assert.equal(policyRow(chosen).timezone,'UTC');
 db.prepare("DELETE FROM settings WHERE key='backup_defaults'").run();
});
test('a time zone typed in another case is saved under its real name',async()=>{
 const {saveBackupDefaults}=await import('../src/backup-defaults.js');
 assert.equal(saveBackupDefaults(db,{...both,full:{...fullSet,timezone:'europe/berlin'}}).full.timezone,'Europe/Berlin');
 db.prepare("DELETE FROM settings WHERE key='backup_defaults'").run();
});
