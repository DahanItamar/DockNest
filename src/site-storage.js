import path from 'node:path';
import { realpath } from 'node:fs/promises';
import { db,audit,transaction } from './db.js';
import { config } from './config.js';
import { activeStorage,targetOptions,targetMode,targetPrefix } from './storage.js';
import { backupRoot,backupLayout } from './backup-layout.js';

export const MAX_COPIES=3,MIN_RETENTION=1,MAX_RETENTION=365;
const fail=(status,code,message,names)=>Object.assign(new Error(message),{status,code,...(names?{names}:{})});
const envConfigured=()=>config.storage.mode!=='unconfigured';
export function targetSummary(targetId){
 if(targetId==='env')return envConfigured()?{id:'env',name:config.storage.mode==='local'?'Local disk':'Configured storage',mode:config.storage.mode}:null;
 const row=db.prepare('SELECT id,name,auth_type FROM storage_targets WHERE id=?').get(String(targetId??''));
 return row?{id:row.id,name:row.name,mode:targetMode(row)}:null;
}
export const defaultTargetId=()=>db.prepare("SELECT value FROM settings WHERE key='backup_storage_target'").get()?.value??'env';
export const defaultSummary=()=>targetSummary(defaultTargetId());
export const siteMainTargetId=siteId=>db.prepare('SELECT main_target_id FROM site_storage WHERE site_id=?').get(siteId)?.main_target_id??null;
export const effectiveMainTargetId=siteId=>siteMainTargetId(siteId)??defaultTargetId();
export const siteCopyTargets=siteId=>db.prepare('SELECT target_id,retention,created_at FROM site_storage_copies WHERE site_id=? ORDER BY rowid').all(siteId);
export function siteMainStorage(siteId){
 const chosen=siteMainTargetId(siteId);
 if(chosen===null)return activeStorage();
 if(!targetSummary(chosen))throw fail(409,'destination_missing','The main destination chosen for this app was removed. Choose another main destination in the app storage settings.');
 return targetOptions(chosen);
}
export function targetIdOfPath(file){
 const match=/^(sftp|s3|rclone|folder):([^:/]*):/.exec(String(file??''));
 return match&&match[2]!==''?match[2]:'env';
}
function endpointKey(value,bucket){
 const text=String(value||'').trim().toLowerCase();
 let url;try{url=new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(text)?text:'https://'+text);}catch{return text.replace(/\/+$/,'');}
 const named=url.hostname.startsWith(bucket+'.')?url.hostname.slice(bucket.length+1):url.hostname,aws=/^s3[.-](?:[a-z0-9-]+\.)*amazonaws\.com(\.cn)?$/.exec(named);
 const host=aws?'s3.amazonaws.com'+(aws[1]??''):named;
 const port=url.port&&!['80','443'].includes(url.port)?':'+url.port:'';
 return host+port+url.pathname.replace(/\/+$/,'');
}
const targetSettings=targetId=>{try{return JSON.parse(db.prepare('SELECT settings FROM storage_target_settings WHERE target_id=?').get(targetId)?.settings||'{}');}catch{return {};}};
const diskPath=value=>path.resolve(String(value)).replace(/\\/g,'/').replace(/\/+$/,'').toLowerCase()||'/';
const underFolder=(folder,value)=>path.join(String(folder),...String(value||'/').split('/').filter(Boolean));
function diskFolderOf(targetId){
 if(targetId==='env')return config.storage.mode==='local'?config.backupDir:null;
 const row=db.prepare('SELECT auth_type FROM storage_targets WHERE id=?').get(targetId);
 if(!row||targetMode(row)!=='folder')return null;
 return targetSettings(targetId).path||null;
}
const diskTargets=()=>[...(config.storage.mode==='local'?['env']:[]),...db.prepare("SELECT id FROM storage_targets WHERE auth_type='local' ORDER BY created_at,id").all().map(row=>row.id)];
export function diskAliases(targetId,value){
 const folder=targetId==='env'?null:diskFolderOf(targetId);if(!folder)return [];
 const file=path.resolve(underFolder(folder,value)),key=diskPath(file),slashed=file.replace(/\\/g,'/');
 return diskTargets().flatMap(other=>{
  const base=diskFolderOf(other),root=base&&diskPath(base);
  if(!root||!(root==='/'||key.startsWith(root+'/')))return [];
  const rest=(slashed.length===key.length?slashed:key).slice(root==='/'?0:root.length).split('/').filter(Boolean);
  return other==='env'?[path.join(base,...rest)]:[`folder:${other}:/${rest.join('/')}`];
 });
}
export function locationOf(targetId){
 if(targetId==='env'){
  if(config.storage.mode==='local')return {kind:'disk',place:'',root:diskPath(config.backupDir)};
  return {kind:'sftp',place:`${config.storage.host.toLowerCase()}:${config.storage.port}`,root:config.storage.root.replace(/\/+$/,'')||'/'};
 }
 const row=db.prepare('SELECT * FROM storage_targets WHERE id=?').get(targetId);if(!row)return null;
 if(targetMode(row)==='s3'){
  const settings=targetSettings(row.id);
  const bucket=String(settings.bucket||row.username).toLowerCase();
  return {kind:'s3',place:`${endpointKey(settings.endpoint,bucket)}|${bucket}`,root:rootKey(row.root)};
 }
 if(targetMode(row)==='folder'){
  const settings=targetSettings(row.id);
  return settings.path?{kind:'disk',place:'',root:diskPath(underFolder(settings.path,row.root))}:{kind:'disk',place:row.id,root:'/'};
 }
 if(targetMode(row)==='rclone'){
  const settings=targetSettings(row.id);
  return {kind:'rclone',place:`${settings.backend}|${String(settings.account||settings.endpoint||settings.host||row.id).toLowerCase()}|${String(settings.share||'').toLowerCase()}|${settings.driveId||''}`,root:(row.root||'/').replace(/\/+$/,'')||'/'};
 }
 return {kind:'sftp',place:`${row.host.toLowerCase()}:${row.port}`,root:row.root.replace(/\/+$/,'')||'/'};
}
const rootKey=value=>path.posix.normalize('/'+String(value||'/')).replace(/\/+$/,'')||'/';
const nested=(a,b)=>a==='/'||b==='/'||a===b||a.startsWith(b+'/')||b.startsWith(a+'/');
export function sameLocation(first,second){
 if(first===second)return true;
 const a=locationOf(first),b=locationOf(second);
 return Boolean(a&&b&&a.kind===b.kind&&a.place===b.place&&nested(a.root,b.root));
}
export async function folderSpots(folder,root){
 const wanted=underFolder(folder,root);
 return [...new Set([diskPath(wanted),diskPath(await realpath(wanted).catch(()=>wanted))])];
}
export function overlappingFolder(spots){
 for(const targetId of diskTargets()){
  const used=locationOf(targetId);
  if(used?.kind==='disk'&&used.place===''&&spots.some(spot=>nested(spot,used.root)))return targetSummary(targetId);
 }
 return null;
}
export function copyPathFor(targetId,server,site,mainPath){
 const summary=targetSummary(targetId);if(!summary||!['sftp','s3','rclone','folder'].includes(summary.mode))throw fail(409,'unknown_destination','Copy destinations must be connected SFTP, S3, cloud drive or folder destinations.');
 const root=targetId==='env'?config.storage.root:db.prepare('SELECT root FROM storage_targets WHERE id=?').get(targetId).root;
 const filename=String(mainPath).split(/[\\/]/).pop();
 return targetPrefix({mode:summary.mode,id:targetId})+path.posix.join(backupRoot(root),...backupLayout(server,site),filename);
}
const policyRetention=siteId=>db.prepare('SELECT retention FROM policies WHERE site_id=?').get(siteId)?.retention||7;
export const effectiveRetention=(siteId,retention)=>retention??policyRetention(siteId);

export function copyMissing(siteId){
 const targets=siteCopyTargets(siteId);if(!targets.length)return false;
 const newest=db.prepare('SELECT id FROM backups WHERE site_id=? AND verified=1 ORDER BY captured_at DESC,id DESC LIMIT 1').get(siteId);if(!newest)return false;
 for(const {target_id:targetId} of targets){
  const copy=db.prepare('SELECT status,attempts FROM backup_copies WHERE backup_id=? AND target_id=?').get(newest.id,targetId);
  if(copy?.status==='verified')continue;
  if(copy&&['pending','copying'].includes(copy.status)&&copy.attempts===0)continue;
  return true;
 }
 return false;
}
const summaryOrRemoved=targetId=>targetSummary(targetId)??{id:targetId,name:'Removed destination',mode:null};
export function siteStorageView(siteId){
 const chosen=siteMainTargetId(siteId),effectiveId=chosen??defaultTargetId();
 return {siteId,main:{targetId:chosen,effective:summaryOrRemoved(effectiveId)},default:defaultSummary(),
  copies:siteCopyTargets(siteId).map(row=>{const summary=summaryOrRemoved(row.target_id);return {targetId:row.target_id,name:summary.name,mode:summary.mode,retention:row.retention,effectiveRetention:effectiveRetention(siteId,row.retention)};}),
  maxCopies:MAX_COPIES,copyMissing:copyMissing(siteId)};
}
export const siteStorageSummary=siteId=>({mainTargetId:siteMainTargetId(siteId),copyTargetIds:siteCopyTargets(siteId).map(row=>row.target_id),copyMissing:copyMissing(siteId)});

const nameOf=targetId=>targetSummary(targetId)?.name??'Removed destination';
const remoteTarget=targetId=>{const summary=targetSummary(targetId);return summary&&['sftp','s3','rclone','folder'].includes(summary.mode)?summary:null;};
export function updateSiteStorage(siteId,body,actor){
 if(!body||typeof body!=='object'||Array.isArray(body))throw fail(400,'invalid_request','Send mainTargetId and copies.');
 const mainTargetId=body.mainTargetId===undefined?null:body.mainTargetId;
 if(mainTargetId!==null&&(typeof mainTargetId!=='string'||!targetSummary(mainTargetId)))throw fail(400,'unknown_destination','The chosen main destination does not exist.');
 if(mainTargetId!==null&&mainTargetId!=='env'&&!remoteTarget(mainTargetId))throw fail(400,'unknown_destination','The chosen main destination does not exist.');
 const copies=body.copies===undefined?[]:body.copies;
 if(!Array.isArray(copies))throw fail(400,'invalid_request','copies must be a list.');
 if(copies.length>MAX_COPIES)throw fail(400,'too_many_copies',`An app can keep at most ${MAX_COPIES} extra copies.`);
 const effectiveMain=mainTargetId??defaultTargetId(),seen=[];
 for(const copy of copies){
  if(!copy||typeof copy!=='object'||typeof copy.targetId!=='string'||!remoteTarget(copy.targetId))throw fail(400,'unknown_destination','A copy destination does not exist.');
  const retention=copy.retention===undefined?null:copy.retention;
  if(retention!==null&&!(Number.isInteger(retention)&&retention>=MIN_RETENTION&&retention<=MAX_RETENTION))throw fail(400,'invalid_retention',`Keep between ${MIN_RETENTION} and ${MAX_RETENTION} copies, or use the app's count.`);
  if(copy.targetId===effectiveMain)throw fail(400,'copy_equals_main','A copy must go to a different destination than the main one.');
  if(sameLocation(copy.targetId,effectiveMain)){const names={copyName:nameOf(copy.targetId),mainName:nameOf(effectiveMain)};throw fail(400,'copy_equals_main',`"${names.copyName}" and the main destination "${names.mainName}" use the same folder. Remove the copy on "${names.copyName}" from this app, or choose a destination on another folder.`,names);}
  const twin=seen.find(other=>sameLocation(other,copy.targetId));
  if(twin===copy.targetId)throw fail(400,'duplicate_copy','Each copy needs its own destination.');
  if(twin){const names={copyName:nameOf(copy.targetId),otherName:nameOf(twin)};throw fail(400,'duplicate_copy',`"${names.otherName}" and "${names.copyName}" use the same folder. Keep only one of them as a copy, or choose a destination on another folder.`,names);}
  seen.push(copy.targetId);
 }
 const at=new Date().toISOString();
 transaction(()=>{
  if(!db.prepare('SELECT 1 FROM sites WHERE id=?').get(siteId))throw fail(404,'not_found','App not found.');
  db.prepare('INSERT INTO site_storage(site_id,main_target_id,updated_at) VALUES(?,?,?) ON CONFLICT(site_id) DO UPDATE SET main_target_id=excluded.main_target_id,updated_at=excluded.updated_at').run(siteId,mainTargetId,at);
  const previous=new Map(siteCopyTargets(siteId).map(row=>[row.target_id,row]));
  db.prepare('DELETE FROM site_storage_copies WHERE site_id=?').run(siteId);
  for(const copy of copies)db.prepare('INSERT INTO site_storage_copies(site_id,target_id,retention,created_at) VALUES(?,?,?,?)').run(siteId,copy.targetId,copy.retention??null,previous.get(copy.targetId)?.created_at??at);
  const listed=new Set(copies.map(copy=>copy.targetId));
  for(const targetId of previous.keys())if(!listed.has(targetId))db.prepare("UPDATE backup_copies SET delete_state=CASE WHEN delete_state='deferred' THEN delete_state ELSE 'pending' END,next_attempt_at=NULL,delete_problem=NULL,delete_retry_at=NULL,updated_at=? WHERE target_id=? AND status IN ('pending','failed','gave_up') AND backup_id IN (SELECT id FROM backups WHERE site_id=?)").run(at,targetId,siteId);
  audit(actor,'site.storage_update',siteId,{mainTargetId,copies:copies.map(copy=>({targetId:copy.targetId,retention:copy.retention??null}))});
 });
 return siteStorageView(siteId);
}
