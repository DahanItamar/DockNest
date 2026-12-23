export const sftpTimes={answerMs:5*60_000,slowMs:60*60_000};
const REQUESTS=['open','close','read','write','stat','lstat','fstat','setstat','fsetstat','mkdir','rmdir','rename','unlink','realpath','ext_openssh_rename','ext_openssh_statvfs','ext_openssh_fsync'];
const SLOW=['ext_openssh_fsync','rename','ext_openssh_rename','unlink','rmdir'];
const lost=()=>Object.assign(new Error('The SFTP connection was lost before the server answered'),{code:'ECONNRESET'});

export function answered(client,sftp,slowLimit){
 let gone=false;
 const group=limit=>{
  const waiting=new Set();let timer;
  return {waiting,watch(){clearTimeout(timer);if(waiting.size&&!gone)timer=setTimeout(()=>client.destroy(),sftpTimes[limit]);}};
 };
 const normal=group('answerMs'),slow=group(slowLimit);
 const end=()=>{gone=true;for(const {waiting,watch} of [normal,slow]){watch();for(const answer of [...waiting])answer(lost());}};
 client.once('close',end);sftp.once('close',end);sftp.on('error',end);
 for(const name of REQUESTS){
  const send=sftp[name],{waiting,watch}=SLOW.includes(name)?slow:normal;
  sftp[name]=function(...args){
   const done=typeof args.at(-1)==='function'?args.pop():()=>{};
   const answer=(...result)=>{if(waiting.delete(answer)){watch();done(...result);}};
   waiting.add(answer);
   if(gone)return process.nextTick(answer,lost());
   if(waiting.size===1)watch();
   try{return send.call(this,...args,answer);}catch(error){waiting.delete(answer);watch();throw error;}
  };
 }
 return sftp;
}
export function openSftp(client,slowLimit='slowMs'){
 return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>client.destroy(),sftpTimes.answerMs),closed=()=>{clearTimeout(timer);reject(lost());};
  client.once('close',closed);
  client.sftp((error,sftp)=>{clearTimeout(timer);client.off('close',closed);if(error)reject(error);else resolve(answered(client,sftp,slowLimit));});
 });
}
