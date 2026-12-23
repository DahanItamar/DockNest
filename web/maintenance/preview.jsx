import React,{useEffect,useRef,useState} from 'react';
import {renderMaintenancePage} from '../../shared/maintenance-page.js';

const PICTURES='/api/maintenance/logos/',FONT='/fonts/Roboto-Latin.woff2';
const assets=new Map();
function dataUrl(path){
 if(!assets.has(path))assets.set(path,fetch(path,{credentials:'same-origin'}).then(async response=>{
  if(!response.ok)throw new Error('Picture not found.');
  const blob=await response.blob();
  return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(blob)});
 }).catch(()=>{assets.delete(path);return null}));
 return assets.get(path);
}
function useAsset(path){
 const [value,setValue]=useState(undefined);
 useEffect(()=>{let live=true;setValue(path?undefined:null);if(path)dataUrl(path).then(result=>{if(live)setValue(result)});return()=>{live=false}},[path]);
 return path?value:null;
}
function useBox(){
 const ref=useRef(null),[box,setBox]=useState({width:0,visible:false});
 useEffect(()=>{
  const size=new ResizeObserver(entries=>setBox(before=>({...before,width:entries[0].contentRect.width})));
  const seen=new IntersectionObserver(entries=>setBox(before=>({...before,visible:entries.at(-1).isIntersecting})),{rootMargin:'200px'});
  size.observe(ref.current);seen.observe(ref.current);
  return()=>{size.disconnect();seen.disconnect()};
 },[]);
 return [ref,box];
}
function Frame({view,title,width,height,scale}){
 const {design,look,picture}=view;
 const font=useAsset(FONT),logo=useAsset(design.logo?PICTURES+design.logo:null),background=useAsset(picture?PICTURES+picture:null);
 if(font===undefined||logo===undefined||background===undefined)return null;
 const html=renderMaintenancePage({...design,logo:logo?design.logo:null},{interactive:false,font:font??undefined,logo:logo??undefined,look,picture:background?picture:null,pictureData:background??undefined}).replace(' disabled>','>');
 return <iframe tabIndex={-1} title={title} sandbox="" srcDoc={html} style={{width,height,transform:`scale(${scale})`}}/>;
}
export function PageView({view,title,width=1100,height=720}){
 const [ref,box]=useBox(),scale=box.width/width;
 return <span ref={ref} className="mt-page" style={{height:height*scale}}>{view&&box.visible&&scale>0&&<Frame view={view} title={title} width={width} height={height} scale={scale}/>}</span>;
}
export function Browser({domain,flag,live,children}){
 return <div className={'mt-browser'+(live?' live':'')}><div className="mt-address"><i aria-hidden="true"/><i aria-hidden="true"/><i aria-hidden="true"/><span dir="ltr">{domain}</span>{flag&&<em>{flag}</em>}</div>{children}</div>;
}
export function DevicePage({view,device,title}){
 return device==='phone'?<div className="mt-phone"><PageView view={view} title={title} width={390} height={720}/></div>:<PageView view={view} title={title} width={1100} height={680}/>;
}
