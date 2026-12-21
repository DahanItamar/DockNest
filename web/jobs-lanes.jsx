import React,{useEffect,useState} from 'react';
import {AlertPanel} from './system.jsx';
import {laneCounts} from './jobs-lanes-model.js';
export {waitingReason} from './jobs-lanes-model.js';

export function useParallelJobs(api){
 const [maxJobs,setMaxJobs]=useState(null);
 useEffect(()=>{let live=true;api('/settings/parallel-jobs').then(r=>{if(live&&Number.isInteger(r?.maxJobs))setMaxJobs(r.maxJobs);}).catch(()=>{});return()=>{live=false}},[api]);
 return [maxJobs,setMaxJobs];
}
export function JobsLanesNotice({api,jobs,onLimit}){
 const [maxJobs]=useParallelJobs(api),{running,waiting}=laneCounts(jobs);
 useEffect(()=>{if(maxJobs)onLimit?.(maxJobs);},[maxJobs,onLimit]);
 if(!maxJobs||maxJobs<2||!running)return null;
 return <div className="jobs-lanes"><AlertPanel variant="info" title={running+' running'+(waiting?', '+waiting+' waiting':'')}>Backups at the same time is set to {maxJobs}. Each server runs one job at a time. Change it in Backup defaults.</AlertPanel></div>;
}
