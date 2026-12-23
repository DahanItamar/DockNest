import React,{useEffect,useRef,useState} from 'react';
import {Wrench,Minus,Palette,ArrowLeft,Loader,Clock,RefreshCw,InfoCircle} from '../icons.jsx';
import {AlertPanel,EmptyState,OverflowMenu,StatusLabel} from '../system.jsx';
import {Visitor} from './preview.jsx';
import {DeviceSwitch} from './Segment.jsx';
import {LIMITS,alertCovered} from './model.js';

const MENU=Object.freeze({'Turn on':Wrench,'Turn off':Wrench,'Change time limit':Clock,'Publish to this app':RefreshCw,'Check now':InfoCircle});
export function AppPanel({entry,view,designsFailed,admin,serverId,feed,client,Modal,onBack,onDesign,onDismiss,failure}){
 const {app,row,name,domain,siteId}=entry;
 const [device,setDevice]=useState('desktop'),[confirm,setConfirm]=useState(null),[limit,setLimit]=useState(''),[publishFirst,setPublishFirst]=useState(true),[alerts,setAlerts]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[asking,setAsking]=useState(false);
 const select=useRef(null),main=useRef(null),heading=useRef(null),opened=useRef(false),[settled,setSettled]=useState(0);
 useEffect(()=>{
  if(confirm){opened.current=true;select.current?.focus();return}
  if(opened.current)(main.current&&!main.current.disabled?main.current:heading.current)?.focus();
 },[confirm,settled]);
 useEffect(()=>{
  if(!admin||!confirm||!limit||alerts)return;
  let live=true;
  client.alerts().then(result=>{if(live)setAlerts(result)},()=>{});
  return()=>{live=false};
 },[admin,confirm,limit,alerts,client]);
 const act=async request=>{
  setBusy(true);setError('');
  try{await request();setConfirm(null)}catch(problem){setError(problem.message)}
  setBusy(false);opened.current=true;setSettled(count=>count+1);
 };
 const ask=mode=>{setLimit(mode==='limit'&&app.limitMinutes?String(app.limitMinutes):'');setPublishFirst(true);setConfirm(mode)};
 const minutes=limit?Number(limit):null;
 const run={
  'Turn on':()=>ask('on'),
  'Turn off':()=>act(()=>feed.turn(siteId,{enabled:false})),
  'Change time limit':()=>ask('limit'),
  'Publish to this app':()=>act(()=>feed.publish([siteId])),
  'Publish':()=>act(()=>feed.publish([siteId])),
  'Check now':()=>act(()=>feed.check([siteId])),
  'Set up':()=>act(()=>feed.setUp(siteId)),
 };
 const submit=()=>act(()=>confirm==='limit'?feed.limit(siteId,minutes):feed.turn(siteId,{enabled:true,...(minutes?{limitMinutes:minutes}:{}),...(app.oldDesign&&publishFirst?{publishFirst:true}:{})}));
 const setup=app.status==='not_set_up',statik=app.status==='not_needed',bare=setup||statik;
 const menu=row.more.map(text=>({label:text,icon:MENU[text],onSelect:run[text]}));
 const designButton=!statik&&<button type="button" className="mt-design-link" onClick={()=>onDesign(siteId)}><Palette size={16} aria-hidden="true"/>Design</button>;
 const anywayButton=row.offFailed&&app.canOpenAnyway&&<button type="button" className="mt-main" onClick={()=>setAsking(true)}>Open anyway</button>;
 const mainButton=row.button&&<button ref={main} type="button" className="mt-main primary" disabled={row.button.disabled||busy} onClick={run[row.button.action]}>{row.button.disabled&&<Loader size={16} className="mt-spin" aria-hidden="true"/>}{row.button.text}</button>;
 return <section className="mt-view" aria-label={name}>
  <header>
   {onBack&&<button type="button" className="mt-back" onClick={onBack}><ArrowLeft size={16} aria-hidden="true"/>Apps</button>}
   <div><p className="mt-eyebrow"><bdi>{name}</bdi>{domain&&<> · <bdi dir="ltr">{domain}</bdi></>}</p><h2 ref={heading} tabIndex={-1} aria-live="polite">{confirm==='on'?'This is what visitors will see':row.headline}</h2></div>
   {!bare&&!onBack&&<DeviceSwitch value={device} onChange={setDevice}/>}
  </header>
  <div className={'mt-glass'+(confirm?' next':'')}>
   {error&&<AlertPanel onDismiss={()=>setError('')}>{error}</AlertPanel>}
   {failure?.action==='on'&&!app.job&&<AlertPanel title={name+' was not turned on'} onDismiss={onDismiss}>{failure.error}</AlertPanel>}
   {bare?<div className="mt-open-body"><span className="mt-dot big" aria-hidden="true">{statik?<Minus size={32}/>:<Wrench size={32}/>}</span><b>{statik?'Static sites have no maintenance page':app.setupError?'The setup did not finish':'DockNest sets this app up once'}</b>
     <p>{statik?'Visitors get the files directly.':app.setupError?row.notes[0]?.text:admin?'It changes the server’s nginx settings, tests them, and undoes the change if the test fails.':'An administrator can set it up.'}</p></div>
    :<>{designsFailed}{!view?!designsFailed&&<EmptyState tone="loading" title="Loading designs"/>:<Visitor bounded={!onBack} view={view} device={device} domain={domain} flag={confirm==='on'?'Preview':row.flag} live={!confirm&&row.group==='on'} title={'What visitors see on '+name}/>}</>}
   {app.status==='unknown'&&<p className="mt-glass-note">This is the current design. It may not be on the server.</p>}
  </div>
  <footer className="mt-bar">
   {confirm?<>
    <div className="mt-confirm">
     <label className="mt-field"><span>Turn off</span><select ref={select} value={limit} onChange={event=>setLimit(event.target.value)}>{LIMITS.map(([value,text])=><option key={value} value={value}>{text}</option>)}</select></label>
     <div className="mt-bar-buttons"><button type="button" className="mt-main" onClick={()=>setConfirm(null)}>Cancel</button><button type="button" className="mt-main primary" disabled={busy} onClick={submit}>{confirm==='limit'?'Save':'Turn on'}</button></div>
    </div>
    {confirm==='on'&&app.oldDesign&&<label className="checkbox mt-check"><input type="checkbox" checked={publishFirst} onChange={event=>setPublishFirst(event.target.checked)}/>Publish the new design first</label>}
    {limit&&<small className="mt-wide-line">DockNest checks the app first. If it is not healthy, the page stays up and you get an alert.{alerts&&!alertCovered(alerts,app,serverId)?' No alert line sends this yet. Add one in Notifications.':''}</small>}
   </>:<>
    <div className="mt-bar-text" role="status"><StatusLabel state={row.label.state} icon={row.group==='on'&&row.label.state==='running'?Wrench:undefined}>{row.label.text}</StatusLabel>
     {row.notes.map(note=><small key={note.text} title={note.title}>{note.text}{note.guide&&<> <a href="https://github.com/DahanItamar/DockNest/blob/main/docs/site-setup.md#docker-websites" target="_blank" rel="noopener noreferrer">Setup guide</a></>}</small>)}
     {!bare&&row.group!=='on'&&view&&<small>Design: <bdi>{view.name}</bdi></small>}
    </div>
    <div className="mt-bar-buttons">
     {onBack?<>{mainButton}{anywayButton}{designButton}</>:<>{designButton}{anywayButton}{mainButton}</>}
     {menu.length>0&&<OverflowMenu floating label={'More for '+name} items={menu}/>}
    </div>
   </>}
  </footer>
  {asking&&<Modal title={'Open '+name+' anyway?'} onClose={()=>setAsking(false)}><div className="modal-body mt-dialog"><AlertPanel variant="warning" title="Visitors may see an error">The app did not pass its check. DockNest removes the maintenance page without checking again. If the server is busy or does not answer, you can try a normal turn off again.</AlertPanel><div className="modal-foot"><button type="button" data-autofocus onClick={()=>setAsking(false)}>Cancel</button><button type="button" className="danger" disabled={busy} onClick={()=>act(async()=>{await feed.turn(siteId,{enabled:false,openAnyway:true});setAsking(false)})}>Open anyway</button></div></div></Modal>}
 </section>;
}
