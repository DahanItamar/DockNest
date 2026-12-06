export function normalizeDomain(value) {
 const input=value.trim();
 if(/^https?:\/\//i.test(input)){
  try{
   const url=new URL(input);
   if(url.username||url.password)return input;
   return url.hostname.replace(/([^.])\.$/,'$1').toLowerCase();
  }catch{return input;}
 }
 return input.replace(/\/$/,'').replace(/([^.])\.$/,'$1').toLowerCase();
}
