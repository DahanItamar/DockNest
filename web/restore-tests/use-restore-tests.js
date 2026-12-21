import {useEffect,useMemo,useRef,useState} from 'react';
import {createRestoreTestsClient,pollDelay,IDLE_POLL_MS} from './restore-tests-client.js';

export function useRestoreTests(api,enabled=true){
 const client=useMemo(()=>createRestoreTestsClient(api),[api]);
 const [cards,setCards]=useState({}),poll=useRef(()=>{});
 useEffect(()=>{
  if(!enabled)return;
  let alive=true,timer=null,busy=false,again=false,last=0,wait=IDLE_POLL_MS;
  const stop=()=>{clearTimeout(timer);timer=null};
  const schedule=delay=>{stop();if(!document.hidden)timer=setTimeout(load,Math.max(0,delay))};
  async function load(){
   if(busy){again=true;return}
   busy=true;stop();
   try{const sites=(await client.summary())?.sites;if(alive&&sites&&typeof sites==='object'){setCards(sites);wait=pollDelay(sites)}}
   catch{}
   finally{busy=false;last=Date.now()}
   if(!alive)return;
   if(again){again=false;load();return}
   schedule(wait);
  }
  const visibility=()=>{if(document.hidden)stop();else if(!busy)schedule(last+wait-Date.now())};
  poll.current=load;
  load();
  document.addEventListener('visibilitychange',visibility);
  return()=>{alive=false;stop();document.removeEventListener('visibilitychange',visibility);poll.current=()=>{}};
 },[enabled,client]);
 return {client,cards,reload:()=>poll.current()};
}
