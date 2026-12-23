import {edgePath} from './layout.js';
export const MAX_SIDE=8192;
const LABEL_MAX=28;
const NAME_Y=18,CAPTION_Y=36,PAD=24;
const RTL=/[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;
const clip=text=>{const value=String(text??''),cut=value.length>LABEL_MAX?value.slice(0,LABEL_MAX-1)+'…':value;return RTL.test(cut)?'\u2068'+cut+'\u2069':cut};
export const esc=value=>String(value??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
const num=value=>Math.round(value*100)/100;

const BOUNDS_PAD=40,ARROW_GAP=14;

export function exportScope({layout,apps,storageIds,domainIds,rules,group}){
 const sites=layout.sites.filter(n=>apps.has(n.id)),unassigned=layout.unassigned.filter(n=>apps.has(n.id));
 const tree=new Map(layout.domainPaths.map(p=>[p.id,p])),serverOf=p=>{const seen=new Set();while(p&&!p.serverId&&!seen.has(p.id)){seen.add(p.id);p=tree.get(p.parentId)}return p?.serverId},homeOf=p=>serverOf(p)||layout.domains.find(n=>n.id===p.id)?.serverId;
 const chosen=layout.domainPaths.filter(p=>domainIds.has(p.id));
 const serverIds=new Set([...sites.map(n=>n.serverId),...chosen.map(homeOf)]);
 const used=rules.filter(r=>r.sourceKind==='site'&&apps.has(r.sourceId)),alertIds=new Set(used.map(r=>r.channelId));
 const servers=layout.servers.filter(n=>serverIds.has(n.id)),storage=layout.storage.filter(n=>storageIds.has(n.id)),alerts=layout.alerts.filter(n=>alertIds.has(n.id)),domains=layout.domains.filter(n=>domainIds.has(n.id));
 const paths=layout.paths.filter(p=>apps.has(p.id)&&serverIds.has(p.serverId));
 const backupPaths=layout.backupPaths.filter(p=>apps.has(p.id)&&storageIds.has(p.storageId));
 const linkPaths=layout.linkPaths.filter(p=>apps.has(p.a)&&apps.has(p.b));
 const domainPaths=chosen.map(p=>{
  if(p.stub||(p.parentId?domainIds.has(p.parentId):serverIds.has(p.serverId)))return p;
  const node=domains.find(n=>n.id===p.id),server=servers.find(n=>n.id===homeOf(p));
  return node&&server?{...p,parentId:null,serverId:server.id,...edgePath([node.out.x,node.out.y],[server.x,server.y+server.h/2])}:null;
 }).filter(Boolean);
 const rulePaths=layout.bundled?used.map(r=>{
  const from=[...sites,...unassigned].find(n=>n.id===r.sourceId),to=alerts.find(n=>n.id===r.channelId);
  return from&&to?{id:r.id,channelId:to.id,sourceKind:r.sourceKind,sourceId:r.sourceId,...edgePath([from.alertOut.x,from.alertOut.y],[to.in.x-ARROW_GAP,to.in.y])}:null;
 }).filter(Boolean):layout.rulePaths.filter(p=>p.sourceKind==='site'&&apps.has(p.sourceId));
 const frames=(layout.frames||[]).filter(f=>f.id===group);
 const nowhere=layout.nowhere.filter(h=>h.ids.some(id=>domainIds.has(id)));
 const boxes=[...[...servers,...sites,...unassigned,...storage,...alerts,...domains].flatMap(n=>[n,n.block].filter(Boolean)),...frames,...nowhere.map(h=>({x:h.x,y:h.y,w:h.w,h:28}))];
 const points=[...paths,...backupPaths,...linkPaths,...domainPaths,...rulePaths].flatMap(p=>p.points||[]);
 const xs=[...boxes.flatMap(b=>[b.x,b.x+b.w]),...points.map(q=>q[0])],ys=[...boxes.flatMap(b=>[b.y,b.y+b.h]),...points.map(q=>q[1])];
 const x0=xs.length?Math.min(...xs)-BOUNDS_PAD:0,y0=ys.length?Math.min(...ys)-BOUNDS_PAD:0;
 const width=xs.length?Math.max(...xs)+BOUNDS_PAD-x0:0,height=ys.length?Math.max(...ys)+BOUNDS_PAD-y0:0;
 return {...layout,servers,sites,unassigned,storage,alerts,domains,docknest:null,paths,backupPaths,linkPaths,domainPaths,rulePaths,frames,nowhere,x0,y0,width,height};
}

export function mapScene(layout,labels={}){
 const nodes=[];
 const add=(kind,key,rect)=>{
  if(!rect)return;
  const label=labels[key]||{};
  nodes.push({key,kind,x:rect.x,y:rect.y,w:rect.w,h:rect.h,name:clip(label.name??''),caption:clip(label.caption??'')});
 };
 for(const node of layout.servers)add('server','server:'+node.id,node);
 for(const node of [...layout.sites,...layout.unassigned])add('site','site:'+node.id,node);
 for(const node of layout.storage)add('storage','storage:'+node.id,node);
 for(const node of layout.alerts)add('alert','alert:'+node.id,node);
 for(const node of layout.domains)add('domain','domain:'+node.id,node);
 if(layout.docknest)add('docknest','docknest:root',layout.docknest);
 const entries=[...layout.servers,...layout.sites,...layout.unassigned,...layout.storage,...layout.alerts].map(node=>node.in).filter(Boolean);
 const reach=path=>{
  const end=path.points?.at(-1),to=end&&entries.find(q=>Math.abs(q.x-end[0]-ARROW_GAP)<0.5&&Math.abs(q.y-end[1])<0.5);
  return to?path.d+' L'+to.x+' '+to.y:path.d;
 };
 const lines=[
  ...layout.paths.map(path=>({kind:'wire',d:reach(path)})),
  ...layout.backupPaths.map(path=>({kind:'backup',d:reach(path)})),
  ...layout.linkPaths.map(path=>({kind:'link',d:path.d})),
  ...layout.domainPaths.map(path=>({kind:path.stub?'stub':'domain',d:reach(path)})),
  ...layout.rulePaths.map(path=>({kind:'rule',d:reach(path)})),
 ];
 const frames=(layout.frames||[]).map(f=>({x:f.x,y:f.y,w:f.w,h:f.h,name:clip(f.name),caption:f.count+(f.count===1?' app':' apps')}));
 const titles=layout.nowhere.map(head=>({text:clip(head.title),x:head.x+head.w/2,y:head.y+14}));
 return {x:num(layout.x0),y:num(layout.y0),width:num(layout.width),height:num(layout.height),nodes,lines,titles,frames};
}

export const LINE_STYLE={
 wire:{color:'line',width:2,dash:''},
 backup:{color:'line',width:2,dash:''},
 link:{color:'muted',width:1.75,dash:'5 4'},
 domain:{color:'line',width:2,dash:''},
 stub:{color:'muted',width:2,dash:'4 4'},
 rule:{color:'accent',width:2,dash:''},
};

const dataUrl=svg=>'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
export const ICON_SIZE={server:44,site:32,storage:44,alert:32,domain:24,docknest:32};

export function renderSvg(scene,colors,icons={}){
 const {x,y,width,height}=scene;
 const out=[`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${num(x-PAD)} ${num(y-PAD)} ${num(width+2*PAD)} ${num(height+2*PAD)}" width="${num(width+2*PAD)}" height="${num(height+2*PAD)}" font-family="${esc(colors.font)}">`];
 out.push(`<rect x="${num(x-PAD)}" y="${num(y-PAD)}" width="${num(width+2*PAD)}" height="${num(height+2*PAD)}" fill="${esc(colors.background)}"/>`);
 for(const line of scene.lines){
  const style=LINE_STYLE[line.kind];
  out.push(`<path d="${esc(line.d)}" fill="none" stroke="${esc(colors[style.color])}" stroke-width="${style.width}"${style.dash?` stroke-dasharray="${style.dash}"`:''} stroke-linecap="round"/>`);
 }
 for(const frame of scene.frames){
  out.push(`<g><title>${esc(frame.name)}</title><rect x="${num(frame.x)}" y="${num(frame.y)}" width="${num(frame.w)}" height="${num(frame.h)}" rx="8" fill="none" stroke="${esc(colors.accent)}" stroke-width="1.5" stroke-dasharray="6 4"/>`);
  out.push(`<text x="${num(frame.x+10)}" y="${num(frame.y+19)}" font-size="12" font-weight="600" fill="${esc(colors.text)}">${esc(frame.name)}</text><text x="${num(frame.x+frame.w-10)}" y="${num(frame.y+19)}" text-anchor="end" font-size="12" fill="${esc(colors.muted)}">${esc(frame.caption)}</text></g>`);
 }
 for(const title of scene.titles)out.push(`<text x="${num(title.x)}" y="${num(title.y)}" text-anchor="middle" font-size="12" fill="${esc(colors.muted)}">${esc(title.text)}</text>`);
 for(const node of scene.nodes){
  out.push(`<g><title>${esc(node.name)}</title><rect x="${num(node.x)}" y="${num(node.y)}" width="${num(node.w)}" height="${num(node.h)}" rx="8" fill="${esc(colors.node)}" stroke="${esc(colors.border)}" stroke-width="1"/>`);
  const icon=icons[node.key],size=ICON_SIZE[node.kind]||32;
  if(icon)out.push(`<image href="${esc(icon)}" x="${num(node.x+(node.w-size)/2)}" y="${num(node.y+(node.h-size)/2)}" width="${size}" height="${size}"/>`);
  const cx=num(node.x+node.w/2);
  out.push(`<text x="${cx}" y="${num(node.y+node.h+NAME_Y)}" text-anchor="middle" font-size="14" font-weight="600" fill="${esc(colors.text)}">${esc(node.name)}</text>`);
  if(node.caption)out.push(`<text x="${cx}" y="${num(node.y+node.h+CAPTION_Y)}" text-anchor="middle" font-size="12" fill="${esc(colors.muted)}">${esc(node.caption)}</text>`);
  out.push('</g>');
 }
 out.push('</svg>');
 return out.join('\n');
}

export function pngSize(scene,limit=MAX_SIDE){
 const width=scene.width+2*PAD,height=scene.height+2*PAD,scale=Math.min(2,limit/width,limit/height);
 return {scale,width:Math.max(1,Math.floor(width*scale)),height:Math.max(1,Math.floor(height*scale))};
}

const load=url=>new Promise(resolve=>{const image=new Image();image.onload=()=>resolve(image);image.onerror=()=>resolve(null);image.src=url});

export async function renderPng(scene,colors,icons={}){
 const {scale,width,height}=pngSize(scene),canvas=document.createElement('canvas');
 canvas.width=width;canvas.height=height;
 const ctx=canvas.getContext('2d');
 ctx.scale(scale,scale);ctx.translate(PAD-scene.x,PAD-scene.y);
 ctx.fillStyle=colors.background;ctx.fillRect(scene.x-PAD,scene.y-PAD,scene.width+2*PAD,scene.height+2*PAD);
 ctx.lineCap='round';
 for(const line of scene.lines){
  const style=LINE_STYLE[line.kind];
  ctx.strokeStyle=colors[style.color];ctx.lineWidth=style.width;ctx.setLineDash(style.dash?style.dash.split(' ').map(Number):[]);
  ctx.stroke(new Path2D(line.d));
 }
 ctx.setLineDash([]);
 for(const frame of scene.frames){
  ctx.beginPath();ctx.roundRect(frame.x,frame.y,frame.w,frame.h,8);ctx.strokeStyle=colors.accent;ctx.lineWidth=1.5;ctx.setLineDash([6,4]);ctx.stroke();ctx.setLineDash([]);
  ctx.textAlign='left';ctx.fillStyle=colors.text;ctx.font='600 12px '+colors.font;ctx.fillText(frame.name,frame.x+10,frame.y+19);
  ctx.textAlign='right';ctx.fillStyle=colors.muted;ctx.font='12px '+colors.font;ctx.fillText(frame.caption,frame.x+frame.w-10,frame.y+19);
 }
 ctx.textAlign='center';
 for(const title of scene.titles){ctx.fillStyle=colors.muted;ctx.font='12px '+colors.font;ctx.fillText(title.text,title.x,title.y)}
 const images=Object.fromEntries(await Promise.all(Object.entries(icons).map(async([key,url])=>[key,await load(url)])));
 for(const node of scene.nodes){
  ctx.beginPath();ctx.roundRect(node.x,node.y,node.w,node.h,8);
  ctx.fillStyle=colors.node;ctx.fill();ctx.strokeStyle=colors.border;ctx.lineWidth=1;ctx.stroke();
  const image=images[node.key],size=ICON_SIZE[node.kind]||32;
  if(image)ctx.drawImage(image,node.x+(node.w-size)/2,node.y+(node.h-size)/2,size,size);
  const cx=node.x+node.w/2;
  ctx.fillStyle=colors.text;ctx.font='600 14px '+colors.font;ctx.fillText(node.name,cx,node.y+node.h+NAME_Y);
  if(node.caption){ctx.fillStyle=colors.muted;ctx.font='12px '+colors.font;ctx.fillText(node.caption,cx,node.y+node.h+CAPTION_Y)}
 }
 return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('The image could not be made.')),'image/png'));
}

export function readColors(element){
 const style=getComputedStyle(element),get=name=>style.getPropertyValue(name).trim();
 return {background:get('--surface-muted')||'#ffffff',node:get('--surface')||'#ffffff',border:get('--border-subtle')||'#cccccc',text:get('--heading')||'#111111',muted:get('--text-muted')||'#666666',line:get('--dn-map-path-idle')||'#999999',accent:get('--accent')||'#0b7a6b',font:style.fontFamily||'sans-serif'};
}

export function iconUrl(node,color){
 const source=[...node?.querySelectorAll?.('svg')||[]].find(svg=>!svg.closest('button'));
 if(!source)return null;
 const copy=source.cloneNode(true);
 copy.setAttribute('width','48');copy.setAttribute('height','48');
 return dataUrl(new XMLSerializer().serializeToString(copy).replace(/currentColor/g,color));
}

export const fileName=(extension,date=new Date())=>'docknest-map-'+date.toISOString().slice(0,10)+'.'+extension;

export function download(blob,name){
 const url=URL.createObjectURL(blob),link=document.createElement('a');
 link.href=url;link.download=name;document.body.appendChild(link);link.click();link.remove();
 setTimeout(()=>URL.revokeObjectURL(url),1000);
}
