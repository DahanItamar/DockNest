export const SCREENS=Object.freeze({
 desktop:Object.freeze({width:1100,height:700,max:1000}),
 phone:Object.freeze({width:390,height:760,max:900}),
 card:Object.freeze({width:1100,height:700,max:1000}),
});
export const BAR=36;
export function fitPage({screen,page,width,height}){
 const full=Math.max(screen.height,page),shown=Math.min(full,screen.max);
 const room=height?Math.max(0,height-(screen===SCREENS.card?0:BAR+4)):Infinity;
 const widest=screen===SCREENS.phone?Math.min(width-4,288):width-(screen===SCREENS.card?0:4);
 return {full,shown,scrolls:full>shown,scale:Math.max(0,Math.min(widest/screen.width,room/shown,1))};
}
