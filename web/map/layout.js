import {engineLabel,engineOnlineCopy} from '../../shared/database-engines.js';
const FIT_BOX={w:1400,h:900};
export const METRICS={pad:40,serverS:96,siteS:64,storageS:96,label:44,serverGap:140,rowGap:24,groupGap:32,storageGap:60,storagePitch:168,
 linkBase:56,linkLane:14,labelW:{server:160,site:144,storage:160,alert:160},alertS:64,alertGap:150,alertPitch:128,laneGap:28,frameTop:48,framePad:16,frameSide:16};
const byName=(a,b)=>{const x=String(a.name||'').toLowerCase(),y=String(b.name||'').toLowerCase();return x<y?-1:x>y?1:String(a.id)<String(b.id)?-1:String(a.id)>String(b.id)?1:0};

const groupName=(siteGroup,s)=>siteGroup[s.id]?String(siteGroup[s.id].name).toLowerCase():'';
const byGroup=siteGroup=>(a,b)=>{const x=siteGroup[a.id],y=siteGroup[b.id];if(!x!==!y)return x?1:-1;if(x&&y&&x.id!==y.id){const p=groupName(siteGroup,a),q=groupName(siteGroup,b);return p<q?-1:p>q?1:x.id<y.id?-1:1}return byName(a,b)};
export function groupForList(servers=[],sites=[],siteGroup={}){
 const ordered=[...servers].sort(byName),ids=new Set(ordered.map(s=>s.id)),order=byGroup(siteGroup);
 const groups=ordered.map(server=>({server,sites:sites.filter(s=>s.serverId===server.id).sort(order)}));
 const orphans=sites.filter(s=>!ids.has(s.serverId)).sort(order);
 if(orphans.length)groups.push({server:null,sites:orphans});
 return groups;
}

const dbMode=(site,s)=>site?.config?.onlineDumps===true&&engineOnlineCopy(s.engine)&&s.persistence!=='cache'&&site?.incremental?.enabled!==true?'Online copy, stays running':'Stopped file copy';
export function databasesOf(site){
 const list=Array.isArray(site?.config?.services)?site.config.services:[];
 return list.filter(s=>engineLabel(s?.engine)).map(s=>({id:site.id+':'+s.container,siteId:site.id,container:s.container,engine:s.engine,mode:dbMode(site,s),
  label:(s.flavor==='valkey'?'Valkey':engineLabel(s.engine))+(s.version?' '+s.version:'')+(s.database?' · '+s.database:'')+(s.engine==='redis'&&s.persistence==='cache'?' · cache only':s.engine==='redis'&&s.persistence==='disk'?' · saved to disk':'')}));
}
export const domainsOf=site=>Array.isArray(site?.config?.domains)?site.config.domains.filter(d=>typeof d==='string'&&d):[];

export function elbow(points,r=8){
 const p=points.filter((q,i)=>i===0||q[0]!==points[i-1][0]||q[1]!==points[i-1][1]);
 let d='M'+p[0][0]+' '+p[0][1];
 for(let i=1;i<p.length-1;i++){
  const a=p[i-1],b=p[i],c=p[i+1],l1=Math.hypot(b[0]-a[0],b[1]-a[1]),l2=Math.hypot(c[0]-b[0],c[1]-b[1]),k=Math.min(r,l1/2,l2/2);
  const s=[b[0]+(a[0]-b[0])*k/l1,b[1]+(a[1]-b[1])*k/l1],e=[b[0]+(c[0]-b[0])*k/l2,b[1]+(c[1]-b[1])*k/l2];
  d+=` L${s[0]} ${s[1]} Q${b[0]} ${b[1]} ${e[0]} ${e[1]}`;
 }
 const last=p[p.length-1];return d+` L${last[0]} ${last[1]}`;
}
export const EDGE={handle:20,drop:130,side:40,radius:16,curvature:0.25};
const control=(d,c)=>d>=0?0.5*d:c*25*Math.sqrt(-d);
const num=n=>Math.round(n*100)/100;
function edgeGeometry(a,b,forward,curvature){
 const sx=a[0],sy=a[1],tx=b[0],ty=b[1];
 if(!forward&&sx>=tx-EDGE.handle){
  const by=Math.max(sy+EDGE.drop,ty+EDGE.side),points=[[sx,sy],[sx+EDGE.side,sy],[sx+EDGE.side,by],[tx-EDGE.side,by],[tx-EDGE.side,ty],[tx,ty]];
  return {points,kind:'back',labelX:num((sx+tx)/2),labelY:by,make:()=>elbow(points,EDGE.radius)};
 }
 if(sy===ty)return {points:[a,b],kind:'straight',labelX:num((sx+tx)/2),labelY:sy,make:()=>'M'+sx+' '+sy+' L'+tx+' '+ty};
 const c1=sx+control(tx-sx,curvature),c2=tx-control(tx-sx,curvature);
 const points=new Array(33);
 for(let i=0;i<33;i++){const t=i/32,u=1-t;points[i]=[num(u*u*u*sx+3*u*u*t*c1+3*u*t*t*c2+t*t*t*tx),num(u*u*u*sy+3*u*u*t*sy+3*u*t*t*ty+t*t*t*ty)]}
 return {points,kind:'bezier',labelX:num((sx+3*c1+3*c2+tx)/8),labelY:num((sy+ty)/2),make:()=>'M'+sx+' '+sy+' C'+num(c1)+' '+sy+' '+num(c2)+' '+ty+' '+tx+' '+ty};
}
export function edgePath(a,b,{forward=false,curvature=EDGE.curvature}={}){
 const g=edgeGeometry(a,b,forward,curvature);
 return {d:g.make(),points:g.points,kind:g.kind,labelX:g.labelX,labelY:g.labelY};
}
export function domainTree(doms){
 const byId=new Map(doms.map(d=>[d.id,d])),par={},kids=new Map();
 const own=d=>{const q=d.parentId&&d.parentId!==d.id&&byId.get(d.parentId);return q?q.id:null};
 for(const d of doms){let p=own(d);const seen=new Set([d.id]);let ok=true;while(p){if(seen.has(p)){ok=false;break}seen.add(p);p=own(byId.get(p))}par[d.id]=ok?own(d):null}
 for(const d of doms)if(par[d.id]){if(!kids.has(par[d.id]))kids.set(par[d.id],[]);kids.get(par[d.id]).push(d)}
 for(const l of kids.values())l.sort((a,b)=>a.id<b.id?-1:1);
 const depth=d=>{let n=0,p=par[d.id];while(p&&n<64){n++;p=par[p]}return n};
 return {par,kids,maxDepth:Math.max(0,...doms.map(depth))};
}
export const DOMAIN_METRICS={size:48,block:76,gap:16,x:52,toServer:130,toParent:120,stub:44,label:150};


function frameRects(placed,siteGroup,m){
 const by=new Map();
 for(const site of placed){
  const g=siteGroup[site.id];if(!g)continue;
  const key=g.id+'|'+(site.serverId||'');
  if(!by.has(key))by.set(key,{g,serverId:site.serverId||null,list:[]});
  by.get(key).list.push(site);
 }
 return [...by.values()].map(({g,serverId,list})=>{
  const x0=Math.min(...list.map(s=>s.block.x))-m.frameSide,x1=Math.max(...list.map(s=>s.block.x+s.block.w))+m.frameSide,y0=Math.min(...list.map(s=>s.block.y))-m.frameTop+4,y1=Math.max(...list.map(s=>s.block.y+s.block.h))+m.framePad;
  return {id:g.id,serverId,name:g.name,count:list.length,x:x0,y:y0,w:x1-x0,h:y1-y0};
 }).sort((a,b)=>a.y-b.y||(a.id<b.id?-1:1));
}
const RESOLVE_GAP=4,RESOLVE_REACH=24,RESOLVE_EACH=4800,RESOLVE_CACHE=new Map();
const RESOLVE_RING=(()=>{const a=[];for(let i=-RESOLVE_REACH;i<=RESOLVE_REACH;i++)for(let j=-RESOLVE_REACH;j<=RESOLVE_REACH;j++)if(i||j)a.push({x:j*16,y:i*16,d:i*i+j*j});a.sort((p,q)=>p.d-q.d||p.y-q.y||p.x-q.x);const b=[];for(let i=-24;i<=24;i++)for(let j=-24;j<=24;j++)if(Math.max(Math.abs(i),Math.abs(j))>6)b.push({x:j*64,y:i*64,d:i*i+j*j});b.sort((p,q)=>p.d-q.d||p.y-q.y||p.x-q.x);return a.concat(b)})();
const near=(a,b)=>a.x<b.x+b.w+RESOLVE_GAP&&b.x<a.x+a.w+RESOLVE_GAP&&a.y<b.y+b.h+RESOLVE_GAP&&b.y<a.y+a.h+RESOLVE_GAP;
const resolveKey=(nodes,off,abs,kept,siteGroup,m)=>m.frameSide+','+m.frameTop+','+m.framePad+'|'+nodes.map(([k,n])=>k+':'+n.x+','+n.y+','+n.block.x+','+n.block.y+','+n.block.w+','+n.block.h+(abs[k]?'!':off[k]?(kept[k]?'=':'>')+off[k].x+','+off[k].y:'')+(k.startsWith('site:')&&siteGroup[n.id]?'#'+siteGroup[n.id].id+'/'+(n.serverId||''):'')).join(';');
function resolveMoved(nodes,off,abs,kept,siteGroup,m){
 const moved=nodes.filter(([k])=>off[k]&&!abs[k]&&!kept[k]).sort((a,b)=>a[0]<b[0]?-1:1);
 const held=Object.fromEntries(nodes.filter(([k])=>kept[k]&&off[k]&&!abs[k]).map(([k])=>[k,{x:off[k].x,y:off[k].y}]));
 if(!moved.length)return held;
 const sig=resolveKey(nodes,off,abs,kept,siteGroup,m),known=RESOLVE_CACHE.get(sig);
 if(known)return known;
 const isMoved=new Set(moved.map(([k])=>k)),box=(n,dx,dy)=>extent(n,dx,dy,m);
 const frameKey=(k,n)=>k.startsWith('site:')&&siteGroup[n.id]?siteGroup[n.id].id+'|'+(n.serverId||''):null;
 const frameOf=rects=>({x:Math.min(...rects.map(r=>r.x))-m.frameSide,y:Math.min(...rects.map(r=>r.y))-m.frameTop+4,w:0,h:0,x1:Math.max(...rects.map(r=>r.x+r.w))+m.frameSide,y1:Math.max(...rects.map(r=>r.y+r.h))+m.framePad});
 const boxOf=f=>({x:f.x,y:f.y,w:f.x1-f.x,h:f.y1-f.y});
 const fixed=nodes.filter(([k])=>!isMoved.has(k)&&!abs[k]).map(([k,n])=>({k,n,r:kept[k]&&off[k]?box(n,off[k].x,off[k].y):box(n,0,0)}));
 const live=moved.map(([k,n])=>({k,n,r:box(n,off[k].x,off[k].y),dx:off[k].x,dy:off[k].y}));
 const grouped=nodes.some(([k,n])=>frameKey(k,n)),at={},CELL=128,grid=new Map();
 const cells=r=>{const out=[];for(let i=Math.floor((r.x-RESOLVE_GAP)/CELL);i<=Math.floor((r.x+r.w+RESOLVE_GAP)/CELL);i++)for(let j=Math.floor((r.y-RESOLVE_GAP)/CELL);j<=Math.floor((r.y+r.h+RESOLVE_GAP)/CELL);j++)out.push(i+','+j);return out};
 const put=e=>{e.cells=cells(e.r);for(const c of e.cells){if(!grid.has(c))grid.set(c,[]);grid.get(c).push(e)}};
 const lift=e=>{for(const c of e.cells){const a=grid.get(c);a.splice(a.indexOf(e),1)}};
 const hits=(r,skip,ok)=>{for(const c of cells(r)){const a=grid.get(c);if(a)for(const e of a)if(e!==skip&&near(r,e.r)&&(!ok||ok(e)))return true}return false};
 for(const e of fixed)put(e);for(const e of live)put(e);
 let budget=live.length*RESOLVE_EACH;
 for(const me of live){
  const mine=frameKey(me.k,me.n),entries=[...fixed,...live.filter(o=>o!==me)];
  const mates=mine?entries.filter(e=>frameKey(e.k,e.n)===mine):[];
  const foreign=grouped?frameRects(entries.filter(e=>e.k.startsWith('site:')&&frameKey(e.k,e.n)!==mine).map(e=>({id:e.n.id,serverId:e.n.serverId,block:e.r})),siteGroup,m):[];
  const before=mates.length?boxOf(frameOf(mates.map(e=>e.r))):null,notMate=e=>frameKey(e.k,e.n)!==mine;
  const clear=(dx,dy)=>{
   budget--;
   const r=box(me.n,dx,dy);
   if(hits(r,me))return false;
   for(const f of foreign)if(near(r,f))return false;
   if(mine){const f=boxOf(frameOf([...mates.map(e=>e.r),r]));if(hits(f,me,e=>notMate(e)&&!(before&&near(before,e.r))))return false}
   return true;
  };
  if(clear(me.dx,me.dy))continue;
  const stop=Math.max(budget-RESOLVE_EACH,0);
  for(const c of RESOLVE_RING){
   if(budget<=stop)break;
   if(clear(me.dx+c.x,me.dy+c.y)){lift(me);me.dx+=c.x;me.dy+=c.y;me.r=box(me.n,me.dx,me.dy);put(me);break}
  }
 }
 for(const me of live)at[me.k]={x:me.dx,y:me.dy};
 Object.assign(at,held);
 if(RESOLVE_CACHE.size>=8)RESOLVE_CACHE.delete(RESOLVE_CACHE.keys().next().value);
 RESOLVE_CACHE.set(sig,at);
 return at;
}
const extent=(n,dx,dy,m)=>{const top=n.y-8,bottom=Math.max(n.block.y+n.block.h,n.y+n.h+(n.w===m.serverS?60:n.aliases?(n.aliases.length?44:28):44));return {x:n.block.x+dx,y:top+dy,w:n.block.w,h:bottom-top}};
const crosses=(p,q,r)=>{
 let t0=0,t1=1;
 const dx=q[0]-p[0],dy=q[1]-p[1];
 if(dx===0){if(p[0]<=r.x+0.5||p[0]>=r.x+r.w-0.5)return false}
 else{
  let a=(r.x+0.5-p[0])/dx,b=(r.x+r.w-0.5-p[0])/dx;
  if(a>b){const t=a;a=b;b=t}
  if(a>t0)t0=a;
  if(b<t1)t1=b;
  if(t0>=t1)return false;
 }
 if(dy===0){if(p[1]<=r.y+0.5||p[1]>=r.y+r.h-0.5)return false}
 else{
  let a=(r.y+0.5-p[1])/dy,b=(r.y+r.h-0.5-p[1])/dy;
  if(a>b){const t=a;a=b;b=t}
  if(a>t0)t0=a;
  if(b<t1)t1=b;
  if(t0>=t1)return false;
 }
 return true;
};
const ownBox=n=>({x:n.x+2,y:n.y+2,w:n.w-4,h:n.h-4});
function trimmed(pts,cut){
 const n=pts.length,len=new Array(n-1);let total=0;
 for(let i=1;i<n;i++){const l=Math.hypot(pts[i][0]-pts[i-1][0],pts[i][1]-pts[i-1][1]);len[i-1]=l;total+=l}
 if(total<=cut*2)return null;
 const out=[],end=total-cut;let acc=0;
 for(let i=0;i<n-1;i++){
  const l=len[i],next=acc+l,dx=pts[i+1][0]-pts[i][0],dy=pts[i+1][1]-pts[i][1];
  if(!out.length&&next>=cut){const t=l?(cut-acc)/l:0;out.push([pts[i][0]+dx*t,pts[i][1]+dy*t])}
  if(out.length){
   if(next>=end){const t=l?(end-acc)/l:0;out.push([pts[i][0]+dx*t,pts[i][1]+dy*t]);return out}
   out.push(pts[i+1]);
  }
  acc=next;
 }
 return out;
}
const spanOf=pts=>{let s=0;for(let i=1;i<pts.length;i++)s+=Math.abs(pts[i][0]-pts[i-1][0])+Math.abs(pts[i][1]-pts[i-1][1]);return s};
const POOL={cx:new Float64Array(256),cy:new Float64Array(256),axis:[new Float64Array(512),new Float64Array(512)],blocked:new Uint8Array(16384),hb:new Uint8Array(16384),vb:new Uint8Array(16384),dist:new Float64Array(32768),prev:new Int32Array(32768),seen:new Int32Array(32768),gen:0,trace:new Float64Array(1024)},HEAP={k:new Float64Array(4096),v:new Int32Array(4096)};
const MG={xs:POOL.axis[0],ys:POOL.axis[1],nx:0,ny:0};
function lowerBound(arr,v){let lo=0,hi=arr.length;while(lo<hi){const mid=(lo+hi)>>1;if(arr[mid]<v)lo=mid+1;else hi=mid}return lo}
function upperBound(arr,v){let lo=0,hi=arr.length;while(lo<hi){const mid=(lo+hi)>>1;if(arr[mid]<=v)lo=mid+1;else hi=mid}return lo}
function addCoords(list,n){
 const cx=POOL.cx,cy=POOL.cy;
 for(let k=0;k<list.length;k++){const r=list[k];cx[n]=r.x-8;cx[n+1]=r.x+r.w+8;cy[n]=r.y-8;cy[n+1]=r.y+r.h+8;n+=2}
 return n;
}
function axisOf(src,n,lo,hi,slot){
 if(POOL.axis[slot].length<n)POOL.axis[slot]=new Float64Array(n*2);
 const t=POOL.axis[slot].subarray(0,n);
 t.set(src.subarray(0,n));
 t.sort();
 let m=0;
 for(let k=0;k<n;k++){const v=t[k];if(v>=lo&&v<=hi&&(m===0||v!==t[m-1]))t[m++]=v}
 return t.subarray(0,m);
}
function markSolid(r,full){
 const xs=MG.xs,ys=MG.ys,nx=MG.nx,ny=MG.ny,blocked=POOL.blocked,hb=POOL.hb,vb=POOL.vb;
 const rx0=r.x-6,rx1=r.x+r.w+6,ry0=r.y-6,ry1=r.y+r.h+6,i0=lowerBound(xs,rx0),ib=lowerBound(xs,rx1),j0=lowerBound(ys,ry0),jb=lowerBound(ys,ry1);
 const ia=i0<nx&&xs[i0]===rx0?i0+1:i0,i1=ib<nx&&xs[ib]===rx1?ib+1:ib,ja=j0<ny&&ys[j0]===ry0?j0+1:j0,j1=jb<ny&&ys[jb]===ry1?jb+1:jb;
 if(j1>j0)for(let i=i0;i<i1;i++)blocked.fill(1,i*ny+j0,i*ny+j1);
 if(full){
  const hi0=ia>1?ia-1:0,hi1=nx-1<ib?nx-1:ib,vj0=ja>1?ja-1:0,vj1=ny-1<jb?ny-1:jb;
  for(let i=hi0;i<hi1;i++)if(jb>ja)hb.fill(1,i*ny+ja,i*ny+jb);
  if(vj1>vj0)for(let i=ia;i<ib;i++)vb.fill(1,i*ny+vj0,i*ny+vj1);
  return;
 }
 if(ia===ib&&ia>0&&ia<nx)for(let j=ja;j<jb;j++)hb[(ia-1)*ny+j]=1;
 if(ja===jb&&ja>0&&ja<ny)for(let i=ia;i<ib;i++)vb[i*ny+ja-1]=1;
}
function clearBox(r,grow,px,py,allow){
 const xs=MG.xs,ys=MG.ys,nx=MG.nx,ny=MG.ny,blocked=POOL.blocked,hb=POOL.hb,vb=POOL.vb,near=allow>=0;
 const rx0=r.x-grow,rx1=r.x+r.w+grow,ry0=r.y-grow,ry1=r.y+r.h+grow,i0=lowerBound(xs,rx0),i1=upperBound(xs,rx1),j0=lowerBound(ys,ry0),j1=upperBound(ys,ry1);
 if(!near){
  if(j1>j0){
   for(let i=i0;i<i1;i++)blocked.fill(0,i*ny+j0,i*ny+j1);
   for(let i=i0;i<i1-1;i++)hb.fill(0,i*ny+j0,i*ny+j1);
   if(j1-1>j0)for(let i=i0;i<i1;i++)vb.fill(0,i*ny+j0,i*ny+j1-1);
  }
  return;
 }
 for(let i=i0;i<i1;i++){const dx=Math.abs(xs[i]-px);for(let j=j0;j<j1;j++)if(dx+Math.abs(ys[j]-py)<=allow)blocked[i*ny+j]=0}
 const ia=upperBound(xs,rx0),ib=lowerBound(xs,rx1),ja=upperBound(ys,ry0),jb=lowerBound(ys,ry1);
 for(let j=ja;j<jb;j++)for(let i=Math.max(0,ia-1);i<Math.min(nx-1,ib);i++)if(Math.abs(xs[i]-px)+Math.abs(ys[j]-py)<=allow&&Math.abs(xs[i+1]-px)+Math.abs(ys[j]-py)<=allow)hb[i*ny+j]=0;
 for(let i=ia;i<ib;i++)for(let j=Math.max(0,ja-1);j<Math.min(ny-1,jb);j++)if(Math.abs(xs[i]-px)+Math.abs(ys[j]-py)<=allow&&Math.abs(xs[i]-px)+Math.abs(ys[j+1]-py)<=allow)vb[i*ny+j]=0;
}
function inZone(r,a,b){
 return r.x-6<a[0]+60&&r.x+r.w+6>a[0]-60&&r.y-6<a[1]+60&&r.y+r.h+6>a[1]-60||r.x-6<b[0]+60&&r.x+r.w+6>b[0]-60&&r.y-6<b[1]+60&&r.y+r.h+6>b[1]-60;
}
function outsideOwn(own,x,y){for(let k=0;k<own.length;k++){const r=own[k];if(x>r.x&&x<r.x+r.w&&y>r.y&&y<r.y+r.h)return false}return true}
function clearStubs(p,own){
 const xs=MG.xs,ys=MG.ys,ny=MG.ny,blocked=POOL.blocked,hb=POOL.hb,vb=POOL.vb;
 const pi=lowerBound(xs,Math.round(p[0]*100)/100),pj=lowerBound(ys,Math.round(p[1]*100)/100);
 const ia=lowerBound(xs,p[0]-20),ib=upperBound(xs,p[0]+20),ja=lowerBound(ys,p[1]-20),jb=upperBound(ys,p[1]+20);
 for(let i=ia;i<ib;i++)if(outsideOwn(own,xs[i],p[1])){blocked[i*ny+pj]=0;if(i+1<ib&&outsideOwn(own,xs[i+1],p[1]))hb[i*ny+pj]=0}
 for(let j=ja;j<jb;j++)if(outsideOwn(own,p[0],ys[j])){blocked[pi*ny+j]=0;if(j+1<jb&&outsideOwn(own,p[0],ys[j+1]))vb[pi*ny+j]=0}
}
function searchGrid(start,goal,work){
 const xs=MG.xs,ys=MG.ys,nx=MG.nx,ny=MG.ny,blocked=POOL.blocked,hb=POOL.hb,vb=POOL.vb;
 const total=nx*ny*2;
 if(POOL.dist.length<total){POOL.dist=new Float64Array(total);POOL.prev=new Int32Array(total);POOL.seen=new Int32Array(total)}
 const need=4*(work.left>0?work.left:0)+8;
 if(HEAP.k.length<need){HEAP.k=new Float64Array(need);HEAP.v=new Int32Array(need)}
 const dist=POOL.dist,prev=POOL.prev,seen=POOL.seen,gen=++POOL.gen,K=HEAP.k,V=HEAP.v;
 let n=0;
 const gx=xs[Math.floor(goal/ny)],gy=ys[goal%ny];
 for(let d=0;d<2;d++){const t=start*2+d;dist[t]=0;seen[t]=gen;prev[t]=-1;{let q=n++;const hc=0,ht=t;while(q>0){const p=(q-1)>>1;if(K[p]<=hc)break;K[q]=K[p];V[q]=V[p];q=p}K[q]=hc;V[q]=ht}}
 while(n&&work.left-->0){
  const f=K[0],s=V[0];
  n--;
  if(n>0){const hc=K[n],hs=V[n];let q=0;for(;;){let l=2*q+1;if(l>=n)break;if(l+1<n&&K[l+1]<K[l])l++;if(K[l]>=hc)break;K[q]=K[l];V[q]=V[l];q=l}K[q]=hc;V[q]=hs}
  const node=s>>1,d=s&1,i=(node/ny)|0,j=node-i*ny,c=dist[s],xi=xs[i],yj=ys[j];
  if(f>c+WEIGHT*(Math.abs(xi-gx)+Math.abs(yj-gy))+1e-9)continue;
  if(node===goal)return s;
 if(i+1<nx){
   const to=node+ny;
   if(!blocked[to]&&!hb[i*ny+j]){
    const t=to*2+0,cost=c+xs[i+1]-xi+(d===0?0:40);
    if(seen[t]!==gen||cost<dist[t]){
     seen[t]=gen;dist[t]=cost;prev[t]=s;
     {let q=n++;const hc=cost+WEIGHT*(Math.abs(xs[i+1]-gx)+Math.abs(yj-gy)),ht=t;while(q>0){const p=(q-1)>>1;if(K[p]<=hc)break;K[q]=K[p];V[q]=V[p];q=p}K[q]=hc;V[q]=ht}
    }
   }
  }
 if(i>0){
   const to=node-ny;
   if(!blocked[to]&&!hb[(i-1)*ny+j]){
    const t=to*2+0,cost=c+xi-xs[i-1]+(d===0?0:40);
    if(seen[t]!==gen||cost<dist[t]){
     seen[t]=gen;dist[t]=cost;prev[t]=s;
     {let q=n++;const hc=cost+WEIGHT*(Math.abs(xs[i-1]-gx)+Math.abs(yj-gy)),ht=t;while(q>0){const p=(q-1)>>1;if(K[p]<=hc)break;K[q]=K[p];V[q]=V[p];q=p}K[q]=hc;V[q]=ht}
    }
   }
  }
 if(j+1<ny){
   const to=node+1;
   if(!blocked[to]&&!vb[i*ny+j]){
    const t=to*2+1,cost=c+ys[j+1]-yj+(d===1?0:40);
    if(seen[t]!==gen||cost<dist[t]){
     seen[t]=gen;dist[t]=cost;prev[t]=s;
     {let q=n++;const hc=cost+WEIGHT*(Math.abs(xi-gx)+Math.abs(ys[j+1]-gy)),ht=t;while(q>0){const p=(q-1)>>1;if(K[p]<=hc)break;K[q]=K[p];V[q]=V[p];q=p}K[q]=hc;V[q]=ht}
    }
   }
  }
 if(j>0){
   const to=node-1;
   if(!blocked[to]&&!vb[i*ny+j-1]){
    const t=to*2+1,cost=c+yj-ys[j-1]+(d===1?0:40);
    if(seen[t]!==gen||cost<dist[t]){
     seen[t]=gen;dist[t]=cost;prev[t]=s;
     {let q=n++;const hc=cost+WEIGHT*(Math.abs(xi-gx)+Math.abs(ys[j-1]-gy)),ht=t;while(q>0){const p=(q-1)>>1;if(K[p]<=hc)break;K[q]=K[p];V[q]=V[p];q=p}K[q]=hc;V[q]=ht}
    }
   }
  }
 }
 return -1;
}
function maze(rects,soft,own,a,b,reach,work,allow){
 const x0=Math.min(a[0],b[0])-reach,y0=Math.min(a[1],b[1])-reach,x1=Math.max(a[0],b[0])+reach,y1=Math.max(a[1],b[1])+reach;
 const need=6+2*(rects.length+soft.length+own.length);
 if(POOL.cx.length<need){POOL.cx=new Float64Array(need*2);POOL.cy=new Float64Array(need*2)}
 const cx=POOL.cx,cy=POOL.cy;
 cx[0]=a[0];cx[1]=b[0];cx[2]=a[0]-16;cx[3]=a[0]+16;cx[4]=b[0]-16;cx[5]=b[0]+16;
 cy[0]=a[1];cy[1]=b[1];cy[2]=a[1]-16;cy[3]=a[1]+16;cy[4]=b[1]-16;cy[5]=b[1]+16;
 let n=addCoords(rects,6);n=addCoords(soft,n);n=addCoords(own,n);
 const xs=axisOf(cx,n,x0,x1,0),ys=axisOf(cy,n,y0,y1,1),nx=xs.length,ny=ys.length;
 if(nx*ny>90000)return null;
 const cells=nx*ny;
 if(POOL.blocked.length<cells){POOL.blocked=new Uint8Array(cells*2);POOL.hb=new Uint8Array(cells*2);POOL.vb=new Uint8Array(cells*2)}
 POOL.blocked.fill(0,0,cells);POOL.hb.fill(0,0,cells);POOL.vb.fill(0,0,cells);
 MG.xs=xs;MG.ys=ys;MG.nx=nx;MG.ny=ny;
 for(let k=0;k<rects.length;k++)markSolid(rects[k],inZone(rects[k],a,b));
 for(let k=0;k<soft.length;k++)markSolid(soft[k],true);
 for(let q=0;q<2;q++){
  const p=q?b:a;
  clearBox({x:p[0]-24,y:p[1]-24,w:48,h:48},0,0,0,-1);
  for(let k=0;k<soft.length;k++)clearBox(soft[k],6,p[0],p[1],allow);
 }
 for(let k=0;k<own.length;k++)markSolid(own[k],true);
 clearStubs(a,own);clearStubs(b,own);
 const round=v=>Math.round(v*100)/100;
 const start=lowerBound(xs,round(a[0]))*ny+lowerBound(ys,round(a[1])),goal=lowerBound(xs,round(b[0]))*ny+lowerBound(ys,round(b[1]));
 POOL.blocked[start]=0;POOL.blocked[goal]=0;
 const end=searchGrid(start,goal,work);
 if(end<0)return null;
 const prev=POOL.prev;
 let count=0;
 for(let s=end;s>=0;s=prev[s])count++;
 if(POOL.trace.length<count)POOL.trace=new Float64Array(count*4);
 const trace=POOL.trace;
 let at=count;
 for(let s=end;s>=0;s=prev[s]){const node=s>>1,i=(node/ny)|0;at--;trace[at*2]=xs[i];trace[at*2+1]=ys[node-i*ny]}
 const pts=[];
 for(let k=0;k<count;k++){
  const qx=trace[k*2],qy=trace[k*2+1];
  if(k>0&&k<count-1&&(qx-trace[k*2-2])*(trace[k*2+3]-qy)===(qy-trace[k*2-1])*(trace[k*2+2]-qx))continue;
  pts.push([qx,qy]);
 }
 return pts;
}
let ROUTE_MEMO={rects:new Map(),lines:new Map(),shifted:new Set()};
export const forgetRoutes=()=>{ROUTE_MEMO={rects:new Map(),lines:new Map(),shifted:new Set()}};
const REACH=520,STAGES=[[64,1500],[REACH-40,3000]],TRIES=3,WEIGHT=4,ALLOWS=[128,112,96,80,64,48];
function makeRouter(nodes,m,moved,quick){
 const CELL=128,grid=new Map(),all=[];
 const key=(i,j)=>(i+4096)*8192+j+4096;
 for(const [,n] of nodes){const r=extent(n,0,0,m),e={n,r,seen:0};all.push(e);for(let i=Math.floor(r.x/CELL);i<=Math.floor((r.x+r.w)/CELL);i++)for(let j=Math.floor(r.y/CELL);j<=Math.floor((r.y+r.h)/CELL);j++){const c=key(i,j);if(!grid.has(c))grid.set(c,[]);grid.get(c).push(e)}}
 const shifted=all.filter(e=>moved.has(e.n)).map(e=>e.r);
 const floor=Math.max(0,...all.map(e=>e.r.y+e.r.h));
 const clear=(pts,skip,only)=>{
  for(let k=1;k<pts.length;k++){
   const p=pts[k-1],q=pts[k],px=p[0],py=p[1],qx=q[0],qy=q[1];
   const sx0=px<qx?px:qx,sx1=px<qx?qx:px,sy0=py<qy?py:qy,sy1=py<qy?qy:py;
   const i0=Math.floor(sx0/CELL),i1=Math.floor(sx1/CELL),j0=Math.floor(sy0/CELL),j1=Math.floor(sy1/CELL);
   for(let i=i0;i<=i1;i++)for(let j=j0;j<=j1;j++){
    const list=grid.get(key(i,j));
    if(list)for(let t=0;t<list.length;t++){
     const e=list[t],r=e.r;
     if(sx1<=r.x+0.5||sx0>=r.x+r.w-0.5||sy1<=r.y+0.5||sy0>=r.y+r.h-0.5)continue;
     if(!skip.has(e.n)&&(!only||only.has(e.n))&&crosses(p,q,r))return false;
    }
   }
  }
  return true;
 };
 const softCache=new WeakMap(),overlapping=skip=>{
  if(softCache.has(skip))return softCache.get(skip);
  const found=new Set();
  for(const n of skip){
   const r=extent(n,0,0,m),core={x:r.x+4,y:r.y+4,w:r.w-8,h:r.h-8};
   const i1=Math.floor((core.x+core.w)/CELL),j1=Math.floor((core.y+core.h)/CELL);
   for(let i=Math.floor(core.x/CELL);i<=i1;i++)for(let j=Math.floor(core.y/CELL);j<=j1;j++){
    const list=grid.get(key(i,j));
    if(list)for(let t=0;t<list.length;t++){const e=list[t];if(!skip.has(e.n)&&core.x<e.r.x+e.r.w&&e.r.x<core.x+core.w&&core.y<e.r.y+e.r.h&&e.r.y<core.y+core.h)found.add(e.n)}
   }
  }
  softCache.set(skip,found);
  return found;
 };
 const ray=(x0,y,dir,ex)=>{
  const start=x0+dir*24;let limit=dir>0?Infinity:-Infinity;
  for(let i=Math.floor(start/CELL),end=Math.floor((start+dir*160)/CELL),j=Math.floor(y/CELL);dir>0?i<=end:i>=end;i+=dir){
   const list=grid.get(key(i,j));if(list)for(const e of list){
    if(ex.has(e.n)||e.r.y+0.5>=y||e.r.y+e.r.h-0.5<=y)continue;
    if(dir>0){if(e.r.x+e.r.w>start)limit=Math.min(limit,Math.max(e.r.x,start))}else if(e.r.x<start)limit=Math.max(limit,Math.min(e.r.x+e.r.w,start));
   }
  }
  return limit+dir*24;
 };
 const free=(pts,skip)=>{
  const soft=overlapping(skip),mid=trimmed(pts,24);
  if(mid&&!clear(mid,soft.size?new Set([...skip,...soft]):skip))return false;
  if(soft.size){const far=trimmed(pts,160);if(far&&!clear(far,skip,soft))return false}
  const core=trimmed(pts,16);
  if(core)for(const n of skip){const r=ownBox(n);for(let k=1;k<core.length;k++)if(crosses(core[k-1],core[k],r))return false}
  return true;
 };
 
 const calm=(points,skip)=>{
  for(const n of skip)if(moved.has(n))return false;
  let x0=Infinity,x1=-Infinity,y0=Infinity,y1=-Infinity;
  for(let k=0;k<points.length;k++){const q=points[k];if(q[0]<x0)x0=q[0];if(q[0]>x1)x1=q[0];if(q[1]<y0)y0=q[1];if(q[1]>y1)y1=q[1]}
  for(let s=0;s<shifted.length;s++){
   const r=shifted[s];
   if(!(x1>r.x-40&&x0<r.x+r.w+40&&y1>r.y-40&&y0<r.y+r.h+40))continue;
   const g={x:r.x-40,y:r.y-40,w:r.w+80,h:r.h+80};
   for(let k=1;k<points.length;k++)if(crosses(points[k-1],points[k],g))return false;
  }
  return true;
 };
 let stamp=0;
 const within=(x0,y0,x1,y1)=>{
  const out=[];stamp++;
  const i1=Math.floor(x1/CELL),j1=Math.floor(y1/CELL);
  for(let i=Math.floor(x0/CELL);i<=i1;i++)for(let j=Math.floor(y0/CELL);j<=j1;j++){
   const list=grid.get(key(i,j));
   if(list)for(let t=0;t<list.length;t++){const e=list[t],r=e.r;if(e.seen!==stamp&&r.x<x1&&r.x+r.w>x0&&r.y<y1&&r.y+r.h>y0){e.seen=stamp;out.push(e)}}
  }
  return out;
 };
 const api={slot:0,lane:false,floor},fit=(ep,a,b,skip,rightEnd=false)=>{
  if(quick||free(ep.points,skip))return ep;
  const direct=Math.abs(a[0]-b[0])+Math.abs(a[1]-b[1]),soft=overlapping(skip),hard=soft.size?new Set([...skip,...soft]):skip;
  const limitOut=ray(a[0],a[1],1,hard),limitBack=rightEnd?ray(b[0],b[1],1,hard):ray(b[0],b[1],-1,hard);
  const rise=Math.abs(a[1]-b[1]),upright=(x)=>{
   const out=Math.abs(x-a[0]),back=Math.abs(b[0]-x);
   if(out+rise+back<=48)return true;
   const cutA=out<24?24-out:0,cutB=back<24?24-back:0;
   if(rise<=cutA+cutB)return true;
   const step=b[1]>a[1]?1:-1;
   return clear([[x,a[1]+step*cutA],[x,b[1]-step*cutB]],hard);
  };
  let pts=direct<64&&free([a,b],skip)?[a,b]:null;
  if(!pts){
   for(let i=0;i<TRIES;i++){
    const x=a[0]+16+i*8;
    if(x>limitOut||!upright(x))continue;
    const c=[a,[x,a[1]],[x,b[1]],b];
    if(free(c,skip)){pts=c;break}
   }
  }
  if(!pts){
   for(let i=0;i<TRIES;i++){
    const x=rightEnd?b[0]+16+i*8:b[0]-16-i*8;
    if(rightEnd?x>limitBack:x<limitBack)continue;
    if(!upright(x))continue;
    const c=[a,[x,a[1]],[x,b[1]],b];
    if(free(c,skip)){pts=c;break}
   }
  }
  if(!pts||spanOf(pts)>direct*2+160){
   const own=[...skip].map(ownBox);
   search:for(const [reach,limit] of STAGES){
    const work={left:limit},local=within(Math.min(a[0],b[0])-reach,Math.min(a[1],b[1])-reach,Math.max(a[0],b[0])+reach,Math.max(a[1],b[1])+reach),open=[],near=[];
    for(const e of local){if(soft.has(e.n))near.push(e.r);else if(!skip.has(e.n))open.push(e.r)}
    for(const allow of ALLOWS){
     const found=maze(open,near,own,a,b,reach,work,allow);
     if(!found)break;
     if(free(found,skip)){if(!pts||spanOf(found)<spanOf(pts))pts=found;break search}
     if(!near.length)break;
    }
   }
  }
  if(!pts){
   api.lane=true;
   const lane=floor+24+api.slot*8,local=within(Math.min(a[0],b[0])-REACH,Math.min(a[1],b[1])-REACH,Math.max(a[0],b[0])+REACH,Math.max(a[1],b[1])+REACH);
   const rights=local.map(e=>e.r.x+e.r.w+8).sort((p,q)=>p-q),lefts=local.map(e=>e.r.x-8).sort((p,q)=>q-p);
   const steps=(from,dir)=>Array.from({length:48},(_,i)=>from+dir*(16+i*8)),uniq=(list,dir)=>[...new Set(list)].sort((p,q)=>dir*(p-q));
   const outs=uniq([...steps(a[0],1),...rights.filter(x=>x>=a[0]+16)],1),backs=rightEnd?uniq([...steps(b[0],1),...rights.filter(x=>x>=b[0]+16)],1):uniq([...steps(b[0],-1),...lefts.filter(x=>x<=b[0]-16)],-1);
   const take=(list,test)=>{const out=[];for(const x of list){if(test(x))out.push(x);if(out.length===8)break}return out},goOut=take(outs,x=>free([[x,a[1]],[x,lane]],skip)),goBack=take(backs,x=>free([[x,lane],[x,b[1]]],skip)),build=(out,back)=>[a,[out,a[1]],[out,lane],[back,lane],[back,b[1]],b];
   pts=null;
   for(const out of goOut){pts=goBack.map(back=>build(out,back)).find(c=>free(c,skip));if(pts)break}
   pts??=build(goOut[0]??a[0]+16,goBack[0]??(rightEnd?b[0]+16:b[0]-16));
  }
  return {points:pts,d:elbow(pts,8),kind:'bracket'};
 };
 api.fit=fit;api.free=free;api.calm=calm;api.keeps=(points,ends)=>{const skip=new Set(ends);return ![...skip].some(n=>moved.has(n))&&(calm(points,skip)||free(points,skip))};
 return api;
}
export function layoutMap(servers=[],sites=[],opts={},m=METRICS){
 const siteGroup=opts.siteGroup||{},groups=groupForList(servers,sites,siteGroup),storage=[...(opts.storage||[])].sort(byName),backupOf=opts.backupOf||{};
 const doms=opts.domains||[],D=DOMAIN_METRICS;
 const {par,kids,maxDepth}=domainTree(doms);
 const STEP=D.size+D.toParent,SUBX=m.pad+D.x,DOMX=SUBX+maxDepth*STEP,DOMR=DOMX+D.size,serverX=doms.length?DOMR+D.toServer:m.pad,siteX=serverX+m.serverS+m.serverGap,channelS=serverX+m.serverS+m.serverGap/2;
 const out={domains:[],domainPaths:[],nowhere:[],servers:[],sites:[],storage:[],paths:[],backupPaths:[],linkPaths:[],unassigned:[],alerts:[],docknest:null,rulePaths:[]};
 const chs=opts.alerts?.channels||[],on=chs.length>0,serverIds=new Set(servers.map(s=>s.id)),siteIds=new Set(sites.map(s=>s.id));
 const rules=on?(opts.alerts.rules||[]).filter(r=>chs.some(c=>c.id===r.channelId)&&(r.sourceKind==='docknest'||(r.sourceKind==='server'?serverIds.has(r.sourceId):siteIds.has(r.sourceId)))):[];
 const lanes=rules.length>6?new Set(rules.map(r=>r.channelId)).size:rules.length,bandH=on?Math.max(112,48+m.laneGap*lanes):0,base=on?m.pad+bandH+8:m.pad;
 const links=opts.links||[],linkLanes=Math.min(links.length,6),linkW=linkLanes?m.linkBase+linkLanes*m.linkLane:0;
 let ox=0,y=base;
 const tall=d=>D.block+((d.aliases||[]).length?16:0);
 const domainNode=(d,top,x=DOMX)=>{const cy=top+D.size/2,n={id:d.id,serverId:d.serverId||null,parentId:par[d.id]||null,aliases:d.aliases||[],partOf:d.partOf||null,pending:!!d.pending,ownerSiteId:d.ownerSiteId||null,x,y:top,w:D.size,h:D.size,cy};n.block={x:x+D.size/2-D.label/2,y:top,w:D.label,h:tall(d)};n.out={x:x+D.size,y:cy};out.domains.push(n);return n};
 const treeHeight=n=>{const ks=kids.get(n.id)||[];return Math.max(tall(n),ks.length?ks.reduce((t,k)=>t+treeHeight(k),0)+(ks.length-1)*D.gap:0)};
 const stackHeight=roots=>roots.length?roots.reduce((t,r)=>t+treeHeight(r),0)+(roots.length-1)*D.gap:0;
 function placeTree(d,top,depth){
  const h=treeHeight(d),n=domainNode(d,top+(h-tall(d))/2+(tall(d)-D.size)/2,DOMX+ox-depth*STEP),ks=kids.get(d.id)||[];
  if(ks.length){
   n.in={x:n.x,y:n.cy};
   let sy=top+(h-(ks.reduce((t,k)=>t+treeHeight(k),0)+(ks.length-1)*D.gap))/2;
   for(const k of ks){const c=placeTree(k,sy,depth+1),ep=edgePath([c.out.x,c.cy],[n.in.x,n.in.y]);out.domainPaths.push({id:k.id,parentId:d.id,serverId:null,points:ep.points,d:ep.d});sy+=treeHeight(k)+D.gap}
  }
  return n;
 }
 function placeRoots(roots,top0,each){
  let top=top0;
  for(const r of roots){const h=treeHeight(r);each(placeTree(r,top,0));top+=h+D.gap}
  return top-D.gap;
 }
 const colRight=siteX+m.siteS,isRoot=d=>!par[d.id],rowH=m.siteS+m.label;
 const groupShape=(g,withDomains=true)=>{
  const gid=s=>siteGroup[s.id]?.id||null,room=g.sites.map((s,i)=>({before:gid(s)&&gid(s)!==(i?gid(g.sites[i-1]):null)?m.frameTop:0,after:gid(s)&&gid(s)!==(i<g.sites.length-1?gid(g.sites[i+1]):null)?m.framePad:0}));
  const stack=g.sites.length?g.sites.length*rowH+(g.sites.length-1)*m.rowGap+room.reduce((t,r)=>t+r.before+r.after,0):0,block=m.serverS+m.label;
  const mineD=withDomains&&g.server?doms.filter(d=>isRoot(d)&&d.serverId===g.server.id):[],domStack=stackHeight(mineD);
  return {room,stack,block,mineD,domStack,height:Math.max(g.server?block:0,stack,domStack)};
 };
 const shapes=new Map(groups.map(g=>[g,groupShape(g)])),plain=groups.map(g=>groupShape(g,false).height),colStep=colRight-m.pad+m.labelW.site-m.siteS+m.storageGap/2;
 const place=(cols,heights=plain)=>{const tops=Array(cols).fill(0),at=new Map();groups.forEach((g,i)=>{const c=tops.indexOf(Math.min(...tops));at.set(g,c);tops[c]+=heights[i]+m.groupGap});return {at,tall:Math.max(...tops)-m.groupGap}};
 const plainRight=m.pad+m.serverS+m.serverGap+m.siteS,plainStep=plainRight-m.pad+m.labelW.site-m.siteS+m.storageGap/2;
 const fitScale=cols=>Math.min(1,FIT_BOX.w/(plainRight+(cols-1)*plainStep+m.pad+48),FIT_BOX.h/(m.pad*2+place(cols).tall));
 let cols=1;
 if(groups.length>1&&!opts.singleColumn){
  let best=fitScale(1);
  for(let c=2;c<=Math.min(groups.length,4);c++){const v=fitScale(c);if(v>best*1.12){best=v;cols=c}}
 }
 const colOf=place(cols).at,shift=(cols-1)*colStep,rightEdge=colRight+shift,channelB=rightEdge+linkW+m.storageGap+16,storageX=channelB+m.storageGap;
 const colY=Array(cols).fill(base);
 for(const g of groups){
  const {room,stack,block,mineD,domStack,height}=shapes.get(g),col=colOf.get(g);
  ox=col*colStep;y=colY[col];
  let node=null;
  if(g.server){
   node={id:g.server.id,x:serverX+ox,y:y+(height-block)/2,w:m.serverS,h:m.serverS};
   node.block={x:node.x+node.w/2-m.labelW.server/2,y:node.y,w:m.labelW.server,h:block};node.alertOut={x:node.x+node.w,y:node.y+m.serverS/2};
   if(mineD.length)node.in={x:node.x,y:node.y+m.serverS/2};
   node.col=col;out.servers.push(node);
   placeRoots(mineD,y+(height-domStack)/2,n=>{const ep=edgePath([n.out.x,n.cy],[node.in.x,node.in.y]);out.domainPaths.push({id:n.id,serverId:node.id,...(n.pending?{pending:true}:{}),points:ep.points,d:ep.d})});
  }
  let top=y+(height-stack)/2;
  for(const [index,site] of g.sites.entries()){
   top+=room[index].before;
   const cy=top+m.siteS/2,rect={id:site.id,serverId:g.server?g.server.id:null,x:siteX+ox,y:top,w:m.siteS,h:m.siteS,cy};
   rect.block={x:siteX+ox+m.siteS/2-m.labelW.site/2,y:top,w:m.labelW.site,h:rowH};
   rect.in={x:siteX+ox,y:cy};rect.out={x:colRight+ox,y:cy};rect.alertOut=rect.out;rect.backupId=backupOf[site.id]||null;rect.col=col;
   (g.server?out.sites:out.unassigned).push(rect);
   if(node){
    const x1=node.x+node.w,y1=node.y+m.serverS/2,x2=siteX+ox,ep=edgePath([x1,y1],[x2-14,cy]);
    out.paths.push({id:site.id,serverId:node.id,x1,y1,x2,y2:cy,points:ep.points,d:ep.d});
   }
   top+=rowH+room[index].after+m.rowGap;
  }
  colY[col]+=height+m.groupGap;
 }
 ox=0;y=Math.max(...colY);
 const busTop=Math.max(...colY)-m.groupGap+24,busLanes=new Map(),busLane=k=>{if(!busLanes.has(k))busLanes.set(k,busLanes.size);return busLanes.get(k)};
 const gutterX=c=>(colRight+c*colStep+(m.labelW.site-m.siteS)/2+(c+1)*colStep+serverX+(m.serverS-m.labelW.server)/2)/2;
 let busBottom=0;
 const east=(src,p,tin,key)=>{
  const c=src?.col;
  const fromServer=!!src&&src.w===m.serverS&&!src.out;
  if(!fromServer&&(cols===1||c===undefined||c===cols-1))return edgePath([p.x,p.y],[tin.x-14,tin.y]);
  const k=busLane(key),by=busTop+k*8,ex=Math.min(rightEdge+(m.labelW.site-m.siteS)/2+12+k*6,tin.x-40);
  const gx=src.w===m.serverS&&!src.out?src.x+src.w+m.serverGap/2:gutterX(c)+((k%5)-2)*6;
  busBottom=Math.max(busBottom,by);
  const points=[[p.x,p.y],[gx,p.y],[gx,by],[ex,by],[ex,tin.y],[tin.x-14,tin.y]];
  return {points,d:elbow(points,8)};
 };
 for(const [kind,title] of [['nowhere','Points nowhere'],['unplaced','Not placed yet']]){
  const list=doms.filter(d=>isRoot(d)&&(!d.serverId||!serverIds.has(d.serverId))).filter(d=>(d.loose||'unplaced')===kind);
  if(!list.length)continue;
  const head={kind,title,x:DOMX+D.size/2-D.label/2,y,w:D.label,ids:list.map(d=>d.id)};out.nowhere.push(head);
  const end=placeRoots(list,y+36,n=>{n.loose=kind;out.domainPaths.push({id:n.id,serverId:null,stub:kind,points:[[DOMR,n.cy],[DOMR+D.stub,n.cy]],d:'M'+DOMR+' '+n.cy+' L'+(DOMR+D.stub)+' '+n.cy,end:{x:DOMR+D.stub,y:n.cy}})});
  y=end+m.groupGap;
 }
 let bottom=Math.max(y-m.groupGap+m.pad,m.pad*2+m.serverS+m.label);
 const all=[...out.sites,...out.unassigned];
 const items=storage.map(t=>{const mine=all.filter(s=>s.backupId===t.id);return {t,want:mine.length?mine.reduce((a,s)=>a+s.out.y,0)/mine.length-m.storageS/2:Infinity}}).sort((a,b)=>a.want-b.want);
 let prev=-Infinity;
 for(const it of items){
  const yy=Math.max(Number.isFinite(it.want)?it.want:base,prev+m.storagePitch,base);prev=yy;
  const node={id:it.t.id,x:storageX,y:yy,w:m.storageS,h:m.storageS};
  node.block={x:node.x+node.w/2-m.labelW.storage/2,y:yy,w:m.labelW.storage,h:m.storageS+m.label};
  node.in={x:storageX,y:yy+m.storageS/2};out.storage.push(node);bottom=Math.max(bottom,yy+m.storageS+m.label+m.pad);
 }
 for(const s of all){
  const t=s.backupId&&out.storage.find(n=>n.id===s.backupId);if(!t)continue;
  const ep=east(s,s.out,t.in,'storage:'+t.id);
  out.backupPaths.push({id:s.id,storageId:t.id,points:ep.points,d:ep.d});
 }
 if(links.length&&cols>1){
  const by=Object.fromEntries(all.map(r=>[r.id,r]));
  for(const l of links.filter(l=>by[l.a]&&by[l.b])){const a=by[l.a],b=by[l.b],k=busLane('link:'+l.id),gA=a.col===cols-1?rightEdge+m.linkBase+(k%6)*m.linkLane:gutterX(a.col)+((k%5)-2)*6,gB=b.col===cols-1?rightEdge+m.linkBase+(k%6)*m.linkLane:gutterX(b.col)+((k%5)-2)*6;
   const pts=a.col===b.col?[[a.out.x,a.out.y],[gA,a.out.y],[gA,b.out.y],[b.out.x,b.out.y]]:[[a.out.x,a.out.y],[gA,a.out.y],[gA,busTop+k*8],[gB,busTop+k*8],[gB,b.out.y],[b.out.x,b.out.y]];busBottom=Math.max(busBottom,busTop+k*8);
   out.linkPaths.push({id:l.id,a:l.a,b:l.b,kind:l.kind,points:pts,d:elbow(pts,8)})}
 }
 if(links.length&&cols===1){
  const by=Object.fromEntries(all.map(r=>[r.id,r])),ok=links.filter(l=>by[l.a]&&by[l.b]),yAt={};
  for(const r of all){
   const mine=ok.filter(l=>l.a===r.id||l.b===r.id).map(l=>{const o=by[l.a===r.id?l.b:l.a];return {l,d:o.out.y-r.out.y}});
   const up=mine.filter(x=>x.d<0).sort((p,q)=>q.d-p.d),down=mine.filter(x=>x.d>0).sort((p,q)=>q.d-p.d);
   [...up,...down].forEach((x,i)=>{(yAt[x.l.id]=yAt[x.l.id]||{})[r.id]=r.out.y+8+i*8});
  }
  const items=ok.map(l=>{const ya=yAt[l.id][l.a],yb=yAt[l.id][l.b];return {l,ya,yb,lo:Math.min(ya,yb),hi:Math.max(ya,yb)}}).sort((p,q)=>(p.hi-p.lo)-(q.hi-q.lo)),laneOf=[];
  for(const it of items){
   let k=0;for(const o of laneOf)if(o.lo>=it.lo&&o.hi<=it.hi&&o.k>=k)k=o.k+1;
   while(laneOf.some(o=>o.k===k&&o.lo<it.hi+24&&it.lo<o.hi+24))k++;
   laneOf.push({...it,k});
   const x=rightEdge+m.linkBase+Math.min(k,linkLanes-1)*m.linkLane,cx=num(rightEdge+(x-rightEdge)*4/3),pts=[[rightEdge,it.ya],[x,it.ya],[x,it.yb],[rightEdge,it.yb]];
   out.linkPaths.push({id:it.l.id,a:it.l.a,b:it.l.b,kind:it.l.kind,points:pts,d:'M'+rightEdge+' '+it.ya+' C'+cx+' '+it.ya+' '+cx+' '+it.yb+' '+rightEdge+' '+it.yb});
  }
 }
 out.width=Math.max(out.storage.length?storageX+m.storageS+m.pad:rightEdge+m.pad+48,rightEdge+m.pad);
 if(on){
  const alertX=storageX+m.storageS+m.alertGap,sy=m.pad+m.alertS/2;
  chs.forEach((c,i)=>{const yy=m.pad+i*m.alertPitch,n={id:c.id,x:alertX,y:yy,w:m.alertS,h:m.alertS};
   n.block={x:alertX+m.alertS/2-m.labelW.alert/2,y:yy,w:m.labelW.alert,h:m.alertS+m.label};n.in={x:alertX,y:yy+m.alertS/2};out.alerts.push(n);bottom=Math.max(bottom,yy+m.alertS+m.label+m.pad)});
  const dn={x:serverX,y:m.pad,w:m.alertS,h:m.alertS};dn.block={x:dn.x+dn.w/2-m.labelW.site/2,y:dn.y,w:m.labelW.site,h:m.alertS+m.label};dn.alertOut={x:dn.x+dn.w,y:dn.y+dn.h/2};out.docknest=dn;
  const lane=[46,52,58,64,70,84,90,96],srcOf=r=>r.sourceKind==='docknest'?dn:r.sourceKind==='server'?out.servers.find(n=>n.id===r.sourceId):[...out.sites,...out.unassigned].find(n=>n.id===r.sourceId);
  const ax0=storageX+m.storageS+40,gxOf=(r,src,i)=>r.sourceKind==='docknest'?dn.x+dn.w+48:r.sourceKind==='server'?src.x+src.w+40+(i%6)*4:src.alertOut.x+lane[i%8];
  const placed=rules.map(r=>({r,src:srcOf(r)})).filter(x=>x.src).map((x,i)=>({...x,gx:gxOf(x.r,x.src,i)})).sort((a,b)=>a.gx-b.gx||a.src.alertOut.y-b.src.alertOut.y||(String(a.r.id)<String(b.r.id)?-1:1));
  const bundled=rules.length>6,mine=n=>placed.filter(p=>p.r.channelId===n.id);
  const rt=(s0,node,src)=>east(src,s0,node.in,'alert:'+node.id);
  out.bundled=bundled;
  if(bundled){
   const used=out.alerts.filter(n=>mine(n).length),step=Math.min(6,Math.floor(56/Math.max(1,used.length)));
   used.forEach((node,k)=>{const ep=rt(dn.alertOut,node);node.count=new Set(mine(node).map(p=>p.r.sourceKind+':'+p.r.sourceId)).size;
    out.rulePaths.push({id:'bundle:'+node.id,bundle:true,channelId:node.id,count:node.count,points:ep.points,d:ep.d})});
  }else{
   const step=Math.min(6,Math.floor(56/Math.max(1,placed.length)));
   placed.forEach(({r,src,gx},k)=>{
    const node=out.alerts.find(n=>n.id===r.channelId),ep=rt(src.alertOut,node,src);node.count=(node.count||0)+1;
    out.rulePaths.push({id:r.id,ruleId:r.id,channelId:r.channelId,sourceKind:r.sourceKind,sourceId:r.sourceId,points:ep.points,d:ep.d});
   });
  }
  out.width=alertX+m.alertS/2+m.labelW.alert/2+m.pad;
 }
 if(busBottom)bottom=Math.max(bottom,busBottom+m.pad);
 out.height=bottom;out.x0=0;out.y0=0;
 const abs=opts.positions||{},off=opts.offsets||{};
 const nodes=[...out.servers.map(n=>['server:'+n.id,n]),...[...out.sites,...out.unassigned].map(n=>['site:'+n.id,n]),...out.storage.map(n=>['storage:'+n.id,n]),...out.alerts.map(n=>['alert:'+n.id,n]),...out.domains.map(n=>['domain:'+n.id,n]),...(out.docknest?[['docknest:root',out.docknest]]:[])];
 out.keys=Object.fromEntries(nodes);
 out.autos=Object.fromEntries(nodes.map(([k,n])=>[k,{x:n.x,y:n.y}]));
 const nudged=resolveMoved(nodes,off,abs,opts.kept||{},siteGroup,m);
 const pos=Object.fromEntries(nodes.flatMap(([k,n])=>abs[k]?[[k,abs[k]]]:nudged[k]?[[k,{x:n.x+nudged[k].x,y:n.y+nudged[k].y}]]:[]));
 if(nodes.some(([k])=>pos[k])){
  out.custom=true;
  for(const [k,n] of nodes){
   const p=pos[k];if(!p)continue;
   const dx=p.x-n.x,dy=p.y-n.y,ports=new Set([n.in,n.out,n.alertOut].filter(Boolean));
   n.x+=dx;n.y+=dy;n.block={...n.block,x:n.block.x+dx,y:n.block.y+dy};for(const q of ports){q.x+=dx;q.y+=dy}
  }
  const shiftedNodes=new Set(nodes.filter(([k])=>{const q=pos[k],o=out.autos[k];return q&&o&&(q.x!==o.x||q.y!==o.y)}).map(([,n])=>n)),route=makeRouter(nodes,m,shiftedNodes,!!opts.positions),gen=(a,b,ends,was)=>{
   const fresh=()=>{
    const from=[a.x,a.y],to=[b.x-14,b.y],seed=edgeGeometry(from,to,false,EDGE.curvature),out=route.fit(seed,from,to,new Set(ends));
    return out===seed?{points:seed.points,d:seed.make(),kind:seed.kind}:out;
   };
   if(!was||!route.keeps(was.points,ends))return fresh();
   if(spanOf(was.points)<=2*(Math.abs(a.x-b.x+14)+Math.abs(a.y-b.y))+160)return was;
   const ep=fresh();
   return spanOf(ep.points)<spanOf(was.points)?ep:was;
  };
  const sigOf=n=>[n.x,n.y,n.w,n.h,n.block.x,n.block.y,n.block.w,n.block.h].join(','),rectsNow=new Map(nodes.map(([k,n])=>[k,{sig:sigOf(n),r:extent(n,0,0,m)}])),rectsBefore=ROUTE_MEMO.rects,changedKeys=new Set(),changed=[],gone=[],linesNow=new Map();
  for(const [k,v] of rectsNow){const q=rectsBefore.get(k);if(!q||q.sig!==v.sig){changedKeys.add(k);changed.push(v.r);if(q)gone.push(q.r)}}
  for(const [k,q] of rectsBefore)if(!rectsNow.has(k))gone.push(q.r);
  const shiftedKeys=new Set(nodes.filter(([,n])=>shiftedNodes.has(n)).map(([k])=>k));
  for(const k of new Set([...shiftedKeys,...ROUTE_MEMO.shifted]))if(shiftedKeys.has(k)!==ROUTE_MEMO.shifted.has(k)&&rectsNow.has(k)&&!changedKeys.has(k)){changedKeys.add(k);changed.push(rectsNow.get(k).r);gone.push(rectsNow.get(k).r)}
  const touched=(pts,r)=>{const g={x:r.x-24,y:r.y-24,w:r.w+48,h:r.h+48};for(let k=1;k<pts.length;k++)if(crosses(pts[k-1],pts[k],g))return true;return false},quick=!!opts.positions,hashOf=s=>{let h=0;for(let i=0;i<s.length;i++)h=(h*31+s.charCodeAt(i))>>>0;return h%8},memo=(id,ends,wasD,build)=>{
   const e=ROUTE_MEMO.lines.get(id);
   const same=e&&e.wasD===wasD&&(!e.lane||e.floor===route.floor)&&!ends.some(k=>changedKeys.has(k)),inWindow=r=>r.x<e.x1&&r.x+r.w>e.x0&&r.y<e.y1&&r.y+r.h>e.y0;
   if(same&&(!e.quick||quick)){
    const near=changed.some(inWindow)||gone.some(inWindow);
    if(!near&&!e.dirty){linesNow.set(id,e);return e.res}
    if(quick&&!e.quick&&!changed.some(r=>touched(e.res.points,r))){const kept={...e,dirty:true};linesNow.set(id,kept);return e.res}
   }
   route.slot=hashOf(id);route.lane=false;
   const res=build(),xs=res.points.map(q=>q[0]).concat(ends.map(k=>rectsNow.get(k).r.x)),ys=res.points.map(q=>q[1]).concat(ends.map(k=>rectsNow.get(k).r.y));
   linesNow.set(id,{wasD,quick,lane:route.lane,floor:route.floor,res,x0:Math.min(...xs)-REACH,x1:Math.max(...xs)+REACH,y0:Math.min(...ys)-REACH,y1:Math.max(...ys)+REACH});
   return res;
  };
  const sv=Object.fromEntries(out.servers.map(n=>[n.id,n])),st=Object.fromEntries(out.storage.map(n=>[n.id,n])),al=Object.fromEntries(out.alerts.map(n=>[n.id,n]));
  const wasPath=Object.fromEntries(out.paths.map(p=>[p.id,p])),wasBackup=Object.fromEntries(out.backupPaths.map(p=>[p.id,p]));
  out.paths=out.sites.filter(s=>sv[s.serverId]).map(s=>{const a=sv[s.serverId],ep=memo('p:'+s.id,['server:'+a.id,'site:'+s.id],wasPath[s.id]?.d,()=>gen({x:a.x+a.w,y:a.y+a.h/2},{x:s.x,y:s.y+s.h/2},[a,s],wasPath[s.id]));return {id:s.id,serverId:a.id,points:ep.points,d:ep.d}});
  out.backupPaths=[...out.sites,...out.unassigned].filter(s=>s.backupId&&st[s.backupId]).map(s=>{const t=st[s.backupId],ep=memo('b:'+s.id,['site:'+s.id,'storage:'+t.id],wasBackup[s.id]?.d,()=>gen(s.out,t.in,[s,t],wasBackup[s.id]));return {id:s.id,storageId:t.id,points:ep.points,d:ep.d}});
  const dom=Object.fromEntries(out.domains.map(n=>[n.id,n]));
  out.domainPaths=out.domainPaths.map(p=>{const n=dom[p.id],a=n&&n.out;if(!a)return p;if(p.stub){const pts=[[a.x,a.y],[a.x+D.stub,a.y]];return {...p,points:pts,d:'M'+a.x+' '+a.y+' L'+(a.x+D.stub)+' '+a.y,end:{x:a.x+D.stub,y:a.y}}}if(p.parentId){const par=dom[p.parentId];if(!par||!par.in)return p;const ep=memo('d:'+p.id,['domain:'+p.id,'domain:'+p.parentId],p.d,()=>route.calm(p.points,[n,par])?p:route.fit(edgePath([a.x,a.y],[par.in.x,par.in.y]),[a.x,a.y],[par.in.x,par.in.y],new Set([n,par])));return {...p,points:ep.points,d:ep.d}}const s=sv[p.serverId];if(!s||!s.in)return p;const ep=memo('d:'+p.id,['domain:'+p.id,'server:'+s.id],p.d,()=>route.calm(p.points,[n,s])?p:route.fit(edgePath([a.x,a.y],[s.in.x,s.in.y]),[a.x,a.y],[s.in.x,s.in.y],new Set([n,s])));return {...p,points:ep.points,d:ep.d}});
  out.nowhere=out.nowhere.filter(h=>!h.ids.some(id=>pos['domain:'+id]));
  out.rulePaths=out.rulePaths.map(p=>{const src=p.bundle?out.docknest:p.sourceKind==='docknest'?out.docknest:p.sourceKind==='server'?sv[p.sourceId]:[...out.sites,...out.unassigned].find(n=>n.id===p.sourceId),node=al[p.channelId],srcKey=p.bundle||p.sourceKind==='docknest'?'docknest:root':(p.sourceKind==='server'?'server:':'site:')+p.sourceId,ep=memo('r:'+srcKey+'>'+p.channelId,[srcKey,'alert:'+p.channelId],p.d,()=>gen(src.alertOut,node.in,[src,node],p));return {...p,points:ep.points,d:ep.d}});
  const byId=Object.fromEntries([...out.sites,...out.unassigned].map(r=>[r.id,r])); 
  out.linkPaths=out.linkPaths.map((p,k)=>{
   const a=byId[p.a],b=byId[p.b];if(!a||!b||!a.out||!b.out)return p;
   const ep=memo('l:'+p.id+':'+(k%5),['site:'+p.a,'site:'+p.b],p.d,()=>{
    const ends=new Set([a,b]);
    const still=!shiftedNodes.has(a)&&!shiftedNodes.has(b)&&route.free(p.points,ends);
    if(still)return p;
    const x=Math.max(a.out.x,b.out.x,a.block.x+a.block.w,b.block.x+b.block.w)+8+(k%5)*6,seed=[[a.out.x,a.out.y],[x,a.out.y],[x,b.out.y],[b.out.x,b.out.y]],fresh=route.fit({points:seed,d:elbow(seed,8)},seed[0],seed[3],ends,true);
    return fresh;
   });
   return {...p,points:ep.points,d:ep.d};
  });
  let x0=0,y0=0,x1=0,y1=0;
  for(const [,n] of nodes){x0=Math.min(x0,n.x-m.pad,n.block.x);y0=Math.min(y0,n.y-m.pad,n.block.y);x1=Math.max(x1,n.block.x+n.block.w+m.pad,n.x+n.w+m.pad);y1=Math.max(y1,n.block.y+n.block.h+m.pad)}
  for(const list of [out.paths,out.backupPaths,out.rulePaths,out.linkPaths])for(const p of list)for(const q of p.points){y1=Math.max(y1,q[1]+m.pad);x1=Math.max(x1,q[0]+m.pad)}
  ROUTE_MEMO={rects:rectsNow,lines:linesNow,shifted:shiftedKeys};
  out.x0=x0;out.y0=y0;out.width=Math.max(x1-x0,m.pad*2);out.height=Math.max(y1-y0,m.pad*2);
 }
 out.frames=frameRects([...out.sites,...out.unassigned],siteGroup,m);
 if(out.custom)for(const f of out.frames){const fx0=Math.min(out.x0,f.x-m.pad),fy0=Math.min(out.y0,f.y-m.pad),fx1=Math.max(out.x0+out.width,f.x+f.w+m.pad),fy1=Math.max(out.y0+out.height,f.y+f.h+m.pad);out.x0=fx0;out.y0=fy0;out.width=fx1-fx0;out.height=fy1-fy0}
 return out;
}

export const GRID=16;
export const snapToGrid=v=>Math.round(v/GRID)*GRID||0;
const HOME_PAD=16;
export const homeOffset=(l,k,w,h)=>{const mid=(view,size)=>{const free=(view-size*k)/2;return free>=0?free:l.custom?0:HOME_PAD};return {x:mid(w,l.width)-l.x0*k,y:mid(h,l.height)-l.y0*k}};
const outside=(at,size,room)=>at<0||at+size>room;
export const serverInView=(l,t,w,h)=>{
 const b=l.servers[0]?.block;
 return !b||l.x0<0||l.y0<0||(!outside(t.x+b.x*t.k,b.w*t.k,w)&&!outside(t.y+b.y*t.k,b.h*t.k,h));
};
export const keepServerInView=(l,t,w,h)=>{
 if(serverInView(l,t,w,h))return t;
 const b=l.servers[0].block;
 return {k:t.k,x:outside(t.x+b.x*t.k,b.w*t.k,w)?w/2-(b.x+b.w/2)*t.k:t.x,y:outside(t.y+b.y*t.k,b.h*t.k,h)?h/2-(b.y+b.h/2)*t.k:t.y};
};
export const clippedIn=(l,t,w,h)=>t.x+l.x0*t.k<-2||t.y+l.y0*t.k<-2||t.x+(l.x0+l.width)*t.k>w+2||t.y+(l.y0+l.height)*t.k>h+2;
