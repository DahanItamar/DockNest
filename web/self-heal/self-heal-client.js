export function createSelfHealClient(api){
 const id=x=>encodeURIComponent(x);
 return {
  load:siteId=>api('/sites/'+id(siteId)+'/self-heal'),
  save:(siteId,{enabled,maxRestarts,windowMinutes})=>api('/sites/'+id(siteId)+'/self-heal',{enabled,maxRestarts,windowMinutes},'PUT'),
  events:(siteId,after)=>api('/self-heal/events?siteId='+id(siteId)+(after?'&after='+id(after):''))
 };
}
