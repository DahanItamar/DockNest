import React,{useEffect,useState} from 'react';
import {AlertPanel} from './system.jsx';

const RUNNING=new Set(['running','move_running','edit_running','test_running','domain_running','heal_running']);
const WAITING=new Set(['queued','move_queued','edit_queued','test_queued','domain_queued','heal_queued']);
const serversOf=(job,sites)=>{const details=job.details&&typeof job.details==='object'?job.details:{};return [details.targetServerId??sites.find(site=>site.id===job.siteId)?.serverId,details.sourceServerId].filter(Boolean);};
export function waitingReason(job,jobs,sites,servers){
 if(!WAITING.has(job.status))return null;
 const mine=serversOf(job,sites);
 for(const other of jobs){
  if(!RUNNING.has(other.status))continue;
  const shared=serversOf(other,sites).find(id=>mine.includes(id));
  if(shared)return {siteId:other.siteId,serverName:servers.find(server=>server.id===shared)?.name??'the same server'};
 }
 return null;
}
export const laneCounts=jobs=>({running:jobs.filter(job=>RUNNING.has(job.status)).length,waiting:jobs.filter(job=>WAITING.has(job.status)).length});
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
