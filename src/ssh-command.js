export const commandTimes={startMs:2*60_000};
export function startCommand(client,command,callback){
 let waiting=true;
 const answer=(...result)=>{if(waiting){waiting=false;clearTimeout(timer);callback(...result);}};
 const timer=setTimeout(()=>{answer(Object.assign(new Error('The server did not answer when DockNest started a command, so it is not known whether the command ran. Check the server before you try again.'),{remoteReported:false,exitCode:null}));client.destroy();},commandTimes.startMs);
 try{client.exec(command,{pty:false},answer);}catch(error){answer(error);}
}
