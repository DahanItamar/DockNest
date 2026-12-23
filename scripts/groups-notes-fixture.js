import {chromium} from '@playwright/test';
import {withBackupStates} from './backup-states-fixture.js';

export const base=process.env.TEST_BASE_URL||'http://127.0.0.1:5173';
export const shots=process.env.SHOTS_DIR||null;
export const ids={wiki:'11111111-1111-4111-8111-111111111111',photos:'22222222-2222-4222-8222-222222222222',media:'33333333-3333-4333-8333-333333333333',shop:'44444444-4444-4444-8444-444444444444',shopDb:'55555555-5555-4555-8555-555555555555',blog:'66666666-6666-4666-8666-666666666666'};
const day=(offset)=>{const d=new Date();d.setUTCDate(d.getUTCDate()+offset);return d.toISOString().slice(0,10)};
export const latest=()=>{const d=new Date();d.setUTCFullYear(d.getUTCFullYear()+5);return d.toISOString().slice(0,10)};
export const dayOffset=day;
export const servers=[
 {id:'a',name:'server-a',host:'a.example.invalid',port:22,username:'root',status:'connected',capabilities:{freeBytes:57*1024**3}},
 {id:'b',name:'server-b',host:'b.example.invalid',port:22,username:'root',status:'connected',capabilities:{freeBytes:13*1024**3}}
];
const site=(key,name,serverId,containers)=>({id:ids[key],name,serverId,config:{containers:Array.from({length:containers},(_,i)=>i),domains:[name+'.example.invalid']}});
export const baseSites=()=>[site('wiki','wiki','a',3),site('photos','photos','a',5),site('media','media','a',2),site('shop','shop','a',2),site('shopDb','shop-db','a',1),site('blog','blog','b',1)];

export function createMock(){
 return {
  groups:[
   {id:'g-media',name:'Media',siteIds:[ids.photos,ids.media],updatedAt:'2026-12-01T00:00:00.000Z'},
   {id:'g-client',name:'Client A',siteIds:[ids.shop,ids.shopDb],updatedAt:'2026-12-01T00:00:00.000Z'}
  ],
  notes:{},seq:1,writes:[],failNext:null,noteWrites:[],noteReads:0
 };
}
const stamp=()=>new Date(Date.now()+Math.floor(Math.random()*1e6)).toISOString();
const clean=text=>String(text).replace(/[\u0000-\u001f\u202a-\u202e]/g,' ').replace(/\s+/g,' ').trim();

function groupsApi(mock,route,endpoint,req){
 const method=req.method(),parts=endpoint.split('/').filter(Boolean),body=method==='GET'||method==='DELETE'?null:req.postDataJSON();
 const dropEmpty=()=>{mock.groups=mock.groups.filter(g=>g.siteIds.length)};
 const move=(group,taken)=>{
  for(const other of mock.groups)if(other!==group){const before=other.siteIds.length;other.siteIds=other.siteIds.filter(id=>!taken.includes(id));if(other.siteIds.length!==before)other.updatedAt=stamp()}
 };
 if(parts.length===2&&method==='GET')return mock.listFails?route.fulfill({status:500,json:{error:'The server could not complete the request.'}}):route.fulfill({json:{groups:mock.groups,max:50}});
 if(method!=='GET')mock.writes.push({method,endpoint,body});
 if(mock.failNext){const f=mock.failNext;mock.failNext=null;return route.fulfill({status:f.status,json:f.json})}
 if(parts.length===2&&method==='POST'){
  const name=clean(body.name);
  if(mock.groups.some(g=>g.name.toLowerCase()===name.toLowerCase()))return route.fulfill({status:409,json:{error:'A group with that name already exists.',code:'NAME_TAKEN'}});
  let members=body.siteIds;
  if(body.keepExisting)members=members.filter(id=>!mock.groups.some(g=>g.siteIds.includes(id)));
  if(!members.length)return route.fulfill({status:409,json:{error:'All of those apps are already in other groups.',code:'ALL_GROUPED'}});
  const group={id:'g-new-'+mock.seq++,name,siteIds:members,updatedAt:stamp()};
  move(group,members);mock.groups.push(group);dropEmpty();
  return route.fulfill({status:201,json:{group}});
 }
 const group=mock.groups.find(g=>g.id===parts[2]);
 if(!group)return route.fulfill({status:404,json:{error:'Group not found.'}});
 if(method==='PATCH'){
  if(body.expectedUpdatedAt!==group.updatedAt)return route.fulfill({status:409,json:{error:'This group was changed by someone else. Reload to see the latest.',code:'STALE',group}});
  if(body.name!==undefined){const name=clean(body.name);if(mock.groups.some(g=>g!==group&&g.name.toLowerCase()===name.toLowerCase()))return route.fulfill({status:409,json:{error:'A group with that name already exists.',code:'NAME_TAKEN'}});group.name=name}
  if(body.siteIds){group.siteIds=body.siteIds;move(group,body.siteIds)}
  group.updatedAt=stamp();dropEmpty();
  return route.fulfill({json:{group:mock.groups.includes(group)?group:null,...(mock.groups.includes(group)?{}:{removed:true})}});
 }
 if(method==='DELETE'){
  const expected=new URL(req.url()).searchParams.get('expectedUpdatedAt');
  if(expected!==group.updatedAt)return route.fulfill({status:409,json:{error:'This group was changed by someone else. Reload to see the latest.',code:'STALE',group}});
  mock.groups=mock.groups.filter(g=>g!==group);
  return route.fulfill({json:{removed:true}});
 }
 return route.fulfill({status:404,json:{error:'Not found.'}});
}
function noteApi(mock,route,siteId,req,role){
 const method=req.method(),current=mock.notes[siteId];
 const view=()=>({note:current?{text:current.text,reviewBy:current.reviewBy,reviewDue:!!current.reviewBy&&current.reviewBy<day(0),updatedAt:current.updatedAt}:{text:'',reviewBy:null,reviewDue:false,updatedAt:null},max:4000,today:day(0),latest:latest()});
 if(method==='GET'){mock.noteReads++;return route.fulfill({json:view()})}
 if(role!=='admin')return route.fulfill({status:403,json:{error:'Administrator access required.',code:'ADMIN_REQUIRED'}});
 const body=req.postDataJSON();mock.noteWrites.push({siteId,body});
 if(mock.failNext){const f=mock.failNext;mock.failNext=null;return route.fulfill({status:f.status,json:f.json})}
 if((current?.updatedAt??null)!==body.expectedUpdatedAt)return route.fulfill({status:409,json:{error:'This note was changed by someone else. Reload to see the latest.',code:'STALE'}});
 if(!body.text.trim())delete mock.notes[siteId];else mock.notes[siteId]={text:body.text.trim(),reviewBy:body.reviewBy,updatedAt:stamp()};
 return route.fulfill({json:(()=>{const c=mock.notes[siteId];return {note:c?{text:c.text,reviewBy:c.reviewBy,reviewDue:!!c.reviewBy&&c.reviewBy<day(0),updatedAt:c.updatedAt}:{text:'',reviewBy:null,reviewDue:false,updatedAt:null},max:4000,today:day(0),latest:latest()}})()});
}

export async function launch(){return chromium.launch({channel:process.env.TEST_BROWSER_CHANNEL||'chrome',headless:true})}

export async function openMap(browser,mock,{role='admin',width=1280,height=900,scheme='light',touch=false,sites=baseSites(),servers:fleet=servers,errors=[],offOrigin=[],domains=null,alerts=false,storage=null,backups=null}={}){
 const origin=new URL(base).origin;
 const context=await browser.newContext({viewport:{width,height},reducedMotion:'reduce',colorScheme:scheme,hasTouch:touch});
 await context.addInitScript(s=>{try{localStorage.setItem('docknest-theme',s)}catch{}},scheme);
 const page=await context.newPage();
 page.on('pageerror',e=>errors.push(e.message));
 context.on('request',req=>{const u=new URL(req.url());if(!['data:','blob:'].includes(u.protocol)&&u.origin!==origin)offOrigin.push(u.href)});
 await page.route('**/api/**',route=>{
  const req=route.request(),endpoint=new URL(req.url()).pathname;
  const auth={authenticated:true,setupRequired:false,csrfToken:'fixture',user:{id:'u1',name:'Fixture user',role},serverTime:Date.now(),idleExpiresAt:Date.now()+1800000,absoluteExpiresAt:Date.now()+28800000};
  const withFlags=sites.map(s=>({...s,hasNote:!!mock.notes[s.id],reviewDue:!!mock.notes[s.id]?.reviewBy&&mock.notes[s.id].reviewBy<day(0)}));
  const state={servers:fleet,sites:withFlags,jobs:[],backups:[{id:'bk1',siteId:ids.photos,get capturedAt(){return new Date().toISOString()}}],policies:[],audit:[],storage:{used:0,total:1e12},worker:{online:true}};
  if(backups)state.backups=backups;
  if(mock.state)Object.assign(state,mock.state);
  if(storage&&endpoint==='/api/storage-targets')return route.fulfill(role==='admin'?{json:storage}:{status:403,json:{error:'Administrator access required.'}});
  if(domains&&endpoint==='/api/domains')return route.fulfill({json:{domains,groups:{servers:{},pointsNowhere:[],unplaced:[]}}});
  if(alerts&&endpoint==='/api/alerts')return route.fulfill({json:{nodes:[],rules:[],providers:[],connections:[],...(typeof alerts==='object'?alerts:{})}});
  if(endpoint.startsWith('/api/map-groups'))return groupsApi(mock,route,endpoint,req);
  const noteMatch=/^\/api\/sites\/([^/]+)\/note$/.exec(endpoint);
  if(noteMatch)return noteApi(mock,route,noteMatch[1],req,role);
  if(endpoint==='/api/moves'&&req.method()==='POST')return route.fulfill({json:{ok:true,id:'m1',verdict:'ready',blockers:[],warnings:[]}});
  if(endpoint==='/api/updates/progress')return route.fulfill({json:{active:false,state:'idle'}});
  return route.fulfill({json:endpoint==='/api/auth/status'?auth:endpoint==='/api/state'?{...withBackupStates(state),alertsAccess:role==='admin'}:endpoint==='/api/version'?{version:'0.0.0'}:{}});
 });
 await page.goto(base+'/');
 await page.locator('.berry-sidebar').waitFor().catch(()=>{});
 if(width<900)await page.getByRole('button',{name:'Open navigation'}).click();
 await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Map',exact:true}).click();
 return {context,page};
}
