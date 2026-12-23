import ssh2 from 'ssh2';
const {Server,utils}=ssh2,constants=utils.sftp;
import { randomBytes,createHash,generateKeyPairSync } from 'node:crypto';
import path from 'node:path';
const field=value=>{const bytes=Buffer.from(value),length=Buffer.alloc(4);length.writeUInt32BE(bytes.length);return Buffer.concat([length,bytes]);};
export function generateHostKey(){
 const {d,x}=generateKeyPairSync('ed25519').privateKey.export({format:'jwk'}),seed=Buffer.from(d,'base64url'),publicKey=Buffer.from(x,'base64url'),name='ssh-ed25519';
 const check=randomBytes(4),body=Buffer.concat([check,check,field(name),field(publicKey),field(Buffer.concat([seed,publicKey])),field('')]);
 const padding=Buffer.from(Array.from({length:(8-body.length%8)%8},(_,index)=>index+1)),count=Buffer.alloc(4);count.writeUInt32BE(1);
 const blob=Buffer.concat([Buffer.from('openssh-key-v1\0'),field('none'),field('none'),field(''),count,field(Buffer.concat([field(name),field(publicKey)])),field(Buffer.concat([body,padding]))]);
 return '-----BEGIN OPENSSH PRIVATE KEY-----\n'+blob.toString('base64').match(/.{1,70}/g).join('\n')+'\n-----END OPENSSH PRIVATE KEY-----\n';
}
export async function startSftpFixture(){
 const host={private:generateHostKey()},password=randomBytes(32).toString('base64url');
 const files=new Map(),directories=new Set(['/']),clients=new Set(),channels=new Set(),opened=new Set(),events=[];
 let counter=0;
 const stalled=new Set(),kept=new Set(),cutAt=new Set(),late=new Map(),cut=()=>{for(const client of clients)client._sock.destroy();};
 const volume={blockSize:4096,blocks:0,free:0,available:0};
 const faults={signIn:false,start:false,delayMs:0,writes:false,fsync:false,rename:false,remove:false,corruptReads:false};
 const denied={remove:false,setstat:false,reopen:false,rename:false,posixRename:false,mkdir:new Set(),lstat:new Set(),open:new Set()},features={posixRename:false,keys:false};
 const modes=new Map(),links=new Map();
 const refusal=flag=>typeof flag==='number'?flag:constants.STATUS_CODE.PERMISSION_DENIED;
 const attrs=file=>({mode:directories.has(file)?0o40700:0o100600,uid:1000,gid:1000,size:files.get(file)?.length||0,atime:1,mtime:1});
 const server=new Server({hostKeys:[host.private]},client=>{
  clients.add(client);client.on('error',()=>{}).on('close',()=>clients.delete(client));
  client.on('authentication',context=>faults.signIn==='silent'?null:faults.signIn?client.end():context.username==='fixture'&&(context.method==='password'&&context.password===password||features.keys&&context.method==='publickey')?context.accept():context.reject());
  client.on('ready',()=>client.on('session',accept=>{
   const session=accept();session.on('sftp',accept=>{
    if(faults.start)return;
    const stream=accept(),handles=new Map(),answer=stream.emit.bind(stream);let slow=0;
    channels.add(stream);stream.on('close',()=>channels.delete(stream));
    stream.emit=(name,...args)=>{
     if(cutAt.has(name)){cut();return true;}
     if(stalled.has(name))return true;
     if(name==='REMOVE'&&kept.has(args[1])){events.push({operation:'unanswered',file:args[1]});return true;}
     if(late.has(name)){setTimeout(()=>answer(name,...args),late.get(name));return true;}
     if(faults.delayMs&&name==='READ'){slow=Math.max(slow,Date.now())+faults.delayMs;setTimeout(()=>answer(name,...args),slow-Date.now());return true;}
     return answer(name,...args);
    };
    const protocol=stream._protocol,send=protocol.channelData;
    protocol.channelData=function(channel,packet){
     if(channel===stream.outgoing.id&&packet.length===9&&packet[4]===2){
      const extension=Buffer.concat(['fsync@openssh.com','statvfs@openssh.com',...(features.posixRename?['posix-rename@openssh.com']:[])].map(extensionName=>{
       const name=Buffer.from(extensionName),value=Buffer.from(extensionName.startsWith('statvfs')?'2':'1'),entry=Buffer.alloc(8+name.length+value.length);
       entry.writeUInt32BE(name.length);name.copy(entry,4);entry.writeUInt32BE(value.length,4+name.length);value.copy(entry,8+name.length);return entry;
      }));
      packet=Buffer.concat([packet,extension]);packet.writeUInt32BE(packet.length-4);
     }
     return send.call(this,channel,packet);
    };
    const status=(request,code=constants.STATUS_CODE.OK)=>stream.status(request,code);
    const known=file=>files.has(file)||directories.has(file);
    const fileFor=handle=>handle.length===4?handles.get(handle.readUInt32BE()):undefined;
    for(const operation of ['STAT','LSTAT'])stream.on(operation,(request,file)=>operation==='LSTAT'&&denied.lstat.has(file)?status(request,constants.STATUS_CODE.PERMISSION_DENIED):known(file)?stream.attrs(request,attrs(file)):status(request,constants.STATUS_CODE.NO_SUCH_FILE));
    stream.on('REALPATH',(request,file)=>known(file)?stream.name(request,[{filename:links.get(path.posix.resolve(file))||path.posix.resolve(file),longname:file,attrs:attrs(file)}]):status(request,constants.STATUS_CODE.NO_SUCH_FILE));
    stream.on('MKDIR',(request,file)=>{if(denied.mkdir.has(file))return status(request,constants.STATUS_CODE.PERMISSION_DENIED);if(known(file))return status(request,constants.STATUS_CODE.FAILURE);if(!directories.has(path.posix.dirname(file)))return status(request,constants.STATUS_CODE.NO_SUCH_FILE);directories.add(file);status(request);});
    stream.on('OPEN',(request,file,flags,attrsIn)=>{
     if(flags&constants.OPEN_MODE.CREAT){if(denied.open.has(path.posix.dirname(file)))return status(request,constants.STATUS_CODE.PERMISSION_DENIED);if(files.has(file)&&(flags&constants.OPEN_MODE.EXCL))return status(request,constants.STATUS_CODE.FAILURE);if(!directories.has(path.posix.dirname(file)))return status(request,constants.STATUS_CODE.NO_SUCH_FILE);files.set(file,Buffer.alloc(0));modes.set(file,attrsIn?.mode??null);}
     else if(denied.reopen&&files.has(file)&&(flags&constants.OPEN_MODE.WRITE))return status(request,refusal(denied.reopen));
     if(!files.has(file))return status(request,constants.STATUS_CODE.NO_SUCH_FILE);
     const handle=Buffer.alloc(4);handle.writeUInt32BE(counter++);handles.set(handle.readUInt32BE(),file);opened.add(handle.readUInt32BE());stream.handle(request,handle);
    });
    stream.on('WRITE',(request,handle,offset,bytes)=>{
     const file=fileFor(handle);if(!file||faults.writes)return status(request,constants.STATUS_CODE.FAILURE);
     const previous=files.get(file),next=Buffer.alloc(Math.max(previous.length,Number(offset)+bytes.length));previous.copy(next);bytes.copy(next,Number(offset));files.set(file,next);events.push({operation:'write',file});status(request);
    });
    stream.on('READ',(request,handle,offset,length)=>{
     const file=fileFor(handle);if(!file)return status(request,constants.STATUS_CODE.FAILURE);
     const data=Buffer.from(files.get(file).subarray(Number(offset),Number(offset)+length));if(!data.length)return status(request,constants.STATUS_CODE.EOF);
     if(faults.corruptReads)data[0]^=1;stream.data(request,data);
    });
    stream.on('FSTAT',(request,handle)=>{const file=fileFor(handle);file?stream.attrs(request,attrs(file)):status(request,constants.STATUS_CODE.FAILURE);});
    stream.on('FSETSTAT',request=>status(request,denied.setstat?constants.STATUS_CODE.PERMISSION_DENIED:constants.STATUS_CODE.OK));
    stream.on('SETSTAT',(request,file,attributes)=>{if(denied.setstat)return status(request,refusal(denied.setstat));if(!known(file))return status(request,constants.STATUS_CODE.NO_SUCH_FILE);if(typeof attributes?.mode==='number')modes.set(file,attributes.mode);status(request);});
    stream.on('RMDIR',(request,file)=>{if(denied.remove)return status(request,constants.STATUS_CODE.PERMISSION_DENIED);if(!directories.has(file)||[...files.keys(),...directories].some(entry=>entry.startsWith(file+'/')))return status(request,constants.STATUS_CODE.FAILURE);directories.delete(file);status(request);});
    stream.on('CLOSE',(request,handle)=>{opened.delete(handle.readUInt32BE());handles.delete(handle.readUInt32BE());status(request);});
    stream.on('EXTENDED',(request,name,data)=>{
     if(name==='statvfs@openssh.com'&&volume.blocks>0){
      const reply=Buffer.alloc(9+11*8);reply.writeUInt32BE(reply.length-4);reply[4]=201;reply.writeUInt32BE(request,5);
      [volume.blockSize,volume.blockSize,volume.blocks,volume.free,volume.available,0,0,0,0,0,255].forEach((value,index)=>reply.writeBigUInt64BE(BigInt(value),9+index*8));
      return send.call(protocol,stream.outgoing.id,reply);
     }
     if(name==='posix-rename@openssh.com'){
      if(denied.posixRename)return status(request,constants.STATUS_CODE.PERMISSION_DENIED);
      const from=data.subarray(4,4+data.readUInt32BE(0)).toString(),rest=data.subarray(4+data.readUInt32BE(0)),to=rest.subarray(4,4+rest.readUInt32BE(0)).toString();
      if(!files.has(from))return status(request,constants.STATUS_CODE.NO_SUCH_FILE);
      files.set(to,files.get(from));files.delete(from);events.push({operation:'posix-rename',from,to});return status(request);
     }
     events.push({operation:'fsync'});status(request,name==='fsync@openssh.com'&&!faults.fsync?constants.STATUS_CODE.OK:constants.STATUS_CODE.FAILURE);
    });
    stream.on('RENAME',(request,from,to)=>{
     if(denied.rename)return status(request,constants.STATUS_CODE.PERMISSION_DENIED);
     if(faults.rename||!files.has(from)||files.has(to))return status(request,constants.STATUS_CODE.FAILURE);
     files.set(to,files.get(from));files.delete(from);events.push({operation:'rename',from,to});status(request);
    });
    stream.on('REMOVE',(request,file)=>{if(denied.remove)return status(request,constants.STATUS_CODE.PERMISSION_DENIED);if(faults.remove)return status(request,constants.STATUS_CODE.FAILURE);if(!files.has(file))return status(request,constants.STATUS_CODE.NO_SUCH_FILE);files.delete(file);events.push({operation:'remove',file});status(request);});
   });
  }));
 });
 server.listen(0,'127.0.0.1');await new Promise((resolve,reject)=>server.once('listening',resolve).once('error',reject));
 return {files,directories,stalled,kept,cutAt,late,cut,channels,opened,faults,denied,links,features,modes,events,volume,options:{host:'127.0.0.1',port:server.address().port,username:'fixture',password,hostKey:createHash('sha256').update(utils.parseKey(host.private).getPublicSSH()).digest('hex')},async close(){for(const client of clients)client.end();await new Promise(resolve=>server.close(resolve));}};
}
