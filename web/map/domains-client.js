import {useCallback,useEffect,useRef,useState} from 'react';

export const createDomainsClient=api=>({
 list:()=>api('/domains'),
 check:domain=>api('/domains/check',{domain}),
 job:id=>api('/jobs/'+encodeURIComponent(id))
});
const FINISHED=new Set(['completed','failed','cancelled']);
const wait=ms=>new Promise(done=>setTimeout(done,ms));
const FAILED='DockNest could not check this domain. Check again in a minute.';
const SLOW='The check is taking longer than usual, so DockNest stopped waiting for it. Check again in a few minutes to see the result.';

export function useDomains(api,enabled,key=''){
 const client=useCallback(()=>createDomainsClient(api),[api]),[view,setView]=useState(null),[failed,setFailed]=useState(false),[checking,setChecking]=useState({}),[errors,setErrors]=useState({}),live=useRef(true);
 useEffect(()=>{live.current=true;return()=>{live.current=false}},[]);
 const load=useCallback(()=>{
  if(!enabled||!api){setView(null);return Promise.resolve()}
  const show=next=>{if(live.current){setView(next);setFailed(!next)}};
  return client().list().then(r=>show(r&&Array.isArray(r.domains)?r:null)).catch(()=>show(null));
 },[client,enabled,api]);
 useEffect(()=>{load()},[load,key]);
 const mark=(set,domain,value)=>set(m=>{const next={...m};if(value)next[domain]=value;else delete next[domain];return next});
 async function check(domain){
  if(checking[domain])return;
  mark(setChecking,domain,true);mark(setErrors,domain,'');
  try{
   const c=client(),r=await c.check(domain);
   if(r?.jobId){
    let done=false;
    for(let i=0;i<80&&live.current;i++){
     await wait(i?1500:600);
     const job=await c.job(r.jobId);
     if(FINISHED.has(job?.status)){done=true;if(job.status!=='completed')mark(setErrors,domain,job.error||FAILED);break}
    }
    if(!done&&live.current)mark(setErrors,domain,SLOW);
   }
  }catch(e){mark(setErrors,domain,e?.status===429?(e.message||'Too many checks. Try again in a few minutes.'):e?.message||FAILED)}
  await load();
  if(live.current)mark(setChecking,domain,false);
 }
 return {view,status:!enabled||view?'ready':failed?'failed':'loading',checking,errors,check,reload:load};
}
