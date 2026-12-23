import {checksDue,isOpen,publishRun} from './model.js';

export const POLL_MS=2000;
export function createMaintenanceFeed(client,{canAct,onSessionExpired,schedule=(run,ms)=>{const timer=setTimeout(run,ms);return()=>clearTimeout(timer)}}){
 let state={apps:null,designs:null,clients:[],custom:[],error:'',designsError:'',failures:[],run:null,confirmed:false},cancel=null,turn=0,applied=0,wanted=0,runFrom=0,checked=false,stopped=false;
 const listeners=new Set(),jobs=new Map();
 const set=change=>{state={...state,...change};for(const listener of listeners)listener()};
 const expired=error=>{if(error.status!==401)return false;onSessionExpired();return true};
 const without=siteId=>state.failures.filter(item=>item.siteId!==siteId);
 function plan(){
  cancel?.();cancel=null;
  if(!stopped&&(applied<wanted||state.apps?.some(isOpen)))cancel=schedule(refresh,POLL_MS);
 }
 async function follow(apps){
  const open=new Map(apps.filter(app=>app.job&&app.job.action!=='end').map(app=>[app.job.id,{siteId:app.siteId,name:app.name,action:app.job.action}]));
  const ended=[...jobs].filter(([jobId])=>!open.has(jobId));
  for(const [jobId] of ended)jobs.delete(jobId);
  for(const [jobId,app] of open){jobs.set(jobId,app);if(state.failures.some(item=>item.siteId===app.siteId))set({failures:without(app.siteId)})}
  for(const [jobId,app] of ended){
   try{const job=await client.job(jobId);if(!stopped&&job.status==='failed'&&job.error)set({failures:[...without(app.siteId),{...app,error:job.error}]})}
   catch(error){if(!expired(error))jobs.set(jobId,app)}
  }
 }
 async function refresh(){
  const mine=++turn;
  try{
   const apps=await client.apps();
   if(stopped||mine!==turn)return;
   applied=mine;
   set({apps,error:'',confirmed:Boolean(state.run)&&mine>runFrom});
   await follow(apps);
   if(!checked){checked=true;if(canAct&&checksDue(apps)){await client.check();await refresh();return}}
  }catch(error){
   if(stopped||mine!==turn||expired(error))return;
   set({error:error.message});
  }
  plan();
 }
 async function reloadDesigns(){
  set({designsError:''});
  try{
   const [designs,clients,{designs:custom}]=await Promise.all([client.designs(),client.clients(),client.custom()]);
   if(!stopped)set({designs,clients,custom});
  }catch(error){if(!stopped&&!expired(error))set({designsError:error.message})}
 }
 const reload=()=>Promise.all([refresh(),reloadDesigns()]);
 async function act(request){
  let result;
  try{result=await request()}catch(error){expired(error);await refresh();throw error}
  wanted=turn+1;
  return result;
 }
 return {
  snapshot:()=>state,
  subscribe:listener=>{listeners.add(listener);return()=>listeners.delete(listener)},
  start:()=>{stopped=false;return reload()},
  stop:()=>{stopped=true;cancel?.();cancel=null},
  refresh,reload,reloadDesigns,
  check:async siteIds=>{await act(()=>client.check(siteIds));await refresh()},
  turn:async(siteId,body)=>{
   const {id}=await act(()=>client.turn(siteId,body));
   const app=state.apps?.find(item=>item.siteId===siteId);
   jobs.set(id,{siteId,name:app?.name??'',action:body.enabled?'on':'off'});set({failures:without(siteId)});
   await refresh();
  },
  limit:async(siteId,minutes)=>{await act(()=>client.limit(siteId,minutes));await refresh()},
  setUp:async siteId=>{await act(()=>client.setUp(siteId));await refresh()},
  publish:async siteIds=>{
   const run=publishRun(state.apps??[],siteIds);
   await act(()=>client.publish(siteIds));
   runFrom=turn;set({run,confirmed:false});
   await refresh();
  },
  dismiss:siteId=>set({failures:without(siteId)}),
 };
}
