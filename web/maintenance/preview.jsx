import React,{useEffect,useRef,useState} from 'react';
import {renderMaintenancePage} from '../../shared/maintenance-page.js';
import {fitPage,SCREENS} from './fit.js';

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
const pages=new Map();
function pageOf(designId,revision){
 const key=designId+':'+revision;
 if(!pages.has(key))pages.set(key,fetch('/api/maintenance/custom/'+encodeURIComponent(designId),{credentials:'same-origin'}).then(async response=>{
  if(!response.ok)throw new Error('Design not found.');
  return (await response.json()).design.page??null;
 }).catch(()=>{pages.delete(key);return null}));
 return pages.get(key);
}
function usePage(designId,revision){
 const [value,setValue]=useState(undefined);
 useEffect(()=>{let live=true;setValue(undefined);if(designId)pageOf(designId,revision).then(result=>{if(live)setValue(result)});return()=>{live=false}},[designId,revision]);
 return designId?value:null;
}
function useBox(){
 const ref=useRef(null),[box,setBox]=useState({width:0,height:0,visible:false});
 useEffect(()=>{
  const size=new ResizeObserver(entries=>{const {width,height}=entries.at(-1).contentRect;setBox(before=>({...before,width,height}))});
  const seen=new IntersectionObserver(entries=>setBox(before=>({...before,visible:entries.at(-1).isIntersecting})),{rootMargin:'200px'});
  size.observe(ref.current);seen.observe(ref.current);
  return()=>{size.disconnect();seen.disconnect()};
 },[]);
 return [ref,box];
}
function useHtml(view){
 const {design,look,picture,pictureData=null,htmlId=null,revision=null,page=null}=view;
 const saved=usePage(page?null:htmlId,revision),own=page??saved;
 const font=useAsset(FONT),logo=useAsset(design.logo?PICTURES+design.logo:null),stored=useAsset(picture?PICTURES+picture:null),background=pictureData??stored;
 if(font===undefined||logo===undefined||stored===undefined||own===undefined)return null;
 return renderMaintenancePage({...design,logo:logo?design.logo:null},{interactive:false,font:font??undefined,logo:logo??undefined,look,picture:background?picture??'0'.repeat(64):null,pictureData:background??undefined,html:own}).replace(' disabled>','>');
}
function Frame({view,title,screen,box,bounded,children}){
 const html=useHtml(view),[measured,setMeasured]=useState(0),frame=useRef(null);
 const fit=fitPage({screen,page:measured,width:box.width,height:bounded?box.height:0});
 const measure=()=>{
  const page=frame.current?.contentDocument;
  if(!page?.body)return;
  frame.current.style.height=screen.height+'px';
  const tall=page.documentElement.scrollHeight;
  frame.current.style.height=fit.full+'px';
  setMeasured(tall);
 };
 useEffect(()=>{measure()},[screen]);
 const frameElement=html&&<iframe ref={frame} tabIndex={-1} title={title} sandbox="allow-same-origin" srcDoc={html} onLoad={measure} style={{width:screen.width,height:fit.full,transform:`scale(${fit.scale})`}}/>;
 return children(<span className={'mt-page'+(fit.scrolls?' scrolls':'')} style={{width:screen.width*fit.scale,height:fit.shown*fit.scale}} {...(fit.scrolls?{tabIndex:0,role:'group','aria-label':title+', scrolls'}:{})}><span style={{height:fit.full*fit.scale}}>{frameElement}</span></span>,screen.width*fit.scale);
}
function Stage({bounded,view,title,screen,className,children}){
 const [ref,box]=useBox();
 return <div ref={ref} className={'mt-stage'+(bounded?' bounded':'')+(className?' '+className:'')}>{view&&box.visible&&box.width>0&&<Frame view={view} title={title} screen={screen} box={box} bounded={bounded}>{children}</Frame>}</div>;
}
export function Thumbnail({view,title}){
 return <Stage bounded view={view} title={title} screen={SCREENS.card} className="card">{page=>page}</Stage>;
}
export function Visitor({view,device,title,domain,flag,live,bounded}){
 return <Stage bounded={bounded} view={view} title={title} screen={SCREENS[device]}>{(page,width)=><div className={'mt-browser'+(live?' live':'')+(device==='phone'?' phone':'')} style={{width:width+(live?4:2)}}><div className="mt-address"><i aria-hidden="true"/><i aria-hidden="true"/><i aria-hidden="true"/><span dir="ltr">{domain}</span>{flag&&<em>{flag}</em>}</div>{page}</div>}</Stage>;
}
