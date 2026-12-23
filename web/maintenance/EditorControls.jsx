import React,{useState} from 'react';
import {ArrowUp,ChevronDown,InfoCircle,Loader} from '../icons.jsx';
import {BACKGROUND_CHOICES,SHADE_STRENGTH,ALWAYS_SHOWN} from '../../shared/maintenance-look.js';
import {readableGradient} from '../../shared/maintenance-colors.js';
import {Segment} from './Segment.jsx';
import {shrinkPicture} from './picture.js';

const BLOCKS=Object.freeze({logo:'Logo and name',status:'Status line',title:'Title',message:'Message',art:'Illustration',button:'Button',contact:'Contact',closing:'Closing line'});
const FONTS=[['modern','Modern'],['system','System'],['classic','Classic'],['typewriter','Typewriter']];
const BACKGROUNDS=Object.freeze({plain:{type:'plain'},color:{type:'color',color:'accent'},gradient:{type:'gradient',from:'#1E2A47',to:'#0F766E',direction:'diagonal'},picture:{type:'picture',focus:'center',shade:'dark',strength:SHADE_STRENGTH.dark.min}});
function Color({label,value,onChange}){
 return <label className="mt-color"><input type="color" value={value} onChange={event=>onChange(event.target.value.toUpperCase())}/>{label}</label>;
}
function Background({edit,accent,client,onLook,onPicture}){
 const back=edit.look.background,[busy,setBusy]=useState(false),[error,setError]=useState('');
 const set=changes=>onLook({background:{...back,...changes}});
 const upload=async event=>{
  const file=event.target.files[0];event.target.value='';
  if(!file)return;
  setBusy(true);setError('');
  try{onPicture((await client.addPicture(await shrinkPicture(file))).picture)}catch(problem){setError(problem.message)}
  setBusy(false);
 };
 return <>
  <Segment titled label="Type" value={back.type} options={[['plain','Plain'],['color','Color'],['gradient','Gradient'],['picture','Picture']]} onChange={type=>onLook({background:BACKGROUNDS[type]})}/>
  {back.type==='color'&&<div className="mt-row"><Color label="Own color" value={back.color==='accent'?accent:back.color} onChange={color=>set({color})}/><button type="button" className="link-action" onClick={()=>set({color:'accent'})}>Use the accent color</button></div>}
  {back.type==='gradient'&&<><div className="mt-row"><Color label="From" value={back.from} onChange={from=>set({from})}/><Color label="To" value={back.to} onChange={to=>set({to})}/></div>
   <Segment titled label="Direction" value={back.direction} options={[['down','Down'],['across','Across'],['diagonal','Diagonal'],['center','From the center']]} onChange={direction=>set({direction})}/>
   {readableGradient(back.from,back.to).shade>0&&<p className="mt-hint" role="status"><InfoCircle size={16} aria-hidden="true"/>A light shade was added so the text stays readable.</p>}</>}
  {back.type==='picture'&&<>
   {error&&<p className="field-error" role="alert">{error}</p>}
   {busy?<p role="status" className="mt-busy"><Loader size={16} className="mt-spin" aria-hidden="true"/>Making the picture smaller</p>:<label className="mt-drop small"><span>{edit.picture?'Replace picture':'Upload a picture'}</span><input type="file" accept="image/png,image/jpeg,image/webp" onChange={upload}/></label>}
   <Segment titled label="Keep in view" value={back.focus} options={[['top','Top'],['center','Center'],['bottom','Bottom']]} onChange={focus=>set({focus})}/>
   <Segment titled label="Shade" value={back.shade} options={BACKGROUND_CHOICES.shade.map(shade=>[shade,shade==='dark'?'Dark':'Light'])} onChange={shade=>set({shade,strength:Math.max(SHADE_STRENGTH[shade].min,Math.min(SHADE_STRENGTH[shade].max,back.strength))})}/>
   <label className="mt-field"><span>Shade strength</span><input type="range" min={SHADE_STRENGTH[back.shade].min} max={SHADE_STRENGTH[back.shade].max} value={back.strength} onChange={event=>set({strength:Number(event.target.value)})}/></label>
   <small>The shade cannot be turned off, so the text stays readable.</small></>}
  <small>Text colors are chosen for you, so the page stays readable.</small>
 </>;
}
function Blocks({blocks,onChange}){
 const move=(at,step)=>{const next=[...blocks];[next[at],next[at+step]]=[next[at+step],next[at]];onChange(next)};
 return <div className="mt-field"><span>Order and visibility</span><ul className="mt-order">{blocks.map((block,at)=>{const locked=ALWAYS_SHOWN.includes(block.id),name=BLOCKS[block.id];return <li key={block.id}>
  <label className="checkbox"><input type="checkbox" checked={block.shown} disabled={locked} onChange={()=>onChange(blocks.map(item=>item.id===block.id?{...item,shown:!item.shown}:item))}/>{name}{locked&&<em>Always shown</em>}</label>
  <button type="button" className="icon-button" aria-label={'Move '+name+' up'} disabled={!at} onClick={()=>move(at,-1)}><ArrowUp size={16} aria-hidden="true"/></button>
  <button type="button" className="icon-button" aria-label={'Move '+name+' down'} disabled={at===blocks.length-1} onClick={()=>move(at,1)}><ChevronDown size={16} aria-hidden="true"/></button></li>})}</ul>
  <small>Hiding the button also hides the line about checking automatically.</small>
  <small>Powered by DockNest is always last.</small></div>;
}
export function EditorControls({group,edit,accent,client,onLook,onPicture}){
 const look=edit.look;
 if(group==='layout')return <><Segment titled label="Position" value={look.layout} options={[['center','Center'],['side','Side'],['columns','Two columns'],['bottom','Bottom']]} onChange={layout=>onLook({layout})}/><Segment titled label="Text width" value={look.width} options={[['narrow','Narrow'],['normal','Normal'],['wide','Wide']]} onChange={width=>onLook({width})}/></>;
 if(group==='background')return <Background edit={edit} accent={accent} client={client} onLook={onLook} onPicture={onPicture}/>;
 if(group==='card')return <Segment titled label="Card behind the text" value={look.card} options={[['none','None'],['solid','Solid'],['clear','See-through']]} onChange={card=>onLook({card})}/>;
 if(group==='corners')return <><Segment titled label="Corners" value={look.corners} options={[['square','Square'],['rounded','Rounded'],['round','Extra round']]} onChange={corners=>onLook({corners})}/><small>For the card, the button and the logo tile.</small></>;
 if(group==='text')return <><div className="mt-field"><span aria-hidden="true">Font style</span><div className="mt-fonts" role="radiogroup" aria-label="Font style">{FONTS.map(([key,text])=><label key={key} className={look.font===key?'selected':''}><input type="radio" name="mt-font" checked={look.font===key} onChange={()=>onLook({font:key})}/><b className={'mt-font-'+key} aria-hidden="true">Aa</b>{text}</label>)}</div></div>
  <Segment titled label="Text size" value={look.size} options={[['small','Small'],['normal','Normal'],['large','Large'],['huge','Extra large']]} onChange={size=>onLook({size})}/><small>Except Modern, fonts come from the visitor’s device and can look a little different.</small></>;
 if(group==='blocks')return <Blocks blocks={look.blocks} onChange={blocks=>onLook({blocks})}/>;
 return <Segment titled label="Button style" value={look.button} options={[['filled','Filled'],['outline','Outline'],['link','Link']]} onChange={button=>onLook({button})}/>;
}
