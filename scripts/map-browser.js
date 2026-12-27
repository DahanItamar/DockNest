import {chromium} from '@playwright/test';
import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import path from 'node:path';
import {EVENTS_FOR,EVENT_LABEL} from '../web/map/alerts-client.js';
import {providerList} from '../src/alerts/providers/index.js';
import {linkedChecks} from './linked-browser.js';
import {assertQuietFooters} from './footer-rule.js';
import {withBackupStates} from './backup-states-fixture.js';

const base=process.env.TEST_BASE_URL||'http://127.0.0.1:5173',origin=new URL(base).origin,shots=process.env.SHOTS_DIR;
if(shots)await mkdir(shots,{recursive:true});
if(process.env.PANEL_SHOTS)await mkdir(process.env.PANEL_SHOTS,{recursive:true});
const SHOP='5e0f3b1c-6a2d-4c8e-9f10-2b3c4d5e6f70';
const long='very-long-site-name-'.repeat(8)+'.example.com';
const state={
 servers:[
  {id:'b',name:'office-box',host:'b.example.invalid',port:22,username:'root',status:'connected',capabilities:{freeBytes:13*1024**3}},
  {id:'a',name:'media-box',host:'a.example.invalid',port:22,username:'root',status:'connected',capabilities:{freeBytes:57*1024**3,dockerVersion:'27.0.1',composeVersion:'2.29.0',nginx:{installed:false},certbot:{installed:true}}},
  {id:'c',name:'Quiet server with a rather long name that must not break',host:'c.example.invalid',port:22,username:'root',status:'failed'},
  {id:'d',name:'zeta-Srv',host:'d.example.invalid',port:22,username:'root',status:'connected'}
 ],
 sites:[
  {id:SHOP,name:'shop.example.com',serverId:'b',config:{containers:[1,2,3],services:[{container:'db',engine:'postgres',version:'16.2',database:'shop_db'},{container:'cache',engine:'redis',version:'7.4.1'},{container:'app',engine:'generic'}],domains:['shop.example.com']}},
  {id:'2',name:'blog.example.com',serverId:'a',config:{containers:[1],domains:['blog.example.com','www.blog.example.com']}},
  {id:'3',name:long,serverId:'b',config:{containers:[1,2]}},
  {id:'4',name:'api.example.com',serverId:'a'},
  {id:'5',name:'wiki.example.com',serverId:'b'}
 ],
 jobs:[],backups:[{id:'bk1',siteId:SHOP,get capturedAt(){return new Date().toISOString()}},{id:'bk2',siteId:'2'}],policies:[{siteId:'3',enabled:true},{siteId:'4',enabled:false}],audit:[],storage:{used:0,total:1e12},worker:{online:true}
};
const targets={targets:[{id:'t1',name:'nas-backup',kind:'sftp',status:'connected',capacity_bytes:2e12,trackedBytes:8e11,protection:{state:'protected',reason:'append-only',checkedAt:'2026-12-01T00:00:00.000Z',mode:null,days:null}},{id:'t2',name:'offsite-s3',kind:'s3',status:'connected',trackedBytes:5e9,protection:{state:'not-protected',reason:'lock-off',checkedAt:null,mode:null,days:null}}],activeTargetId:'t1'};
let browser;const errors=[];
const alertState={...state,
 servers:[
  {id:'fr',name:'Frankfurt-1',host:'fra.example.invalid',port:22,username:'root',status:'connected',hostKey:'SHA256:Xr3Qw9mYk2LpVt8aBc4DeFg7HjKnRs5UvWx1Zy0AbCd',capabilities:{architecture:'x86_64',totalBytes:160*1024**3,freeBytes:84*1024**3,dockerVersion:'27.3.1',composeVersion:'2.29.7',nginx:{installed:true},certbot:{installed:true}}},
  {id:'ash',name:'Ashburn-1',host:'iad.example.invalid',port:22,username:'root',status:'connected',capabilities:{freeBytes:41*1024**3}},
  {id:'nas',name:'Home NAS',host:'nas.example.invalid',port:22,username:'root',status:'connected',capabilities:{freeBytes:3*1024**3}}
 ],
 sites:[
  {id:'s1',name:'cinderbean.com',serverId:'fr',config:{containers:[1,2,3],domains:['cinderbean.com','www.cinderbean.com']}},
  {id:'s2',name:'harborpaws.com',serverId:'fr',config:{containers:[1,2],domains:['harborpaws.com']}},
  {id:'s3',name:'northwind-docs.com',serverId:'ash',config:{containers:[1]}},
  {id:'s4',name:'cedarandsage.shop',serverId:'ash',config:{containers:[1,2]}},
  {id:'s5',name:'photos.home.lan',serverId:'nas',config:{documentRoot:'/srv/photos'}}
 ],
 backups:[{id:'bk1',siteId:'s1',size:412*1024**2,get capturedAt(){return new Date().toISOString()}},{id:'bk2',siteId:'s2',size:96*1024**2,get capturedAt(){return new Date().toISOString()}}],policies:[{siteId:'s1',enabled:true,nextRun:new Date(Date.now()+864e5).toISOString()},{siteId:'s3',enabled:true},{siteId:'s4',enabled:true}]};
const providers=providerList();
const alertsDb={nodes:[],rules:[],connections:[],seq:1,needReauth:false,testFail:false,reauths:0,calls:[],access:false};
const resetAlerts=(seed=true)=>{
 Object.assign(alertsDb,{nodes:[],rules:[],connections:[],seq:1,needReauth:false,testFail:false,reauths:0,calls:[],access:false});
 if(!seed)return;
 alertsDb.connections.push({id:'k1',provider:'telegram',name:'Ops bot',values:{tokenSet:true,chatId:'-1001234567890'},secretReadable:true,lastTest:'ok',lastTestAt:new Date().toISOString(),editable:true},
  {id:'k2',provider:'email',name:'Fastmail account',values:{host:'smtp.fastmail.com',port:587,security:'starttls',username:'alerts@harborpaws.com',passwordSet:true,from:'alerts@harborpaws.com',to:['ops@harborpaws.com'],subjectPrefix:''},secretReadable:true,lastTest:null,lastSend:'failed',lastSendAt:new Date(Date.now()-36e5).toISOString(),sendError:'The mail server refused the login.',editable:true});
 alertsDb.nodes.push({id:'c1',provider:'telegram',name:'Ops chat',connectionId:'k1',connectionName:'Ops bot',needsConnection:false,prefill:null,lastSend:'ok',lastSendAt:new Date().toISOString(),sendError:null},
  {id:'c2',provider:'email',name:'Team inbox',connectionId:'k2',connectionName:'Fastmail account',needsConnection:false,prefill:null,lastSend:'failed',lastSendAt:new Date(Date.now()-36e5).toISOString(),sendError:'The mail server refused the login.'});
 const rule=(id,node,sourceKind,sourceId,events)=>({id,nodeId:node,channelId:node,sourceKind,sourceId,events,enabled:true});
 alertsDb.rules.push(rule('r1','c1','docknest',null,['server.unreachable','update.available']),rule('r2','c1','server','fr',['server.unreachable','server.disk_low','backup.failed']),rule('r3','c2','site','s1',['backup.failed']),rule('r4','c2','server','nas',['server.disk_low']));
};
const usedBy=(A,id)=>A.nodes.filter(n=>n.connectionId===id).map(n=>({id:n.id,name:n.name}));
const connView=(A,c)=>({...c,usedBy:usedBy(A,c.id)});
const nodeView=(A,n)=>{const c=A.connections.find(x=>x.id===n.connectionId&&x.provider===n.provider);return {...n,connectionId:c?.id||null,connectionName:c?.name||null,needsConnection:!c}};
function alertsApi(req,endpoint){
 const parts=endpoint.split('/').filter(Boolean).slice(1),m=req.method(),body=req.postDataJSON?.()||{},A=alertsDb;
 const ok=json=>({json}),err=(status,error,code,extra={})=>({status,json:{error,...(code?{code}:{}),...extra}});
 if(parts[0]==='connections'){
  if(parts[1]==='providers')return ok({providers});
  if(parts.length===1&&m==='POST'){if(A.needReauth)return err(403,'Verify your own authenticator or recovery code before this change.','REAUTH_REQUIRED');A.calls.push(['connection',JSON.stringify(body)]);const secret=providers.find(p=>p.id===body.provider).fields.filter(f=>f.secret).map(f=>f.key),values={};for(const [k,v] of Object.entries(body.values||{}))if(secret.includes(k))values[k+'Set']=!!v;else values[k]=v;const c={id:'k'+(++A.seq+10),provider:body.provider,name:body.name,values,secretReadable:true,lastTest:null,editable:true};A.connections.push(c);return {status:201,json:connView(A,c)}}
  if(parts[2]==='test'||parts[1]==='test'){A.calls.push(['connection-test',parts[1]]);return A.testFail?err(502,'Telegram could not deliver to this chat. Open the bot in Telegram and press Start, or add it to the group.','TEST_FAILED'):ok({ok:true,delivered:true})}
  return ok({connections:A.connections.map(c=>connView(A,c))});
 }
 const rest=parts.slice(1);
 if(!rest.length)return ok({nodes:A.nodes.map(n=>nodeView(A,n)),rules:A.rules,connections:A.connections.map(c=>connView(A,c)),providers,events:Object.keys(EVENT_LABEL),sourceKinds:['docknest','server','site'],limits:{connections:60,nodes:40,lines:200},settings:{allowPrivateNetwork:false,operatorsManage:A.access},role:req.headers()['x-role']||'admin'});
 if(rest[0]==='nodes'){
  if(rest[2]==='test'){A.calls.push(['test',rest[1]]);const n=A.nodes.find(x=>x.id===rest[1]);if(A.testFail){n.lastSend='failed';return err(502,'Telegram could not deliver to this chat. Open the bot in Telegram and press Start, or add it to the group.','TEST_FAILED')}return ok({ok:true,delivered:true})}
  if(m==='POST'){if(!body.connectionId)return err(400,'Choose a connection for this node first.');const n={id:'c'+(++A.seq+10),provider:body.provider,name:body.name,connectionId:body.connectionId,prefill:null,lastSend:null};A.calls.push(['create',JSON.stringify(body)]);A.nodes.push(n);return {status:201,json:nodeView(A,n)}}
  if(m==='PATCH'){const n=A.nodes.find(x=>x.id===rest[1]);A.calls.push(['update',JSON.stringify(body)]);if(body.name)n.name=body.name;if(body.provider){n.provider=body.provider;n.connectionId=null}if('connectionId' in body)n.connectionId=body.connectionId;return ok(nodeView(A,n))}
  if(m==='DELETE'){A.calls.push(['delete',rest[1]]);A.nodes=A.nodes.filter(x=>x.id!==rest[1]);A.rules=A.rules.filter(r=>r.nodeId!==rest[1]);return ok({deleted:true})}
 }
 if(rest[0]==='rules'){
  if(m==='POST'){const node=body.nodeId||body.channelId;if(A.rules.some(r=>r.nodeId===node&&r.sourceKind===body.sourceKind&&r.sourceId===body.sourceId))return err(409,'This source already has a line to this alert node. Edit that line instead.');const r={id:'r'+(++A.seq+10),enabled:true,...body,nodeId:node,channelId:node};A.calls.push(['rule',JSON.stringify(body)]);A.rules.push(r);return {status:201,json:r}}
  if(m==='PATCH'){const r=A.rules.find(x=>x.id===rest[1]);A.calls.push(['rule-update',JSON.stringify(body)]);Object.assign(r,body);return ok(r)}
  if(m==='DELETE'){A.calls.push(['rule-delete',rest[1]]);A.rules=A.rules.filter(x=>x.id!==rest[1]);return ok({deleted:true})}
 }
 return err(404,'Not found.');
}
const mock={discovers:0,tests:0,needNginx:false,jobStatus:'running',installs:[],previews:[],starts:[],cancels:[],continues:[],switchBacks:0,removals:[],resolves:[],tokens:[],cfSaved:false,askRemove:false,listMoves:[],needReauth:false,reauths:0,siteMoving:false,forceAnyway:false,phase:'running',withDns:true};
const HASH='a'.repeat(64);
function preview({siteId,targetServerId,options}){
 const env=options?.envRewrite?.length||options?.askBeforeSwitch?'-opt':'',id='m-'+siteId+'-'+targetServerId+env;
 const base={id,siteId,targetServerId,ok:true,mailBlocked:true,verdict:'ready',sentence:'Shop is ready to move.',needsMoveAnyway:false,estimateSeconds:180,downtimeSeconds:30,undoDays:7,preflightHash:HASH,blockers:[],warnings:[],advanced:{ports:[{from:80,to:80,changed:false},{from:8080,to:8081,changed:true}],nginx:{file:'/etc/nginx/conf.d/docknest-1.conf',notCopied:['client_max_body_size']},envKeys:[{key:'DATABASE_URL',masked:'postgres://203.0.113.7:5432/app',rewrite:false},{key:'REDIS_HOST',masked:'203.0.113.7',rewrite:false}],dns:{mode:'manual',cloudflareAvailable:false},tests:{mailBlocking:'where the server firewall allows it'},checks:[{id:'disk',status:'ok',title:'Disk space',text:'Plenty of room on the new server.'},{id:'port',status:'warn',title:'Ports',text:'Port 8080 is taken, 8081 will be used.'}]}};
const nginx={id:'nginx',status:'block',title:'media-box needs nginx',text:mock.unsupported?'':'DockNest found Ubuntu 24.04 and can install it for you.',install:{package:'nginx',command:'sudo apt-get update && sudo apt-get install -y nginx',supported:!mock.unsupported,reason:mock.unsupported?'This server packages offer Docker 20.10; this site needs 28 or newer. Install Docker from the Docker repository instead.':undefined}};
 if(mock.needNginx&&targetServerId==='a')return {...base,ok:false,verdict:'blocked',sentence:'Cannot move.',blockers:['media-box needs nginx. Install it, then try again.'],advanced:{...base.advanced,checks:[nginx]}};
 if(targetServerId==='c'||(mock.blockA&&targetServerId==='a'))return {...base,ok:false,verdict:'blocked',sentence:'Cannot move.',blockers:['This server is not connected. Reconnect it first.']};
 if(targetServerId==='d'&&mock.ownership==='warn'){const c={id:'owner-map',status:'warn',title:'Owners and groups',text:'Docker on zeta-Srv runs with remapped user IDs (userns). The app may not read its own files. Check it after the move.'};return {...base,verdict:'ready-with-notes',needsOwnershipCheck:true,warnings:[{id:'owner-map',text:c.text,advanced:false,requiresConfirmation:false,requiresAcknowledgement:true}],advanced:{...base.advanced,checks:[c]}}}
 if(targetServerId==='d'&&mock.ownership==='block'){const c={id:'owner-map',status:'block',title:'Owners and groups',text:'DockNest could not check which user IDs Docker uses on zeta-Srv. Update DockNest on both servers, then check again.'};return {...base,ok:false,verdict:'blocked',sentence:'Cannot move.',needsOwnershipCheck:false,blockers:[c.text],advanced:{...base.advanced,checks:[c]}}}
 if(targetServerId==='d')return {...base,verdict:'ready-with-notes',needsMoveAnyway:true,mailBlocked:false,estimateSeconds:4000,downtimeSeconds:2400,warnings:[{id:'big',text:'The database is large.',advanced:false,requiresConfirmation:true},{id:'extra',text:'Extra note for the advanced list.',advanced:true}]};
 return base;
}
const NAMES=['Check both servers','Copy to the new server','Test the new copy','Switch','Wait for the domain'];
const stepsFor=phase=>{
 const done={running:2,waiting_switch:3,switching:3,waiting_dns:4,done:5,cancelling:1,cancelled:1,rolling_back:1,rolled_back:0,needs_attention:2}[phase]??0;
 return NAMES.map((label,i)=>({step:'s'+i,label,state:i<done?'done':i===done&&!['cancelled','rolled_back','waiting_switch'].includes(phase)?(phase==='needs_attention'?'failed':'running'):'pending'}));
};
function moveState(){
 const p=mock.phase;
 return {id:'m',state:p,steps:[...stepsFor(p),...(mock.retiring?[{step:'retire_old',label:'Disable old copy',state:'running'}]:[])],progress:{running:40,waiting_switch:60,switching:70,waiting_dns:90,done:100,cancelling:20,cancelled:20,rolling_back:30,rolled_back:0,needs_attention:50}[p]??0,
  statusLine:{running:'Copying to the new server.',waiting_switch:'The new copy works. Ready when you are.',cancelling:'Cancelling and cleaning up.',rolling_back:mock.removalWaits?'shop.example.com runs on office-box. DockNest cannot reach media-box; it removes the copy there as soon as that server answers. If media-box is gone for good, choose Finish without the new server.':'Switching back to the old server.',rolled_back:mock.copyLeft?'shop.example.com runs on office-box. DockNest did not remove the copy on media-box: it may still exist there and may start again when that server returns. Remove it there by hand. Containers: shop-web, shop-db. Folders: shop.':'Your app is back on the old server.',done:mock.oldGone?'Done. shop.example.com now runs on media-box. Warning: office-box could not be reached, so the old copy there was not stopped and may start again. When office-box is back, press Disable old copy. If office-box is gone for good, choose Forget the old copy.':'',cleaned:'Done. shop.example.com runs on media-box. DockNest did not stop or remove the old copy on office-box: it may start again when that server returns. Remove it there by hand. Containers: shop-web, shop-db. Folders: shop.',needs_attention:mock.copyUnsure?'shop.example.com is stopped on office-box. DockNest could not confirm that the copy on media-box is stopped, so it did not start shop.example.com by itself. Press Try again when media-box answers, or choose Undo to start shop.example.com on office-box now. Other jobs on office-box wait for your choice, for up to 6 hours.':'The old server did not answer. Check it, then open the move again.'}[p]||'',
  stopReason:mock.copyUnsure?'DockNest cannot confirm that container web on this server belongs to this app, so it does not touch it.':null,
  sourceName:'office-box',targetName:'media-box',actions:{cancel:p==='running'||p==='waiting_switch',switchBack:p==='done'&&!mock.askRemove,removeOldCopy:p==='done',askRemoveOldCopy:p==='done'&&mock.askRemove,forgetOldCopy:p==='done'&&!!mock.oldGone,resolve:p==='needs_attention'?mock.appDown?['retry','undo','finish-without-old-server']:(mock.afterSwitch?['retry',...(mock.oldGone?['finish-without-old-server']:[])]:['retry','undo']):p==='rolling_back'&&mock.removalWaits?['finish-without-new-server']:[],undoNeedsName:p==='needs_attention'&&!!mock.copyUnsure,...(mock.afterSwitch?{switchBack:true}:{}),disableOldCopy:p==='done'&&!!mock.oldGone},copyOnTarget:p==='rolling_back'&&mock.removalWaits?{containers:['shop-web','shop-db'],folders:['shop']}:null,removalWaits:p==='rolling_back'&&!!mock.removalWaits,appStopped:!!mock.appStopped,withoutOldServer:p==='needs_attention'?(mock.appDown?'leave-stopped':mock.oldGone?'finish':null):null,oldCopy:p==='done'&&mock.oldGone?{containers:['shop-web','shop-db'],folders:['shop']}:null,oldCopyForgotten:!!mock.forgotten,cancelLabel:p==='cancelling'?'Cancelling...':'Cancel',error:p==='needs_attention'?'The old server did not answer. Check it, then open the move again.':null,
  dns:mock.withDns?{type:'A',name:'shop.example.com',value:'203.0.113.7'}:null};
}

async function open({role='admin',width=1440,height=900,scheme='light',appState=state,motion=false,touch=false,layer=null,legacy=null,saved=null}={}){
 const context=await browser.newContext({viewport:{width,height},reducedMotion:motion?'no-preference':'reduce',colorScheme:scheme,hasTouch:touch});
 await context.addInitScript(s=>{try{localStorage.setItem('docknest-theme',s)}catch{}},scheme);
 if(legacy)await context.addInitScript(v=>{try{localStorage.setItem('docknest-map-domains:u1',v)}catch{}},legacy);
 if(layer)await context.addInitScript(l=>{try{localStorage.setItem('docknest-map-layer:u1',l)}catch{}},layer);
 if(saved)await context.addInitScript(v=>{try{if(!localStorage.getItem('docknest-map-layout:u1'))localStorage.setItem('docknest-map-layout:u1',v)}catch{}},saved);
 const page=await context.newPage(),offOrigin=[];
 page.on('pageerror',e=>errors.push(e.message));
 context.on('request',req=>{const u=new URL(req.url());if(!['data:','blob:'].includes(u.protocol)&&u.origin!==origin)offOrigin.push(u.href)});
 await page.route('**/api/**',route=>{
  const endpoint=new URL(route.request().url()).pathname;
  const auth={authenticated:true,setupRequired:false,csrfToken:'fixture',user:{id:'u1',name:'Fixture user',role},serverTime:Date.now(),idleExpiresAt:Date.now()+1800000,absoluteExpiresAt:Date.now()+28800000};
  const req=route.request();
  if(endpoint.startsWith('/api/alerts')||endpoint.startsWith('/api/connections')){if(role!=='admin'&&!alertsDb.access)return route.fulfill({status:403,json:{error:'Alerts are managed by an administrator.',code:'ALERTS_ADMIN_REQUIRED'}});return route.fulfill(alertsApi(req,endpoint));}
  if(endpoint==='/api/auth/reauth'){const b=req.postDataJSON();if(b.password==='pw'&&b.code==='123456'){mock.needReauth=false;alertsDb.needReauth=false;mock.reauths++;alertsDb.reauths++;return route.fulfill({json:{ok:true}});}return route.fulfill({status:401,json:{error:'No'}});}
  if(endpoint==='/api/settings/cloudflare-dns'){if(req.method()==='PUT'&&mock.needReauth)return route.fulfill({status:403,json:{error:'Please confirm it is you.',code:'REAUTH_REQUIRED'}});if(req.method()==='PUT'){const t=req.postDataJSON().token;if(t==='bad')return route.fulfill({status:400,json:{error:'Cloudflare did not accept this token.'}});mock.tokens.push(t);mock.cfSaved=true;return route.fulfill({json:{configured:true,zones:['example.com'],savedAt:'2026-10-23T00:00:00Z'}});}return route.fulfill({json:{configured:mock.cfSaved}});}
  if(endpoint.startsWith('/api/moves')){
   const parts=endpoint.split('/').filter(Boolean),body=req.postDataJSON?.()||{};
   if(req.method()==='POST'&&parts.length>=4&&mock.needReauth)return route.fulfill({status:403,json:{error:'Please confirm it is you.',code:'REAUTH_REQUIRED'}});
   if(parts.length===2&&req.method()==='POST'&&mock.siteMoving)return route.fulfill({status:409,json:{error:'raw',code:'SITE_MOVING'}});
   if(parts[3]==='start'&&mock.installRunning)return route.fulfill({status:409,json:{error:'An install is running on this server. Wait for it to finish, then try again.',code:'INSTALL_RUNNING'}});
   if(parts[3]==='start'&&mock.forceAnyway){mock.forceAnyway=false;return route.fulfill({status:409,json:{error:'raw',code:'MOVE_ANYWAY_REQUIRED'}});}
   if(parts.length===2&&req.method()==='POST'){mock.previews.push(body);return route.fulfill({status:201,json:preview(body)});}
   if(parts[3]==='start'){if(mock.changeOnce){mock.changeOnce=false;return route.fulfill({status:409,json:{error:'Something changed.',code:'PREFLIGHT_CHANGED'}});}mock.starts.push({id:parts[2],body});mock.phase='running';return route.fulfill({status:202,json:{ok:true}});}
   if(parts[3]==='continue'){mock.continues.push(body.gate);if(body.gate==='dns'&&mock.dnsWrong)return route.fulfill({status:409,json:{error:'The domain still points to the old server.'}});mock.phase=body.gate==='owner-switch'?'waiting_dns':mock.phase;return route.fulfill({json:{ok:true}});}
   if(parts[3]==='cancel'){mock.cancels.push(parts[2]);mock.phase='cancelled';return route.fulfill({json:{ok:true}});}
   if(parts[3]==='switch-back'){if(mock.newDead&&body.confirmation!=='shop.example.com')return route.fulfill({status:409,json:{error:'DockNest cannot reach media-box to stop the copy there.',code:'SWITCH_BACK_NEEDS_NAME'}});mock.switchBacks++;mock.phase='switched_back';return route.fulfill({status:202,json:{ok:true}});}
   if(parts[3]==='remove-old-copy'){if(body.confirmation!=='shop.example.com')return route.fulfill({status:409,json:{error:'The name does not match.'}});mock.removals.push(body);mock.phase='cleaned';return route.fulfill({status:202,json:{ok:true}});}
   if(parts[3]==='forget-old-copy'){if(body.confirmation!=='shop.example.com')return route.fulfill({status:409,json:{error:'Type the app name to confirm forgetting the old copy.'}});mock.forgotten=true;mock.phase='cleaned';return route.fulfill({json:{ok:true}});}
   if(parts[3]==='disable-old-copy'){mock.disabled=(mock.disabled||0)+1;mock.retiring=true;return route.fulfill({status:202,json:{ok:true}});}
   if(parts[3]==='resolve'){if(mock.copyUnsure&&body.action==='undo'&&body.confirmation!=='shop.example.com')return route.fulfill({status:409,json:{error:'Type the app name to confirm Undo.',code:'UNDO_NEEDS_NAME'}});if(body.action.startsWith('finish-')&&body.confirmation!=='shop.example.com')return route.fulfill({status:409,json:{error:'Type the app name to confirm.'}});mock.resolves.push(body.action);if(body.action==='finish-without-new-server')mock.copyLeft=true;mock.phase={undo:'rolling_back','finish-without-new-server':'rolled_back','finish-without-old-server':'done'}[body.action]||'running';return route.fulfill({json:{ok:true}});}
   if(parts.length===2)return route.fulfill({json:{moves:mock.listMoves}});
   if(parts.length===3)return route.fulfill({json:moveState()});
   return route.fulfill({json:[]});
  }
  if(endpoint==='/api/servers/a/discover'){mock.discovers++;return route.fulfill({json:{containers:[{name:'crm-web',Labels:{'com.docker.compose.project':'crm.example.com','com.docker.compose.service':'web'}},{name:'crm-db',Labels:{'com.docker.compose.project':'crm.example.com','com.docker.compose.service':'db'}},{name:'wiki',Labels:{}}],staticSites:[{documentRoot:'/var/www/landing',name:'landing.example.com',configFiles:[]}]}});}
  if(endpoint==='/api/servers/a/test'){mock.tests++;return route.fulfill({json:{ok:true}});}
  if(endpoint==='/api/storage-targets')return route.fulfill({json:targets});
  if(endpoint==='/api/storage-report')return route.fulfill({json:{generatedAt:new Date().toISOString(),storages:[],sites:[],totals:{packages:0,bytes:0,estimateUpToBytes:0,estimateUpToPercent:0},growth:{days:30,points:[],fromBytes:0,toBytes:0,changeBytes:0},method:''}});
  if(endpoint==='/api/servers/a/install'&&req.method()==='POST'){if(mock.needReauth)return route.fulfill({status:403,json:{error:'Please confirm it is you.',code:'REAUTH_REQUIRED'}});if(mock.alreadyInstalled)return route.fulfill({status:409,json:{error:'Docker is installed but not running. Start it, then check again.',code:'ALREADY_INSTALLED'}});mock.installs.push(req.postDataJSON());mock.jobStatus='running';return route.fulfill({status:202,json:{job:{id:'j1'}}});}
  if(endpoint==='/api/jobs/j1')return route.fulfill({json:{job:{id:'j1',type:'install',status:mock.jobStatus,details:{steps:[{name:'Connected to media-box',status:'completed'},{name:'Package list updated',status:mock.jobStatus==='running'?'running':'completed'},{name:'Installing nginx',status:mock.jobStatus==='running'?'pending':'completed'}]}}}});
  if(endpoint==='/api/updates/progress')return route.fulfill({json:{active:false,state:'idle'}});
  return route.fulfill({json:endpoint==='/api/auth/status'?auth:endpoint==='/api/state'?{...withBackupStates(appState),alertsAccess:role==='admin'||alertsDb.access}:endpoint==='/api/version'?{version:'0.0.0'}:{}});
 });
 await page.goto(base+'/');
 await page.locator('.berry-sidebar').waitFor();
 if(width<900)await page.getByRole('button',{name:'Open navigation'}).click();
 await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Map',exact:true}).click();
 return {context,page,offOrigin};
}
const boxes=(page,sel)=>page.locator(sel).evaluateAll(els=>els.map(e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,id:e.dataset.site||e.id}}));
const overlap=(a,b)=>a.x<b.x+b.w-0.5&&b.x<a.x+a.w-0.5&&a.y<b.y+b.h-0.5&&b.y<a.y+a.h-0.5;
async function fits(page,label){const o=await page.evaluate(()=>({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth}));assert.ok(o.sw<=o.cw,label+': horizontal overflow');}
async function panelShot(loc,scheme,name){if(!shots)return;
 await loc.evaluate(e=>{e.dataset.h=e.style.height;e.style.height='auto';e.style.bottom='auto';e.style.maxHeight='none';const b=e.querySelector('.map-panel-body');if(b)b.style.overflow='visible'});;
 await loc.screenshot({path:path.join(shots,`panel-${name}-${scheme}.png`)});
 await loc.evaluate(e=>{e.style.height=e.dataset.h;e.style.bottom='';e.style.maxHeight='';const b=e.querySelector('.map-panel-body');if(b)b.style.overflow=''});}
async function copyLayout(panel){const pb=await panel.boundingBox();
 for(const b of await panel.locator('.map-copy').all()){const bb=await b.boundingBox(),vb=await b.locator('xpath=preceding-sibling::*[1]').boundingBox();assert.ok(bb.width===32&&bb.height===32,'32 px copy button '+bb.width+'x'+bb.height);const hit=await b.evaluate(e=>{const r=getComputedStyle(e,'::after');return [parseFloat(r.width),parseFloat(r.height),innerWidth]});if(hit[2]<=480)assert.ok(hit[0]>=44&&hit[1]>=44,'44 px copy touch target '+hit);assert.ok(bb.x+bb.width<=pb.x+pb.width+0.5&&vb.x+vb.width<=bb.x,'copy icon is right of its value, inside the panel');}
 assert.equal(await panel.locator('.map-panel-body,.map-dialog-body').first().evaluate(e=>e.scrollWidth<=e.clientWidth),true,'no horizontal clipping in the panel');}
async function shot(page,scheme,size){if(shots)await page.screenshot({path:path.join(shots,`map-${size}-${scheme}.png`)});}
const scaleOf=page=>page.locator('.map-canvas').evaluate(el=>new DOMMatrix(getComputedStyle(el).transform).a);

async function dragSite(page,siteId,serverName,release=true){
 const port=page.locator(`[data-port-site="${siteId}"]`).first(),src=await port.boundingBox(),t=(await page.locator('.map-server',{hasText:serverName}).first().boundingBox());
 await page.mouse.move(src.x+src.width/2,src.y+src.height/2);await page.mouse.down();
 await page.mouse.move(t.x+t.width/2,t.y+t.height/2,{steps:5});
 await page.locator('.map-lines path.warn').waitFor({timeout:5000}).catch(()=>{});
 if(release){await page.mouse.up();}
}
async function dragSiteToEmpty(page,siteId){
 const port=page.locator(`[data-port-site="${siteId}"]`).first(),src=await port.boundingBox(),vp=await page.locator('.map-viewport').boundingBox();
 await page.mouse.move(src.x+src.width/2,src.y+src.height/2);await page.mouse.down();
 await page.mouse.move(src.x-40,Math.min(vp.y+vp.height-60,src.y+90),{steps:5});await page.mouse.up();
}
const dialog=page=>page.getByRole('dialog');
const openMore=async page=>{await page.getByRole('button',{name:'More map actions'}).click();await page.getByRole('menu',{name:'More map actions'}).waitFor()};
const pickMore=async(page,name)=>{await openMore(page);await page.getByRole('menuitem',{name}).click()};
async function reverify(page){const d=page.getByRole('dialog');await d.getByLabel('Password').fill('pw');await d.getByLabel('Authenticator code').fill('123456');await d.getByRole('button',{name:'Verify and continue'}).click();await d.getByRole('group',{name:'Please confirm it is you'}).waitFor({state:'detached'});}
async function trapped(page){
 for(let i=0;i<8;i++){await page.keyboard.press('Tab');assert.equal(await page.evaluate(()=>!!document.activeElement.closest('dialog')),true,'focus trapped');}
}
async function resize(page,width,height){
 await page.setViewportSize({width,height});
 await page.waitForFunction(w=>innerWidth===w&&!!document.querySelector('.map-list')===matchMedia('(max-width:767px)').matches,width);
}
async function moveFlow(page,scheme){
 Object.assign(mock,{previews:[],starts:[],cancels:[],continues:[],switchBacks:0,removals:[],resolves:[],tokens:[],cfSaved:false,askRemove:false,listMoves:[],needReauth:false,reauths:0,siteMoving:false,forceAnyway:false,phase:'running',blockA:false,changeOnce:false,dnsWrong:false,needNginx:false,jobStatus:'running',installs:[]});
 const save=page.getByRole('button',{name:'Save changes'});
 assert.equal(await save.count(),0,'save is hidden when nothing is unsaved');
 await page.locator(`.map-site[data-site="${SHOP}"]`).focus();await page.keyboard.press('Enter');
 await page.locator('.map-panel').getByRole('button',{name:'Move to…'}).click();
 await dialog(page).getByRole('heading',{name:'Move shop.example.com to'}).waitFor();
 await dialog(page).getByText('This server is not connected. Reconnect it first.').waitFor();
 assert.equal(await dialog(page).getByRole('button',{name:/Quiet server/}).isDisabled(),true);
 await page.waitForFunction(()=>![...document.querySelectorAll('dialog button')].some(b=>/Checking/.test(b.textContent)));
 await dialog(page).getByRole('button',{name:/^media-box/}).click();
 await page.getByText(/will move to media-box/).waitFor();
 await page.getByRole('button',{name:'Save changes'}).waitFor();
 await page.getByRole('button',{name:'Cancel',exact:true}).click();
 assert.equal(await save.count(),0);
 await dragSite(page,SHOP,'Quiet server',false);
 await page.locator('.map-server.blocked').getByText('This server is not connected. Reconnect it first.').waitFor();
 await shot(page,scheme,'1440-1-drag-blocked');
 await page.mouse.up();
 await page.getByText(/cannot move to Quiet server.*not connected/).waitFor();
 assert.equal(await save.count(),0,'blocked target keeps save off');
 await dragSite(page,SHOP,'media-box',false);
 await page.locator('.map-server.target').waitFor();
 await shot(page,scheme,'1440-2-drag');
 await page.mouse.up();
 await page.getByText(/will move to media-box/).waitFor();
 await page.getByRole('button',{name:'Save changes'}).waitFor();
 assert.equal(await page.getByRole('button',{name:'Cancel',exact:true}).count(),1);
 await page.getByRole('status').filter({hasText:'Unsaved changes'}).waitFor();
 if(shots)await page.locator('.map-toolbar').screenshot({path:path.join(shots,`map-toolbar-unsaved-${scheme}.png`)});
 await shot(page,scheme,'1440-3-pending');
 await save.click();
 await dialog(page).getByRole('heading',{name:'Ready to move'}).waitFor();
 const d=dialog(page);
 await assertQuietFooters(d,'Move preview footer');
 const gap=await d.evaluate(e=>({sheet:e.getBoundingClientRect().height,body:e.querySelector('.map-dialog-body').scrollHeight+e.querySelector('.map-dialog-foot').offsetHeight}));
 assert.ok(gap.sheet<=gap.body+2,'the move preview fits its content, no empty gap above the buttons: '+JSON.stringify(gap));
 assert.equal(await page.locator('.map-toolbar .primary').count(),1,'Save changes is the only primary button in the toolbar');assert.equal(await page.locator('.map-toolbar .link-action').count(),0,'no underlined link actions in the toolbar');await page.getByRole('status').filter({hasText:'Unsaved changes'}).waitFor();
 await d.getByText('shop.example.com',{exact:false}).first().waitFor();
 await d.getByText('3 minutes').waitFor();await d.getByText('30 s').waitFor();await d.getByText('7 days').waitFor();
 const adv=d.getByRole('button',{name:'Advanced settings'});
 assert.equal(await adv.getAttribute('aria-expanded'),'false');
 assert.equal(await d.getByText('DATABASE_URL').count(),0,'advanced hidden');
 await shot(page,scheme,'1440-4-review');
 await adv.click();
 assert.equal(await d.getByLabel('DATABASE_URL').isChecked(),false,'env rewrite off by default');
 assert.equal(await d.getByLabel('Ask me before switching').isChecked(),false,'ask before switching off by default');
 await d.getByText('Port 8080 is taken, 8081 will be used.').waitFor();
 await d.getByText('Yes. The test copy cannot send email.').waitFor();
 const cfBox=d.getByLabel('Switch DNS for me (Cloudflare)');
 assert.equal(await cfBox.isDisabled(),true,'needs a saved token first');
 await d.getByLabel('Cloudflare token').fill('bad');await d.getByRole('button',{name:'Save token'}).click();
 await d.getByRole('alert').getByText('Cloudflare did not accept this token.').waitFor();
 await d.getByLabel('Cloudflare token').fill('secret-token-123');mock.needReauth=true;await d.getByRole('button',{name:'Save token'}).click();
 await d.getByRole('group',{name:'Please confirm it is you'}).waitFor();await reverify(page);
 await d.getByText('Cloudflare token: Saved').waitFor();
 assert.deepEqual(mock.tokens,['secret-token-123']);
 assert.equal(await page.evaluate(()=>document.body.innerHTML.includes('secret-token-123')||[...document.querySelectorAll('input')].some(i=>i.value.includes('secret-token'))),false,'token never shown again');
 assert.equal(await cfBox.isChecked(),true);await cfBox.uncheck();
 await shot(page,scheme,'1440-5-advanced');
 await trapped(page);
 await page.keyboard.press('Escape');await dialog(page).waitFor({state:'detached'});
 await page.waitForFunction(()=>document.activeElement?.textContent==='Save changes');
 await save.click();await d.getByRole('heading',{name:'Ready to move'}).waitFor();
 await d.getByRole('button',{name:'Advanced settings'}).click();await d.getByText('Cloudflare token: Saved').waitFor();await d.getByLabel('REDIS_HOST').check();
 await d.getByLabel('Ask me before switching').check();
mock.changeOnce=true;mock.needReauth=true;
 mock.forceAnyway=true;
 await d.getByRole('button',{name:'Move',exact:true}).click();
 await d.getByRole('group',{name:'Please confirm it is you'}).waitFor();
 await reverify(page);
 await d.getByText('This move needs your OK first',{exact:false}).waitFor();
 assert.equal(mock.starts.length,0);
 await d.getByRole('button',{name:'Move',exact:true}).click();
 await d.getByText(/Something changed on the servers/).waitFor();
 assert.equal(mock.starts.length,0);
 assert.equal(mock.starts.length,0);
 await d.getByRole('button',{name:'Move',exact:true}).click();
 await d.getByRole('heading',{name:'Moving shop.example.com'}).waitFor();
 assert.deepEqual(mock.previews.at(-1).options,{dnsMode:'manual',envRewrite:['REDIS_HOST'],askBeforeSwitch:true});
 assert.equal(mock.starts[0].id,'m-'+SHOP+'-a-opt');assert.equal(mock.starts[0].body.preflightHash,'a'.repeat(64));assert.equal(mock.starts[0].body.moveAnyway,undefined);
 await d.getByRole('progressbar').waitFor();assert.equal(await d.getByRole('progressbar').getAttribute('aria-valuenow'),'40');
 await d.getByText('Copying to the new server.').waitFor();
 await d.getByRole('listitem').filter({hasText:'Check both servers'}).getByText('done').waitFor({state:'attached'});
 assert.equal(await d.getByRole('button',{name:'Cancel'}).isEnabled(),true,'cancel before the switch');
 assert.equal(await d.locator('[role=status]').count()>=1,true,'live region');
 await shot(page,scheme,'1440-6-moving');
 mock.phase='waiting_switch';
 await d.getByRole('heading',{name:'shop.example.com is ready to switch'}).waitFor({timeout:6000});
 await shot(page,scheme,'1440-6b-switch');
mock.needReauth=true;await d.getByRole('button',{name:'Switch now'}).click();
 await d.getByRole('group',{name:'Please confirm it is you'}).waitFor();
 await shot(page,scheme,'1440-6c-reauth');
 await d.getByLabel('Password').fill('wrong');await d.getByLabel('Authenticator code').fill('000000');await d.getByRole('button',{name:'Verify and continue'}).click();
 await d.getByRole('alert').getByText('That password or code was not right. Try again.').waitFor();
 await reverify(page);
 assert.deepEqual(mock.continues,['owner-switch']);
 mock.phase='switching';
 await d.getByText('The switch has started and cannot be cancelled.').waitFor({timeout:6000});
 assert.equal(await d.getByRole('button',{name:'Cancel'}).isDisabled(),true,'no cancel after the switch');
 mock.phase='waiting_dns';
 await d.getByText(/Waiting for the domain to point here/).waitFor({timeout:6000});
 await d.getByText('A shop.example.com').waitFor();await d.getByText('203.0.113.7',{exact:false}).waitFor();
 assert.equal(await d.getByRole('button',{name:'Copy'}).count(),1);
 await shot(page,scheme,'1440-7-done');
 await d.getByRole('button',{name:'Copy'}).click();
 mock.dnsWrong=true;await d.getByRole('button',{name:'Check DNS now'}).click();
 await d.getByRole('alert').getByText('The domain still points to the old server.').waitFor();
 assert.ok(mock.continues.includes('dns'));mock.dnsWrong=false;
 mock.phase='done';
 await d.getByText('The domain points to the new server.').waitFor({timeout:6000});
 await d.getByRole('button',{name:'Switch back'}).click();
 await d.getByRole('heading',{name:'Switch back to office-box?'}).waitFor();
await d.getByText('stay on media-box (not copied back)',{exact:false}).waitFor();
 await shot(page,scheme,'1440-7c-switchback');
 await d.getByRole('button',{name:'Cancel'}).click();assert.equal(mock.switchBacks,0);
 await d.getByRole('button',{name:'Switch back'}).click();
 await d.getByRole('heading',{name:'Switch back to office-box?'}).waitFor();
 await d.getByRole('button',{name:'Switch back'}).click();
 await d.getByRole('heading',{name:'shop.example.com is back on office-box'}).waitFor({timeout:6000});
 assert.equal(mock.switchBacks,1);
 mock.phase='done';mock.askRemove=true;
 mock.listMoves=[{id:'m',siteId:SHOP,siteName:'shop.example.com',targetServerId:'a',state:'done',actions:{askRemoveOldCopy:true,resolve:[]}}];
 await d.getByRole('button',{name:'Close'}).click();await dialog(page).waitFor({state:'detached'});
 await page.getByText('The old copy can be removed').waitFor();
 await page.getByRole('button',{name:'Open',exact:true}).click();
 await d.getByText('Remove old copy?').waitFor({timeout:6000});
 assert.equal(await d.getByRole('button',{name:'Switch back'}).count(),0,'no switch back after 7 days');
 await d.getByRole('button',{name:'Remove old copy'}).click();
 await d.getByRole('heading',{name:'Remove old copy?'}).waitFor();
 const rm=d.getByRole('button',{name:'Remove old copy'});
 assert.equal(await d.getByLabel('Also delete the old data').isChecked(),false,'delete data unticked');
 assert.equal(await rm.isDisabled(),true,'name required');
 await shot(page,scheme,'1440-7b-remove');
 const fill=async()=>{await d.getByLabel('Type the app name to confirm').fill('shop.example.com');await d.getByLabel('Also delete the old data').check();await d.getByText('The old data will be deleted and cannot be brought back. Shared, mounted and left-out data is kept.',{exact:true}).waitFor();};
 await fill();
 {const size=page.viewportSize(),reopen=async(width,height)=>{await resize(page,width,height);await d.waitFor();if(!await d.getByLabel('Type the app name to confirm').count())await rm.click();await d.getByRole('heading',{name:'Remove old copy?'}).waitFor();await fill();};
  for(const [width,height] of [[1280,900],[390,844]]){await reopen(width,height);await fits(page,`remove dialog ${width}`);assert.ok(await rm.isVisible());await shot(page,scheme,`${width}-7d-remove-data`);}
  await reopen(size.width,size.height);}
mock.needReauth=true;await rm.click();
 await d.getByRole('group',{name:'Please confirm it is you'}).waitFor();
 await reverify(page);
 await d.getByRole('heading',{name:'Old copy removed'}).waitFor({timeout:6000});
 await d.getByRole('heading',{name:'Old copy removed'}).waitFor({timeout:6000});
 assert.deepEqual(mock.removals,[{confirmation:'shop.example.com',deleteData:true}]);
 mock.listMoves=[];mock.askRemove=false;
 await d.getByRole('button',{name:'Close'}).click();await dialog(page).waitFor({state:'detached'});
 assert.equal(await save.count(),0,'pending cleared after finish');
 await page.waitForFunction(()=>document.activeElement?.classList.contains('map-viewport'));
 mock.phase='running';
 for(let i=0;i<5&&!await save.count();i++){await page.waitForLoadState('networkidle');await dragSite(page,SHOP,'media-box');}
 await save.click();
 await d.getByRole('button',{name:'Move',exact:true}).click();
 await d.getByRole('button',{name:'Cancel'}).click();
 await d.getByRole('heading',{name:'Move cancelled'}).waitFor({timeout:6000});
 assert.equal(mock.cancels.length,1);
 await d.getByRole('button',{name:'Close'}).click();
mock.siteMoving=true;await dragSite(page,SHOP,'zeta-Srv');await save.click();
 await d.getByText('This app is already being moved. Wait for that move to finish.').waitFor();
 await d.getByRole('button',{name:'Cancel'}).click();mock.siteMoving=false;
 await dragSite(page,SHOP,'zeta-Srv');await save.click();
 await d.getByText(/offline for a long time/).waitFor();
 const go=d.getByRole('button',{name:'Move',exact:true});
 assert.equal(await go.isDisabled(),true,'long downtime blocks until confirmed');
 await shot(page,scheme,'1440-8-warning');
 await d.getByLabel('I accept about 40 minutes offline').check();assert.equal(await go.isEnabled(),true);
 await go.click();
 await d.getByRole('heading',{name:'Moving shop.example.com'}).waitFor();
 assert.equal(mock.starts.at(-1).body.moveAnyway,true,'Move anyway is sent');
 mock.phase='cancelling';
 await d.getByRole('heading',{name:'Cancelling the move'}).waitFor({timeout:6000});
 assert.equal(await d.getByRole('button',{name:'Cancelling...'}).isDisabled(),true);
 mock.phase='rolling_back';
 await d.getByRole('heading',{name:'Undoing the move'}).waitFor({timeout:6000});
 mock.phase='needs_attention';
 await d.getByRole('alert').getByText('The old server did not answer.',{exact:false}).waitFor({timeout:6000});
 await shot(page,scheme,'1440-8b-attention');
 await d.getByRole('button',{name:'Try again'}).waitFor();
 assert.equal(await d.getByRole('button',{name:'Switch back'}).count(),0,'no switch back before the switch');
 mock.copyUnsure=true;
 await d.getByRole('alert').getByText('could not confirm that the copy on media-box is stopped',{exact:false}).waitFor({timeout:6000});
 await d.getByRole('button',{name:'Undo'}).click();
 await d.getByRole('heading',{name:'Start shop.example.com on office-box again?'}).waitFor();
 await d.getByText('may still be running on media-box',{exact:false}).waitFor();
 await d.getByText('A copy you created again there by hand is not removed',{exact:false}).waitFor();
 await d.getByText('cannot confirm that container web on this server',{exact:false}).waitFor();
 const undo=d.getByRole('button',{name:'Undo'});
 assert.equal(await undo.isDisabled(),true,'the app name is required');
 await d.getByLabel('Type the app name to confirm').fill('shop');assert.equal(await undo.isDisabled(),true);
 await shot(page,scheme,'1440-8c-undo');
 await d.getByRole('button',{name:'Cancel'}).click();
 await d.getByRole('button',{name:'Try again'}).waitFor();assert.deepEqual(mock.resolves,[],'Cancel sends nothing');
 await d.getByRole('button',{name:'Undo'}).click();
 await d.getByLabel('Type the app name to confirm').fill('shop.example.com');
 mock.removalWaits=true;await undo.click();
 await d.getByRole('heading',{name:'Undoing the move'}).waitFor({timeout:6000});
 assert.deepEqual(mock.resolves,['undo']);
 await d.getByRole('button',{name:'Close'}).waitFor();assert.equal(await d.getByRole('button',{name:'Cancel'}).count(),0,'waiting for a server does not trap the dialog');
 mock.copyUnsure=false;mock.afterSwitch=true;mock.oldGone=true;mock.phase='needs_attention';
 await d.getByRole('button',{name:'Switch back'}).waitFor({timeout:6000});
 assert.equal(await d.getByRole('button',{name:'Undo'}).count(),0,'no Undo after the switch');
 await shot(page,scheme,'1440-8d-old-gone');
 await resize(page,390,844);
 assert.equal(await d.evaluate(node=>[...node.querySelectorAll('button')].every(button=>{const box=button.getBoundingClientRect();return box.left>=0&&box.right<=innerWidth&&button.scrollWidth<=button.clientWidth+1})),true,'every button fits on a phone');
 await shot(page,scheme,'390-8d-old-gone');
 await resize(page,1440,1500);
 await d.getByRole('button',{name:'Finish without the old server'}).click();
 await d.getByRole('heading',{name:'Finish without office-box?'}).waitFor();
 await d.getByText('The old copy on office-box is not stopped and may start again when that server returns.',{exact:false}).waitFor();
 const finishOld=d.getByRole('button',{name:'Finish move'});
 assert.equal(await finishOld.isDisabled(),true,'the app name is required');
 await d.getByLabel('Type the app name to confirm').fill('shop.example.com');
 await shot(page,scheme,'1440-8e-finish-old');
 await finishOld.click();
 await d.getByText('the old copy there was not stopped and may start again',{exact:false}).waitFor({timeout:6000});
 await shot(page,scheme,'1440-8f-disable-old');
 mock.newDead=true;await d.getByRole('button',{name:'Switch back'}).click();
 await d.getByRole('heading',{name:'Switch back to office-box?'}).waitFor();
 const back=d.getByRole('button',{name:'Switch back'}),backs=mock.switchBacks;
 assert.equal(await d.getByLabel('Type the app name to confirm').count(),0,'the name is asked only when the new server is gone');
 await back.click();
 await d.getByText('DockNest cannot reach media-box to stop the copy there. It may still run',{exact:false}).waitFor();
 assert.equal(await back.isDisabled(),true,'the app name is required');
 await d.getByLabel('Type the app name to confirm').fill('shop.example.com');assert.equal(await back.isEnabled(),true);
 await shot(page,scheme,'1440-8i-back-new-gone');
 await d.getByRole('button',{name:'Cancel'}).click();assert.equal(mock.switchBacks,backs,'nothing was switched');mock.newDead=false;
 await d.getByRole('button',{name:'Disable old copy'}).click();
 await d.getByRole('button',{name:'Disabling\u2026'}).waitFor({timeout:6000});
 mock.retiring=false;mock.oldGone=false;
 await d.getByText('The domain points to the new server. All done.').waitFor({timeout:6000});
 assert.equal(mock.disabled,1);mock.disabled=0;
 await d.getByRole('button',{name:'Close'}).click();await d.waitFor({state:'detached'});
 mock.afterSwitch=false;mock.removalWaits=false;
 await dragSite(page,SHOP,'media-box');await save.click();
 await d.getByRole('button',{name:'Move',exact:true}).click();
 await d.getByRole('heading',{name:'Moving shop.example.com'}).waitFor();
 mock.removalWaits=true;mock.phase='rolling_back';
 await d.getByRole('heading',{name:'Undoing the move'}).waitFor({timeout:6000});
 await shot(page,scheme,'1440-8g-new-gone');
 await d.getByRole('button',{name:'Finish without the new server'}).click();
 await d.getByRole('heading',{name:'Finish without media-box?'}).waitFor();
 await d.getByText('A copy may still exist on media-box and may start again when that server returns.',{exact:false}).waitFor();
 await d.getByText('shop-web, shop-db').waitFor();
 const finishNew=d.getByRole('button',{name:'Finish move'});
 assert.equal(await finishNew.isDisabled(),true,'the app name is required');
 await d.getByRole('button',{name:'Cancel'}).click();
 await d.getByRole('heading',{name:'Undoing the move'}).waitFor();
 await d.getByRole('button',{name:'Finish without the new server'}).click();
 await d.getByLabel('Type the app name to confirm').fill('shop.example.com');
 await shot(page,scheme,'1440-8h-finish-new');
 mock.needReauth=true;await finishNew.click();await reverify(page);
 await d.getByRole('heading',{name:'Move undone'}).waitFor({timeout:6000});
 await d.getByText('Containers: shop-web, shop-db. Folders: shop.',{exact:false}).waitFor();
 assert.deepEqual(mock.resolves,['undo','finish-without-old-server','finish-without-new-server']);
 mock.removalWaits=false;mock.copyLeft=false;
 await d.getByRole('button',{name:'Close'}).click();
 await dragSite(page,SHOP,'media-box');await save.click();
 await d.getByRole('button',{name:'Move',exact:true}).click();
 await d.getByRole('heading',{name:'Moving shop.example.com'}).waitFor();
 mock.appDown=true;mock.phase='needs_attention';
 await d.getByRole('button',{name:'End move, app stays off'}).click({timeout:6000});
 await d.getByRole('heading',{name:'End the move and leave the app off?'}).waitFor();
 await d.getByText('shop.example.com will not run anywhere after this.',{exact:false}).waitFor();
 await d.getByText('If there is a copy on media-box, DockNest stops it and keeps it, because it may hold the newest data.',{exact:false}).waitFor();
 const stayOff=d.getByRole('button',{name:'End move, app stays off'});
 assert.equal(await stayOff.isDisabled(),true,'the app name is required');
 await d.getByLabel('Type the app name to confirm').fill('shop.example.com');assert.equal(await stayOff.isEnabled(),true);
 assert.equal(await stayOff.evaluate(node=>{const text=document.createRange();text.selectNodeContents(node);return node.getBoundingClientRect().width-text.getBoundingClientRect().width>=24}),true,'the button is wide enough for its text');
 await shot(page,scheme,'1440-8j-finish-app-down');
 await resize(page,390,844);await shot(page,scheme,'390-8j-finish-app-down');await resize(page,1440,1500);
 await d.getByRole('heading',{name:'shop.example.com needs your attention'}).waitFor();
 mock.appDown=false;mock.appStopped=true;mock.removalWaits=true;mock.phase='rolling_back';
 await d.getByRole('button',{name:'Finish without the new server'}).click({timeout:6000});
 await d.getByText('shop.example.com does not run. DockNest ends this move',{exact:false}).waitFor();
 await d.getByRole('button',{name:'Cancel'}).click();mock.appStopped=false;mock.removalWaits=false;
 mock.appDown=false;mock.oldGone=true;mock.phase='done';
 await d.getByRole('button',{name:'Forget the old copy'}).waitFor({timeout:6000});
 for(const width of [360,320,390]){
  await resize(page,width,844);
  await d.getByRole('button',{name:'Disable old copy'}).waitFor();
  const cut=await d.locator('.map-dialog-foot').evaluate(foot=>{const edge=foot.getBoundingClientRect();return [...foot.querySelectorAll('button')].filter(b=>{const box=b.getBoundingClientRect();return b.scrollWidth>b.clientWidth||box.left<edge.left||box.right>edge.right||box.height<44}).map(b=>b.textContent)});
  assert.deepEqual(cut,[],`every button of the finished move fits at ${width}px`);
  await shot(page,scheme,`${width}-8k-old-copy-runs`);
 }
 await d.getByRole('button',{name:'Forget the old copy'}).click();
 await d.getByLabel('Type the app name to confirm').fill('shop.example.com');
 await shot(page,scheme,'390-8k-forget');
 await resize(page,1440,1500);
 await d.getByRole('button',{name:'Forget the old copy'}).click();
 await d.getByRole('heading',{name:'Forget the old copy?'}).waitFor();
 await d.getByText('shop-web, shop-db').waitFor();
 const forget=d.getByRole('button',{name:'Forget old copy'});
 assert.equal(await forget.isDisabled(),true,'the app name is required');
 await d.getByLabel('Type the app name to confirm').fill('shop.example.com');
 await shot(page,scheme,'1440-8k-forget');
 await forget.click();
 await d.getByRole('heading',{name:'Move finished'}).waitFor({timeout:6000});
 await d.getByText('did not stop or remove the old copy on office-box',{exact:false}).waitFor();
 mock.oldGone=false;mock.forgotten=false;
 await d.getByRole('button',{name:'Close'}).click();
 await dragSite(page,SHOP,'media-box');mock.blockA=true;await save.click();
 await d.getByRole('heading',{name:'Cannot move yet'}).waitFor();
 await d.getByRole('alert').getByText('This server is not connected. Reconnect it first.').waitFor();
 assert.equal(await d.getByRole('button',{name:'Move',exact:true}).isDisabled(),true);
 await shot(page,scheme,'1440-9-blocked');
 await d.getByRole('button',{name:'Cancel'}).click();mock.blockA=false;
 mock.ownership='warn';
 await dragSite(page,SHOP,'zeta-Srv');await save.click();
 await d.getByRole('heading',{name:'Ready to move'}).waitFor();
 await d.getByText(/remapped user IDs/).waitFor();
 assert.equal(await d.getByRole('alert').getByText(/remapped user IDs/).count(),0,'findings are a warning, not a block');
 const goOwn=d.getByRole('button',{name:'Move',exact:true});
 assert.equal(await goOwn.isDisabled(),true,'Move waits for I checked these');
 await shot(page,scheme,'1440-9b-ownership');
 await d.getByLabel('I checked these').check();assert.equal(await goOwn.isEnabled(),true);
 await d.getByLabel('I checked these').uncheck();assert.equal(await goOwn.isDisabled(),true,'unticking disables Move again');
 await d.getByLabel('I checked these').check();
 await goOwn.click();
 await d.getByRole('heading',{name:'Moving shop.example.com'}).waitFor();
 assert.equal(mock.starts.at(-1).body.ownershipChecked,true,'the tick is sent to the server');
 mock.phase='rolled_back';
 await d.getByRole('heading',{name:'Move undone'}).waitFor({timeout:6000});
 await d.getByRole('button',{name:'Close'}).click();
 mock.ownership='block';
 await dragSite(page,SHOP,'zeta-Srv');await save.click();
 await d.getByRole('heading',{name:'Cannot move yet'}).waitFor();
 await d.getByRole('alert').getByText(/could not check which user IDs/).first().waitFor();
 assert.equal(await d.getByLabel('I checked these').count(),0,'a failed probe offers no tick');
 assert.equal(await d.getByRole('button',{name:'Move',exact:true}).isDisabled(),true);
 await d.getByRole('button',{name:'Cancel'}).click();mock.ownership=undefined;
}

async function stateIsClean(page,label){
 const save=page.getByRole('button',{name:'Save changes'});
 assert.equal(await save.count(),0,label+': save stays off');
 assert.equal(await page.getByRole('button',{name:'Cancel',exact:true}).count(),0,label+': nothing to cancel');
 assert.equal(await page.locator('.map-lines path.warn, .map-lines path.pending').count(),0,label+': no changed line');
 assert.equal(await page.locator('.map-site.lost').count(),0,label+': no site is unconnected');
}
async function panelChecks(page,scheme){
 const panel=page.locator('.map-panel'),save=page.getByRole('button',{name:'Save changes'});
 const sizes=[];
 const size=async()=>{const b=await panel.boundingBox();sizes.push([Math.round(b.width),Math.round(b.height)])};
 await page.locator(`.map-site[data-site="${SHOP}"]`).click();
 await panel.getByRole('heading',{name:'shop.example.com'}).waitFor();
 assert.equal(await panel.getByRole('heading',{name:'shop.example.com'}).evaluate(e=>document.activeElement===e),true,'panel title is focused on open');
 await panel.getByText('PostgreSQL 16.2 · shop_db').waitFor();await panel.getByText('Redis 7.4.1').waitFor();
 assert.equal(await panel.getByText('Generic').count()+await panel.getByText('app',{exact:true}).count(),0,'only detected databases are listed');
 await panel.locator('dt',{hasText:'Redis 7.4.1'}).waitFor();assert.equal(await panel.locator('dt',{hasText:'Redis 7.4.1'}).locator('xpath=following-sibling::dd').innerText(),'Stopped file copy');
 await panel.getByText(/^Backed up Today /).waitFor();assert.equal(await panel.locator('dt',{hasText:/^Last backup$/}).count(),0,'no duplicate Last backup row');
 assert.equal(await panel.locator('dd',{hasText:/^3$/}).count(),1,'containers show a count, never indexes');
 assert.equal(await panel.getByText('1, 2, 3').count(),0);
 await panel.getByText('nas-backup').waitFor();await panel.getByText('office-box').waitFor();
 assert.equal(await panel.getByRole('button',{name:'Open app'}).count(),1);assert.equal(await panel.getByRole('button',{name:'Move to…'}).count(),1);
 assert.equal(await save.count(),0,'a click is not a change');
 assert.equal(await page.locator('.map-lines path.warn, .map-lines path.pending').count(),0);
 assert.equal(await page.locator('.map-db, .map-domain').count(),0,'no database or domain nodes');
 await size();await shot(page,scheme,'1440-2a-details-site');
 await page.locator('.map-server[data-node="server:b"]').click();
 await panel.getByRole('heading',{name:'office-box'}).waitFor();assert.equal(await panel.count(),1);
 await panel.getByText('Docker').first().waitFor();await size();
 await page.keyboard.press('Escape');await panel.waitFor({state:'detached'});
 await page.waitForFunction(()=>document.activeElement?.dataset?.node==='server:b');
 await page.locator('.map-storage').first().focus();await page.keyboard.press('Enter');
 await panel.getByRole('heading',{name:'nas-backup'}).waitFor();await panel.getByText('Backed up here').waitFor();
 await panel.getByText('shop.example.com').waitFor();await size();
 assert.equal(await panel.getByRole('button',{name:'Open storage'}).count(),1);
 await panel.getByRole('button',{name:'Close'}).click();await panel.waitFor({state:'detached'});
 await page.waitForFunction(()=>document.activeElement?.dataset?.node==='storage:t1');
 await page.locator('.map-server[data-node="server:a"]').click();
 await panel.getByText('27.0.1').waitFor();await panel.getByText('Missing').waitFor();await panel.getByText('Installed').waitFor();
 await size();await shot(page,scheme,'1440-2b-details-server');
 await panel.getByRole('button',{name:'Install nginx'}).click();
 const d=dialog(page);
 await d.getByRole('heading',{name:'Install nginx on media-box'}).waitFor();
 Object.assign(mock,{needReauth:false,installs:[],jobStatus:'running',tests:0});
 await d.locator('.map-dialog-foot').getByRole('button',{name:'Install nginx'}).click();
 await d.getByRole('heading',{name:'Installing nginx'}).waitFor();
 assert.deepEqual(mock.installs,[{package:'nginx'}],'the server panel names no site');
 mock.jobStatus='completed';
 await d.getByRole('heading',{name:'nginx is installed'}).waitFor({timeout:6000});
 await d.getByRole('button',{name:'Check again'}).click();
 await dialog(page).waitFor({state:'detached'});
 assert.equal(mock.tests,1,'server is checked again');
 await panel.getByRole('heading',{name:'media-box'}).waitFor();
 await panel.getByRole('button',{name:'Close'}).click();
 const plus=page.getByRole('button',{name:'Add to the map'});
 await plus.click();
 await panel.getByRole('heading',{name:'Add to the map'}).waitFor();
 await panel.getByText('Connect another server by SSH').waitFor();await panel.getByText('A place to keep backups').waitFor();
 await size();await shot(page,scheme,'1440-2c-add');
 await panel.getByRole('searchbox',{name:'Search'}).fill('stor');
 assert.equal(await panel.getByRole('button',{name:/^Server/}).count(),0,'search filters');
 await panel.getByRole('searchbox',{name:'Search'}).fill('');
 await page.keyboard.press('Escape');await panel.waitFor({state:'detached'});
 await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='Add to the map');
 await plus.click();await panel.getByRole('button',{name:/^Server/}).click();
 await page.getByRole('dialog',{name:'Connect a server'}).waitFor();
 await page.getByRole('button',{name:'Close dialog'}).click();await page.getByRole('dialog').waitFor({state:'detached'});
 assert.equal(await page.locator('.map-plus').count(),4,'+ beside every server, also those with sites');
 await page.locator('[data-node="server:a"]').focus();await page.keyboard.press('Enter');await panel.getByRole('button',{name:'Add an app found here'}).click();
 await panel.getByRole('heading',{name:'Add to media-box'}).waitFor();
 await panel.getByText('Found on this server (3)').waitFor();
 await panel.getByText('Docker · 2 containers').waitFor();await panel.getByText('nginx site · static files').waitFor();
 assert.equal(await panel.getByText('Discover again').count(),1);
 await size();await shot(page,scheme,'1440-2d-add-server');
 await panel.getByRole('searchbox',{name:'Search'}).fill('crm');
 assert.equal(await panel.locator('.map-row').filter({hasNotText:'New app'}).count(),1,'search filters sites');
 await panel.getByRole('searchbox',{name:'Search'}).fill('');
 const pb=await panel.boundingBox(),nl=await panel.getByText('Not listed?').boundingBox(),da=await panel.getByRole('button',{name:'Discover again'}).boundingBox();
 assert.ok(nl.x-pb.x<=32,'Not listed? on the left');assert.ok(pb.x+pb.width-(da.x+da.width)<=32,'Discover again on the right edge');
 const before=mock.discovers;await panel.getByRole('button',{name:'Discover again'}).click();
 await page.waitForFunction(n=>true,before);await panel.getByText('Found on this server (3)').waitFor();
 assert.ok(mock.discovers>before,'discovery runs again');
 for(const z of sizes)assert.deepEqual(z,sizes[0],'every panel is the same size');
 await panel.getByRole('button',{name:/crm.example.com/}).click();
 await panel.waitFor({state:'detached'});
 const w=page.getByRole('dialog',{name:'Discover & add an app'});await w.waitFor();
 await w.getByRole('button',{name:'Select app crm.example.com'}).waitFor();
 await page.waitForFunction(()=>document.querySelector('[aria-label="Select app crm.example.com"]')?.getAttribute('aria-pressed')==='true');
 await page.getByRole('button',{name:'Close dialog'}).click();await page.getByRole('dialog').waitFor({state:'detached'});
 await page.locator('.map-server[data-node="server:b"]').click();
 await panel.getByRole('button',{name:'Open server'}).click();
 await page.getByRole('heading',{level:1,name:'Servers'}).waitFor();
 await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Map',exact:true}).click();
 await page.locator('.map-site').first().waitFor();
 await page.getByRole('button',{name:'Fit to screen'}).click();
}

async function reconnectChecks(page,scheme){
 const save=page.getByRole('button',{name:'Save changes'});
 await dragSiteToEmpty(page,'3');
 await page.locator('.map-site.lost').waitFor();
 await page.getByText('Connect every app to a server to save').waitFor();
 assert.equal(await save.count(),0,'save is off while a site is not connected');
 await page.locator('.map-site.lost .map-caption',{hasText:'Not connected'}).waitFor();
 assert.equal(await page.locator('.map-lines path.warn').count(),1,'dashed amber line');
 assert.equal(await page.locator('.map-lines path.wire').count(),4,'other lines stay');
 assert.equal(await page.getByRole('status').filter({hasText:'Unsaved changes'}).count(),0,'nothing to save while an app is not connected');
 await shot(page,scheme,'1440-3b-not-connected');
 const p5=await page.locator('[data-port-site="5"]').first().boundingBox();await page.mouse.move(p5.x+p5.width/2,p5.y+p5.height/2);await page.mouse.down();
 await page.getByText('Save or cancel the current change first.').waitFor();
 await page.mouse.up();
 await page.getByRole('button',{name:'Cancel',exact:true}).click();
 await stateIsClean(page,'after cancel');
 assert.equal(await page.locator('.map-lines path.wire').count(),5,'line restored');
 await dragSiteToEmpty(page,'3');await page.locator('.map-site.lost').waitFor();
 await dragSite(page,'3','office-box');
 await page.locator('.map-live',{hasText:'stays on office-box'}).waitFor();
 await stateIsClean(page,'back on its own server');
 await dragSiteToEmpty(page,'3');await page.locator('.map-site.lost').waitFor();
 await dragSite(page,'3','media-box');
 await page.getByRole('button',{name:'Save changes'}).waitFor();
 assert.equal(await page.getByText('Connect every app to a server to save').count(),0);
 assert.equal(await page.locator('.map-lines path.pending').count(),1,'new line');
 await page.getByRole('button',{name:'Cancel',exact:true}).click();
 const card=page.locator('.map-site[data-site="3"]');
 await card.focus();await page.keyboard.press('Delete');
 await page.locator('.map-site.lost').waitFor();
 await card.focus();await page.keyboard.press('Enter');
 await page.locator('.map-panel').getByRole('button',{name:'Move to…'}).click();
 const d=dialog(page);
 await d.getByRole('heading',{name:/^Connect .* to$/}).waitFor();
 await page.waitForFunction(()=>![...document.querySelectorAll('dialog button')].some(b=>/Checking/.test(b.textContent)));
 await d.getByRole('button',{name:/^office-box/}).click();
 await page.locator('.map-live',{hasText:'stays on office-box'}).waitFor();
 await stateIsClean(page,'keyboard reconnect');
}
async function installFlow(page,scheme){
 const d=dialog(page),save=page.getByRole('button',{name:'Save changes'});
 if(await page.getByRole('button',{name:'Cancel',exact:true}).count())await page.getByRole('button',{name:'Cancel',exact:true}).click();
 Object.assign(mock,{needNginx:true,needReauth:false,installs:[],jobStatus:'running',blockA:false});
 await dragSite(page,SHOP,'media-box');
 await page.getByRole('button',{name:'Save changes'}).waitFor();
 await save.click();
 await d.getByRole('heading',{name:'Cannot move yet'}).waitFor();
 await d.getByText('media-box needs nginx.',{exact:false}).first().waitFor();
 const sizes=[],feet=[];
 const measure=async()=>{sizes.push(await d.boundingBox());feet.push(await d.locator('.map-dialog-foot button').evaluateAll(bs=>bs.map(b=>{const r=b.getBoundingClientRect();return [r.x,r.y,r.width,r.height].map(Math.round)})))};
 await measure();
 await shot(page,scheme,'1440-9b-install-needed');
 assert.equal(await d.getByRole('button',{name:'Install nginx'}).count(),1);
 await d.getByRole('button',{name:'Show command'}).click();
 await d.getByRole('heading',{name:'Install nginx yourself'}).waitFor();
 await d.getByText('sudo apt-get update && sudo apt-get install -y nginx').waitFor();
 await d.getByRole('button',{name:'Copy'}).waitFor();
 await measure();await shot(page,scheme,'1440-9c-command');
 await d.getByRole('button',{name:'Close'}).click();
 await d.getByRole('heading',{name:'Cannot move yet'}).waitFor();
 await d.getByRole('button',{name:'Install nginx'}).click();
 await d.getByRole('heading',{name:'Install nginx on media-box'}).waitFor();
 await measure();
 mock.needReauth=true;
 await d.locator('.map-dialog-foot').getByRole('button',{name:'Install nginx'}).click();
 await d.getByRole('group',{name:'Please confirm it is you'}).waitFor();
 await shot(page,scheme,'1440-9d-install-confirm');
 await reverify(page);
 await d.getByRole('heading',{name:'Installing nginx'}).waitFor();
 assert.deepEqual(mock.installs,[{package:'nginx',siteId:SHOP}],"a move's install names its site");
 await d.getByText('Connected to media-box').waitFor();
 assert.equal(await d.getByRole('button',{name:'Check again'}).isDisabled(),true,'check again waits for the install');
 await measure();await shot(page,scheme,'1440-9e-installing');
 mock.jobStatus='completed';mock.needNginx=false;
 await d.getByRole('heading',{name:'nginx is installed'}).waitFor({timeout:6000});
 await d.getByRole('button',{name:'Check again'}).click();
 await d.getByRole('heading',{name:'Ready to move'}).waitFor();
 await measure();sizes.pop();feet.pop();
 for(const s of sizes){assert.equal(s.width,sizes[0].width,'same sheet width');assert.equal(s.height,sizes[0].height,'same sheet height');assert.equal(s.x,sizes[0].x);assert.equal(s.y,sizes[0].y)}
 for(const f of feet)assert.deepEqual(f.at(-1),feet[0].at(-1),'primary button in the same place on every step');
 for(const f of feet){assert.equal(f.at(-2)[1],feet[0].at(-2)[1],'secondary link on the same row on every step');assert.equal(f.at(-2)[3],feet[0].at(-2)[3],'secondary link the same height on every step')}
 await d.getByRole('button',{name:'Cancel'}).click();
 await page.getByRole('button',{name:'Cancel',exact:true}).click();
 mock.needNginx=true;mock.unsupported=true;
 await dragSite(page,SHOP,'media-box');await save.click();
 await d.getByRole('heading',{name:'Cannot move yet'}).waitFor();
 assert.equal(await d.getByRole('button',{name:'Install nginx'}).count(),0);
 await d.getByText('packages offer Docker 20.10',{exact:false}).waitFor();
 assert.equal(await d.getByText('DockNest cannot install',{exact:false}).count(),0,'the reason replaces the generic line');
 assert.equal(await d.getByRole('button',{name:'Show command'}).count(),1);
 await d.getByRole('button',{name:'Cancel'}).click();
 await page.getByRole('button',{name:'Cancel',exact:true}).click();
 mock.needNginx=true;mock.unsupported=false;mock.alreadyInstalled=true;
 await dragSite(page,SHOP,'media-box');await save.click();
 await d.getByRole('button',{name:'Install nginx'}).first().click();
 await d.locator('.map-dialog-foot').getByRole('button',{name:'Install nginx'}).click();
 await d.getByRole('alert').getByText('Docker is installed but not running. Start it, then check again.').waitFor();
 assert.equal(await d.locator('.map-dialog-foot').getByRole('button',{name:'Check again'}).count(),1);
 mock.alreadyInstalled=false;mock.needNginx=false;
 await d.locator('.map-dialog-foot').getByRole('button',{name:'Check again'}).click();
 await d.getByRole('heading',{name:'Ready to move'}).waitFor();
 mock.installRunning=true;
 await d.getByRole('button',{name:'Move',exact:true}).click();
 await d.getByRole('alert').getByText('An install is running on this server.',{exact:false}).waitFor();
 mock.installRunning=false;
 await d.getByRole('button',{name:'Cancel'}).click();
 await page.getByRole('button',{name:'Cancel',exact:true}).click();
 mock.needNginx=false;mock.unsupported=false;
}

const portCentre=async(page,sel)=>{const b=await page.locator(sel).first().boundingBox();return [b.x+b.width/2,b.y+b.height/2]};
async function dragAlert(page,from,nodeId){
 const [x,y]=await portCentre(page,`[data-alert-src="${from}"]`),t=await page.locator(`.map-alert[data-alert="${nodeId}"]`).boundingBox();
 await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(t.x+t.width/2,t.y+t.height/2,{steps:6});
 await page.locator('.map-alert.target').waitFor();await page.mouse.up();
}
async function pointOnLine(page,ruleId){
 return page.evaluate(id=>{const p=document.querySelector(`.rule-hit[data-node="rule:${id}"]`),pt=p.getPointAtLength(p.getTotalLength()*0.5),m=p.getScreenCTM();return [m.a*pt.x+m.c*pt.y+m.e,m.b*pt.x+m.d*pt.y+m.f]},ruleId);
}
const sheet=page=>page.getByRole('dialog');
const apanel=page=>page.locator('.map-panel');
const combo=(scope,label)=>scope.getByRole('group',{name:label,exact:true}).locator('.cx-combo');
async function choose(page,scope,label,option){await combo(scope,label).click();const pop=page.locator('.cx-pop');await pop.waitFor();const search=pop.getByRole('searchbox');if(await search.count())await search.fill(option.slice(0,4));await pop.getByRole('option',{name:option}).first().click();await pop.waitFor({state:'detached'})}
const pick=async(page,name)=>{await page.getByRole('radio',{name,exact:true}).check();await page.waitForTimeout(150)};
async function alertsFlow(scheme){
 resetAlerts(true);
 const {context,page,offOrigin}=await open({scheme,appState:alertState,layer:'alerts'});
 await page.locator('.map-alert').first().waitFor();
 assert.equal(await page.locator('.map-alert').count(),2,'two alert nodes');
 assert.equal(await page.locator('.map-docknest').count(),1,'DockNest source node');
 assert.equal(await page.locator('.rule-g').count(),4,'one line per rule');
 assert.equal(await page.locator('.map-lines text').count(),0,'no text on lines');
 await fits(page,'alerts map');
 const handles=await page.evaluate(()=>{const o={};document.querySelectorAll('[data-handle]').forEach(h=>{o[h.dataset.handle]=(o[h.dataset.handle]||0)+1});return o});
 for(const [k,n] of Object.entries(handles))assert.equal(n,1,'one circle for '+k);
 for(const id of ['docknest','fr','ash','nas','s1','s2','s3','s4','s5'])assert.ok(handles['out:'+id]===1,'one output circle on '+id);
 assert.ok(['s1','s2','s3','s4','s5'].every(id=>handles['in:'+id]===1)&&!handles['in:fr']&&!handles['in:docknest'],'inputs on sites only');
 const cards=await page.evaluate(()=>[...document.querySelectorAll('.map-server,.map-site,.map-storage,.map-alert,.map-docknest')].map(e=>{const r=e.getBoundingClientRect();return {id:e.dataset.node||e.dataset.site,x:r.x,y:r.y,w:r.width,h:r.height}}));
 const hits=await page.evaluate(cs=>{const out=[];document.querySelectorAll('.rule-hit').forEach(p=>{const L=p.getTotalLength(),m=p.getScreenCTM(),at=d=>{const q=p.getPointAtLength(d);return [m.a*q.x+m.e,m.d*q.y+m.f]},[x0,y0]=at(0),src=cs.find(c=>Math.abs(x0-(c.x+c.w))<6&&y0>c.y&&y0<c.y+c.h);if(!src)out.push(p.dataset.node+' does not start on a card edge');for(let i=0;i<=L;i+=4){const [x,y]=at(i);if(src&&x>src.x+3&&x<src.x+src.w-3&&y>src.y+3&&y<src.y+src.h-3)out.push(p.dataset.node+' over its own source '+src.id)}});return out},cards);
 assert.deepEqual([...new Set(hits)],[],'every rule line starts on a card edge and never runs over its source card');
 await page.locator('.map-alert[data-alert="c2"] .map-caption.warn').getByText('Last message failed').waitFor();
 await page.locator('.map-alert[data-alert="c1"] .map-caption').getByText('Telegram').waitFor();
 await shot(page,scheme,'1440-alerts-map');
 await page.locator('.map-alert[data-alert="c1"]').focus();await page.keyboard.press('Enter');
 const panel=apanel(page);await panel.getByRole('heading',{name:'Ops chat'}).waitFor();
 await panel.getByRole('tab',{name:'Settings'}).waitFor();await panel.getByRole('tab',{name:'Sends when'}).waitFor();
 assert.match(await combo(panel,'Provider').textContent(),/Telegram/);assert.match(await combo(panel,'Connection').textContent(),/Ops bot/);
 assert.equal(await panel.getByText(/\d{5,}:[A-Za-z0-9_-]{20,}/).count(),0,'no token on screen');
 assert.equal(await panel.getByRole('button',{name:/Delete/}).count(),0,'no delete in the panel');assert.equal(await panel.getByText('Last result').count(),0);
 await panel.getByRole('button',{name:'Send test'}).click();await panel.getByText('Delivered.').waitFor();
 await shot(page,scheme,'1440-alerts-settings');
 alertsDb.testFail=true;await panel.getByRole('button',{name:'Send test'}).click();await panel.getByText(/Open the bot in Telegram and press Start/).waitFor();alertsDb.testFail=false;
 await combo(panel,'Connection').click();const pop=page.locator('.cx-pop');await pop.waitFor();
 assert.deepEqual(await pop.getByRole('option').allTextContents(),['Ops botUsed by Ops chat']);await pop.getByRole('button',{name:'New connection'}).waitFor();
 const cb=await combo(panel,'Connection').boundingBox(),pb=await pop.boundingBox();assert.ok(pb.y>=cb.y+cb.height,'opens downward');
 await page.keyboard.press('Escape');await pop.waitFor({state:'detached'});
 await panel.getByRole('tab',{name:'Sends when'}).click();
 assert.equal(await panel.locator('fieldset.map-src').count(),2,'two sources on Ops chat');
 assert.equal(await panel.getByRole('checkbox').count(),EVENTS_FOR.docknest.length+EVENTS_FOR.server.length,'DockNest and a server offer their own event lists');
 for(const fieldset of await panel.locator('fieldset.map-src').all()){
  const kind=(await fieldset.getAttribute('data-src')).split(':')[0];
  assert.deepEqual(await fieldset.locator('label.map-check').allTextContents(),EVENTS_FOR[kind].map(e=>EVENT_LABEL[e]),kind+' events');
 }
 await shot(page,scheme,'1440-alerts-sends');
 await panel.getByRole('checkbox',{name:'Update available'}).uncheck();await panel.getByRole('button',{name:'Disconnect Frankfurt-1'}).click();
 await panel.getByRole('button',{name:'Cancel'}).click();
 assert.equal(alertsDb.calls.filter(c=>/rule/.test(c[0])).length,0,'cancel changes nothing');
 await page.getByRole('button',{name:'Fit to screen'}).click();
 await dragAlert(page,'site:s2','c2');
 await panel.getByRole('heading',{name:'Team inbox'}).waitFor();
 const block=panel.locator('fieldset[data-src="site:s2"]');await block.waitFor();
 assert.deepEqual(await block.locator('input:checked').evaluateAll(l=>l.map(x=>x.parentElement.textContent)),['Backup failed','Restore test failed']);
 assert.equal(alertsDb.rules.length,4,'nothing is saved until Save');
 await block.getByRole('checkbox',{name:'Backup succeeded'}).check();
 await block.getByRole('checkbox',{name:'Certificate expiring'}).check();await block.getByRole('checkbox',{name:'Certificate renewal failed'}).check();
 await panel.getByRole('button',{name:'Save'}).click();await panel.waitFor({state:'detached'});
 assert.ok(alertsDb.calls.some(c=>c[0]==='rule'&&JSON.parse(c[1]).nodeId==='c2'&&JSON.parse(c[1]).sourceId==='s2'&&JSON.parse(c[1]).events.join()==='backup.failed,backup.succeeded,restore_test.failed,certificate.expiring,certificate.renewal_failed'),'rule saved with nodeId');
 await page.waitForFunction(()=>document.querySelectorAll('.rule-g').length===5);
 await dragAlert(page,'server:ash','c1');await panel.locator('fieldset[data-src="server:ash"]').waitFor();
 assert.deepEqual(await panel.locator('fieldset[data-src="server:ash"] input:checked').evaluateAll(l=>l.map(x=>x.parentElement.textContent)),['Backup failed','Restore test failed','Server unreachable','Disk almost full']);
 await panel.getByRole('button',{name:'Cancel'}).click();
 const [lx,ly]=await pointOnLine(page,'r3');await page.mouse.click(lx,ly);
 await panel.getByRole('heading',{name:'Team inbox'}).waitFor();await panel.locator('fieldset[data-src="site:s1"]').waitFor();
 await panel.getByRole('button',{name:'Disconnect cinderbean.com'}).click();await panel.getByRole('button',{name:'Save'}).click();await panel.waitFor({state:'detached'});
 assert.ok(alertsDb.calls.some(c=>c[0]==='rule-delete'&&c[1]==='r3'));
 await page.locator('.rule-hit').first().focus();await page.keyboard.press('Enter');await panel.waitFor();await panel.getByRole('button',{name:'Cancel'}).click();
 await page.getByRole('button',{name:'Add to the map'}).click();
 await panel.getByRole('button',{name:/Alert node/}).click();
 await panel.getByRole('heading',{name:'New alert node'}).waitFor();
 assert.equal(await panel.getByRole('button',{name:'Send test'}).isDisabled(),true);assert.equal(await panel.getByRole('button',{name:'Save'}).isDisabled(),true);
 await choose(page,panel,'Provider','Telegram');await choose(page,panel,'Connection','Ops bot');
 await choose(page,panel,'Provider','Discord');
 assert.match(await combo(panel,'Connection').textContent(),/No Discord connection yet/,'a new provider clears the Connection');
 assert.equal(await panel.getByRole('button',{name:'Save'}).isDisabled(),true,'Save waits for a Connection');
 await choose(page,panel,'Provider','WhatsApp');
 await combo(panel,'Connection').click();await page.locator('.cx-pop').getByRole('button',{name:'New connection'}).click();
 const d=page.locator('dialog.cx-dialog[open]');await d.getByRole('heading',{name:'New connection'}).waitFor();
 assert.match(await d.locator('.cx-combo').first().textContent(),/WhatsApp/,'the dialog starts with the node provider');
 await d.locator('input[data-key="token"]').fill('EAAGfixtureWhatsAppToken0123456789');await d.locator('input[data-key="phoneNumberId"]').fill('104829371650');await d.locator('input[data-key="to"]').fill('+1 555 0142');
 alertsDb.needReauth=true;await d.getByRole('button',{name:'Save'}).click();await d.getByText('Please confirm it is you').waitFor();
 await shot(page,scheme,'1440-alerts-reauth');
 await d.getByLabel('Password').fill('pw');await d.getByLabel('Authenticator code').fill('123456');await d.getByRole('button',{name:'Verify and continue'}).click();await d.waitFor({state:'detached'});
 await combo(panel,'Connection').filter({hasText:/My WhatsApp/}).waitFor({timeout:10000}).catch(()=>{});
 assert.match(await combo(panel,'Connection').textContent(),/My WhatsApp/,'the new Connection is chosen');
 await panel.getByLabel('Name',{exact:true}).fill('Ops WhatsApp');
 await panel.getByRole('button',{name:'Save'}).click();await panel.waitFor({state:'detached'});
 assert.equal(await page.locator('.map-alert').count(),3,'the new node is on the map');
 assert.ok(!alertsDb.calls.some(c=>c[0]==='create'&&/EAAG/.test(c[1])),'no secret goes in a node');
 await page.locator('.map-alert[data-alert="c1"]').focus();await page.keyboard.press('Delete');
 await sheet(page).getByRole('heading',{name:'Delete Ops chat?'}).waitFor();await sheet(page).getByText('It stops alerts from 2 sources.',{exact:false}).waitFor();
 await shot(page,scheme,'1440-alerts-delete');
 await sheet(page).getByRole('button',{name:'Cancel'}).click();assert.ok(alertsDb.nodes.some(n=>n.id==='c1'));
 const fresh=alertsDb.nodes.at(-1).id,node=page.locator(`.map-alert[data-alert="${fresh}"]`);
 await node.hover();await node.getByRole('button',{name:'Delete Ops WhatsApp'}).click();
 await page.locator('.map-undo').getByText('Ops WhatsApp is deleted.').waitFor();assert.equal(await page.locator('.map-alert').count(),2);
 await page.locator('.map-undo').getByRole('button',{name:'Undo'}).click();await page.waitForFunction(()=>document.querySelectorAll('.map-alert').length===3);
 await page.locator('.map-alert[data-alert="c2"]').focus();await page.keyboard.press('Enter');await panel.getByLabel('Name',{exact:true}).press('Backspace');
 assert.equal(alertsDb.calls.filter(c=>c[0]==='delete').length,1,'Backspace in the name field deletes nothing');await panel.getByRole('button',{name:'Cancel'}).click();
 await page.locator('[data-node="server:nas"]').focus();await page.keyboard.press('Enter');
 await panel.getByRole('button',{name:'Add alert'}).click();
 await sheet(page).getByRole('heading',{name:'Send alerts from Home NAS to'}).waitFor();
 await sheet(page).getByRole('button',{name:/Ops chat/}).click();await panel.locator('fieldset[data-src="server:nas"]').waitFor();
 await panel.getByRole('button',{name:'Cancel'}).click();
 assert.deepEqual(offOrigin,[],'no outside requests');
 await context.close();
}
async function layoutFlow(scheme){
 resetAlerts(true);
 const {context,page}=await open({scheme,appState:alertState,layer:'alerts'});
 await page.locator('.map-site[data-site="s2"]').waitFor();
 const dashes=await page.evaluate(()=>[...document.querySelectorAll('.map-lines .wire,.map-lines .backup,.map-lines .rule')].map(p=>getComputedStyle(p).strokeDasharray));
 assert.ok(dashes.length>8&&dashes.every(d=>d==='none'),'all lines are solid');
 await page.locator('.map-server',{hasText:'Frankfurt-1'}).hover();
 assert.ok(await page.locator('.map-lines .lit').count()>=3,'connected lines light up');assert.ok(await page.locator('.map-lines .dim').count()>0,'other lines dim');
 assert.ok(await page.locator('.map-site.lit').count()>=2,'sites at the ends light up');
 await page.mouse.move(5,5);assert.equal(await page.locator('.map-lines .lit').count(),0);
 await page.locator('.map-site[data-site="s2"]').click();await page.locator('.map-panel').waitFor();
 await page.mouse.move(5,5);assert.ok(await page.locator('.map-lines .lit').count()>0,'selection stays');
 await page.keyboard.press('Escape');await page.waitForTimeout(200);assert.equal(await page.locator('.map-lines .lit').count(),0);
 await page.locator('.map-site[data-site="s2"]').click();const vp=await page.locator('.map-viewport').boundingBox();
 await page.mouse.click(vp.x+8,vp.y+8);assert.equal(await page.locator('.map-lines .lit').count(),0,'a click on the empty canvas clears it');
 await page.keyboard.press('Escape');await page.getByRole('button',{name:'Fit to screen'}).click();
 const node=page.locator('.map-site[data-site="s2"]'),before=await node.boundingBox();
 await openMore(page);assert.equal(await page.getByRole('menuitem',{name:'Tidy up'}).isDisabled(),false,'Tidy up is always clickable');await page.keyboard.press('Escape');assert.equal(await page.getByRole('button',{name:'Undo'}).isDisabled(),true,'nothing to undo yet');
 await page.mouse.move(before.x+before.width/2,before.y+before.height/2);await page.mouse.down();await page.mouse.move(before.x+before.width/2+90,before.y+before.height/2+60,{steps:6});await page.mouse.up();
 const after=await node.boundingBox();assert.ok(after.x-before.x>60&&after.y-before.y>40,'the node moved');
 assert.equal(await page.locator('.map-panel').count(),0,'a drag does not open the panel');
 await page.keyboard.press('Control+z');await page.waitForTimeout(150);const undone=await node.boundingBox();assert.ok(Math.abs(undone.x-before.x)<6&&Math.abs(undone.y-before.y)<6,'undo puts it back '+JSON.stringify([before,after,undone]));
 await page.keyboard.press('Control+Shift+z');await page.waitForTimeout(150);assert.ok((await node.boundingBox()).x-before.x>60,'redo');
 await pickMore(page,'Tidy up');await page.waitForTimeout(150);const tidy=await node.boundingBox();assert.ok(Math.abs(tidy.x-before.x)<6&&Math.abs(tidy.y-before.y)<6,'Tidy up re-sorts at once');
 await page.getByRole('button',{name:'Undo'}).click();await page.waitForTimeout(150);assert.ok((await node.boundingBox()).x-before.x>60,'undo after Tidy up brings the layout back');
 await page.getByRole('button',{name:'Add to the map'}).click();
 await page.locator('.map-panel').getByRole('button',{name:/Alert node/}).dragTo(page.locator('.map-viewport'),{targetPosition:{x:300,y:400}});
 await page.locator('.map-ghost').waitFor();await page.locator('.map-panel').getByRole('heading',{name:'New alert node'}).waitFor();
 await shot(page,scheme,'1440-alerts-ghost');
 await page.locator('.map-panel').getByRole('button',{name:'Cancel'}).click();assert.equal(await page.locator('.map-ghost').count(),0,'Cancel removes the ghost');await page.locator('.map-panel').waitFor({state:'detached'});await page.waitForTimeout(50);
 await page.locator('[data-node="server:fr"]').focus();await page.keyboard.press('Enter');
 const panel=page.locator('.map-panel');
 for(const t of ['fra.example.invalid','Port 22, user root','x86_64','90.2 GB free of 172 GB'])await panel.getByText(t).waitFor();
 await panel.getByRole('button',{name:'Copy address'}).waitFor();await panel.getByRole('button',{name:'Copy host key'}).waitFor();await shot(page,scheme,'1440-details-server');await panelShot(panel,scheme,'server-1440');await copyLayout(panel);
 await page.keyboard.press('Escape');await page.locator('[data-node="site:s1"]').focus();await page.keyboard.press('Enter');
 await panel.getByRole('link',{name:'cinderbean.com',exact:true}).waitFor();await panel.getByRole('button',{name:'Copy cinderbean.com',exact:true}).waitFor();await panel.getByText('432 MB').waitFor();await panelShot(panel,scheme,'site-1440');await copyLayout(panel);await panel.getByText(/Next run/).waitFor();await shot(page,scheme,'1440-details-site');
 await page.keyboard.press('Escape');await pick(page,'Backups');await page.locator('[data-node="storage:t1"]').focus();await page.keyboard.press('Enter');await panel.getByText('Apps using it').waitFor();assert.match(await panel.locator('.map-defs>div',{hasText:'Delete protection'}).innerText(),/Protected \(append-only\)/);assert.equal(await page.locator('[data-node="storage:t1"] .map-badge.ok').count(),1);assert.equal(await page.locator('[data-node="storage:t2"] .map-badge.warn').count(),1);assert.match(await page.locator('[data-node="storage:t2"]').getAttribute('aria-label'),/Delete protection: Not protected/);await panel.getByText('Last upload').waitFor();
 await context.close();
 {const {context:c2,page:p2}=await open({role:'operator',appState:alertState});await p2.locator('.map-site[data-site="s2"]').waitFor();await p2.getByRole('button',{name:'More map actions'}).click();assert.equal(await p2.getByRole('menuitem',{name:'Tidy up'}).count(),0,'no layout actions for operators');assert.equal(await p2.getByRole('button',{name:'New group'}).count()+await p2.getByRole('button',{name:'Undo',exact:true}).count(),0,'no group or undo buttons for operators');await p2.keyboard.press('Escape');
  const b0=await p2.locator('.map-site[data-site="s2"]').boundingBox(),s0=await p2.locator('.map-server').first().boundingBox();await p2.mouse.move(b0.x+30,b0.y+30);await p2.mouse.down();await p2.mouse.move(b0.x+130,b0.y+130,{steps:4});await p2.mouse.up();
  const b1=await p2.locator('.map-site[data-site="s2"]').boundingBox(),s1=await p2.locator('.map-server').first().boundingBox();assert.ok(Math.abs((b1.x-b0.x)-(s1.x-s0.x))<1,'the whole map panned, the node did not move on its own');await c2.close();}
}
async function quietAppsFlow(scheme){
 const daysAgo=days=>new Date(Date.now()-days*864e5).toISOString(),blank={lastBackup:null,lastGoodBackup:null,hasCheckedBackup:false,locked:false,failedBackupJob:null,attentionJob:null};
 const last=(days,targetId)=>({id:'old-'+days,capturedAt:daysAgo(days),size:412*1024**2,targetId});
 const appState={...state,sites:state.sites.map(site=>site.id===SHOP?{...site,restoreTestFailed:true}:site),policies:[],jobs:[],backups:[],backupStates:{[SHOP]:{...blank,lastBackup:last(2,null),hasCheckedBackup:true},'2':{...blank,lastBackup:last(3,'t1'),hasCheckedBackup:true},'4':{...blank,lastBackup:last(9,'t2'),failedBackupJob:{id:'job-old',status:'failed',createdAt:daysAgo(2)}},'3':{...blank,lastBackup:last(4,'t1'),locked:true,failedBackupJob:{id:'job-locked',status:'recovery_required',createdAt:daysAgo(4)}}}};
 const [vault,signedOut]=targets.targets;vault.lastTestFailedAt=daysAgo(3);Object.assign(signedOut,{needsReconnect:true,lastTestFailedAt:daysAgo(3)});
 try{
  for(const width of [1280,390]){
   const {context,page}=await open({scheme,width,height:width===390?844:900,appState}),desktop=width===1280,panel=desktop?page.locator('.map-panel'):dialog(page);
   await page.locator(desktop?'.map-site':'.map-list').first().waitFor();
   const app=name=>desktop?page.locator('.map-site',{hasText:name}):page.locator('.map-list li',{hasText:name}),storage=name=>desktop?page.locator('.map-storage',{hasText:name}):page.locator('.map-list-store>div',{hasText:name});
   for(const layer of ['Apps','Backups']){
    await pick(page,layer);
    assert.match(await app(long).innerText(),/Needs recovery/,layer+': an app that waits for a recovery check needs attention');
    if(desktop){assert.equal(await app(long).locator('.map-badge.warn').count(),1);assert.match(await app(long).getAttribute('aria-label'),/Needs recovery/);}
    for(const [name,words] of [['shop.example.com','Restore test failed'],['wiki.example.com','Not backed up yet']]){
     assert.ok((await app(name).innerText()).includes(words),layer+': '+name+' says '+words);
     if(desktop){assert.equal(await app(name).locator('.map-badge.warn').count(),1,name+' has no green check');assert.ok((await app(name).getAttribute('aria-label')).includes(words));}
     else assert.ok((await app(name).getByRole('button').first().getAttribute('aria-label')).includes(words));
    }
    if(desktop)assert.equal(await app('blog.example.com').locator('.map-badge.ok').count(),1,'a healthy app keeps its green check');
   }
   assert.match(await storage('nas-backup').innerText(),/Last test failed/);
   assert.match(await (desktop?storage('nas-backup'):storage('nas-backup').getByRole('button')).getAttribute('aria-label'),/The last test failed/);
   assert.match(await storage('offsite-s3').innerText(),/Needs sign-in/);
   assert.match(await (desktop?storage('offsite-s3'):storage('offsite-s3').getByRole('button')).getAttribute('aria-label'),/Needs sign-in/);
   assert.equal(await page.getByText('Last test failed').count(),1,'only the storage whose last test failed says so');
   assert.match(await app('blog.example.com').innerText(),/Backed up 3 days ago/,'the last backup comes from the per-app state, not from the newest backups');
   assert.match(await app('api.example.com').innerText(),/Last backup failed/,'and so does the failed backup');
   assert.match(await app('wiki.example.com').innerText(),/Not backed up yet/);
   await shot(page,scheme,width+'-quiet-apps');
   if(desktop){
    assert.equal(await page.locator('.map-lines path.backup').count(),4,'the apps are drawn to the storage that holds their last backup');
    await openMore(page);
    const [svg]=await Promise.all([page.waitForEvent('download'),page.getByRole('menuitem',{name:'Export as SVG'}).click()]),svgText=await readFile(await svg.path(),'utf8');
    for(const words of ['Backed up 3 days ago','Last backup failed','Needs recovery','Not backed up yet','Restore test failed'])assert.ok(svgText.includes(words),'the export says '+words);
    await app(long).focus();await page.keyboard.press('Enter');await panel.getByText('Needs recovery').waitFor();
    await panel.getByText('Review the recovery first. Until then, this app cannot be moved or changed.').waitFor();
    for(const name of ['Move to…','Edit'])assert.equal(await panel.getByRole('button',{name,exact:true}).count(),0,name+' is refused by the server for a locked app');
    await panel.getByRole('button',{name:'Review recovery',exact:true}).waitFor();
    await shot(page,scheme,'locked-panel');await page.keyboard.press('Escape');
    assert.doesNotMatch(await app(long).getAttribute('aria-label'),/Delete to disconnect/);assert.match(await app('blog.example.com').getAttribute('aria-label'),/Delete to disconnect/);
    await app(long).focus();await page.keyboard.press('Delete');await page.getByText(/ needs recovery\. Review the recovery first\.$/).waitFor();
    const lockedId=await app(long).getAttribute('data-site');await page.locator(`[data-port-site="${lockedId}"]`).dispatchEvent('pointerdown',{button:0,pointerId:1,clientX:10,clientY:10,bubbles:true});
    assert.equal(await page.getByRole('button',{name:'Save changes'}).count(),0,'a locked app cannot be taken off its server');
    await page.locator('[data-node="storage:t1"]').focus();await page.keyboard.press('Enter');
   }else{
    await app(long).getByRole('button',{name:/^More actions for /}).click();
    await page.getByRole('menuitem',{name:'Review recovery'}).waitFor();assert.equal(await page.getByRole('menuitem',{name:'Move to…'}).count(),0);
    await shot(page,scheme,'390-locked-menu');await page.keyboard.press('Escape');
    await page.getByRole('button',{name:/^Details for nas-backup/}).click();
   }
   const value=name=>panel.locator('.map-defs>div').filter({has:page.locator('dt',{hasText:new RegExp('^'+name+'$')})}).locator('dd');
   assert.equal(await value('Status').innerText(),'Last test failed');
   assert.match(await value('Test failed').innerText(),/^\d{2}\/\d{2}\/\d{4} \| \d/);
   for(const name of ['Status','Test failed'])assert.equal(await value(name).evaluate(cell=>cell.scrollWidth<=cell.clientWidth),true,name+' fits its row');
   await panel.getByText('Last upload').waitFor();
   await fits(page,'storage panel '+width);await shot(page,scheme,width+'-storage-test-failed');
   await context.close();
  }
 }finally{delete vault.lastTestFailedAt;delete signedOut.lastTestFailedAt;delete signedOut.needsReconnect;}
}
async function attentionRuleFlow(scheme){
 resetAlerts(false);
 const good={...state.sites[1],config:{containers:[1]}},passed={id:'b',capturedAt:new Date().toISOString(),size:1,targetId:null,integrity:'passed'},base={lastBackup:passed,hasCheckedBackup:true,locked:false,failedBackupJob:null,attentionJob:null};
 const keys={state:'red',keys:[{ruleId:'r',app:null,name:'APP_KEY',location:'env:web',fingerprint:'0a1b2c3d',status:'missing',reasonCode:'not-included',reason:'The file is not one of the files this app backs up.'}],changed:[],knownGood:null};
 const damaged={...base,lastBackup:{...passed,integrity:'failed'}},failedJob={id:'job-f',status:'failed',createdAt:new Date().toISOString()};
 const cases=[['never',{},{...base,lastBackup:null,hasCheckedBackup:false},'Not backed up yet'],['failing',{},{...base,failedBackupJob:failedJob},'Last backup failed'],['damaged',{},damaged,'Backup check failed'],['tested',{restoreTestFailed:true},base,'Restore test failed'],['keyless',{keys},base,'A key is missing from the last backup'],['review',{reviewDue:true},base,'Needs review'],['locked',{},{...base,locked:true},'Needs recovery'],['loose',{serverId:null},base,'Not connected'],['several',{keys,restoreTestFailed:true,reviewDue:true},damaged,'A key is missing from the last backup'],['healthy',{},base,null]];
 const appState={...state,servers:state.servers.filter(s=>s.status!=='failed'),policies:[],jobs:[],backups:[],sites:cases.map(([id,extra])=>({...good,id,name:id+'.example.com',...extra})),backupStates:Object.fromEntries(cases.map(([id,,value])=>[id,value]))};
 const warned=cases.filter(x=>x[3]).length;
 for(const width of [1440,390]){
  const {context,page}=await open({scheme,width,height:width===390?844:900,appState}),desktop=width===1440;
  await page.locator(desktop?'.map-site':'.map-list').first().waitFor();
  await page.getByText(warned+' need attention').filter({visible:true}).waitFor();
  const app=name=>desktop?page.locator(`.map-site[data-site="${name}"]`):page.locator('.map-list li',{hasText:name+'.example.com'});
  for(const [id,,,words] of cases){
   const node=app(id),label=await (desktop?node:node.getByRole('button').first()).getAttribute('aria-label');
   if(desktop){assert.equal(await node.locator('.map-badge.warn').count(),words?1:0,id);assert.equal(await node.locator('.map-badge.ok').count(),words?0:1,id+' is green only when nothing lists it');}
   if(words){assert.ok((await node.innerText()).includes(words),id+' says '+words);assert.ok(label.includes(desktop&&id==='loose'?'Not on a server':words),id+' reads '+words);}
  }
  if(desktop){
   assert.equal(await page.locator('.map-site .map-badge.warn').count(),warned,'the count is the number of warning nodes');
   const overflow=await page.locator('.map-site .map-label').evaluateAll(list=>{const boxes=list.map(e=>e.getBoundingClientRect());return boxes.some((a,i)=>boxes.some((b,j)=>i<j&&a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom))});
   assert.equal(overflow,false,'no label covers another');
   const covered=await page.locator('.map-site').evaluateAll(nodes=>nodes.flatMap(node=>{const a=node.querySelector('.map-label').getBoundingClientRect();return nodes.filter(other=>other!==node).filter(other=>{const b=other.querySelector('.map-badge').getBoundingClientRect();return a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom}).map(other=>node.dataset.site+' covers '+other.dataset.site)}));
   assert.deepEqual(covered,[],'no label covers the badge of another app');
  }
  await shot(page,scheme,width+'-attention-rule');
  for(const [id,expected] of [['damaged',['Backup check failed']],['several',['A key is missing from the last backup','Backup check failed','Restore test failed','Needs review']]]){
   if(desktop){await app(id).focus();await page.keyboard.press('Enter');}else await app(id).getByRole('button').first().click();
   const panel=desktop?page.locator('.map-panel'):dialog(page);
   await panel.locator('.map-problems').waitFor();
   assert.deepEqual((await panel.locator('.map-problems .status').allInnerTexts()).map(x=>x.trim()),expected);
   assert.equal(await panel.locator('.map-problems .map-caption').filter({hasText:/^Backed up .+/}).count(),1,'the date of the last backup stays next to the reasons');
   await shot(page,scheme,width+'-panel-'+id);
   await page.keyboard.press('Escape');await panel.waitFor({state:'hidden'});
  }
  await fits(page,'attention rule '+width);
  await context.close();
 }
}
async function layersFlow(scheme){
 resetAlerts(true);
 {
  const {context,page}=await open({scheme});
  await page.locator('.map-site').first().waitFor();
  await page.getByRole('radio',{name:'Alerts',exact:true}).waitFor({state:'attached'});
  const names=await page.getByRole('radio').evaluateAll(l=>l.map(e=>e.parentElement.innerText.trim()));
  assert.deepEqual(names,['Apps','Backups','Alerts'],'only the layers this person can use are offered');
  assert.equal(await page.getByRole('radio',{name:'Apps',exact:true}).isChecked(),true,'Apps is the default layer');
  assert.equal(await page.locator('.map-server').count()+await page.locator('.map-site').count(),9,'servers and apps are always shown');
  assert.equal(await page.locator('.map-storage,.map-alert,.map-docknest,.map-dnode').count(),0,'the Apps layer draws no storage, alert or domain nodes');
  assert.equal(await page.getByRole('button',{name:'Coverage',exact:true}).count(),0,'the Coverage toggle is now the Backups layer');
  await pick(page,'Backups');
  assert.equal(await page.locator('.map-storage').count(),2);
  assert.equal(await page.locator('.map-lines path.backup').count(),3);
  await page.getByText('Backups layer: each app shows its last backup.').waitFor();
  await page.locator(`.map-site[data-site="${SHOP}"] .map-caption`).getByText(/^Backed up /).waitFor();
  await page.locator('.map-site[data-site="4"] .map-caption').getByText('Not backed up yet').waitFor();
  await pick(page,'Alerts');
  assert.equal(await page.locator('.map-storage').count(),0,'a hidden layer is not drawn');
  assert.equal(await page.locator('.map-docknest').count(),1,'the Alerts layer draws DockNest and its channels');
  assert.equal(await page.locator('.map-alert').count(),2);
  assert.equal(await page.locator('.map-lines path.backup').count(),0,'and no backup lines');
  await pick(page,'Backups');
  await openMore(page);
  await page.getByText('Saves the map as you see it. Names and links only.').waitFor();
  const [png]=await Promise.all([page.waitForEvent('download'),page.getByRole('menuitem',{name:'Export as PNG'}).click()]);
  assert.match(png.suggestedFilename(),/^docknest-map-\d{4}-\d{2}-\d{2}\.png$/);
  const pngBytes=await readFile(await png.path());
  assert.deepEqual([...pngBytes.subarray(0,8)],[137,80,78,71,13,10,26,10],'a real PNG');assert.ok(pngBytes.length>3000,'the PNG has content');
  await page.getByText(/^Map saved as docknest-map-.*\.png\.$/).waitFor();
  await openMore(page);
  const [svg]=await Promise.all([page.waitForEvent('download'),page.getByRole('menuitem',{name:'Export as SVG'}).click()]);
  assert.match(svg.suggestedFilename(),/\.svg$/);
  const svgText=await readFile(await svg.path(),'utf8');
  for(const word of ['media-box','shop.example.com','nas-backup','offsite-s3'])assert.ok(svgText.includes(word),'the SVG names '+word);
  assert.ok(!/b\.example\.invalid|a\.example\.invalid|root@/.test(svgText),'no addresses or users in the file');
  assert.ok(!svgText.includes('stroke-dasharray'),'backup lines are solid, like on screen');
  assert.ok((svgText.match(/<image /g)||[]).length>0&&!/href="https?:/.test(svgText),'icons are embedded as data URLs');
  assert.equal(await page.getByRole('menuitem').count(),0,'the menu closed');
  const node=page.locator('.map-storage[data-node="storage:t1"]'),place=()=>node.evaluate(e=>[parseFloat(e.style.left),parseFloat(e.style.top)]);
  const before=await place(),box=await node.boundingBox();
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width/2+96,box.y+box.height/2+64,{steps:6});await page.mouse.up();
  const moved=await place();assert.ok(moved[0]>before[0]&&moved[1]>before[1],'the storage node moved');
  await pick(page,'Apps');
  assert.equal(await page.locator('.map-storage').count(),0);
  assert.ok(await page.evaluate(()=>Object.keys(JSON.parse(localStorage.getItem('docknest-map-layout:u1')||'{}').offsets||{}).includes('storage:t1')),'the position of a hidden node is kept');
  await pick(page,'Backups');
  assert.deepEqual(await place(),moved,'it comes back where it was left');
  await page.reload();await page.locator('.berry-sidebar').waitFor();await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Map',exact:true}).click();
  await page.locator('.map-site').first().waitFor();
  assert.equal(await page.getByRole('radio',{name:'Backups',exact:true}).isChecked(),true,'the layer is remembered');
  assert.deepEqual(await place(),moved,'and so is the position');
  await context.close();
 }
 for(const [legacy,expected] of [['off','apps'],['on','domains']]){
  const {context,page}=await open({scheme,legacy});
  await page.locator('.map-site').first().waitFor();
  assert.equal(await page.getByRole('radio',{name:'Apps',exact:true}).isChecked(),true,'the old Domains switch ('+legacy+') shows Apps when there are no domains');
  assert.deepEqual(await page.evaluate(()=>[localStorage.getItem('docknest-map-domains:u1'),localStorage.getItem('docknest-map-layer:u1')]),[null,expected],'the old key is migrated and removed');
  await context.close();
 }
}
async function glideTest(scheme){
 resetAlerts(true);
 const {context,page}=await open({scheme,appState:alertState,motion:true,layer:'alerts'});
 await page.locator('.map-site[data-site="s2"]').waitFor();await page.getByRole('button',{name:'Fit to screen'}).click();
 await page.waitForFunction(()=>{const key=document.querySelector('.map-lines').getAttribute('viewBox')+'|'+getComputedStyle(document.querySelector('.map-canvas')).transform,now=performance.now(),seen=window.__glide;if(!seen||seen.key!==key){window.__glide={key,since:now};return false}return now-seen.since>=600},null,{polling:100,timeout:15000});
 const node=page.locator('.map-site[data-site="s2"]'),before=await node.boundingBox();
 await page.mouse.move(before.x+before.width/2,before.y+before.height/2);await page.mouse.down();await page.mouse.move(before.x+before.width/2+120,before.y+before.height/2+80,{steps:6});await page.mouse.up();
 const moved=await node.boundingBox();assert.ok(moved.x-before.x>80,'dragging by hand is immediate');
 const sampler=page.evaluate(()=>new Promise(res=>{const el=document.querySelector('.map-site[data-site="s2"]'),line=document.querySelector('.map-lines [data-wire="s2"]'),xs=[],ds=new Set(),t0=performance.now();const f=()=>{xs.push(el.getBoundingClientRect().x);ds.add(line.getAttribute('d'));if(performance.now()-t0<1100)requestAnimationFrame(f);else res({xs,lines:ds.size})};requestAnimationFrame(f)}));
 await pickMore(page,'Tidy up');
 const {xs,lines}=await sampler,end=await node.boundingBox();
 assert.ok(Math.abs(xs[0]-moved.x)<=6,'it starts where it was');assert.ok(Math.abs(end.x-before.x)<40&&end.x<moved.x-40,'it ends at the automatic place');
 const mid=xs.filter(x=>x<moved.x-3&&x>before.x+3);assert.ok(mid.length>=3,'it glides through places in between '+JSON.stringify(xs.filter((_,i)=>i%4===0).map(Math.round)));
 assert.ok(lines>=6,'the lines follow while it moves ('+lines+')');
 await context.close();
}
async function crossLayerTest(scheme){
 resetAlerts(true);
 const place=loc=>loc.evaluate(e=>[parseFloat(e.style.left),parseFloat(e.style.top)]);
 const neat=async(page,label)=>{const all=await boxes(page,'.map-server,.map-site,.map-storage,.map-alert,.map-docknest');for(let i=0;i<all.length;i++)for(let j=i+1;j<all.length;j++)assert.ok(!overlap(all[i],all[j]),label+': nodes overlap')};
 const linesClear=async(page,label)=>{
  const hits=await page.evaluate(()=>{const cards=[...document.querySelectorAll('.map-server,.map-site,.map-storage,.map-alert,.map-docknest')].map(e=>e.getBoundingClientRect()),found=[];
   for(const path of document.querySelectorAll('.map-lines path[data-wire]')){const m=path.getScreenCTM(),len=path.getTotalLength(),at=d=>{const q=path.getPointAtLength(d).matrixTransform(m);return [q.x,q.y]},ends=[at(0),at(len)],inside=(q,r,pad)=>q[0]>r.x+pad&&q[0]<r.x+r.width-pad&&q[1]>r.y+pad&&q[1]<r.y+r.height-pad;
    const own=cards.filter(r=>ends.some(q=>inside(q,r,-6)));
    for(let d=0;d<=len;d+=4){const q=at(d);for(const r of cards)if(!own.includes(r)&&inside(q,r,2))found.push(path.getAttribute('data-wire'))}}
   return [...new Set(found)]});
  assert.deepEqual(hits,[],label+': no line goes through a card');
 };
 const {context,page}=await open({scheme,appState:alertState,layer:'alerts'});
 const server=page.locator('.map-server').first(),app=page.locator('.map-site[data-site="s2"]');
 await app.waitFor();await page.getByRole('button',{name:'Fit to screen'}).click();
 const autoApps=async()=>{await pick(page,'Apps');await pickMore(page,'Tidy up');await page.waitForTimeout(150);const a=[await place(server),await place(app)];await pick(page,'Alerts');await page.getByRole('button',{name:'Undo'}).click();await page.waitForTimeout(150);return a};
 const autoAlerts=[await place(server),await place(app)],autoAppLayer=await autoApps();
 for(const [loc,index] of [[server,0],[app,1]]){
  const b=await loc.boundingBox();await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width/2+48,b.y+b.height/2+32,{steps:6});await page.mouse.up();
  const moved=await place(loc),delta=[moved[0]-autoAlerts[index][0],moved[1]-autoAlerts[index][1]];
  assert.ok(delta[0]>0&&delta[1]>0,'the node moved by the drag');
  await pick(page,'Apps');await page.waitForTimeout(450);
  const there=await place(loc);
  assert.deepEqual([there[0]-autoAppLayer[index][0],there[1]-autoAppLayer[index][1]],delta,'on Apps it sits the same distance from its own place');
  await neat(page,'after switching to Apps');await linesClear(page,'after switching to Apps');
  await page.getByRole('button',{name:'Undo'}).click();await page.waitForTimeout(450);
  assert.deepEqual(await place(loc),autoAppLayer[index],'Undo after the layer switch puts it back');
  await page.getByRole('button',{name:'Redo'}).click();await page.waitForTimeout(450);
  assert.deepEqual(await place(loc),there,'Redo moves it again');
  await pick(page,'Alerts');await page.waitForTimeout(450);
  assert.deepEqual(await place(loc),moved,'back on Alerts it is where it was dragged');await neat(page,'Alerts again');
  await pickMore(page,'Tidy up');await page.waitForTimeout(450);
 }
 await context.close();
 const {context:plain,page:first}=await open({scheme,appState:alertState});
 const baseline=await place(first.locator('.map-site[data-site="s2"]'));await plain.close();
 const absolute={'site:s2':{x:baseline[0]+1200,y:baseline[1]},'site:gone':{x:5,y:5}},kept=()=>JSON.parse(localStorage.getItem('docknest-map-layout:u1')||'null');
 const {context:old,page:legacy}=await open({scheme,appState:alertState,saved:JSON.stringify(absolute)});
 const node=legacy.locator('.map-site[data-site="s2"]');await node.waitFor();await legacy.waitForTimeout(300);
 assert.deepEqual(await place(node),[absolute['site:s2'].x,absolute['site:s2'].y],'a layout saved by an older version looks the same on Apps');
 const stored=await legacy.evaluate(kept);
 assert.deepEqual(stored,{v:2,offsets:{'site:s2':{x:1200,y:0}},classic:true,kept:['site:s2']},'it is saved once as a distance, kept on the one-column layout, and the moved-away app is dropped');
 await legacy.reload();await legacy.locator('.berry-sidebar').waitFor();await legacy.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Map',exact:true}).click();await node.waitFor();await legacy.waitForTimeout(300);
 assert.deepEqual(await place(node),[absolute['site:s2'].x,absolute['site:s2'].y],'a reload keeps the place');
 assert.deepEqual(await legacy.evaluate(kept),stored,'and converts nothing a second time');
 await pickMore(legacy,'Tidy up');await legacy.waitForTimeout(450);
 assert.equal(await legacy.evaluate(kept),null,'Tidy up forgets the saved layout and the one-column hold');
 await old.close();
 const {context:plain2,page:first2}=await open({scheme,appState:alertState});
 const b1=await place(first2.locator('.map-site[data-site="s1"]'));await plain2.close();
 const tight={'site:s1':{x:b1[0],y:b1[1]},'site:s2':{x:b1[0],y:b1[1]+96},'site:s3':{x:b1[0],y:b1[1]+176},'site:s4':{x:b1[0],y:b1[1]+256}};
 const {context:held,page:close}=await open({scheme,appState:alertState,saved:JSON.stringify(tight)});
 await close.locator('.map-site[data-site="s4"]').waitFor();await close.waitForTimeout(300);
 for(const [key,want] of Object.entries(tight))assert.deepEqual(await place(close.locator('.map-site[data-site="'+key.slice(5)+'"]')),[want.x,want.y],key+' stays exactly where an older version had it, even 96px and 80px apart');
 await held.close();
}
async function freeDragTest(){
 resetAlerts(true);
 const place=loc=>loc.evaluate(e=>[parseFloat(e.style.left),parseFloat(e.style.top)]);
 const reopen=async page=>{await page.reload();await page.locator('.berry-sidebar').waitFor();await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Map',exact:true}).click();await page.locator('.map-site[data-site="s2"]').waitFor()};
 const inView=async(page,loc,label)=>{const v=await page.locator('.map-viewport').boundingBox(),b=await loc.boundingBox();assert.ok(b.x>=v.x&&b.y>=v.y&&b.x+b.width<=v.x+v.width&&b.y+b.height<=v.y+v.height,label)};
 const neat=async(page,label)=>{const all=await boxes(page,'.map-server,.map-site,.map-storage,.map-alert,.map-docknest');for(let i=0;i<all.length;i++)for(let j=i+1;j<all.length;j++)assert.ok(!overlap(all[i],all[j]),label+': nodes overlap')};
 const viewBox=page=>page.locator('.map-lines').evaluate(e=>e.getAttribute('viewBox').split(' ').map(Number));
 const {context,page}=await open({width:1280,height:800,appState:alertState});
 const node=page.locator('.map-site[data-site="s2"]');await node.waitFor();
 const auto=await place(node),vp=await page.locator('.map-viewport').boundingBox();await page.getByRole('button',{name:'Fit to screen'}).click();for(let i=0;i<3;i++)await page.getByRole('button',{name:'Zoom out'}).click();
 for(let i=0;i<2;i++){
  const b=await node.boundingBox();await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.mouse.move(vp.x+40,vp.y+40,{steps:8});await page.mouse.up();
  await page.locator('.map-viewport').focus();for(let k=0;k<5;k++){await page.keyboard.press('ArrowLeft');await page.keyboard.press('ArrowUp')}
 }
 const far=await place(node);
 assert.ok(far[0]<-150&&far[1]<-150,'the node went left of and above 0: '+JSON.stringify([auto,far]));
 assert.ok(far[0]%16===0&&far[1]%16===0,'it still snaps to the grid');
 const vb=await viewBox(page);assert.ok(vb[0]<=far[0]&&vb[1]<=far[1],'the lines canvas grew to the left and up');
 await page.getByRole('button',{name:'Fit to screen'}).click();await inView(page,page.locator('.map-server').first(),'Fit keeps the first server in view, even when a card is placed very far away');
 await reopen(page);
 assert.deepEqual(await place(node),far,'the moved node stays after a reload');await inView(page,page.locator('.map-server').first(),'and opens with the first server in view');
 await pickMore(page,'Tidy up');await page.waitForTimeout(150);
 assert.deepEqual(await place(node),auto,'Tidy up puts it back in the automatic layout');await neat(page,'after Tidy up');
 assert.deepEqual((await viewBox(page)).slice(0,2),[0,0],'and the canvas starts at 0 again');
 await reopen(page);assert.deepEqual(await place(node),auto,'Tidy up is kept after a reload');
 await context.close();
 {const {context:c,page:p}=await open({width:1280,height:800,appState:alertState,touch:true});const n=p.locator('.map-site[data-site="s2"]');await n.waitFor();
  await p.getByRole('button',{name:'Fit to screen'}).click();for(let i=0;i<3;i++)await p.getByRole('button',{name:'Zoom out'}).click();const a=await place(n),b=await n.boundingBox(),v=await p.locator('.map-viewport').boundingBox(),cdp=await c.newCDPSession(p);
  const x0=b.x+b.width/2,y0=b.y+b.height/2,touch=(type,x,y)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:[{x,y,id:1}]});
  await touch('touchStart',x0,y0);for(let i=1;i<=8;i++)await touch('touchMove',x0+(v.x+20-x0)*i/8,y0+(v.y+20-y0)*i/8);await touch('touchEnd');
  const m=await place(n);assert.ok(m[0]<a[0]-48&&m[1]<a[1]-48,'a finger moves the node left and up: '+JSON.stringify([a,m]));await c.close();}
 {const {context:c,page:p}=await open({width:390,height:844,appState:alertState});await p.locator('.map-list').waitFor();assert.equal(await p.locator('.map-canvas').count(),0,'phones get the list');await fits(p,'free drag 390');await c.close();}
}
async function alertsOperatorAndEmpty(){
 resetAlerts(true);
 {const {context,page}=await open({role:'operator',appState:alertState});await page.locator('.map-site').first().waitFor();assert.equal(await page.locator('.map-alert,.map-docknest,.rule-g,[data-alert-src]').count(),0,'operators see no alert nodes');
  assert.equal(await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Connections',exact:true}).count(),0,'no Connections page');await context.close();}
 resetAlerts(true);alertsDb.access=true;
 {const {context,page}=await open({role:'operator',appState:alertState,layer:'alerts'});await page.locator('.map-alert').first().waitFor();
  await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Connections',exact:true}).waitFor();
  await page.getByRole('button',{name:'Add to the map'}).click();await page.locator('.map-panel').getByRole('button',{name:/Alert node/}).waitFor();
  assert.equal(await page.locator('.map-panel').getByRole('button',{name:/^Server/}).count(),0,'operators add no servers');
  await page.keyboard.press('Escape');
  alertsDb.access=false;await page.waitForFunction(()=>!document.querySelector('.map-alert'),null,{timeout:40000});
  await context.close();}
 resetAlerts(false);
 {const {context,page}=await open({appState:alertState});await page.locator('.map-site').first().waitFor();assert.equal(await page.locator('.map-alert,.map-docknest,[data-alert-src]').count(),0,'no alert parts before a node exists');
  await page.getByRole('button',{name:'Add to the map'}).click();await page.locator('.map-panel').getByRole('button',{name:/Alert node/}).waitFor();await page.locator('.map-panel').getByRole('button',{name:/Connections/}).waitFor();
  await page.keyboard.press('Escape');await page.locator('.map-panel').waitFor({state:'detached'});await page.waitForTimeout(50);await page.locator('[data-node="site:s1"]').focus();await page.keyboard.press('Enter');
  await page.locator('.map-panel').getByRole('button',{name:'Add alert'}).click();
  await sheet(page).getByText('You have no alert nodes yet.',{exact:false}).waitFor();await sheet(page).getByRole('button',{name:'Add alert node'}).waitFor();
  await context.close();}
}
async function detailsPhone(scheme){
 resetAlerts(true);
 const {context,page}=await open({scheme,width:390,height:844,appState:alertState});
 await page.locator('.map-list').waitFor();
 for(const [name,tag] of [['Frankfurt-1','server'],['cinderbean.com','site']]){
  await (tag==='server'?page.getByRole('region',{name}):page.getByRole('listitem').filter({hasText:name})).getByRole('button',{name:'Details'}).first().click();
  const sheet=dialog(page);await sheet.getByRole('heading',{name}).waitFor();
  assert.equal(await sheet.getByRole('button',{name:'Add alert'}).count(),1,'Add alert in the phone details');
  await copyLayout(sheet);await panelShot(sheet,scheme,tag+'-390');
  await page.keyboard.press('Escape');await sheet.waitFor({state:'hidden'});
 }
 await context.close();resetAlerts(false);const e=await open({scheme,width:390,height:844,appState:alertState});const page2=e.page;await page2.locator('.map-list').waitFor();
 await page2.getByRole('listitem').filter({hasText:'cinderbean.com'}).getByRole('button',{name:'Details'}).first().click();
 {const sheet=dialog(page2);await sheet.getByText('No alerts yet.').waitFor();await panelShot(sheet,scheme,'site-390-empty');}
 await e.context.close();
}
async function alertsPhone(scheme){
 resetAlerts(true);
 const {context,page}=await open({scheme,width:402,height:874,appState:alertState,layer:'alerts'});
 await page.locator('.map-list').waitFor();
 const sec=page.getByRole('region',{name:'Alerts'});await sec.waitFor();
 await sec.getByRole('button',{name:'Open Ops chat'}).waitFor();await sec.getByRole('button',{name:'Open Team inbox'}).getByText('The last message failed').waitFor();
 await sec.getByRole('button',{name:'Events from Frankfurt-1 to Ops chat'}).getByText('Server unreachable, Disk almost full, Backup failed').waitFor();
 await sec.getByRole('button',{name:'Events from DockNest to Ops chat'}).getByText('Server unreachable, Update available').waitFor();
 await fits(page,'phone alerts');await sec.scrollIntoViewIfNeeded();await shot(page,scheme,'402-alerts-list');
 await sec.getByRole('button',{name:'Events from cinderbean.com to Team inbox'}).click();
 const d=sheet(page);await d.getByRole('heading',{name:'Team inbox'}).waitFor();await d.locator('fieldset[data-src="site:s1"]').waitFor();await fits(page,'phone alert panel');
 assert.ok((await d.getByRole('button',{name:'Save'}).boundingBox()).height>=44,'44 px buttons on a phone');await shot(page,scheme,'402-alerts-panel');
 await d.getByRole('tab',{name:'Settings'}).click();await shot(page,scheme,'402-alerts-settings');
 await d.getByRole('button',{name:'Cancel'}).click();
 await sec.getByRole('button',{name:'Add alert node'}).click();await d.getByRole('heading',{name:'New alert node'}).waitFor();await fits(page,'phone new node');
 await d.getByRole('button',{name:'Cancel'}).click();
 await sec.getByRole('button',{name:'Delete Ops chat'}).click();await sheet(page).getByRole('heading',{name:'Delete Ops chat?'}).waitFor();
 await sheet(page).getByRole('button',{name:'Delete'}).click();await page.waitForFunction(()=>!document.querySelector('[aria-label="Open Ops chat"]'));
 assert.ok(alertsDb.calls.some(c=>c[0]==='delete'&&c[1]==='c1'));
 await context.close();
}

browser=await chromium.launch({channel:process.env.TEST_BROWSER_CHANNEL||'chrome',headless:true});
try{
 for(const scheme of ['light','dark']){
  await alertsFlow(scheme);await alertsPhone(scheme);await detailsPhone(scheme);await layoutFlow(scheme);await glideTest(scheme);await crossLayerTest(scheme);await quietAppsFlow(scheme);await attentionRuleFlow(scheme);await layersFlow(scheme);
  if(shots){resetAlerts(true);const {context,page}=await open({scheme,width:2551,height:1257,appState:alertState,layer:'alerts'});await page.locator('.map-alert').first().waitFor();await page.waitForTimeout(150);await shot(page,scheme,'2551-alerts');await context.close();}
  resetAlerts(false);
  {
   const {context,page,offOrigin}=await open({scheme,layer:'backups'});
   await page.getByRole('heading',{level:1,name:'Map'}).waitFor();
   assert.equal(await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Map',exact:true}).getAttribute('aria-current'),'page');
   assert.equal(await page.locator('.map-server').count(),4,'servers');
   assert.equal(await page.locator('.map-site').count(),5,'sites');
   assert.equal(await page.locator('.map-lines path.wire').count(),5,'connectors');
   assert.equal(await page.locator('.map-port.in.grab').count(),5,'incoming ports of sites');
   assert.equal(await page.locator('.map-db, .map-domain').count(),0,'no database or domain nodes on the canvas');
   assert.equal(await page.locator('.map-storage').count(),2,'backup storage');
   assert.equal(await page.locator('.map-lines path.backup').count(),3,'backup lines');
   assert.equal(await page.locator('.map-stub').count(),2,'open outputs');
   const pluses=await page.locator('.map-stub, .map-plus').all();assert.ok(pluses.length>=6,'a + on every server and every app with an open output');
   for(const plus of pluses){await plus.evaluate(e=>e.click());await page.locator('.map-panel, [role=dialog]').first().waitFor({timeout:4000});await page.keyboard.press('Escape');}
   await page.getByText('1.2 TB free of 2 TB').waitFor();
   const names=await page.locator('.map-server .map-name').allTextContents();
   assert.deepEqual(names,[...names].sort((x,y)=>x.toLowerCase()<y.toLowerCase()?-1:1),'server order');
   const g=page.getByRole('group',{name:'media-box'});
   assert.equal(await g.locator('.map-site').count(),2);
   await g.getByText('Connected').waitFor();await g.getByText('2 apps · 61.2 GB free').waitFor();
   await page.getByText('Needs attention',{exact:true}).waitFor();
   assert.ok(await page.locator('.map-lines g.decor').getAttribute('aria-hidden')==='true');
   const all=[...await boxes(page,'.map-server'),...await boxes(page,'.map-site'),...await boxes(page,'.map-storage')];
   for(let i=0;i<all.length;i++)for(let j=i+1;j<all.length;j++)assert.ok(!overlap(all[i],all[j]),'overlap '+i+' '+j);
   const card=page.locator('.map-site',{hasText:'very-long-site-name'});
   assert.ok(await card.locator('.map-name').evaluate(e=>e.scrollWidth>e.clientWidth),'truncated');
   assert.equal(await card.getAttribute('title'),long);
   assert.ok(await page.locator('.map-hint').evaluate(e=>e.getBoundingClientRect().bottom<=window.innerHeight),'hint in view');
   const kOpen=await scaleOf(page);assert.ok(kOpen>=0.8-0.001&&kOpen<=1.001,'opens fitted, between 80% and 100%');
   const vp=await page.locator('.map-viewport').boundingBox(),first=(await boxes(page,'.map-server'))[0];
   assert.ok(first.x>=vp.x-1,'the left edge of the map is in view');
   assert.ok(parseFloat(await page.locator(".map-site .map-name").first().evaluate(e=>getComputedStyle(e).fontSize))===14,"card text uses body size");
   const relative=async()=>{const b=await boxes(page,'.map-site');return JSON.stringify(b.map(x=>({id:x.id,dx:Math.round((x.x-b[0].x)*10)/10,dy:Math.round((x.y-b[0].y)*10)/10})))};
   const before=await relative();
   await page.reload();
   await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Map',exact:true}).click();
   await page.locator('.map-site').first().waitFor();
   assert.equal(await relative(),before,'stable layout');
   assert.equal(await page.evaluate(()=>Object.keys(localStorage).filter(k=>/map|layout|position/i.test(k)&&!/map-layer/.test(k)).length),0,'nothing persisted');
   await page.getByRole('button',{name:'Fit to screen'}).click();
   const kFit=await scaleOf(page);assert.ok(kFit>=0.65-0.001&&kFit<1,"fit scale between 65% and 100%");
   if(kFit>0.651)for(const b of [...await boxes(page,'.map-server'),...await boxes(page,'.map-site'),...await boxes(page,'.map-storage')])assert.ok(b.x>=vp.x-1&&b.y>=vp.y-1&&b.x+b.w<=vp.x+vp.width+1&&b.y+b.h<=vp.y+vp.height+1,"inside after fit");
   const k0=await scaleOf(page);
   await page.getByRole('button',{name:'Zoom in'}).click();assert.ok(await scaleOf(page)>k0,'zoom in');
   await page.getByRole('button',{name:'Zoom out'}).click();await page.getByRole('button',{name:'Zoom out'}).click();assert.ok(await scaleOf(page)<k0,'zoom out');
   await page.getByRole('button',{name:'Fit to screen'}).click();assert.ok(Math.abs(await scaleOf(page)-k0)<0.001,'fit restores');
   const viewport=page.locator('.map-viewport');await viewport.focus();
   const x0=(await boxes(page,'.map-server'))[0].x;await page.keyboard.press('ArrowRight');
   assert.ok((await boxes(page,'.map-server'))[0].x<x0,'keyboard pan');
   await page.keyboard.press('+');assert.ok(await scaleOf(page)>k0,'keyboard zoom');
   await page.keyboard.press('0');assert.ok(Math.abs(await scaleOf(page)-k0)<0.001,'keyboard fit');
   const m=await viewport.boundingBox();
   await page.mouse.move(m.x+m.width/2,m.y+m.height/2);await page.mouse.wheel(0,-300);
   await page.waitForFunction(k=>new DOMMatrix(getComputedStyle(document.querySelector('.map-canvas')).transform).a>k,k0);
   await page.setViewportSize({width:1440,height:1500});await page.getByRole('button',{name:'Fit to screen'}).click();
   await panelChecks(page,scheme);
   await reconnectChecks(page,scheme);
   await moveFlow(page,scheme);
   await installFlow(page,scheme);
   await page.getByRole('button',{name:'Fit to screen'}).click();
   await fits(page,'desktop '+scheme);
   await shot(page,scheme,'1440');
   assert.deepEqual(offOrigin,[],'off-origin requests');
   await context.close();
  }
  {
   const {context,page}=await open({scheme});
   await page.locator('.map-site').first().waitFor();
   const save=page.getByRole('button',{name:'Save changes'});
   assert.equal(await save.count(),0);
   assert.equal(await page.getByRole('status').filter({hasText:'Unsaved changes'}).count(),0,'no unsaved status when clean');
   {const row=await page.locator('.map-toolbar').boundingBox(),kids=await page.locator('.map-toolbar button, .map-toolbar select, .map-toolbar label').evaluateAll(es=>es.map(e=>{const r=e.getBoundingClientRect();return {y:r.y,h:r.height}}));assert.ok(kids.every(k=>k.y>=row.y-1&&k.y+k.h<=row.y+row.height+1),'the toolbar is one row');}
   const kStart=await scaleOf(page);
   await page.locator('.map-site[data-site="3"]').focus();await page.keyboard.press('Delete');
   await page.locator('.map-site.lost').waitFor();
   assert.ok(Math.abs(await scaleOf(page)-kStart)<0.001,'the zoom is unchanged after disconnecting a site');
   await page.getByRole('button',{name:'Cancel',exact:true}).click();
   assert.ok(Math.abs(await scaleOf(page)-kStart)<0.001,'the zoom is unchanged after cancelling');
   await page.locator('.map-site[data-site="3"]').focus();await page.keyboard.press('Delete');
   const note=await page.locator('.map-live').textContent();assert.ok(note.length<120&&note.includes('…'),'long names are shortened in the status line');
   assert.equal(await page.locator('.map-live').evaluate(e=>e.getBoundingClientRect().height<=40),true,'status line stays on one or two short lines');
   await shot(page,scheme,'1440-3c-not-connected-100');
   await context.close();
  }
  {
   const {context,page}=await open({width:2551,height:1257,scheme});
   await page.locator('.map-site').first().waitFor();
   {const k=await scaleOf(page);assert.ok(k>=0.8-0.001&&k<=1.001,'a large screen opens fitted');}
   await page.locator(`.map-site[data-site="${SHOP}"]`).click();await page.locator('.map-panel').waitFor();
   await shot(page,scheme,'2551');
   await context.close();
  }
  {
   const {context,page}=await open({role:'operator',scheme});
   await page.locator('.map-site').first().waitFor();
   assert.equal(await page.getByRole('button',{name:/Save changes/}).count(),0);
   assert.equal(await page.locator('.map-site.movable').count(),0);
   await page.locator('.map-viewport').focus();
   assert.equal(await page.getByRole('button',{name:'Cancel',exact:true}).count(),0);
   const src=(await boxes(page,'.map-site'))[0];await page.mouse.move(src.x+10,src.y+10);await page.mouse.down();await page.mouse.move(src.x+10,src.y+300,{steps:4});await page.mouse.up();
   assert.equal(await page.locator('.map-lines path.warn').count(),0,'operators cannot drag');
   assert.equal(await page.locator('[data-port-site]').count(),0,'operators have no grab handles');
   assert.equal(await page.locator('.map-storage').count(),0,'operators do not load storage');
   assert.equal(await page.getByRole('button',{name:'Add to the map'}).count()+await page.locator('.map-plus').count(),0,'operators cannot add');
   {const vp2=await page.locator('.map-viewport').boundingBox(),seen=(await boxes(page,'.map-site')).find(b=>b.y>vp2.y+8&&b.y+b.h<vp2.y+vp2.height-8);await page.locator(`.map-site[data-site="${seen.id}"]`).click();}
   await page.locator('.map-panel').getByRole('button',{name:'Open app'}).waitFor();
   assert.equal(await page.locator('.map-panel').getByRole('button',{name:'Move to…'}).count(),0,'operators cannot move');
   await context.close();
  }
  {
   const {context,page}=await open({width:402,height:874,scheme});
   await page.locator('.map-list').waitFor();
   assert.equal(await page.locator('.map-canvas').count(),0,'no canvas on phone');
     const heads=await page.locator('.map-list h2').allTextContents();
   assert.deepEqual(heads,['media-box','office-box','Quiet server with a rather long name that must not break','zeta-Srv']);
   await pick(page,'Backups');
   assert.deepEqual(await page.locator('.map-list h2').allTextContents(),['media-box','office-box','Quiet server with a rather long name that must not break','zeta-Srv','Backup storage']);
   await pick(page,'Alerts');
   assert.deepEqual(await page.locator('.map-list h2').allTextContents(),['media-box','office-box','Quiet server with a rather long name that must not break','zeta-Srv','Alerts']);
   await pick(page,'Apps');
   assert.equal(await page.locator('.map-list li').count(),5);
   await page.getByText('No apps on this server yet.').first().waitFor();
   assert.equal(await page.getByRole('list').filter({hasText:'blog.example.com'}).count()>=1,true);
   await fits(page,'phone '+scheme);
   await page.getByRole('listitem').filter({hasText:'shop.example.com'}).getByRole('button',{name:'Details'}).click();
   const sheet=dialog(page);
   await sheet.getByRole('heading',{name:'shop.example.com'}).waitFor();await sheet.getByText('PostgreSQL 16.2 · shop_db').waitFor();
   const foot1=await sheet.locator('.map-dialog-foot').boundingBox();
   await shot(page,scheme,'402-0-details');
   await page.keyboard.press('Escape');await sheet.waitFor({state:'detached'});
   await page.locator('.map-list-group',{hasText:'media-box'}).getByRole('button',{name:'Add app'}).click();
   await sheet.getByRole('heading',{name:'Add to media-box'}).waitFor();await sheet.getByText('Found on this server (3)').waitFor();
   assert.deepEqual(await sheet.locator('.map-dialog-foot').boundingBox(),foot1,'footer stays put');
   await sheet.getByText('Not listed?').waitFor();
   for(const b of await sheet.getByRole('button').all())assert.ok((await b.boundingBox()).height>=43.5,'phone buttons 44px');
   await shot(page,scheme,'402-0-add-site');
   await sheet.getByRole('button',{name:'Close'}).first().click();await sheet.waitFor({state:'detached'});
   await fits(page,'phone panels '+scheme);
   Object.assign(mock,{previews:[],starts:[],cancels:[],continues:[],switchBacks:0,removals:[],resolves:[],tokens:[],cfSaved:false,askRemove:false,listMoves:[],needReauth:false,reauths:0,siteMoving:false,forceAnyway:false,phase:'running',blockA:false,changeOnce:false,dnsWrong:false});
   await page.getByRole('listitem').filter({hasText:'shop.example.com'}).getByRole('button',{name:'More actions for shop.example.com'}).click();await page.getByRole('menuitem',{name:'Move to…'}).click();
   const d=dialog(page);
   await d.getByRole('heading',{name:'Move shop.example.com to'}).waitFor();
   await d.getByText('This server is not connected. Reconnect it first.').waitFor();
   assert.equal(await d.getByRole('button',{name:/Quiet server/}).isDisabled(),true,'blocked target greyed');
   await page.waitForFunction(()=>[...document.querySelectorAll('dialog button')].every(b=>!/Checking/.test(b.textContent)));
   const box=await d.boundingBox();assert.ok(box.width>=401&&box.height>=873,'full-screen sheet');
   assert.equal(await d.locator('.map-targets button').evaluateAll(bs=>bs.every(b=>[b,...b.children].every(e=>e.scrollWidth<=e.clientWidth+1))),true,'target text stays inside the card');
   assert.equal(await page.evaluate(()=>document.activeElement?.tagName),'H2','title focused on open');
   await shot(page,scheme,'402-1-target');
   await d.getByRole('button',{name:/^media-box/}).click();
   await d.getByRole('heading',{name:'Ready to move'}).waitFor();
   for(const b of await d.getByRole('button').all())assert.ok((await b.boundingBox()).height>=43.5,'phone buttons 44px');
   await fits(page,'phone sheet '+scheme);await shot(page,scheme,'402-2-review');
   await d.getByRole('button',{name:'Move',exact:true}).click();
   await d.getByRole('heading',{name:'Moving shop.example.com'}).waitFor();await d.getByText('Copying to the new server.').waitFor();
   await shot(page,scheme,'402-3-moving');
   mock.phase='waiting_dns';
   await d.getByText(/Waiting for the domain to point here/).waitFor({timeout:6000});
   await fits(page,'phone done '+scheme);await shot(page,scheme,'402-4-done');
   await d.getByRole('button',{name:'Close'}).click();
   assert.equal(mock.starts.length,1);
   await page.evaluate(()=>window.scrollTo(0,0));
   await shot(page,scheme,'402');
   await context.close();
  }
 }
 await freeDragTest();
 for(const scheme of ['light','dark'])await linkedChecks({open,fits,scheme});
 await alertsOperatorAndEmpty();
 {
  const {context,page}=await open({appState:{...state,servers:[],sites:[]}});
  await page.getByText('Nothing to show yet').waitFor();await context.close();
 }
 {
  const {context,page}=await open({appState:{...state,servers:state.servers.slice(0,2),sites:state.sites.slice(0,2)}});
  await page.locator('.map-site').first().waitFor();
  assert.ok(Math.abs(await scaleOf(page)-1)<0.001,'small maps stay at 100%');assert.equal(await page.locator('.map-fade').count(),0,'no fade when everything fits');await context.close();
 }
 {
  const servers=Array.from({length:6},(_,i)=>({id:'big'+i,name:'Server '+(i+1),host:'h'+i+'.example.invalid',port:22,username:'root',status:'connected'}));
  const sites=Array.from({length:20},(_,i)=>({id:'bs'+i,name:'site-'+String(i).padStart(2,'0')+'.example.com',serverId:'big'+(i%6),config:{containers:[1]}}));
  const {context,page}=await open({appState:{...state,servers,sites,backups:[],policies:[]}});
  await page.locator('.map-site').first().waitFor();
  assert.ok(Math.abs(await scaleOf(page)-0.8)<0.001,'big map opens at the 80% minimum fit');
  await page.locator('.map-fade').waitFor();await page.getByText('Part of the map is out of view',{exact:false}).waitFor();
  const vp=await page.locator('.map-viewport').boundingBox(),s1=(await boxes(page,'.map-server'))[0];
  const mids=(await boxes(page,'.map-server')).map(b=>b.y+b.h/2),centre=(Math.min(...mids)+Math.max(...mids))/2;
  assert.ok(Math.abs(centre-(vp.y+vp.height/2))<vp.height/4,'opens centred on the middle of the map, not at its top left corner');
  assert.ok(await scaleOf(page)<0.99,'a big map is shrunk to the minimum fit');
  await page.keyboard.press('Escape');
  await context.close();
 }
 {
  const {context,page}=await open({width:760,height:900});
  await page.locator('.map-list').waitFor();await fits(page,'tablet');await context.close();
 }
 {
  const asLink=async(loc,label,w)=>{await loc.waitFor();const s=await loc.evaluate(e=>{const c=getComputedStyle(e);return {bw:parseFloat(c.borderTopWidth)+parseFloat(c.borderLeftWidth),bg:c.backgroundColor,td:c.textDecorationLine,sw:document.documentElement.scrollWidth}});
   assert.equal(s.bw,0,label+' has no border');assert.ok(/rgba\(0, 0, 0, 0\)|transparent/.test(s.bg),label+' has no fill: '+s.bg);assert.ok(s.td.includes('underline'),label+' is underlined');assert.ok(s.sw<=w,label+' does not overflow at '+w)};
  for(const w of [1280,390]){
   const {context,page}=await open({width:w,height:900});
   if(w>=768){await page.locator('.map-site[data-site="'+SHOP+'"]').focus();await page.keyboard.press('Enter')}
   else{await page.locator('.map-list').waitFor();await page.getByRole('listitem').filter({hasText:'shop.example.com'}).getByRole('button',{name:'Details'}).click()}
   const panel=w>=768?page.locator('.map-panel'):dialog(page);await panel.waitFor();
   await asLink(panel.getByRole('button',{name:'Self-heal'}),'Self-heal at '+w,w);
   await asLink(panel.getByRole('button',{name:'Edit history'}),'Edit history at '+w,w);
   await asLink(panel.getByRole('button',{name:'Move to…'}),'Move to at '+w,w);
   if(await panel.getByRole('button',{name:'Edit',exact:true}).count())await asLink(panel.getByRole('button',{name:'Edit',exact:true}),'Edit at '+w,w);
   assert.equal(await panel.locator('.map-panel-foot button.primary').count(),1,'one filled action in the footer at '+w);
   assert.equal(await panel.locator('.map-panel-foot button.primary').innerText(),'Open app');
   await context.close();
  }
 }
 {
  for(const scheme of ['light','dark']){
   for(const w of [1280,390]){
    const {context,page}=await open({width:w,height:w>=768?1500:900,scheme});
    if(w>=768){await page.locator('.map-site[data-site="'+SHOP+'"]').focus();await page.keyboard.press('Enter')}
    else{await page.locator('.map-list').waitFor();await page.getByRole('listitem').filter({hasText:'shop.example.com'}).getByRole('button',{name:'Details'}).click()}
    const panel=w>=768?page.locator('.map-panel'):dialog(page);await panel.waitFor();
    const m=await panel.evaluate(root=>{
     const xs=[...root.querySelectorAll('.map-defs > div > dt')].map(e=>Math.round(e.getBoundingClientRect().x));
     const vs=[...root.querySelectorAll('.map-defs > div > dd')].map(e=>Math.round(e.getBoundingClientRect().x));
     const quiet=[...root.querySelectorAll('button.link-action')].map(e=>{const c=getComputedStyle(e);return {name:e.textContent,bw:parseFloat(c.borderTopWidth)+parseFloat(c.borderLeftWidth),bg:c.backgroundColor}});
     const filled=[...root.querySelectorAll('button.primary')].map(e=>e.textContent);
     const cols=getComputedStyle(root.querySelector('.map-defs > div')).gridTemplateColumns.split(' ')[0];
     const nested=[...root.querySelectorAll('.map-panel-body > section section, .map-dialog-body > section section')].length;
     return {xs,vs,quiet,filled,cols,sw:document.documentElement.scrollWidth,pw:root.scrollWidth,cw:root.clientWidth,nested};
    });
    const L=scheme+' '+w;
    assert.ok(m.xs.length>=5,L+': details rows exist');
    assert.equal(new Set(m.xs).size,1,L+': label column x is equal across rows '+m.xs);
    assert.equal(new Set(m.vs).size,1,L+': value column x is equal across rows '+m.vs);
    assert.equal(m.cols,'104px',L+': label column is 104px');
    assert.ok(m.quiet.length>=3,L+': link actions exist');
    for(const q of m.quiet){assert.equal(q.bw,0,L+': '+q.name+' has no border');assert.ok(/rgba\(0, 0, 0, 0\)|transparent/.test(q.bg),L+': '+q.name+' has no fill: '+q.bg)}
    assert.deepEqual(m.filled,['Open app'],L+': exactly one filled primary');
    assert.ok(m.sw<=w&&m.pw<=m.cw+1,L+': no horizontal overflow');
    assert.equal(m.nested,0,L+': no cards in cards');
    if(process.env.PANEL_SHOTS)await panel.screenshot({path:path.join(process.env.PANEL_SHOTS,'app-'+w+'-'+scheme+'.png')});
    await page.keyboard.press('Escape');await panel.waitFor({state:'detached'});
    if(w>=768)await page.locator('.map-server[data-node="server:a"]').click();
    else await page.getByRole('region',{name:'media-box'}).getByRole('button',{name:'Details'}).first().click();
    const sp=w>=768?page.locator('.map-panel'):dialog(page);await sp.getByRole('heading',{name:'media-box'}).waitFor();await sp.getByText('Missing').first().waitFor();
    const s=await sp.evaluate(root=>({filled:[...root.querySelectorAll('button.primary')].map(e=>e.textContent),
     boxed:[...root.querySelectorAll('.map-panel-body button:not(.primary):not(.link-action):not(.icon-button), .map-dialog-body button:not(.primary):not(.link-action):not(.icon-button)')].filter(e=>parseFloat(getComputedStyle(e).borderTopWidth)>0).map(e=>e.textContent),
     status:[...root.querySelectorAll('.map-defs dt')].filter(e=>/^Status$/.test(e.textContent)).length,cols:getComputedStyle(root.querySelector('.map-defs > div')).gridTemplateColumns.split(' ')[0],
     sw:document.documentElement.scrollWidth,pw:root.scrollWidth,cw:root.clientWidth}));
    assert.deepEqual(s.filled,['Open server'],L+': server panel has one filled primary');
    assert.deepEqual(s.boxed,[],L+': no boxed secondary buttons in the server panel');
    assert.equal(s.status,0,L+': server status shows once, in the header line');assert.equal(s.cols,'104px',L+': server label column');
    assert.ok(s.sw<=w&&s.pw<=s.cw+1,L+': server panel has no horizontal overflow');
    assert.equal(await page.getByText(/\bBeta\b/).evaluateAll(nodes=>nodes.filter(node=>!node.closest('[data-early-access]')).length),0,L+': no Beta label');
    if(process.env.PANEL_SHOTS)await sp.screenshot({path:path.join(process.env.PANEL_SHOTS,'server-missing-'+w+'-'+scheme+'.png')});
    await context.close();
   }
  }
 }
 assert.deepEqual(errors,[],'page errors');
 console.log('Map browser checks passed.');
}finally{await browser.close();}
