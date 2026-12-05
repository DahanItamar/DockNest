export function createDeployKeysClient(api){
 const id=x=>encodeURIComponent(x);
 return {
  list:()=>api('/deploy-keys'),
  hostKey:(a,b)=>b===undefined?api('/deploy-keys/host-key',a):api('/deploy-keys/'+id(a)+'/host-key',b),
  create:body=>api('/deploy-keys',body),
  repin:(keyId,body)=>api('/deploy-keys/'+id(keyId)+'/repin',body),
  remove:keyId=>api('/deploy-keys/'+id(keyId),undefined,'DELETE')
 };
}

export const whereBody=({gitHost,serverId,priv})=>({...(gitHost?{gitHost}:{}),serverId,...(priv?{allowPrivate:true}:{})});
export const createBody=({name,where,fingerprint})=>({name,...where,fingerprint});
export const repinBody=({where,fingerprint})=>({...where,fingerprint});
