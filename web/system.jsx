import React,{useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {IconDots,IconChevronRight} from '@tabler/icons-react';
import {statusState} from './status-state.js';
import {CheckCircle2,Loader,Clock,Hourglass,CircleX,TriangleAlert,InfoCircle,ChevronDown} from './icons.jsx';
import {IconCheck,IconX} from '@tabler/icons-react';

const STATES={
 success:{Icon:CheckCircle2,label:'Succeeded'},
 running:{Icon:Loader,label:'Running'},
 queued:{Icon:Clock,label:'Queued'},
 pending:{Icon:Hourglass,label:'Pending'},
 failed:{Icon:CircleX,label:'Failed'},
 'needs-review':{Icon:TriangleAlert,label:'Needs review'}
};
export {statusState};
const humanise=v=>{const t=String(v).replace(/[_-]+/g,' ').trim();return t.charAt(0).toUpperCase()+t.slice(1)};
export function StatusLabel({value,state,children,icon}){
 const s=state||statusState(value),Icon=icon||(STATES[s]||STATES.queued).Icon;
 const text=children||(value?humanise(value):'Unknown');
 return <span className={'status status-'+s}><Icon className="status-icon" size={16} stroke={2} aria-hidden="true"/>{text}</span>;
}

const ALERT_ICON={error:CircleX,warning:TriangleAlert,info:InfoCircle,success:CheckCircle2};
export function AlertPanel({variant='error',title,children,action,onDismiss,dismissLabel='Dismiss message'}){
 const Icon=ALERT_ICON[variant]||CircleX;
 return <div className={'alert-panel alert-'+variant} role={variant==='info'||variant==='success'?'status':'alert'}><Icon className="alert-panel-icon" size={20} stroke={2} aria-hidden="true"/><div className="alert-panel-body">{title&&<b>{title}</b>}{children&&<span>{children}</span>}{action}</div>{onDismiss&&<button type="button" className="icon alert-panel-close" onClick={onDismiss} aria-label={dismissLabel}><IconX size={16} aria-hidden="true"/></button>}</div>;
}

export function Stepper({steps,current,label}){
 return <nav className="stepper" aria-label={label}>
  <ol className="stepper-list">{steps.map((name,i)=><li key={name} className="stepper-step" data-state={i<current?'done':i===current?'current':'todo'} aria-current={i===current?'step':undefined}><span className="stepper-mark" aria-hidden="true">{i<current?<IconCheck size={14} stroke={2.5}/>:i+1}</span><span className="stepper-name">{name}{i<current&&<span className="sr-only"> (done)</span>}</span></li>)}</ol>
  <p className="stepper-compact" aria-hidden="true">Step {current+1} of {steps.length} - {steps[current]}</p>
 </nav>;
}

export function IconButton({label,icon:Icon,size=20,className='',...rest}){
 return <button type="button" className={('icon-button '+className).trim()} aria-label={label} title={label} {...rest}><Icon size={size} stroke={1.75} aria-hidden="true"/></button>;
}

export function OverflowMenu({label,items,disabled,open:controlled,onOpenChange,icon:TriggerIcon=IconDots,text,note,floating}){
 const [inner,setInner]=useState(false),open=controlled??inner,setOpen=value=>{setInner(value);onOpenChange?.(value)};
 const root=useRef(null),trigger=useRef(null),list=useRef(null),id=useId(),[up,setUp]=useState(false),[spot,setSpot]=useState(null);
 const enabled=()=>[...(list.current?.querySelectorAll('[role=menuitem]:not(:disabled)')||[])];
 const anchor=useRef(null);
 const place=()=>{
  const t=trigger.current.getBoundingClientRect(),b=list.current.getBoundingClientRect(),m=8;
  const left=Math.max(m,Math.min(t.right-b.width,innerWidth-b.width-m)),below=t.bottom+4,above=t.top-4-b.height;
  anchor.current={x:t.left,y:t.top};
  setSpot({left,top:below+b.height+m>innerHeight&&above>=m?above:Math.max(m,Math.min(below,innerHeight-b.height-m))});
 };
 useEffect(()=>{
  if(!open)return;
  const away=e=>{if(!(root.current?.parentElement||root.current)?.contains(e.target)&&!list.current?.contains(e.target))setOpen(false)};
  document.addEventListener('pointerdown',away,true);
  const visible=()=>{const t=trigger.current.getBoundingClientRect();return t.bottom>0&&t.top<innerHeight&&t.right>0&&t.left<innerWidth};
  const inside=e=>e.target instanceof Node&&list.current?.contains(e.target);
  const follow=e=>{if(inside(e))return;if(visible())place();else setOpen(false)};
  const wheel=e=>{
   if(inside(e))return;
   const settle=frames=>requestAnimationFrame(()=>{
    if(!trigger.current)return;
    const t=trigger.current.getBoundingClientRect();
    if(Math.abs(t.left-anchor.current.x)>4||Math.abs(t.top-anchor.current.y)>4)setOpen(false);
    else if(frames>1)settle(frames-1);
   });
   settle(4);
  };
  if(floating){addEventListener('resize',follow);addEventListener('scroll',follow,true);addEventListener('wheel',wheel,{passive:true})}
  const box=list.current.getBoundingClientRect(),clip=root.current.closest('dialog,.table-wrap')?.getBoundingClientRect(),limit=Math.min(innerHeight,clip?clip.bottom:innerHeight);
  setUp(box.bottom>limit&&root.current.getBoundingClientRect().top-box.height>(clip?clip.top:0));
  enabled()[0]?.focus();
  return()=>{document.removeEventListener('pointerdown',away,true);if(floating){removeEventListener('resize',follow);removeEventListener('scroll',follow,true);removeEventListener('wheel',wheel)}};
 },[open]);
 useLayoutEffect(()=>{
  if(!floating)return;
  if(!open){setSpot(null);return}
  place();
 },[open]);
 const key=e=>{
  e.stopPropagation();
  const all=enabled(),at=all.indexOf(document.activeElement);
  if(e.key==='Escape'){e.preventDefault();setOpen(false);trigger.current?.focus();}
  else if(e.key==='ArrowDown'){e.preventDefault();all[(at+1)%all.length]?.focus();}
  else if(e.key==='ArrowUp'){e.preventDefault();all[(at-1+all.length)%all.length]?.focus();}
  else if(e.key==='Home'){e.preventDefault();all[0]?.focus();}
  else if(e.key==='End'){e.preventDefault();all.at(-1)?.focus();}
  else if(e.key==='Tab'){trigger.current?.focus();setOpen(false);}
 };
 const menuList=open&&<div className={'overflow-menu-list'+(floating?' floating':up?' up':'')} ref={list} style={floating?spot?{left:spot.left,top:spot.top}:{opacity:0}:undefined}><div role="menu" id={id} aria-label={label}>{items.map(({label:text,name,icon:Icon,onSelect,disabled:off,hint})=>{const why=off&&hint?hint:null;return <button type="button" role="menuitem" key={text} aria-label={name} title={why||undefined} aria-describedby={why?id+'-'+text.replace(/\W+/g,'-')+'-why':undefined} disabled={off} onClick={()=>{setOpen(false);trigger.current?.focus();onSelect();}}>{Icon&&<Icon size={18} stroke={1.75} aria-hidden="true"/>}{text}{why&&<span hidden id={id+'-'+text.replace(/\W+/g,'-')+'-why'}>{why}</span>}</button>})}</div>{note&&<p className="overflow-menu-note">{note}</p>}</div>
 return <span className="overflow-menu" ref={root} onKeyDown={open?key:undefined}>
  <button type="button" ref={trigger} className={text?'link-action':'icon-button small'} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open?id:undefined} disabled={disabled} onClick={()=>setOpen(!open)} onKeyDown={e=>{if(e.key==='ArrowDown'&&!open){e.preventDefault();setOpen(true)}}}><TriggerIcon size={text?18:20} stroke={text?1.75:2} aria-hidden="true"/>{text}{text&&<ChevronDown size={16} stroke={1.75} aria-hidden="true"/>}</button>
  {open&&(floating?createPortal(menuList,document.body):menuList)}
 </span>;
}

export function RowOpen({label,onClick,icon:Icon,chip=false,className='',children,...rest}){
 return <button type="button" className={('row-open '+className).trim()} aria-label={label} onClick={onClick} {...rest}>{Icon&&<span className={chip?'icon-chip':'row-open-icon'}><Icon size={chip?20:18} stroke={1.75} aria-hidden="true"/></span>}<span className="row-open-text">{children}</span><IconChevronRight className="row-open-chevron" size={18} stroke={1.75} aria-hidden="true"/></button>;
}

export function EmptyState({icon:Icon,title,children,action,tone='empty',className=''}){
 const Glyph=tone==='loading'?Loader:Icon;
 return <div className={('empty-state '+(tone!=='empty'?'is-'+tone+' ':'')+className).trim()} role={tone==='error'?'alert':tone==='loading'?'status':undefined}><span className="empty-state-icon">{Glyph&&<Glyph size={24} stroke={1.75} aria-hidden="true"/>}</span><h3>{title}</h3>{children&&<p>{children}</p>}{action}</div>;
}
