// Settings > Backup defaults: the schedule builder state <-> a five-field cron expression. Pure, so tests import it.
export const FREQUENCIES=[['hourly','Hourly'],['daily','Daily'],['weekly','Weekly'],['monthly','Monthly'],['custom','Cron']];
export const HOUR_STEPS=[1,2,3,4,6,8,12];
export const DAYS=[['1','Mon'],['2','Tue'],['3','Wed'],['4','Thu'],['5','Fri'],['6','Sat'],['0','Sun']];
const DAY_NAMES={0:'Sunday',1:'Monday',2:'Tuesday',3:'Wednesday',4:'Thursday',5:'Friday',6:'Saturday'};
const num=(value,min,max)=>/^\d{1,2}$/.test(value)&&Number(value)>=min&&Number(value)<=max;
const pad=value=>String(value).padStart(2,'0');
const base={frequency:'daily',every:1,time:'02:00',minute:0,days:['1'],monthDay:1,cron:''};

export function parseSchedule(expression='0 2 * * *'){
 const cron=String(expression).trim(),fields=cron.split(/\s+/),custom={...base,frequency:'custom',cron};
 if(fields.length!==5)return custom;
 const [minute,hour,day,month,weekday]=fields;
 if(!num(minute,0,59)||month!=='*')return custom;
 const m=Number(minute);
 if(day==='*'&&weekday==='*'){
  if(hour==='*')return {...base,frequency:'hourly',every:1,minute:m,cron};
  const step=/^\*\/(\d{1,2})$/.exec(hour);
  if(step&&HOUR_STEPS.includes(Number(step[1])))return {...base,frequency:'hourly',every:Number(step[1]),minute:m,cron};
 }
 if(!num(hour,0,23))return custom;
 const time=pad(hour)+':'+pad(m);
 if(day==='*'&&weekday==='*')return {...base,frequency:'daily',time,minute:m,cron};
 if(day==='*'&&/^[0-7](,[0-7])*$/.test(weekday)){
  const days=[...new Set(weekday.split(',').map(d=>String(Number(d)%7)))];
  return {...base,frequency:'weekly',time,minute:m,days:DAYS.map(([d])=>d).filter(d=>days.includes(d)),cron};
 }
 if(weekday==='*'&&num(day,1,28))return {...base,frequency:'monthly',time,minute:m,monthDay:Number(day),cron};
 return custom;
}
export function scheduleCron(state){
 if(state.frequency==='custom')return String(state.cron||'').trim();
 if(state.frequency==='hourly')return `${Number(state.minute)||0} ${Number(state.every)>1?'*/'+Number(state.every):'*'} * * *`;
 const [h,m]=String(state.time||'02:00').split(':').map(Number);
 if(state.frequency==='weekly')return `${m} ${h} * * ${(state.days?.length?DAYS.map(([d])=>d).filter(d=>state.days.includes(d)):['1']).join(',')}`;
 if(state.frequency==='monthly')return `${m} ${h} ${Number(state.monthDay)||1} * *`;
 return `${m} ${h} * * *`;
}
const list=items=>items.length<2?items.join(''):items.slice(0,-1).join(', ')+' and '+items.at(-1);
const ordinal=n=>n+(n%10===1&&n!==11?'st':n%10===2&&n!==12?'nd':n%10===3&&n!==13?'rd':'th');
export function describeCron(expression){
 const s=parseSchedule(expression);
 if(s.frequency==='hourly'){const at=s.minute===0?'on the hour':`at ${s.minute} past`;return s.every===1?`Every hour, ${at}`:`Every ${s.every} hours, ${at}`;}
 if(s.frequency==='daily')return `Every day at ${s.time}`;
 if(s.frequency==='weekly'){const weekdays=['1','2','3','4','5'];if(s.days.length===7)return `Every day at ${s.time}`;if(s.days.length===5&&weekdays.every(d=>s.days.includes(d)))return `Weekdays at ${s.time}`;return `Every ${list(s.days.map(d=>DAY_NAMES[d]))} at ${s.time}`;}
 if(s.frequency==='monthly')return `Monthly on the ${ordinal(s.monthDay)} at ${s.time}`;
 return `Custom: ${expression}`;
}
