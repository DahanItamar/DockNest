import React,{useEffect,useRef} from 'react';
import {Brand} from './brand.jsx';
import './status-page.css';

export function StatusPage({code,title,children,actions,aside,level=1,footnote,className='',...rest}){
 const H=level===2?'h2':'h1',id='status-title-'+code,ref=useRef(null);
 useEffect(()=>{
  const previous=document.title;document.title=title+' · DockNest';
  ref.current?.focus({preventScroll:true});
  return()=>{document.title=previous};
 },[title]);
 return <div className={('status-screen '+className).trim()}>
  <div className="status-brand" aria-hidden="true"><Brand/></div>
  <section ref={ref} tabIndex={-1} className="status-page" aria-labelledby={id} data-status={code} {...rest}>
   <p className="status-code" aria-hidden="true">{code}</p>
   <H id={id} className="status-title">{title}</H>
   <p className="status-text">{children}</p>
   {actions&&<div className="status-actions">{actions}</div>}
   {aside&&<div className="status-aside">{aside}</div>}
   {footnote&&<p className="t-caption status-note">{footnote}</p>}
  </section>
 </div>;
}
