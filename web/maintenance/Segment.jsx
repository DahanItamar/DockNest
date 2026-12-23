import React,{useId} from 'react';
import {Monitor,Smartphone} from '../icons.jsx';

export function Segment({label,value,options,onChange,titled}){
 const name=useId();
 const group=<div className={'mt-segment'+(titled?' grid':'')} role="radiogroup" aria-label={label}>{options.map(([key,text,Icon])=><label key={key} className={value===key?'selected':''}><input type="radio" name={name} checked={value===key} onChange={()=>onChange(key)}/>{Icon&&<Icon size={16} aria-hidden="true"/>}<span>{text}</span></label>)}</div>;
 return titled?<div className="mt-field"><span aria-hidden="true">{label}</span>{group}</div>:group;
}
export const DEVICES=[['desktop','Desktop',Monitor],['phone','Phone',Smartphone]];
