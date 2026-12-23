export const CADENCES=[['daily','Daily'],['weekly','Weekly'],['monthly','Monthly']];

export const TIME={min:10,max:120,def:30,presets:[[15,'15 min'],[30,'30 min'],[60,'1 hour'],[120,'2 hours']],unit:'minutes'};
export const MEMORY={min:256,max:16384,def:1024,presets:[[512,'512 MB'],[1024,'1 GB'],[2048,'2 GB'],[4096,'4 GB'],[8192,'8 GB']],unit:'MB'};
export const CPU={min:0.5,def:1,presets:[[0.5,'Half a core'],[1,'1 core'],[2,'2 cores'],[4,'4 cores']],unit:'cores'};

export const DEFAULT_SETTINGS={enabled:false,cadence:'weekly',serverId:null,allowLiveServer:false,allowInternet:false,timeLimitMinutes:TIME.def,memoryMb:MEMORY.def,cpus:CPU.def,probe:null,sourceTargetId:null,nextDueAt:null,skipReason:null};

export function sourceText(source){
 if(!source)return '';
 return source.role==='copy'?'Copy on '+(source.name||'another storage'):'Main storage';
}

export function limitFrom(spec,value){
 const v=value==null?spec.def:Number(value);
 return spec.presets.some(([n])=>n===v)?{pick:String(v),custom:''}:{pick:'custom',custom:String(v)};
}
const wholeNumber=/^\d{1,6}$/,decimal=/^\d{1,3}([.,]\d{1,2})?$/;
export function limitValue(spec,state,{coresMax=null,integer=true}={}){
 if(state.pick!=='custom')return {value:Number(state.pick),error:''};
 const text=String(state.custom||'').trim();
 const top=spec===CPU?coresMax:spec.max;
 const range=spec===CPU?(top!=null?'Enter 0.5 to '+top+' cores.':'Enter 0.5 or more.'):'Enter '+spec.min+' to '+spec.max+' '+spec.unit+'.';
 if(!text||!(integer?wholeNumber:decimal).test(text))return {value:null,error:range};
 const n=Number(text.replace(',','.'));
 if(!Number.isFinite(n)||n<spec.min||(top!=null&&n>top))return {value:null,error:range};
 return {value:n,error:''};
}
export const timeLimit=state=>limitValue(TIME,state);
export const memoryLimit=state=>limitValue(MEMORY,state);
export const cpuLimit=(state,cores)=>limitValue(CPU,state,{coresMax:cores,integer:false});

export function whyNoRun({serverId,liveServer,allowLive}){
 if(!serverId)return 'Choose a test server to run one.';
 if(liveServer&&!allowLive)return 'Allow live server to run one.';
 return '';
}

export {age} from '../age.js';
export const shortSchedule=text=>String(text||'').replace(/^Every day at /,'Daily at ');

const RESULT_LABEL={passed:['Passed','success'],failed:['Failed','failed'],couldnt_run:['Couldn’t run','needs-review'],cancelled:['Cancelled','queued']};
export function summaryOf(card){
 if(card?.active)return card.active.waiting?{kind:'active',label:'Waiting',state:'queued'}:{kind:'active',label:'Testing now',state:'running'};
 const last=card?.last;
 if(!last)return {kind:'none',label:'Not tested',state:'queued'};
 const [label,state]=RESULT_LABEL[last.result]||['Not tested','queued'];
 return {kind:last.result||'none',label,state,at:last.finishedAt};
}
export const failedPlain=last=>last?.reason||'The restored copy did not come back.';

export function backupTest(backup){
 const s=backup?.restoreTest?.status;
 return s==='passed'?{label:'Passed',state:'success'}:s==='failed'?{label:'Failed',state:'failed'}:{label:'Not tested',state:'queued'};
}

export function stepDuration(step){
 if(!step.startedAt||!step.finishedAt)return step.state==='running'?'…':'';
 const s=Math.max(0,Math.round((Date.parse(step.finishedAt)-Date.parse(step.startedAt))/1000));
 return s<60?s+' s':Math.round(s/60)+' min';
}
export const clockOf=iso=>{const d=new Date(iso);return Number.isNaN(d.getTime())?'':d.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',hourCycle:'h23'})};

const OWNERSHIP_WORDS={owner:['owner','owners'],group:['group','groups'],mode:['permission change','permission changes'],type:['type change','type changes'],symlink:['link target','link targets'],hardlink:['hard link','hard links'],missing:['missing file','missing files']};
const plural=(n,[one,many])=>n.toLocaleString()+' '+(n===1?one:many);
const filesText=n=>plural(n,['file','files']);
export function findingText({category,expected,actual}){
 if(category==='missing')return 'not restored';
 if(category==='hardlink')return 'restored as a separate copy, not a hard link';
 if(category==='type')return 'was a '+expected+', now a '+actual;
 if(category==='symlink')return 'link pointed to '+expected+', now to '+actual;
 if(category==='mode')return 'permissions were '+expected+', now '+actual;
 return category+' was '+expected+', now '+actual;
}
export function ownershipView(check,ownership){
 if(!check)return null;
 const known={passed:'ok',noted:'noted',skipped:'skipped'}[check.status]||'other';
 const o=ownership&&typeof ownership==='object'?ownership:null;
 const strips=o?[['setuid','setuid removed on'],['setgid','setgid removed on'],['capability','file capabilities removed on']].filter(([k])=>o.stripped?.[k]>0).map(([k,t])=>t+' '+filesText(o.stripped[k])+' (expected)'):[];
 const summary=o?filesText(o.compared)+' compared with the backup.':check.detail||'';
 if(known==='skipped')return {tone:'skipped',summary:check.detail||'Owners and permissions could not be compared.',strips:[],warning:null,findings:[],partial:false};
 if(known==='ok')return {tone:'ok',summary:o?summary+(o.partial?' No differences in the files compared.':' Owners and permissions match.'):summary,strips,warning:null,findings:[],partial:!!o?.partial};
 if(known==='other')return {tone:'other',summary:check.detail||'',strips:[],warning:null,findings:[],partial:false};
 const parts=o?Object.entries(OWNERSHIP_WORDS).filter(([k])=>o.counts?.[k]>0).map(([k,w])=>plural(o.counts[k],w)):[];
 const first=o?.findings?.[0];
 const warning=o&&o.differences>0?{title:plural(o.differences,['difference','differences'])+': '+parts.join(', '),example:first?'For example '+first.path+': '+findingText(first)+'.':''}:null;
 return {tone:'noted',summary:o&&!o.differences?summary+' No differences in the files compared.':summary,strips,warning,findings:o?.findings||[],partial:!!o?.partial,more:o?Math.max(0,o.differences-(o.findings||[]).length):0};
}
