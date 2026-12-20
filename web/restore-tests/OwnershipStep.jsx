import React from 'react';
import {CheckCircle2,InfoCircle,Minus,TriangleAlert} from '../icons.jsx';
import {findingText,ownershipView} from './model.js';

const ICON={ok:[CheckCircle2,'ok'],noted:[TriangleAlert,'warn'],skipped:[Minus,''],other:[InfoCircle,'']};
const STRIP_NOTE='DockNest removes this on purpose when it restores. It does not fail the test.';
export function OwnershipStep({check,ownership}){
 const view=ownershipView(check,ownership);
 if(!view)return null;
 const [Icon,tone]=ICON[view.tone];
 return <li className={'dn-tl-item rt-own'+(view.tone==='noted'?' is-noted':'')} data-check="ownership">
  <span className={'rt-tl-ic '+tone}><Icon size={16} stroke={2} aria-hidden="true"/></span>
  <div className="dn-tl-name">
   <span>Files and permissions{view.tone==='noted'&&<span className="sr-only">. Differences found</span>}</span>
   {view.summary&&<small>{view.summary}</small>}
   {view.warning&&<div className="rt-own-note is-warn"><TriangleAlert size={16} stroke={2} aria-hidden="true"/><span><b>{view.warning.title}</b><small>{view.warning.example?view.warning.example+' ':''}This does not fail the test. Check that the app can still read these files after a real restore.</small></span></div>}
   {view.strips.map(text=><div key={text} className="rt-own-note"><InfoCircle size={16} stroke={2} aria-hidden="true"/><span><b>{text}</b><small>{STRIP_NOTE}</small></span></div>)}
   {view.partial&&<small>Stopped at the size or time limit, so not every file was compared.</small>}
   {view.findings.length>0&&<details className="rt-own-all"><summary>Show differences</summary>
    <ul>{view.findings.map((finding,index)=><li key={index}><code dir="auto">{finding.path}</code><span>{findingText(finding)}</span></li>)}</ul>
    {view.more>0&&<small>{view.more.toLocaleString()} more not listed.</small>}
   </details>}
  </div>
  <span className="dn-tl-time" aria-hidden="true"/>
  <span className="dn-tl-dur" aria-hidden="true"/>
 </li>;
}
