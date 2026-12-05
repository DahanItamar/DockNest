export function sftpWriteStream(sftp,file,{mode=0o600}={}) {
 const output=sftp.createWriteStream(file,{flags:'wx',mode,autoClose:false,highWaterMark:1024*1024});
 const writev=output._writev;
 if(typeof writev==='function')output._writev=function(chunks,callback){let settled=false;writev.call(this,chunks,error=>{if(settled)return;settled=true;callback(error);});};
 output.once('finish',()=>output.destroy());
 return output;
}
