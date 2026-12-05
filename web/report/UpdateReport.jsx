import React,{useEffect,useState} from 'react';
import {ReportProblem} from './ReportProblem.jsx';
import {buildUpdateReport} from './builders.js';

export const REPORT_VIEWS=['rolled_back','not_changed','needs_action','lost','stale'];
export function UpdateReportButton({client,status:given,requestId,view,version,progress,lastPhase,role,className}){
 const [status,setStatus]=useState(given||null);
 useEffect(()=>{if(given){setStatus(given);return}if(!client)return;let off=false;(requestId?client.request(requestId):client.status()).then(r=>{if(!off)setStatus(r||null)},()=>{});return()=>{off=true}},[client,given,requestId,view]);
 const run=status||{to:progress?.to,state:view==='stale'?'running':view,stale:view==='stale',events:progress?.events,phase:progress?.phase};
 const excerptSource=status&&(status.error||status.rollbackHint||status.warning)?{error:status.error,rollbackHint:status.rollbackHint,warning:status.warning}:null;
 return <ReportProblem role={role} className={className} summary="Update failure" excerptSource={excerptSource}
  build={(facts,opts)=>buildUpdateReport({...facts,...opts,version:facts?.version||version,status:{...run,from:run.from||version},view,lastPhase})}/>;
}
