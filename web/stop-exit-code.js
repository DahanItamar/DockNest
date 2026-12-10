export function stopExitCodeProblem(text){
 const value=String(text??'').trim();
 if(!value)return '';
 if(!/^\d+$/.test(value)||Number(value)<1||Number(value)>255)return 'Use a whole number from 1 to 255.';
 if(Number(value)===137)return 'Exit code 137 means the app was killed and cannot be confirmed.';
 return '';
}

export function mergeStopExitCodes(services,texts){
 let next=Array.isArray(services)?services:[];
 for(const [container,text] of Object.entries(texts)){
  const code=String(text??'').trim()?Number(String(text).trim()):null,at=next.findIndex(service=>service.container===container);
  if(at<0){if(code!==null)next=[...next,{container,engine:'auto',stopExitCodeConfirmed:code}];continue;}
  const {stopExitCodeConfirmed,...rest}=next[at];
  next=next.map((service,index)=>index===at?(code===null?rest:{...rest,stopExitCodeConfirmed:code}):service);
 }
 return next;
}
