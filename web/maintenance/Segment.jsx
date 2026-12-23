import React,{useId} from 'react';
import {Monitor,Smartphone} from '../icons.jsx';

export function Segment({label,value,options,onChange,titled,iconOnly}){
 const name=useId();
 const group=<div className={'mt-segment'+(titled?' grid':'')+(iconOnly?' icons':'')} role="radiogroup" aria-label={label}>{options.map(([key,text,Icon])=><label key={key} className={value===key?'selected':''} title={iconOnly?text:undefined}><input type="radio" name={name} aria-label={iconOnly?text:undefined} checked={value===key} onChange={()=>onChange(key)}/>{Icon&&<Icon size={iconOnly?20:16} aria-hidden="true"/>}{!iconOnly&&<span>{text}</span>}</label>)}</div>;
 return titled?<div className="mt-field"><span aria-hidden="true">{label}</span>{group}</div>:group;
}
export const DEVICES=[['desktop','Desktop',Monitor],['phone','Phone',Smartphone]];
export function DeviceSwitch({value,onChange}){
 return <Segment iconOnly label="Screen size" value={value} options={DEVICES} onChange={onChange}/>;
}
