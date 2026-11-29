import React,{useState} from 'react';
import {IconChevronDown} from '@tabler/icons-react';
import {StatusLabel} from './system.jsx';
import {ScheduleEditor,policySummary,zoneName,zoneCity} from './schedule-editor.jsx';
import {describeCron} from './backup-defaults-schedule.js';
import {TypeSegment,FullEvery,NumberRow} from './incremental/IncrementalChoice.jsx';
import {toBackups,toIncrements,validBackups} from './incremental/model.js';

// Backup types (issue #314). A set is one type's schedule, time zone, backups to keep and, for Incremental, full-backup
// length. Backup defaults hold one set per type; Add app and each app's Schedule dialog pick a type and may change its
// set for that app only.
export const TYPE_NAMES={full:'Full',incremental:'Incremental'};
export const retentionValue=text=>{const n=Number(text);return Number.isInteger(n)&&n>=1&&n<=1000?n:null;};
// "Every day at 02:00 · Chicago · keep 7 · full every 7 backups"
export const typeSummary=(type,set)=>policySummary(set)+(type==='incremental'?' · full every '+toBackups(set.interval)+' backups':'');
// A set as form state (retention and every as typed) and back.
export const formOf=set=>({schedule:set.schedule,timezone:set.timezone,valid:true,retention:String(set.retention),every:String(toBackups(set.interval??6))});
export const setOf=(type,form)=>({schedule:form.schedule,timezone:form.timezone,retention:retentionValue(form.retention),...(type==='incremental'?{interval:toIncrements(form.every)}:{})});
export const formValid=(type,form)=>form.valid&&retentionValue(form.retention)!==null&&(type!=='incremental'||validBackups(form.every));
// The Automatic backups caption: what the switch does with this schedule.
const inWords=schedule=>(text=>text.startsWith('Custom')?'on the schedule '+text.slice(8):text[0].toLowerCase()+text.slice(1))(describeCron(schedule));
export const automaticHelp=(enabled,form)=>enabled?'DockNest backs up this app '+inWords(form.schedule)+' ('+zoneCity(form.timezone)+' time).':"Paused. DockNest won't back up this app until you turn this on or press Back up now.";
export const sameSet=(type,a,b)=>JSON.stringify(setOf(type,formOf(a)))===JSON.stringify(setOf(type,formOf(b)));

// One type's settings: the schedule editor, Keep and (Incremental) Full backup every. `onChange` takes an updater.
export function SetEditor({id,api,type,form,onChange,disabled}){
 const change=patch=>onChange(previous=>({...previous,...patch}));
 return <div className="set-editor">
  <ScheduleEditor key={type} api={api} schedule={form.schedule} timezone={form.timezone} onChange={change}/>
  <div className="set-rows">
   <NumberRow id={id+'-'+type+'-keep'} label="Backups to keep" valid={retentionValue(form.retention)!==null} caption="When there are more, the oldest are deleted." error="Enter 1 to 1000." value={form.retention} onChange={retention=>change({retention})} min="1" max="1000" disabled={disabled}/>
   {type==='incremental'&&<FullEvery id={id+'-'+type} every={form.every} disabled={disabled} onEvery={every=>change({every})}/>}
  </div>
 </div>;
}

// One type's values, one fact per line. `plan` adds Automatic backups and the type (Add app's review).
export function PlanFacts({type,form,plan,nextFull}){
 return <dl className="choice-facts">
  {plan&&<div className="def-row"><dt>Automatic backups</dt><dd>{plan.enabled?'On':'Paused'}</dd></div>}
  {plan&&<div className="def-row"><dt>Backup type</dt><dd>{TYPE_NAMES[type]}</dd></div>}
  <div className="def-row"><dt>Schedule</dt><dd>{describeCron(form.schedule)}</dd></div>
  <div className="def-row"><dt>Time zone</dt><dd>{zoneName(form.timezone)}</dd></div>
  <div className="def-row"><dt>Keep</dt><dd>{form.retention+' backups'}</dd></div>
  {type==='incremental'&&<div className="def-row"><dt>Full backup</dt><dd>{'every '+form.every+' backups'}</dd></div>}
  {type==='incremental'&&nextFull&&<div className="def-row"><dt>Next backup</dt><dd>Full (starts this plan)</dd></div>}
 </dl>;
}

// Add app and an app's Schedule dialog: {type, enabled, forms: {full, incremental}, own: {full, incremental}}. Both forms
// live here, so switching type keeps unsaved edits. `own` marks a type whose values are this app's, not the defaults'.
// Automatic backups (this app's backups on or off) comes first; off greys out the type and summary below it and makes
// them inert, keeping their values. `onChangeDefaults` shows "Change defaults" while the shown type uses the defaults.
// `nextFull`: the next backup starts a new chain (a "Next backup" fact for Incremental).
export const choiceOf=(type,sets,{enabled=true,own={}}={})=>({type,enabled,forms:{full:formOf(sets.full),incremental:formOf(sets.incremental)},own:{full:!!own.full,incremental:!!own.incremental}});
export const choiceValid=choice=>formValid(choice.type,choice.forms[choice.type]);
export const choiceSet=choice=>setOf(choice.type,choice.forms[choice.type]);
// New defaults replace the sets this app has not changed.
export const withDefaults=(choice,sets)=>({...choice,forms:Object.fromEntries(Object.entries(choice.forms).map(([type,form])=>[type,choice.own[type]?form:formOf(sets[type])]))});
export function ScheduleChoice({id,api,value,onChange,canChooseType=true,fullOnly=false,disabled,onChangeDefaults,nextFull}){
 const [open,setOpen]=useState(false),type=fullOnly?'full':value.type,form=value.forms[type],own=value.own[type];
 // The editor reports its values when it opens; only a real change makes them this app's own.
 const edit=update=>onChange(previous=>{const before=previous.forms[type],after=update(before),changed=['schedule','timezone','retention','every'].some(key=>after[key]!==before[key]);return {...previous,forms:{...previous.forms,[type]:after},own:{...previous.own,[type]:previous.own[type]||changed}};});
 return <div className="schedule-choice">
  <label className="check choice-auto"><input type="checkbox" checked={value.enabled} disabled={disabled} aria-describedby={id+'-auto-help'} onChange={event=>{const enabled=event.target.checked;onChange(previous=>({...previous,enabled}));}}/><span><span className="sb-switch-label">Automatic backups</span><span id={id+'-auto-help'} className="t-caption">{automaticHelp(value.enabled,form)}</span></span></label>
  {!value.enabled&&<div className="choice-paused"><StatusLabel state="pending">Paused</StatusLabel></div>}
  <div className={'choice-plan'+(value.enabled?'':' is-paused')} inert={!value.enabled}>
  <TypeSegment id={id+'-type'} value={type} onChange={next=>onChange(previous=>({...previous,type:next}))} fullOnly={fullOnly} disabled={disabled||!canChooseType}/>
  <div className="choice-summary">
   <PlanFacts type={type} form={form} nextFull={nextFull}/>
   <div className="choice-foot">
    <span className="t-caption">{own?"This app's settings":'From your '+TYPE_NAMES[type]+' defaults'}</span>
    {!own&&onChangeDefaults&&<button type="button" className="text-link" onClick={onChangeDefaults}>Change defaults</button>}
    <button type="button" className="choice-disclose" aria-expanded={open} aria-controls={id+'-settings'} aria-label={(open?'Hide':'Change')+' these settings for this app'} onClick={()=>setOpen(!open)}><IconChevronDown size={18} stroke={1.75} aria-hidden="true" className={open?'open':''}/></button>
   </div>
  </div>
  {open&&<div id={id+'-settings'}><SetEditor id={id} api={api} type={type} form={form} onChange={edit} disabled={disabled}/></div>}
  </div>
 </div>;
}
