import React,{useEffect,useRef,useState} from 'react';
import {IconCheck,IconLoader2,IconClock,IconCopy,IconChevronDown,IconCircleX,IconAlertTriangle,IconCircleCheck,IconInfoCircle,IconMinus} from '@tabler/icons-react';
import {LinkedLines,LinkedImpact} from '../linked/LinkedWarning.jsx';
import {FINISHED,STOP_POLLING,oldCopyBusy,BUSY_WORD,duration,why,warningText,friendly,ackNotes,PACKAGE_NAME,installChecks,jobSteps,jobState} from './moves-client.js';
import {isDomainWarning} from './domains-model.js';

export function Sheet({title,labelId,onClose,children,actions,className,fixedHead,focusFirst}){
 const ref=useRef(null);
 useEffect(()=>{const d=ref.current;if(d&&!d.open){d.showModal();(focusFirst&&d.querySelector(focusFirst)||d.querySelector('h2'))?.focus()}return()=>{if(d?.open)d.close()}},[]);
 function trap(e){
  if(e.key!=='Tab')return;
  const items=[...ref.current.querySelectorAll('button,input,a[href],select,textarea,[tabindex]')].filter(el=>!el.disabled&&el.tabIndex>=0&&el.offsetParent!==null);
  if(!items.length){e.preventDefault();return;}
  const first=items[0],last=items[items.length-1],a=document.activeElement;
  if(e.shiftKey&&(a===first||!ref.current.contains(a))){e.preventDefault();last.focus();}
  else if(!e.shiftKey&&(a===last||!ref.current.contains(a))){e.preventDefault();first.focus();}
 }
 return <dialog ref={ref} className={className?"map-dialog "+className:"map-dialog"} aria-labelledby={labelId} onKeyDown={trap} onCancel={e=>{e.preventDefault();if(e.cancelable)onClose?.()}} onClose={()=>{const d=ref.current;if(!d?.isConnected||d.open)return;d.showModal();onClose?.()}}>
  {fixedHead?<><div className="map-dialog-head"><h2 id={labelId} tabIndex={-1}>{title}</h2></div><div className="map-dialog-body">{children}</div></>:<div className="map-dialog-body"><h2 id={labelId} tabIndex={-1}>{title}</h2>{children}</div>}
  <div className="map-dialog-foot">{actions}</div>
 </dialog>;
}

function ReauthBox({client,onVerified,onCancel,verifyLabel='Verify and continue'}){
 const [password,setPassword]=useState(''),[code,setCode]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),first=useRef(null),box=useRef(null);
 useEffect(()=>{box.current?.scrollIntoView?.({block:'nearest'});first.current?.focus({preventScroll:true})},[]);
 async function verify(){
  setBusy(true);setError('');
  try{await client.reauth(password,code.trim());await onVerified()}
  catch(e){setError(e.status===401?'That password or code was not right. Try again.':friendly(e));setBusy(false)}
 }
 return <div ref={box} className="map-reauth" role="group" aria-labelledby="map-reauth-title">
  <b id="map-reauth-title">Please confirm it is you</b>
  <p>Enter the shared password and a fresh code from your authenticator.</p>
  <label className="map-field">Password<input ref={first} type="password" name="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} aria-invalid={!!error||undefined}/></label>
  <label className="map-field">Authenticator code<input name="code" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={e=>setCode(e.target.value)} aria-invalid={!!error||undefined}/></label>
  {error&&<Note kind="error" icon={IconCircleX} role="alert">{error}</Note>}
  <div className="map-reauth-actions"><button type="button" onClick={onCancel}>Not now</button><button type="button" className="primary" disabled={busy||!password||code.trim().length<6} onClick={verify}>{verifyLabel}</button></div>
 </div>;
}
export function useGuard(client,{verifyLabel}={}){
 const [need,setNeed]=useState(null);
 const back=opener=>setTimeout(()=>{if(opener?.isConnected)opener.focus()},0);
 const run=async(fn,onError,opener=document.activeElement)=>{
  try{return await fn()}
  catch(e){if(e.code==='REAUTH_REQUIRED'){setNeed({fn,onError,opener});return}if(onError)onError(e);else throw e}
 };
 const prompt=need&&<ReauthBox verifyLabel={verifyLabel} client={client} onCancel={()=>{back(need.opener);setNeed(null)}} onVerified={async()=>{const n=need;setNeed(null);await run(n.fn,n.onError,n.opener);back(n.opener)}}/>;
 return {run,prompt,waiting:!!need};
}

function Fact({label,value}){return <div className="map-fact"><span className="map-caption">{label}</span><b>{value}</b></div>}
const NOTE_TONE={error:'error',warn:'warning',ok:'success'};
export const Note=({kind,icon:Icon,role,children})=><div className={'alert-panel alert-'+(NOTE_TONE[kind]||'info')} role={role}><Icon className="alert-panel-icon" size={20} stroke={2} aria-hidden="true"/><div className="alert-panel-body"><span>{children}</span></div></div>;
const CHECK_ICON={ok:IconCheck,info:IconInfoCircle,warn:IconAlertTriangle,block:IconCircleX};
const CHECK_WORD={ok:'Fine',info:'Note',warn:'Warning',block:'Needs fixing'};

const OWNERSHIP=new Set(['owner-map','file-mode','target-filesystem']);
const ownershipChecks=p=>[...(p?.advanced?.checks||[]),...(p?.checks||[])].filter(c=>OWNERSHIP.has(c?.id)&&c.text).filter((c,i,all)=>all.findIndex(x=>x.id===c.id&&x.text===c.text)===i);
export function ReviewDialog({linked=[],impact,onOpenApp,site,from,to,preview,onCancel,onMove,error,busy,client,onInstall,onCommand}){
 const guard=useGuard(client),[cfConfigured,setCfConfigured]=useState(false);
 const [cf,setCf]=useState(false),[token,setToken]=useState(''),[tokenSaved,setTokenSaved]=useState(false),[tokenErr,setTokenErr]=useState(''),[tokenBusy,setTokenBusy]=useState(false);
 const blocked=!preview.ok||preview.verdict==='blocked',long=!blocked&&preview.needsMoveAnyway;
 const [anyway,setAnyway]=useState(false),[checkedOwn,setCheckedOwn]=useState(false);
 const adv=preview.advanced||{};
 const [env,setEnv]=useState({}),[ask,setAsk]=useState(false),[open,setOpen]=useState(false);
 const ackKey=ackNotes(preview);useEffect(()=>setCheckedOwn(false),[ackKey]);
 const needOwn=!blocked&&!!preview.needsOwnershipCheck,canMove=!blocked&&(!long||anyway)&&(!needOwn||checkedOwn)&&!busy;
 const own=ownershipChecks(preview),warns=(preview.warnings||[]).filter(w=>!w.advanced&&!OWNERSHIP.has(w.id)&&!isDomainWarning(w)),domainNotes=(preview.warnings||[]).filter(isDomainWarning),advWarns=(preview.warnings||[]).filter(w=>w.advanced);
 const cfReady=tokenSaved||cfConfigured;
 useEffect(()=>{if(open)client.cloudflareStatus().then(s=>setCfConfigured(!!s?.configured)).catch(()=>{})},[open,client]);
 const submit=()=>guard.run(()=>onMove({envRewrite:Object.keys(env).filter(k=>env[k]),askBeforeSwitch:ask,dnsMode:cf&&cfReady?'cloudflare':'manual',moveAnyway:long&&anyway,ownershipChecked:needOwn&&checkedOwn}));
 async function saveToken(){
  setTokenBusy(true);setTokenErr('');
  await guard.run(async()=>{await client.saveCloudflareToken(token);setToken('');setTokenSaved(true);setCf(true)},e=>setTokenErr(friendly(e)));
  setTokenBusy(false);
 }
 const portsText=p=>`${p.from} to ${p.to}${p.changed?' (changed, the old number is taken)':''}`;
 const unknown='Not known yet';
 return <Sheet className={blocked?undefined:"map-fit"} title={blocked?'Cannot move yet':'Ready to move'} labelId="map-review-title" onClose={onCancel} actions={<><button className="link-action" type="button" onClick={onCancel}>Cancel</button><button type="button" className="primary" disabled={!canMove} onClick={submit}>Move</button></>}>
  <p className="map-lead"><b>{site.name}</b> moves from {from.name} to {to.name}.</p>
  {blocked&&!own.some(c=>c.status==='block'&&c.text===why(preview))&&<Note kind="error" icon={IconCircleX} role="alert">{why(preview)}</Note>}
  {own.map(c=><Note key={c.id+c.text} kind={c.status==='block'?'error':'warn'} icon={c.status==='block'?IconCircleX:IconAlertTriangle} role={c.status==='block'?'alert':undefined}>{c.text}</Note>)}
  {needOwn&&<label className="map-check"><input type="checkbox" checked={checkedOwn} onChange={e=>setCheckedOwn(e.target.checked)}/>I checked these</label>}
  {installChecks(preview).map(c=>{const i=c.install,name=PACKAGE_NAME[i.package];return <div key={c.id||i.package} className="map-install">
   <Note kind="warn" icon={IconAlertTriangle}><b>{c.title||`${to.name} needs ${name}`}</b> {i.supported?(c.text||`DockNest can install ${name} for you.`):(i.reason||c.text||`DockNest cannot install ${name} on this system yet. Install it yourself, then check again.`)}</Note>
   <div className="map-inline-actions">{i.supported&&<button type="button" className="primary" onClick={()=>onInstall?.(c)}>Install {name}</button>}{i.command&&<button type="button" onClick={()=>onCommand?.(c)}>Show command</button>}</div>
  </div>})}
  {!blocked&&linked.length>0&&<Note kind="warn" icon={IconAlertTriangle}><LinkedLines items={linked} onOpenApp={onOpenApp}/></Note>}
  {!blocked&&<LinkedImpact impact={{info:impact?.info,scan:impact?.scan}} onOpenApp={onOpenApp}/>}
  {!blocked&&<div className="map-facts">
   <Fact label="Takes about" value={duration(preview.estimateSeconds)||unknown}/>
   <Fact label="App offline about" value={duration(preview.downtimeSeconds)||unknown}/>
   <Fact label="Can undo for" value={preview.undoDays+' days'}/>
  </div>}
  {long&&<Note kind="warn" icon={IconAlertTriangle} role="alert">Your app will be offline for a long time.{warns[0]?' '+warningText(warns[0]):''}</Note>}
  {!blocked&&!long&&warns.length>0&&<Note kind="warn" icon={IconAlertTriangle}>{warns.map(warningText).join(' ')}</Note>}
  {!blocked&&domainNotes.map((w,i)=><Note key={'d'+i} kind="warn" icon={IconAlertTriangle}>{w.text}</Note>)}
  {long&&<label className="map-check"><input type="checkbox" checked={anyway} onChange={e=>setAnyway(e.target.checked)}/>I accept about {duration(preview.downtimeSeconds)||"a long time"} offline</label>}
  {!blocked&&<div className="map-advanced">
   <button type="button" className="map-disclose" aria-expanded={open} aria-controls="map-adv" onClick={()=>setOpen(!open)}>Advanced settings<IconChevronDown size={18} stroke={1.75} aria-hidden="true" className={open?'open':''}/></button>
   {open&&<div id="map-adv" className="map-adv-body">
    {advWarns.length>0&&<section><h3>Notes</h3>{advWarns.map(w=><p key={w.id}>{warningText(w)}</p>)}</section>}
    {adv.ports?.length>0&&<section><h3>Ports</h3>{adv.ports.map((p,i)=><p key={i}>{portsText(p)}</p>)}</section>}
    {adv.nginx&&<section><h3>Nginx file</h3><p>{adv.nginx.file||'Not found'}</p>{adv.nginx.notCopied?.length>0&&<><p>These custom lines will not be copied:</p><pre>{adv.nginx.notCopied.join('\n')}</pre></>}</section>}
    {adv.envKeys?.length>0&&<section><h3>.env values to rewrite</h3><p className="map-caption">Off by default. Turn on only the values that point to the old server.</p>{adv.envKeys.map(k=><label key={k.key} className="map-check"><input type="checkbox" checked={!!env[k.key]} onChange={e=>setEnv({...env,[k.key]:e.target.checked})}/><span><code>{k.key}</code> <span className="map-caption">{k.masked}</span></span></label>)}</section>}
    <section><h3>Block outgoing email during the test</h3><p>{preview.mailBlocked?'Yes. The test copy cannot send email.':'Not possible on this server. The test copy could send real email, so check that your app does not send mail while it is being tested.'}</p></section>
    <section><h3>Switching</h3><label className="map-check"><input type="checkbox" checked={ask} onChange={e=>setAsk(e.target.checked)}/>Ask me before switching</label></section>
    <section><h3>Old copy</h3><p>DockNest asks you what to do with it after 7 days.</p></section>
    <section><h3>Domain</h3>
     <p>{cf&&cfReady?'DockNest will change the DNS record for you.':'You change the DNS record yourself. DockNest shows you the record at the end.'}</p>
     <label className="map-check"><input type="checkbox" checked={cf&&cfReady} disabled={!cfReady} onChange={e=>setCf(e.target.checked)}/>Switch DNS for me (Cloudflare)</label>
     {cfReady?<p className="map-caption">Cloudflare token: Saved</p>:<div className="map-token">
      <label className="map-field">Cloudflare token<input type="password" autoComplete="off" value={token} onChange={e=>setToken(e.target.value)}/></label>
      <p className="map-caption">Needs permission to edit DNS for your domain only.</p>
      <button type="button" disabled={!token||tokenBusy} onClick={saveToken}>Save token</button>
      {tokenErr&&<Note kind="error" icon={IconCircleX} role="alert">{tokenErr}</Note>}
     </div>}
    </section>
    {adv.checks?.some(c=>!OWNERSHIP.has(c.id))&&<section><h3>Checks</h3><ul className="map-checks">{adv.checks.filter(c=>!OWNERSHIP.has(c.id)).map(c=>{const I=CHECK_ICON[c.status]||IconInfoCircle;return <li key={c.id} className={'chk-'+c.status}><I size={18} stroke={2} aria-hidden="true"/><span><b>{c.title}</b> <span className="sr-only">{CHECK_WORD[c.status]}. </span>{c.text}</span></li>})}</ul></section>}
   </div>}
  </div>}
  {error&&<Note kind="error" icon={IconCircleX} role="alert">{error}</Note>}
  {guard.prompt}
 </Sheet>;
}

function StepIcon({status}){
 if(status==='done')return <IconCheck size={18} stroke={2} aria-hidden="true" className="s-done"/>;
 if(status==='running')return <IconLoader2 size={18} stroke={2} aria-hidden="true" className="s-run"/>;
 if(status==='failed'||status==='undo_failed')return <IconCircleX size={18} stroke={2} aria-hidden="true" className="s-fail"/>;
 if(status==='skipped'||status==='undone')return <IconMinus size={18} stroke={2} aria-hidden="true" className="s-wait"/>;
 return <IconClock size={18} stroke={1.75} aria-hidden="true" className="s-wait"/>;
}
const STATUS_WORD={done:'done',running:'in progress',failed:'failed',pending:'waiting',skipped:'skipped',undone:'undone',undo_failed:'could not be undone'};

function RemoveDialog({site,onCancel,onRemove,error,busy,prompt}){
 const [name,setName]=useState(''),[data,setData]=useState(false);
 return <Sheet title="Remove old copy?" labelId="map-remove-title" onClose={onCancel} actions={<><button className="link-action" type="button" onClick={onCancel}>Cancel</button><button type="button" className="primary" disabled={busy||name!==site.name} onClick={()=>onRemove({confirmation:name,deleteData:data})}>Remove old copy</button></>}>
  <p>The old copy of <b>{site.name}</b> is stopped and no longer needed. Removing it deletes the old containers. You will not be able to switch back.</p>
  <label className="map-check"><input type="checkbox" checked={data} onChange={e=>setData(e.target.checked)}/>Also delete the old data</label>
  {data&&<Note kind="error" icon={IconAlertTriangle}>The old data will be deleted and cannot be brought back. DockNest keeps folders and volumes that something else uses, that are on network storage or have other storage mounted inside, and that hold SSH or GPG key folders or data the backup left out.</Note>}
  <label className="map-field">Type the app name to confirm<input type="text" autoComplete="off" value={name} onChange={e=>setName(e.target.value)} aria-describedby="map-remove-name"/></label>
  <p id="map-remove-name" className="map-caption">{site.name}</p>
  {error&&<Note kind="error" icon={IconCircleX} role="alert">{error}</Note>}
  {prompt}
 </Sheet>;
}

function NameField({site,name,setName,id}){
 return <><label className="map-field">Type the app name to confirm<input type="text" autoComplete="off" value={name} onChange={e=>setName(e.target.value)} aria-describedby={id}/></label>
  <p id={id} className="map-caption">{site.name}</p></>;
}
function SwitchBackDialog({site,to,move,needsName,onCancel,onConfirm,error,busy,prompt}){
 const [name,setName]=useState(''),src=move?.sourceName||'the old server',dst=move?.targetName||to.name,when=move?.downtimeText||'a few minutes';
 return <Sheet title={`Switch back to ${src}?`} labelId="map-back-title" onClose={onCancel} actions={<><button className="link-action" type="button" onClick={onCancel}>Cancel</button><button type="button" className="primary" disabled={busy||needsName&&name!==site.name} onClick={()=>onConfirm(needsName?name:undefined)}>Switch back</button></>}>
  <p>The app goes offline for {when}. Changes made since the switch stay on {dst} (not copied back).</p>
  {needsName&&<><Note kind="error" icon={IconAlertTriangle}>DockNest cannot reach {dst} to stop the copy there. It may still run and may send mail or run scheduled jobs next to {site.name} on {src}. Only go on when {dst} is gone.</Note>
   <NameField site={site} name={name} setName={setName} id="map-back-name"/></>}
  {error&&<Note kind="error" icon={IconCircleX} role="alert">{error}</Note>}
  {prompt}
 </Sheet>;
}

function UndoDialog({site,to,move,onCancel,onConfirm,error,busy,prompt}){
 const [name,setName]=useState(''),src=move?.sourceName||'the old server',dst=move?.targetName||to.name;
 return <Sheet title={`Start ${site.name} on ${src} again?`} labelId="map-undo-title" onClose={onCancel} actions={<><button className="link-action" type="button" onClick={onCancel}>Cancel</button><button type="button" className="primary" disabled={busy||name!==site.name} onClick={()=>onConfirm(name)}>Undo</button></>}>
  <p>DockNest tries once more to stop the new copy, then starts <b>{site.name}</b> on {src}. It removes the new copy as soon as {dst} answers. A copy you created again there by hand is not removed: stop and remove it yourself.</p>
  {move?.stopReason&&<Note kind="warn" icon={IconAlertTriangle}>{move.stopReason}</Note>}
  <Note kind="error" icon={IconAlertTriangle}>The new copy may still be running on {dst}. Until it is stopped, both copies may send mail or run scheduled jobs.</Note>
  <NameField site={site} name={name} setName={setName} id="map-undo-name"/>
  {error&&<Note kind="error" icon={IconCircleX} role="alert">{error}</Note>}
  {prompt}
 </Sheet>;
}

const STAY_OFF='End move, app stays off';
function FinishWithoutDialog({site,to,move,newGone,onCancel,onConfirm,error,busy,prompt}){
 const [name,setName]=useState(''),src=move?.sourceName||'the old server',dst=move?.targetName||to.name;
 const {containers=[],folders=[]}=move?.copyOnTarget||{},staysOff=!newGone&&move?.withoutOldServer==='leave-stopped';
 return <Sheet title={staysOff?'End the move and leave the app off?':`Finish without ${newGone?dst:src}?`} labelId="map-finish-title" onClose={onCancel} actions={<><button className="link-action" type="button" onClick={onCancel}>Cancel</button><button type="button" className="primary" disabled={busy||name!==site.name} onClick={()=>onConfirm(name)}>{staysOff?STAY_OFF:'Finish move'}</button></>}>
  {newGone?<><p><b>{site.name}</b> {move?.appStopped?'does not run':`runs on ${src}`}. DockNest ends this move and stops waiting for {dst}. It deletes nothing.</p>
   <Note kind="error" icon={IconAlertTriangle}>A copy may still exist on {dst} and may start again when that server returns. DockNest will not remove it then: remove it there by hand.</Note>
   {!!containers.length&&<p>Copied containers: <b>{containers.join(', ')}</b></p>}
   {!!folders.length&&<p>Copied folders: <b>{folders.join(', ')}</b></p>}
   <p className="map-caption">Only do this when {dst} is gone for good. If it may come back, close this and DockNest removes the copy by itself.</p></>
  :staysOff?<><p>DockNest ends this move and does not start <b>{site.name}</b> on {src}.</p>
   <Note kind="error" icon={IconAlertTriangle}>{site.name} will not run anywhere after this. Restore its newest backup to another server, or start it on {src} by hand when that server is back.</Note>
   <p>If there is a copy on {dst}, DockNest stops it and keeps it, because it may hold the newest data. DockNest does not remove it later: start or remove it there by hand.</p>
   <p className="map-caption">Only do this when {src} is gone for good. If it may come back soon, use Try again instead.</p></>
  :move?.withoutOldServer==='keep-new'?<><p>DockNest stops switching back and starts <b>{site.name}</b> on {dst} again.</p>
   <Note kind="error" icon={IconAlertTriangle}>The old copy on {src} may start again when that server returns. Both copies may then send mail or run scheduled jobs.</Note>
   <p className="map-caption">Only do this when {src} cannot be reached. If it may come back soon, use Try again instead.</p></>
  :<><p>DockNest finishes the move on {dst} and leaves {src} as it is. <b>{site.name}</b> keeps running on {dst}.</p>
   <Note kind="error" icon={IconAlertTriangle}>The old copy on {src} is not stopped and may start again when that server returns. Both copies may then send mail or run scheduled jobs. When {src} is back, open this move and press Disable old copy.</Note>
   <p className="map-caption">Only do this when {src} cannot be reached. If it may come back soon, use Try again instead.</p></>}
  <NameField site={site} name={name} setName={setName} id="map-finish-name"/>
  {error&&<Note kind="error" icon={IconCircleX} role="alert">{error}</Note>}
  {prompt}
 </Sheet>;
}

function ForgetDialog({site,to,move,onCancel,onConfirm,error,busy,prompt}){
 const [name,setName]=useState(''),src=move?.sourceName||'the old server',dst=move?.targetName||to.name;
 const {containers=[],folders=[]}=move?.oldCopy||{};
 return <Sheet title="Forget the old copy?" labelId="map-forget-title" onClose={onCancel} actions={<><button className="link-action" type="button" onClick={onCancel}>Cancel</button><button type="button" className="primary" disabled={busy||name!==site.name} onClick={()=>onConfirm(name)}>Forget old copy</button></>}>
  <p><b>{site.name}</b> stays on {dst}. DockNest stops waiting for {src}, so the app can be moved again. It deletes nothing.</p>
  <Note kind="error" icon={IconAlertTriangle}>The old copy may still exist on {src} and may start again when that server returns. Remove it there by hand. You will not be able to switch back.</Note>
  {!!containers.length&&<p>Old containers: <b>{containers.join(', ')}</b></p>}
  {!!folders.length&&<p>Old folders: <b>{folders.join(', ')}</b></p>}
  <NameField site={site} name={name} setName={setName} id="map-forget-name"/>
  {error&&<Note kind="error" icon={IconCircleX} role="alert">{error}</Note>}
  {prompt}
 </Sheet>;
}

export function ProgressDialog({site,to,client,moveId,onClose}){
 const [move,setMove]=useState(null),[err,setErr]=useState(''),[copied,setCopied]=useState(false),[busy,setBusy]=useState(false),[removing,setRemoving]=useState(false);
 const [tick,setTick]=useState(0);
 useEffect(()=>{
  let stop=false,t;
  const poll=async()=>{
   try{const m=await client.get(moveId);if(stop)return;setMove(m);if(!STOP_POLLING.has(m.state)||oldCopyBusy(m))t=setTimeout(poll,2000)}
   catch(e){if(stop)return;setErr(e.message);t=setTimeout(poll,4000)}
  };
  poll();return()=>{stop=true;clearTimeout(t)};
 },[client,moveId,tick]);
 const state=move?.state,finished=FINISHED.has(state),acts=move?.actions||{};
 const pct=Math.round(Math.min(100,Math.max(0,move?.progress||0)));
  const guard=useGuard(client),[confirmBack,setConfirmBack]=useState(false),[confirmUndo,setConfirmUndo]=useState(false),[confirmFinish,setConfirmFinish]=useState(''),[confirmForget,setConfirmForget]=useState(false),[backNeedsName,setBackNeedsName]=useState(false);
 async function act(fn){setBusy(true);setErr('');await guard.run(async()=>{await fn();setTick(n=>n+1)},e=>{setErr(friendly(e));setTick(n=>n+1)});setBusy(false)}
 async function copy(){const d=move.dns;try{await navigator.clipboard.writeText(`${d.type} ${d.name} ${d.value}`);setCopied(true)}catch{setCopied(false)}}
 const errNote=err&&<Note kind="error" icon={IconCircleX} role="alert">{err}</Note>;
 const record=d=>d&&<div className="map-record"><div><span className="map-caption">Record</span><code>{d.type} {d.name} {'→'} {d.value}</code></div><button type="button" onClick={copy}><IconCopy size={18} stroke={1.75} aria-hidden="true"/>{copied?'Copied':'Copy'}</button></div>;

 if(removing)return <RemoveDialog site={site} busy={busy} error={err} onCancel={()=>{setRemoving(false);setErr('')}} prompt={guard.prompt} onRemove={async b=>{setBusy(true);setErr('');await guard.run(async()=>{await client.removeOldCopy(moveId,b);setRemoving(false);setTick(n=>n+1)},e=>{setErr(friendly(e));setTick(n=>n+1)});setBusy(false)}}/>;
 if(confirmBack)return <SwitchBackDialog site={site} to={to} move={move} needsName={backNeedsName} busy={busy} error={err} prompt={guard.prompt} onCancel={()=>{setConfirmBack(false);setBackNeedsName(false);setErr('')}} onConfirm={async name=>{setBusy(true);setErr('');await guard.run(async()=>{await client.switchBack(moveId,name);setConfirmBack(false);setBackNeedsName(false);setTick(n=>n+1)},e=>{if(e.code==='SWITCH_BACK_NEEDS_NAME'&&!name)setBackNeedsName(true);else setErr(friendly(e));setTick(n=>n+1)});setBusy(false)}}/>;

 if(confirmUndo)return <UndoDialog site={site} to={to} move={move} busy={busy} error={err} prompt={guard.prompt} onCancel={()=>{setConfirmUndo(false);setErr('')}} onConfirm={name=>act(async()=>{await client.resolve(moveId,'undo',name);setConfirmUndo(false)})}/>;

 if(confirmFinish&&(acts.resolve||[]).includes(confirmFinish))return <FinishWithoutDialog site={site} to={to} move={move} newGone={confirmFinish==='finish-without-new-server'} busy={busy} error={err} prompt={guard.prompt} onCancel={()=>{setConfirmFinish('');setErr('')}} onConfirm={name=>act(async()=>{await client.resolve(moveId,confirmFinish,name);setConfirmFinish('')})}/>;

 if(confirmForget&&acts.forgetOldCopy)return <ForgetDialog site={site} to={to} move={move} busy={busy} error={err} prompt={guard.prompt} onCancel={()=>{setConfirmForget(false);setErr('')}} onConfirm={name=>act(async()=>{await client.forgetOldCopy(moveId,name);setConfirmForget(false)})}/>;

 if(state==='waiting_dns'||state==='done'){
  const d=move.dns,done=state==='done',busyOld=oldCopyBusy(move);
  return <Sheet title={done?`${site.name} is live on ${to.name}`:`${site.name} is ready on ${to.name}`} labelId="map-done-title" onClose={onClose} actions={<>
   {!done&&<button type="button" className="link-action" disabled={busy} onClick={()=>act(()=>client.proceed(moveId,'dns'))}>Check DNS now</button>}
   {acts.switchBack&&<button type="button" className="link-action" disabled={busy} onClick={()=>setConfirmBack(true)}>Switch back</button>}
   {acts.disableOldCopy&&<button type="button" className="link-action" disabled={busy||busyOld} onClick={()=>act(()=>client.disableOldCopy(moveId))}>{busyOld?'Disabling…':'Disable old copy'}</button>}
   {acts.askRemoveOldCopy&&<button type="button" className="link-action" disabled={busy} onClick={()=>setRemoving(true)}>Remove old copy</button>}
   <button type="button" className="primary" onClick={onClose}>Close</button></>}>
   {done?<>{acts.disableOldCopy?<Note kind="warn" icon={IconAlertTriangle} role="status">{move.statusLine}</Note>:<Note kind="ok" icon={IconCircleCheck} role="status">The domain points to the new server. All done.</Note>}
    {move.error&&<Note kind="error" icon={IconCircleX} role="alert">{move.error}</Note>}
    {acts.askRemoveOldCopy?<p>It has been 7 days. <b>Remove old copy?</b> The old copy is stopped and still on {move.sourceName||'the old server'}.</p>:acts.switchBack&&!acts.disableOldCopy&&<p className="map-caption">The old copy is kept and stopped. You can switch back within 7 days.</p>}
    {acts.forgetOldCopy&&<div className="map-inline-actions link-row"><button className="link-action" type="button" disabled={busy} onClick={()=>setConfirmForget(true)}>Forget the old copy</button></div>}</>
   :<><p>{d?'One last step: point your domain to the new server.':'The new copy is running.'}</p>
   {record(d)}
   <p className="map-waiting" role="status"><IconLoader2 size={18} stroke={2} aria-hidden="true" className="s-run"/>Waiting for the domain to point here{'…'}</p>
   <p className="map-caption">The old copy keeps your app online until then. When the domain points here, DockNest gets the certificate and you are done.</p></>}
   {errNote}{guard.prompt}
  </Sheet>;
 }
 const titles={failed:`Moving ${site.name} stopped`,cancelled:'Move cancelled',rolled_back:'Move undone',needs_attention:`${site.name} needs your attention`,cancelling:'Cancelling the move',rolling_back:'Undoing the move',waiting_switch:`${site.name} is ready to switch`,switching_back:'Switching back',switched_back:`${site.name} is back on ${move?.sourceName||'the old server'}`,cleaned:move?.oldCopyForgotten?'Move finished':'Old copy removed'};
 const bad=state==='failed'||state==='needs_attention';
 const line=state==='cancelled'?(move.statusLine||'Nothing changed for your visitors.'):state==='rolled_back'?(move.statusLine||'Your app is back on the old server.'):(move?.statusLine||'Starting…');
 const cancelable=move&&acts.cancel&&!BUSY_WORD.has(state);
 const resolve=acts.resolve||[];
 const close=<button type="button" className={state==='needs_attention'&&resolve.length?'link-action':'primary'} onClick={onClose}>Close</button>;
 const finish=resolve.find(action=>action.startsWith('finish-'));
 let actions;
 if(state==='needs_attention')actions=<>{close}{resolve.includes('undo')&&<button className="link-action" type="button" disabled={busy} onClick={()=>acts.undoNeedsName?setConfirmUndo(true):act(()=>client.resolve(moveId,'undo'))}>Undo</button>}{acts.switchBack&&<button className="link-action" type="button" disabled={busy} onClick={()=>setConfirmBack(true)}>Switch back</button>}{resolve.includes('retry')&&<button type="button" className="primary" disabled={busy} onClick={()=>act(()=>client.resolve(moveId,'retry'))}>Try again</button>}</>;
 else if(finished)actions=<>{acts.switchBack&&<button className="link-action" type="button" disabled={busy} onClick={()=>setConfirmBack(true)}>Switch back</button>}{close}</>;
 else if(finish)actions=close;
 else actions=<><button className="link-action" type="button" disabled={!cancelable||busy} onClick={()=>act(()=>client.cancel(moveId))}>{move?.cancelLabel||'Cancel'}</button>{state==='waiting_switch'&&<button type="button" className="primary" disabled={busy} onClick={()=>act(()=>client.proceed(moveId,'owner-switch'))}>Switch now</button>}</>;
 return <Sheet title={titles[state]||`Moving ${site.name}`} labelId="map-moving-title" onClose={finished||finish?onClose:undefined} actions={actions}>
  {!finished&&<div className="map-bar" role="progressbar" aria-label="Move progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow={pct}><span style={{width:pct+'%'}}/></div>}
  {bad?<Note kind="error" icon={IconCircleX} role="alert">{state==='failed'&&move.error||line}</Note>:<p className="map-status" role="status">{line}</p>}
  {state==='switched_back'&&record(move.dns)}
  {errNote}{guard.prompt}
  <ol className="map-steps">{(move?.steps||[]).map(s=><li key={s.step} className={'step-'+s.state}><StepIcon status={s.state}/><span>{s.label}<span className="sr-only">, {STATUS_WORD[s.state]||s.state}</span></span></li>)}</ol>
  {finish&&<div className="map-inline-actions link-row"><button className="link-action" type="button" disabled={busy} onClick={()=>setConfirmFinish(finish)}>{finish==='finish-without-new-server'?'Finish without the new server':move.withoutOldServer==='leave-stopped'?STAY_OFF:'Finish without the old server'}</button></div>}
  {!finished&&!finish&&<p className="map-caption">{cancelable?'You can cancel any time before the switch. Nothing changes for visitors.':state==='waiting_switch'?'Nothing has changed for visitors yet.':'The switch has started and cannot be cancelled.'} You can leave this page.</p>}
 </Sheet>;
}

export function TargetDialog({site,servers,results,onPick,onCancel,verb='Move'}){
 return <Sheet title={`${verb} ${site.name} to`} labelId="map-target-title" onClose={onCancel} actions={<button type="button" className="link-action" onClick={onCancel}>Cancel</button>}>
  <ul className="map-targets">{servers.map(s=>{const r=results[s.id],bad=r&&(!r.ok||r.verdict==='blocked'),wait=!r;
   return <li key={s.id}><button type="button" disabled={bad||wait} onClick={()=>onPick(s.id)}><b>{s.name}</b><span className="map-caption">{bad?why(r):wait?'Checking…':'Ready'}</span></button></li>})}
   {!servers.length&&<li className="map-caption">There is no other server to move to.</li>}</ul>
 </Sheet>;
}

function CommandBox({command}){
 const [copied,setCopied]=useState(false);
 async function copy(){try{await navigator.clipboard.writeText(command);setCopied(true)}catch{setCopied(false)}}
 return <div className="map-code"><code>{command}</code><button type="button" onClick={copy}><IconCopy size={18} stroke={1.75} aria-hidden="true"/>{copied?'Copied':'Copy'}</button></div>;
}

export function InstallConfirmDialog({server,siteId,check,client,onCancel,onStarted,onCheckAgain}){
 const guard=useGuard(client),[busy,setBusy]=useState(false),[err,setErr]=useState(''),[already,setAlready]=useState(false),i=check.install,name=PACKAGE_NAME[i.package];
 async function go(){
  setBusy(true);setErr('');
  await guard.run(async()=>{const r=await client.install(check.serverId||server.id,i.package,siteId);onStarted(r?.job?.id)},e=>{setErr(friendly(e));setAlready(e.code==='ALREADY_INSTALLED')});
  setBusy(false);
 }
 return <Sheet title={`Install ${name} on ${server.name}`} labelId="map-install-title" onClose={onCancel} actions={<><button className="link-action" type="button" onClick={onCancel}>Cancel</button>{already?<button type="button" className="primary" onClick={onCheckAgain}>Check again</button>:<button type="button" className="primary" disabled={busy||guard.waiting} onClick={go}>Install {name}</button>}</>}>
  <p>DockNest installs {name} on {server.name}.{i.command?' It runs this command there:':''}</p>
  {i.command&&<CommandBox command={i.command}/>}
  <p className="map-caption">Nothing else on the server is changed.</p>
  {err&&<Note kind="error" icon={IconCircleX} role="alert">{err}</Note>}
  {guard.prompt}
 </Sheet>;
}

export function InstallProgressDialog({server,pkg,client,jobId,onClose,onCheckAgain}){
 const [job,setJob]=useState(null),[err,setErr]=useState(''),name=PACKAGE_NAME[pkg];
 useEffect(()=>{
  let stop=false,t;
  const poll=async()=>{
   try{const r=await client.job(jobId);if(stop)return;const j=r?.job||r;setJob(j);if(!['completed','failed'].includes(jobState(j)))t=setTimeout(poll,2000)}
   catch(e){if(stop)return;setErr(e.message);t=setTimeout(poll,4000)}
  };
  poll();return()=>{stop=true;clearTimeout(t)};
 },[client,jobId]);
 const state=jobState(job),finished=state==='completed'||state==='failed',steps=jobSteps(job);
 const title=state==='completed'?`${name} is installed`:state==='failed'?`Installing ${name} stopped`:`Installing ${name}`;
 return <Sheet title={title} labelId="map-install-run-title" onClose={finished?onClose:undefined} actions={<><button className="link-action" type="button" onClick={onClose}>Close</button><button type="button" className="primary" disabled={!finished} onClick={onCheckAgain}>Check again</button></>}>
  {state==='failed'?<Note kind="error" icon={IconCircleX} role="alert">{job?.error||`${server.name} could not install ${name}. You can install it yourself and check again.`}</Note>
   :state==='completed'?<Note kind="ok" icon={IconCircleCheck} role="status">{name} is ready on {server.name}. Press Check again to continue.</Note>
   :<p className="map-status" role="status">{server.name} is installing {name}. You can close this and come back.</p>}
  {err&&<Note kind="error" icon={IconCircleX} role="alert">{err}</Note>}
  <ol className="map-steps">{steps.map((s,k)=>{const st=s.status==='completed'?'done':s.status==='succeeded'?'done':s.status||'pending';return <li key={k} className={'step-'+st}><StepIcon status={st}/><span>{s.name}<span className="sr-only">, {STATUS_WORD[st]||st}</span></span></li>})}</ol>
 </Sheet>;
}

export function CommandDialog({server,check,onClose,onCheckAgain}){
 const i=check.install,name=PACKAGE_NAME[i.package];
 return <Sheet title={`Install ${name} yourself`} labelId="map-command-title" onClose={onClose} actions={<><button className="link-action" type="button" onClick={onClose}>Close</button><button type="button" className="primary" onClick={onCheckAgain}>Check again</button></>}>
  <p>Run this command on {server.name}, then press Check again.</p>
  <CommandBox command={i.command}/>
  <p className="map-caption">DockNest does not run this command for you here.</p>
 </Sheet>;
}
