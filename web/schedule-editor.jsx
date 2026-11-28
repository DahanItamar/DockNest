import React,{useEffect,useId,useState} from 'react';
import {timeZoneOptions} from './time-zones.js';
import {FREQUENCIES,HOUR_STEPS,DAYS,parseSchedule,scheduleCron,describeCron} from './backup-defaults-schedule.js';

// One schedule editor for Backup defaults, the Add app wizard and each app's Schedule dialog: frequency tabs, the
// matching time fields, the time zone and a live preview of the next runs. It reports {schedule, timezone, valid}.
export function Field({label,help,options,className='',...props}){
 // The control is named by its label only; the help text describes it.
 const id=useId(),control={...props,'aria-labelledby':id+'-label','aria-describedby':help?id+'-help':undefined};
 return <label className={'field '+className}><span id={id+'-label'}>{label}</span>{options?<select {...control}>{options.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select>:<input {...control}/>}{help&&<small id={id+'-help'}>{help}</small>}</label>;
}
const browserZone=(()=>{try{return Intl.DateTimeFormat().resolvedOptions().timeZone||'';}catch{return '';}})();
export const zoneName=zone=>String((timeZoneOptions(zone).find(([value])=>value===zone)||[zone,zone||''])[1]);
export const zoneCity=zone=>zoneName(zone).replace(/\s\(.*\)$/,'');
const formatRun=(iso,zone)=>{try{return new Intl.DateTimeFormat('en-GB',{timeZone:zone,weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(iso));}catch{return iso;}};
// "Every Sunday at 03:30 · Chicago · keep 14"
export const policySummary=({schedule,timezone,retention})=>[describeCron(schedule),zoneCity(timezone),'keep '+retention].join(' · ');
const minuteOptions=current=>[...new Set([...Array.from({length:12},(_,i)=>i*5),current])].sort((a,b)=>a-b).map(n=>[String(n),String(n).padStart(2,'0')]);

export function ScheduleEditor({api,schedule,timezone,onChange,names}){
 const [form,setForm]=useState(()=>({...parseSchedule(schedule),timezone})),[preview,setPreview]=useState(null),uid=useId();
 const cron=scheduleCron(form),key=cron+'|'+form.timezone;
 const current=preview?.key===key?preview:null,noDays=form.frequency==='weekly'&&!form.days.length;
 const valid=!noDays&&current?.valid!==false; // A pending preview counts as valid; the server checks every save.
 useEffect(()=>{onChange?.({schedule:cron,timezone:form.timezone,valid});},[cron,form.timezone,valid]);
 // Live preview of the next runs; only the answer for the current schedule is shown.
 useEffect(()=>{
  let live=true;const timer=setTimeout(()=>{api('/settings/backup-defaults/preview',{schedule:cron,timezone:form.timezone}).then(r=>{if(live)setPreview({...r,key})}).catch(()=>{if(live)setPreview({valid:false,runs:[],key})});},250);
  return()=>{live=false;clearTimeout(timer)};
 },[api,key]);
 const set=patch=>setForm(previous=>({...previous,...patch}));
 const toggleDay=day=>set({days:form.days.includes(day)?form.days.filter(d=>d!==day):[...form.days,day]});
 return <div className="schedule-editor">
  {names&&<><input type="hidden" name={names.schedule} value={cron}/><input type="hidden" name={names.timezone} value={form.timezone}/></>}
  <div className="bd-segment" role="radiogroup" aria-label="Frequency">{FREQUENCIES.map(([value,label])=><label key={value} className={form.frequency===value?'selected':''}><input type="radio" name={uid+'-frequency'} value={value} checked={form.frequency===value} onChange={()=>set({frequency:value,...(value==='custom'&&!form.cron?{cron}:{})})}/><span>{label}</span></label>)}</div>
  <div className="bd-when">
   {form.frequency==='hourly'&&<><Field label="Every" value={String(form.every)} onChange={e=>set({every:Number(e.target.value)})} options={HOUR_STEPS.map(n=>[String(n),n===1?'1 hour':n+' hours'])}/><Field label="At minute" value={String(form.minute)} onChange={e=>set({minute:Number(e.target.value)})} options={minuteOptions(form.minute)}/></>}
   {form.frequency==='weekly'&&<div className="field bd-days"><span id={uid+'-days'}>On</span><div role="group" aria-labelledby={uid+'-days'}>{DAYS.map(([day,label])=><button key={day} type="button" aria-pressed={form.days.includes(day)} onClick={()=>toggleDay(day)}>{label}</button>)}</div></div>}
   {form.frequency==='monthly'&&<Field label="Day of month" value={String(form.monthDay)} onChange={e=>set({monthDay:Number(e.target.value)})} options={Array.from({length:28},(_,i)=>[String(i+1),String(i+1)])}/>}
   {['daily','weekly','monthly'].includes(form.frequency)&&<Field label="Time" type="time" step="60" value={form.time} onChange={e=>e.target.value&&set({time:e.target.value})}/>}
   {form.frequency==='custom'&&<Field label="Cron expression" className="bd-cron" value={form.cron} onChange={e=>set({cron:e.target.value})} spellCheck="false" autoComplete="off" maxLength={100} help="minute · hour · day of month · month · day of week"/>}
  </div>
  <div className="bd-zone"><Field label="Time zone" value={form.timezone} onChange={e=>set({timezone:e.target.value})} options={timeZoneOptions(form.timezone)}/>{browserZone&&browserZone!==form.timezone&&timeZoneOptions(browserZone).some(([v])=>v===browserZone)&&<button type="button" className="text-link" onClick={()=>set({timezone:browserZone})}>Use {zoneName(browserZone)}</button>}</div>
  <section className="bd-preview" aria-live="polite" aria-label="Schedule preview">
   {noDays?<p className="bad">Choose at least one day.</p>:current?.valid===false?<p className="bad">Enter a valid five-field cron expression.</p>:<>
    <b>{describeCron(cron)}</b><small>{zoneName(form.timezone)}</small>
    {current?.runs?.length>0&&<ol aria-label="Next runs">{current.runs.map(run=><li key={run}>{formatRun(run,form.timezone)}</li>)}</ol>}
   </>}
  </section>
 </div>;
}
