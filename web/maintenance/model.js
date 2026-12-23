import {formatDate} from '../date-format.js';

export const LIMITS=Object.freeze([['','When I turn it off'],['30','After 30 minutes'],['60','After 1 hour'],['120','After 2 hours'],['240','After 4 hours'],['480','After 8 hours']]);
export const GROUPS=Object.freeze([['on','Showing maintenance'],['attention','Needs a look'],['ready','Ready'],['setup','Not set up'],['none','No maintenance page']]);
const ORDER=Object.freeze({failed:0,'needs-review':1,pending:2});
const JOB_NOTES=Object.freeze({backup:'A backup is running. It turns off when the backup ends.','site-edit':'A Safe Edit is open. It turns off when the edit ends.'});
export const STALE_MS=10*60_000;
const SETUP_REASONS=Object.freeze({
 no_host_nginx:'Automatic setup needs nginx installed on the server itself. For another proxy, follow the setup guide.',
 domain_not_found:"The app's domain was not found in the server's nginx settings.",
 needs_root:'DockNest needs administrator rights on this server for the setup.',
 test_failed:'The test did not pass, so the change was undone.',
 other:"The setup did not finish. Check the server's nginx settings.",
});
const END_REASONS=Object.freeze({
 unhealthy:'The app did not pass its health check.',
 unreachable:'The server did not answer.',
 public_check:'The app did not answer at its public address.',
 other:'Maintenance could not be turned off.',
});
const SKIPPED=Object.freeze({static:'Static sites have no maintenance page.',not_set_up:'Not set up yet.',moving:'This app is being moved.',editing:'This app is being changed.',removed:'This app was removed from active apps.'});
const FAILED=Object.freeze({unreachable:'The server did not answer.',disk_full:"The server's disk is full."});
const KNOWN=Object.freeze({on:'on',on_job:'on',not_set_up:'not set up',old_design:'old design',ready:'ready'});

export const plural=(count,one,many)=>`${count} ${count===1?one:many}`;
export function shortTime(value,now=Date.now()){
 const date=new Date(value);
 if(!value||Number.isNaN(date.getTime()))return '';
 return date.toDateString()===new Date(now).toDateString()?date.toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'}):formatDate(value,{shortTime:true});
}
export const publishFailure=code=>SKIPPED[code]??FAILED[code]??'The page could not be saved on the server.';
export const isOpen=app=>Boolean(app.job||app.request);
export const checksDue=(apps,now=Date.now())=>apps.some(app=>app.status!=='not_needed'&&!isOpen(app)&&!(Date.parse(app.checkedAt)>now-STALE_MS)&&!(Date.parse(app.triedAt)>now-STALE_MS));
export const publishable=app=>!['not_needed','not_set_up'].includes(app.status);
export const isOn=app=>app.status==='on'||app.status==='on_job';

const time=(prefix,value,now,suffix='')=>({text:prefix+shortTime(value,now)+suffix,title:formatDate(value)});
const SILENT='The server did not answer.';
function unknownNotes(app,now,told){
 const reason=app.checkError==='unreachable'?told?'':SILENT:app.checkError?'The last check did not finish.':'';
 const first=app.checkedAt?time('Last checked ',app.checkedAt,now,reason?'. '+reason:'.'):{text:reason||'Not checked yet.'};
 return app.lastKnown?[first,{text:'Last known: '+KNOWN[app.lastKnown]}]:[first];
}
function onState(app,now){
 const view={state:'running',note:app.endsAt?time('Turns off at ',app.endsAt,now,' if the app passes its check.'):{text:'Stays on until you turn it off.'}};
 const reached=app.endsAt&&Date.parse(app.endsAt)<=now;
 if(app.waiting==='attention'&&reached)return {state:'needs-review',note:{text:'Time limit reached. A job of this app needs attention.'}};
 if(app.waiting==='job'&&app.job?.action==='end')return {state:'pending',note:{text:'Time limit reached. Waiting for a job of this app to end.'},blocked:true};
 if(app.endError&&app.nextTryAt)return {state:'failed',note:time(END_REASONS[app.endError]+' Next try at ',app.nextTryAt,now,'.')};
 if(app.endError)return {state:'needs-review',note:{text:'Not ended automatically. Check the app, then turn it off.'}};
 return view;
}
function statusOf(app,{canAct,now,jobKind,told}){
 const row={group:'ready',headline:'Visitors see your app',flag:app.oldDesign?'Not published yet':'Preview',label:{state:'success',text:'Ready'},notes:[],button:null,more:[]};
 const button=(action,disabled=false)=>({action,text:action,disabled});
 if(app.status==='not_needed')return Object.assign(row,{group:'none',headline:'Static site',label:{state:'queued',text:'Static site'},notes:[{text:'Static sites have no maintenance page.'}]});
 if(isOn(app))Object.assign(row,{group:'on',headline:app.oldDesign?'Visitors see an older maintenance page':'Visitors see the maintenance page',flag:app.oldDesign?'Not published yet':'Live'});
 if(app.status==='on'){
  const view=onState(app,now);
  Object.assign(row,{label:{state:view.state,...time('On since ',app.onSince,now)},notes:[view.note],button:button('Turn off',Boolean(view.blocked)),more:[...(app.holder==='manual'?['Change time limit']:[]),'Publish to this app','Check now']});
  if(app.oldDesign)row.notes.push({text:'Publish to show the new design.'});
 }else if(app.status==='on_job'){
  Object.assign(row,{label:{state:'running',text:'On during a job'},notes:[{text:JOB_NOTES[jobKind]??'It turns off when the job ends.'}],more:['Check now']});
 }else if(app.status==='unknown'){
  Object.assign(row,{group:'attention',headline:'DockNest does not know what visitors see',flag:'Preview',label:{state:'pending',text:'Unknown'},notes:unknownNotes(app,now,told),button:button('Check now'),more:[...(app.lastKnown==='on'?['Turn off']:[]),...(app.lastKnown&&app.lastKnown!=='not_set_up'?['Publish to this app']:[])]});
 }else if(app.status==='old_design'){
  Object.assign(row,{group:'attention',flag:'Not published yet',label:{state:'needs-review',text:'Old design'},notes:[{text:'Visitors would see an older page.'}],button:button('Publish'),more:['Turn on','Check now']});
 }else if(app.status==='not_set_up'){
  const notes=app.setupError?[{text:SETUP_REASONS[app.setupError]??SETUP_REASONS.other,guide:app.setupError==='no_host_nginx'}]:[];
  if(canAct&&!app.canSetUp)notes.push({text:'An administrator can set it up.'});
  Object.assign(row,{group:app.setupError?'attention':'setup',headline:'This app has no maintenance page yet',label:{state:'queued',text:'Not set up'},notes,button:app.canSetUp?button('Set up'):null,more:['Check now']});
 }else Object.assign(row,{notes:app.checkedAt?[time('Checked ',app.checkedAt,now)]:[],button:button('Turn on'),more:['Publish to this app','Check now']});
 return row;
}
export function rowOf(app,{canAct=true,settingUp=false,asked=false,failure=null,jobKind=null,now=Date.now()}={}){
 const on=isOn(app),row=statusOf(app,{canAct,now,jobKind,told:Boolean(failure?.action==='on'&&failure.error.startsWith(SILENT))});
 const busy=text=>{row.label={state:'queued',text};row.button=canAct?{action:null,text,disabled:true}:null};
 row.offFailed=!app.job&&(Boolean(app.canOpenAnyway)||app.status==='on'&&failure?.action==='off');
 if(row.offFailed){row.label={state:'failed',text:'Still on'};row.notes=[{text:failure?.action==='off'?'Could not turn off. '+failure.error:'Could not turn off.'}]}
 if(app.status==='unknown'&&app.lastKnown==='on')row.notes.push({text:'You can try to turn it off again from the More menu.'});
 if(app.oldDesign&&app.publishError&&!app.request){const text=publishFailure(app.publishError);if(!row.notes.some(note=>note.text.includes(text))&&!(failure?.error.startsWith(SILENT)&&text===SILENT))row.notes.push({text})}
 if(settingUp)busy('Setting up');
 else if(app.job&&!(app.job.action==='end'&&app.waiting)){
  busy(app.job.action==='on'?'Turning on':'Turning off');
  row.notes=app.waiting==='job'?[{text:'Waiting for a job of this app to end.'}]:app.waiting==='attention'?[{text:'A job of this app needs attention first. See Jobs.'}]:[];
 }else if(app.request==='publish'){
  if(on)row.notes.push({text:'Publishing'});else{busy('Publishing');row.notes=[]}
 }else if(app.request==='check'&&!on&&(asked||app.status==='unknown'))busy('Checking');
 if(!canAct){row.button=null;row.more=[];row.offFailed=false}
 return row;
}
export const compareRows=(a,b)=>(ORDER[a.row.label.state]??3)-(ORDER[b.row.label.state]??3)||a.name.localeCompare(b.name);
export function appsSummary(apps){
 const on=apps.filter(isOn).length,unknown=apps.filter(app=>app.status==='unknown').length,ready=apps.filter(app=>app.status==='ready').length;
 const title=on?`${plural(on,'app shows','apps show')} a maintenance page`:unknown?'No app is known to show a maintenance page':'No app shows a maintenance page';
 return {title,note:[unknown?`${plural(unknown,'app is','apps are')} unknown`:'',ready?`${ready} ready to turn on`:''].filter(Boolean).join(' · '),older:apps.filter(app=>app.oldDesign).length};
}
const WAITING=Object.freeze({rank:1,state:'queued',text:'Waiting',kind:'waiting'});
export const publishRun=(apps,siteIds)=>apps.filter(app=>!siteIds||siteIds.includes(app.siteId)).map(({siteId,name,publishedAt})=>({siteId,name,before:publishedAt}));
export function publishResults(run,apps,confirmed){
 const byId=new Map(apps.map(app=>[app.siteId,app]));
 return run.map(({siteId,name,before})=>({siteId,name,...(confirmed?publishResult(byId.get(siteId),before):WAITING)})).sort((a,b)=>a.rank-b.rank||a.name.localeCompare(b.name));
}
export const failedIds=results=>results.filter(result=>result.kind==='failed').map(result=>result.siteId);
export function publishResult(app,before){
 if(!app)return {rank:2,state:'queued',text:SKIPPED.removed,kind:'skipped'};
 if(app.request==='publish')return WAITING;
 if(app.publishError)return SKIPPED[app.publishError]?{rank:3,state:'queued',text:SKIPPED[app.publishError],kind:'skipped'}:{rank:0,state:'failed',text:publishFailure(app.publishError),kind:'failed'};
 return {rank:2,state:'success',text:app.publishedAt!==before?'Published':'Already up to date',kind:'published'};
}
export function publishSummary(results){
 const count=kind=>results.filter(result=>result.kind===kind).length,waiting=count('waiting'),failed=count('failed'),skipped=count('skipped'),published=count('published');
 const end=waiting?'':failed||skipped?`${published} published, ${failed} failed, ${skipped} skipped.`:published===1?'The app is up to date.':`All ${published} apps are up to date.`;
 return {done:results.length-waiting,total:results.length,waiting,failed,end};
}
export function publishCounts(apps){
 const get=apps.filter(publishable).length,skipped=apps.length-get;
 return `${plural(get,'app gets its','apps get their')} current page. ${skipped?plural(skipped,'is','are')+' skipped. ':''}Apps that are not in maintenance stay open to visitors.`;
}

export function inheritedDesign(siteId,{shared,own,clients}){
 const designs=new Map(own.filter(item=>item.scope==='client').map(item=>[item.id,item.design]));
 const mine=clients.filter(client=>client.apps.includes(siteId)).sort((a,b)=>a.id<b.id?-1:1).map(client=>({client,design:designs.get(client.id)}));
 const wanted=new Set(mine.map(item=>JSON.stringify(item.design??shared)));
 const chosen=wanted.size===1?mine.find(item=>item.design):null;
 return chosen?{design:chosen.design,source:'client',client:chosen.client,clientsDiffer:false}:{design:shared,source:'shared',client:null,clientsDiffer:wanted.size>1};
}
export function inheritNote({source,client,clientsDiffer}){
 if(source==='client')return {note:`Uses the text and brand of its client, ${client.name}.`,action:'Use the one of its client'};
 return {note:clientsDiffer?'Uses the text and brand of all apps, because its clients have different ones.':'Uses the text and brand of all apps.',action:'Use the one for all apps'};
}
export function designReach(scope,id,apps,designs,clients){
 const source=new Map(designs.apps.map(item=>[item.id,item.source])),mine=scope==='client'?clients.find(client=>client.id===id)?.apps??[]:[];
 const followers=apps.filter(app=>app.status!=='not_needed'&&(scope==='shared'?source.get(app.siteId)==='shared':scope==='client'?source.get(app.siteId)==='client'&&mine.includes(app.siteId):app.siteId===id));
 return {used:followers.length,older:followers.filter(app=>app.oldDesign).map(app=>app.siteId)};
}
export function alertCovered(alerts,app,serverId){
 const connected=new Set((alerts?.nodes??[]).filter(node=>node.connectionId).map(node=>node.id));
 return (alerts?.rules??[]).some(rule=>rule.enabled&&connected.has(rule.nodeId)&&rule.events.includes('maintenance.needs_you')&&(rule.sourceKind==='docknest'||rule.sourceKind==='server'&&rule.sourceId===serverId||rule.sourceKind==='site'&&rule.sourceId===app.siteId));
}
