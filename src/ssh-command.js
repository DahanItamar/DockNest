export const commandTimes={startMs:2*60_000};
export const stoppedWaiting=()=>Object.assign(new Error('DockNest stopped waiting for this step.'),{aborted:true});
export function startCommand(client,command,callback,signal){
 let waiting=true;
 const settle=(...result)=>{waiting=false;clearTimeout(timer);signal?.removeEventListener('abort',stop);callback(...result);};
 const answer=(...result)=>{if(waiting)settle(...result);};
 const giveUp=error=>{waiting=false;client.destroy();settle(error);};
 const stop=()=>giveUp(stoppedWaiting());
 const timer=setTimeout(()=>giveUp(Object.assign(new Error('The server did not answer when DockNest started a command, so it is not known whether the command ran. Check the server before you try again.'),{remoteReported:false,exitCode:null})),commandTimes.startMs);
 if(signal?.aborted)return stop();
 signal?.addEventListener('abort',stop,{once:true});
 try{client.exec(command,{pty:false},answer);}catch(error){answer(error);}
}
