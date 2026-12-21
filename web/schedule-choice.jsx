import React,{useState} from 'react';
import {IconChevronDown} from '@tabler/icons-react';
import {ScheduleEditor,policySummary,zoneName,zoneCity} from './schedule-editor.jsx';
import {describeCron} from './backup-defaults-schedule.js';
import {TypeSegment,FullEvery,NumberRow} from './incremental/IncrementalChoice.jsx';
import {toBackups,toIncrements,validBackups} from './incremental/model.js';

export const TYPE_NAMES={full:'Full',incremental:'Incremental'};
export const retentionValue=text=>{const n=Number(text);return Number.isInteger(n)&&n>=1&&n<=1000?n:null;};
export const typeSummary=(type,set)=>policySummary(set)+(type==='incremental'?' · full every '+toBackups(set.interval)+' backups':'');
export const formOf=set=>({schedule:set.schedule,timezone:set.timezone,valid:true,retention:String(set.retention),every:String(toBackups(set.interval??6))});
export const setOf=(type,form)=>({schedule:form.schedule,timezone:form.timezone,retention:retentionValue(form.retention),...(type==='incremental'?{interval:toIncrements(form.every)}:{})});
export const formValid=(type,form)=>form.valid&&Boolean(form.timezone)&&retentionValue(form.retention)!==null&&(type!=='incremental'||validBackups(form.every));
const inWords=schedule=>(text=>text.startsWith('Custom')?'on the schedule '+text.slice(8):text[0].toLowerCase()+text.slice(1))(describeCron(schedule));
export const automaticHelp=(enabled,form)=>enabled?'DockNest backs up this app '+inWords(form.schedule)+(form.timezone?' ('+zoneCity(form.timezone)+' time).':'.'):"Paused. DockNest won't back up this app until you turn this on or press Back up now.";
export const sameSet=(type,a,b)=>JSON.stringify(setOf(type,formOf(a)))===JSON.stringify(setOf(type,formOf(b)));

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

export function PlanFacts({type,form,plan,nextFull}){
 return <dl className="choice-facts">
  {plan&&<div className="def-row"><dt>Automatic backups</dt><dd>{plan.enabled?'On':'Paused'}</dd></div>}
  {plan&&<div className="def-row"><dt>Backup type</dt><dd>{TYPE_NAMES[type]}</dd></div>}
  <div className="def-row"><dt>Schedule</dt><dd>{describeCron(form.schedule)}</dd></div>
  <div className="def-row"><dt>Time zone</dt><dd>{form.timezone?zoneName(form.timezone):'Not chosen'}</dd></div>
  <div className="def-row"><dt>Keep</dt><dd>{form.retention+' backups'}</dd></div>
  {type==='incremental'&&<div className="def-row"><dt>Full backup</dt><dd>{'every '+form.every+' backups'}</dd></div>}
  {type==='incremental'&&nextFull&&<div className="def-row"><dt>Next backup</dt><dd>Full (starts this plan)</dd></div>}
 </dl>;
}

export const choiceOf=(type,sets,{enabled=true,own={}}={})=>({type,enabled,forms:{full:formOf(sets.full),incremental:formOf(sets.incremental)},own:{full:!!own.full,incremental:!!own.incremental}});
export const choiceValid=choice=>formValid(choice.type,choice.forms[choice.type]);
export const choiceSet=choice=>setOf(choice.type,choice.forms[choice.type]);
export const withDefaults=(choice,sets)=>({...choice,forms:Object.fromEntries(Object.entries(choice.forms).map(([type,form])=>[type,choice.own[type]?form:formOf(sets[type])]))});
export function ScheduleChoice({id,api,value,onChange,canChooseType=true,fullOnly=false,disabled,onChangeDefaults,nextFull,startOpen=false}){
 const [open,setOpen]=useState(startOpen),type=fullOnly?'full':value.type,form=value.forms[type],own=value.own[type];
 const edit=update=>onChange(previous=>{const before=previous.forms[type],after=update(before),changed=['schedule','timezone','retention','every'].some(key=>after[key]!==before[key]);return {...previous,forms:{...previous.forms,[type]:after},own:{...previous.own,[type]:previous.own[type]||changed}};});
 return <div className="schedule-choice">
  <label className="check choice-auto"><input type="checkbox" checked={value.enabled} disabled={disabled} aria-describedby={id+'-auto-help'} onChange={event=>{const enabled=event.target.checked;onChange(previous=>({...previous,enabled}));}}/><span><span className="sb-switch-label">Automatic backups</span><span id={id+'-auto-help'} className="t-caption">{automaticHelp(value.enabled,form)}</span></span></label>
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
