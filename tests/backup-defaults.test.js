import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

// Settings > Backup defaults (issue #304).
const directory=await mkdtemp(join(tmpdir(),'docknest-defaults-'));
Object.assign(process.env,{DATA_DIR:directory,BACKUP_DIR:join(directory,'backups'),BACKUP_STORAGE:'local',MASTER_KEY_FILE:join(directory,'master.key'),SETUP_TOKEN_FILE:join(directory,'setup.token'),SECURE_COOKIES:'false',NODE_ENV:'test',APP_ORIGIN:'http://127.0.0.1:3000'});
await writeFile(process.env.MASTER_KEY_FILE,randomBytes(32).toString('base64'));
const {app}=await import('../src/server.js');
const {db,id}=await import('../src/db.js');
const {digest}=await import('../src/crypto.js');
const {newAppPolicy}=await import('../src/backup-defaults.js');
const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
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

test('with nothing saved, a new app keeps the behaviour of earlier releases',async()=>{
 const read=await (await operator('/settings/backup-defaults')).json();
 assert.deepEqual(read,{schedule:'0 2 * * *',timezone:'Asia/Jerusalem',retention:7,enabled:false,saved:false});
 const policy=await addApp('legacy-app');
 assert.deepEqual({enabled:policy.enabled,schedule:policy.schedule,timezone:policy.timezone,retention:policy.retention,next_run:policy.next_run},{enabled:0,schedule:'0 2 * * *',timezone:'Asia/Jerusalem',retention:7,next_run:null});
});
test('only an administrator saves defaults, and bad values are refused',async()=>{
 const good={schedule:'30 3 * * 0',timezone:'America/Chicago',retention:14,enabled:true};
 assert.equal((await operator('/settings/backup-defaults',{method:'PUT',body:JSON.stringify(good)})).status,403);
 for(const bad of [{...good,timezone:'Mars/Olympus'},{...good,schedule:'not a cron'},{...good,schedule:'0 2 * * * *'},{...good,retention:0},{...good,retention:1001},{...good,extra:1}]){
  assert.equal((await admin('/settings/backup-defaults',{method:'PUT',body:JSON.stringify(bad)})).status,400,JSON.stringify(bad));
 }
 const saved=await admin('/settings/backup-defaults',{method:'PUT',body:JSON.stringify(good)});assert.equal(saved.status,200);
 assert.deepEqual(await saved.json(),{...good,saved:true});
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
 assert.equal(newAppPolicy(db,at).nextRun,'2026-07-02T07:00:00.000Z'); // 02:00 CDT is 07:00 UTC.
 db.prepare("UPDATE settings SET value='{broken' WHERE key='backup_defaults'").run();
 assert.equal(newAppPolicy(db,at).timezone,'Asia/Jerusalem'); // An unreadable value never blocks adding an app.
});

test('the schedule builder round-trips every frequency and leaves anything else as custom cron',async()=>{
 const {parseSchedule,scheduleCron,describeCron}=await import('../web/backup-defaults-schedule.js');
 for(const [cron,frequency,text] of [['5 * * * *','hourly','Every hour, at 5 past'],['0 */6 * * *','hourly','Every 6 hours, on the hour'],['0 2 * * *','daily','Every day at 02:00'],['30 3 * * 0','weekly','Every Sunday at 03:30'],['0 1 * * 1,3,5','weekly','Every Monday, Wednesday and Friday at 01:00'],['0 1 * * 1,2,3,4,5','weekly','Weekdays at 01:00'],['45 4 15 * *','monthly','Monthly on the 15th at 04:45'],['15 1 * * 1-5','custom','Custom: 15 1 * * 1-5'],['0 2 31 * *','custom','Custom: 0 2 31 * *']]){
  const state=parseSchedule(cron);
  assert.equal(state.frequency,frequency,cron);assert.equal(scheduleCron(state),cron,cron);assert.equal(describeCron(cron),text,cron);
 }
 assert.equal(scheduleCron({...parseSchedule('0 2 * * 7'),frequency:'weekly'}),'0 2 * * 0'); // Sunday as 7 is saved as 0.
});
test('the preview lists the next runs and refuses a bad schedule',async()=>{
 const {previewRuns}=await import('../src/backup-defaults.js');
 assert.deepEqual(previewRuns({schedule:'30 3 * * 0',timezone:'America/Chicago'},3,new Date('2026-11-28T12:00:00Z')).runs,['2026-11-29T09:30:00.000Z','2026-12-06T09:30:00.000Z','2026-12-13T09:30:00.000Z']);
 assert.deepEqual(previewRuns({schedule:'not a cron',timezone:'UTC'}),{valid:false,runs:[]});
 assert.throws(()=>previewRuns({schedule:'0 2 * * *',timezone:'Mars/Olympus'}));
 assert.equal((await operator('/settings/backup-defaults/preview',{method:'POST',body:JSON.stringify({schedule:'0 2 * * *',timezone:'UTC'})})).status,200); // Operators edit app schedules too.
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
