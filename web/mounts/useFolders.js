import {useEffect,useState} from 'react';

export function useFolders({api,serverId,containers,siteId,runtime,enabled,onSessionExpired}){
 const [result,setResult]=useState({key:''}),[attempt,setAttempt]=useState(0);
 const key=enabled&&serverId&&containers.length?JSON.stringify([serverId,[...containers].sort(),siteId||'',runtime?JSON.stringify(runtime):'',attempt]):'';
 useEffect(()=>{
  if(!key)return;
  let current=true;
  const [server,names,site,engine]=JSON.parse(key);
  api('/servers/'+server+'/folders?containers='+names.map(encodeURIComponent).join(',')+(site?'&siteId='+site:'')+(engine?'&runtime='+encodeURIComponent(engine):'')).then(response=>{
   if(!Array.isArray(response?.folders))throw new Error('The server sent no folder list.');
   if(current)setResult({key,folders:response.folders});
  }).catch(error=>{
   if(!current)return;
   if(error.status===401)onSessionExpired();else setResult({key,error:error.message||'The server did not answer.'});
  });
  return()=>{current=false;};
 },[key]);
 const match=key&&result.key===key;
 return {status:!key?'idle':!match?'loading':result.error?'error':'ready',folders:match&&result.folders||[],error:match?result.error||'':'',retry:()=>setAttempt(value=>value+1)};
}
