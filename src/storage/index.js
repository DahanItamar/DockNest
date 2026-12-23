import path from 'node:path';
import { createReadStream } from 'node:fs';
import { createHash,randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { config } from '../config.js';
import { db } from '../db.js';
import { open } from '../crypto.js';
import { backupLayout,backupRoot } from '../backup-layout.js';
import * as local from './local.js';
import * as sftp from './sftp.js';
import * as s3 from './s3.js';
import * as rclone from './rclone.js';
import * as folder from './folder.js';
import { settingsOf,loadSecrets } from './rclone-state.js';
import { writeMode,keptError,markDeletesRefused,recordLeftovers,isLeftover } from './write-mode.js';
import { recordObjectLock,settleProtection } from './protection.js';
export { keptByStorage,KEPT_BY_STORAGE,KEPT_UNTIL_RETEST,isLeftover } from './write-mode.js';

export const adapters={sftp,s3,rclone,folder};
const schemes=Object.keys(adapters);
export const remoteModes=schemes;
export const targetPrefix=options=>options.mode+':'+options.id+':';
export const targetMode=row=>row.auth_type==='local'?'folder':row.auth_type==='rclone'?'rclone':row.auth_type==='s3-access-key'?'s3':'sftp';
export const isRemoteFile=file=>schemes.some(scheme=>file.startsWith(scheme+':'));
export function targetOptions(id){
 if(id==='env')return {...config.storage,id:'env'};
 const row=db.prepare('SELECT * FROM storage_targets WHERE id=?').get(id);
 if(!row)throw new Error('Storage destination is missing; restore its connection configuration before accessing its backups');
 if(targetMode(row)==='s3'){
  const settings=JSON.parse(db.prepare('SELECT settings FROM storage_target_settings WHERE target_id=?').get(row.id)?.settings||'null');
  if(!settings)throw new Error('S3 destination settings are missing; reconnect the destination');
  const {accessKeyId,secretAccessKey}=JSON.parse(open(row.credential));
  return {id:row.id,mode:'s3',name:row.name,endpoint:settings.endpoint,region:settings.region,bucket:settings.bucket,pathStyle:Boolean(settings.pathStyle),objectLock:settings.objectLock||null,root:row.root,capacity:null,accessKeyId,secretAccessKey};
 }
 if(targetMode(row)==='folder'){
  const settings=settingsOf(row.id);
  if(!settings?.path)throw new Error('Folder settings are missing; reconnect the destination');
  return {id:row.id,mode:'folder',name:row.name,folder:settings.path,root:row.root,capacity:null,status:row.status};
 }
 if(targetMode(row)==='rclone'){
  const settings=settingsOf(row.id);
  if(!settings?.backend)throw new Error('Cloud drive settings are missing; reconnect the destination');
  return {id:row.id,mode:'rclone',name:row.name,backend:settings.backend,settings,root:row.root,capacity:row.capacity_bytes,status:row.status,secrets:loadSecrets(row.id)};
 }
 const {writeMode:mode,keepsFiles}=writeMode(row.id);
 return {id:row.id,mode:'sftp',name:row.name,host:row.host,port:row.port,username:row.username,hostKey:row.host_key,root:row.root,capacity:row.capacity_bytes,writeMode:mode,keepsFiles,...(row.auth_type==='password'?{password:open(row.credential)}:{privateKey:open(row.credential)})};
}
export function storageKeepsFiles(file){
 if(!isRemoteFile(file))return false;
 try{return Boolean(parseRemote(file).options.keepsFiles);}catch{return false;}
}
export function activeStorage(){
 const selected=db.prepare("SELECT value FROM settings WHERE key='backup_storage_target'").get();
 return selected?targetOptions(selected.value):{...config.storage,id:'env'};
}
export function parseRemote(file){
 const scheme=schemes.find(name=>file.startsWith(name+':'));
 if(!scheme)throw new Error('Expected an SFTP storage path');
 const value=file.slice(scheme.length+1),separator=value.indexOf(':');
 const id=value.startsWith('/')?'env':value.slice(0,separator);
 const options=targetOptions(id),remote=value.startsWith('/')?value:value.slice(separator+1);
 if(options.mode!==scheme)throw new Error('Storage reference does not match its destination type');
 const adapter=adapters[scheme];
 return {adapter,options,value:adapter.resolve(options,remote)};
}
const remoteOf=options=>{const adapter=adapters[options.mode];if(!adapter)throw new Error('Unsupported storage destination type');return adapter;};
export async function checkStorageReadiness(options=activeStorage()){
 if(options.mode==='unconfigured')throw new Error('Storage is not configured');
 if(options.mode==='local')await local.readiness();else await remoteOf(options).readiness(options);
 const capacity=await storageCapacity({options});
 if(capacity.available===null&&!capacity.unbounded)throw new Error('Storage available space could not be verified. Check the connection and filesystem capacity support.');
 if(capacity.available!==null&&capacity.available<1024**3)throw new Error('Insufficient storage capacity');
 return {reachable:true,writeTested:false};
}
export const probeTargetCapacity=options=>sftp.probeCapacity({mode:'sftp',...options});
export const testStorageTarget=options=>remoteOf({mode:'sftp',...options}).test(options);
export function backupDirectory(server,site,options=activeStorage()){
 if(!options||typeof options!=='object')throw new TypeError('backupDirectory needs storage destination options');
 if(options.mode==='unconfigured')throw new Error('Connect a remote storage destination before backing up');
 const folders=backupLayout(server,site);
 return options.mode==='local'?local.backupDirectory(folders):targetPrefix(options)+path.posix.join(backupRoot(options.root),...folders);
}
export function storageJoin(directory,name){
 if(!isRemoteFile(directory))return local.join(directory,name);
 const {options,value}=parseRemote(directory);return targetPrefix(options)+path.posix.join(value,name);
}
export function managerBackupDirectory(targetId,keyId){
 const options=targetOptions(targetId);
 if(!adapters[options.mode])throw new Error('Self Backup requires the selected SFTP destination');
 if(!/^[a-f0-9]{16}$/.test(keyId))throw new Error('Invalid manager key identifier');
 return targetPrefix(options)+path.posix.join(backupRoot(options.root),'docknest-recovery');
}
const route=(method,localMethod=method)=>async(file,...args)=>{
 if(!isRemoteFile(file))return local[localMethod](file,...args);
 const {adapter,options,value}=parseRemote(file);return adapter[method](options,value,...args);
};
export const makeDirectory=route('makeDirectory');
export const statFile=route('statFile');
export const openRead=route('openRead');
export const openWrite=route('openWrite');
export const syncFile=route('syncFile');
const temporaryName=value=>/\.(?:migration-)?partial$/.test(value);
export async function removeFile(file){
 if(!isRemoteFile(file))return local.removeFile(file);
 const {adapter,options,value}=parseRemote(file);
 if(options.keepsFiles){
  await adapter.statFile(options,value);
  if(temporaryName(value))recordLeftovers(options.id,[file]);
  throw keptError();
 }
 try{return await adapter.removeFile(options,value);}
 catch(error){
  if(options.mode!=='sftp'||options.id==='env'||error?.code!==3)throw error;
  markDeletesRefused(options.id);settleProtection(options.id);if(temporaryName(value))recordLeftovers(options.id,[file]);
  throw keptError();
 }
}
export async function removeDirectory(directory){
 if(!isRemoteFile(directory))return local.removeDirectory(directory);
 const {adapter,options,value}=parseRemote(directory);
 if(options.keepsFiles)throw keptError();
 return adapter.removeDirectory(options,value);
}
export async function renameFile(from,to){
 if(!isRemoteFile(from)&&!isRemoteFile(to))return local.renameFile(from,to);
 const a=parseRemote(from),b=parseRemote(to);if(a.options.id!==b.options.id)throw new Error('Cannot publish across storage destinations');
 const published=await a.adapter.renameFile(a.options,a.value,b.value);
 if(a.options.mode==='s3'&&a.options.id!=='env')notePublished(a.options.id,published);
 return published;
}
function notePublished(targetId,published){
 try{recordObjectLock(targetId,published);settleProtection(targetId);}
 catch(error){console.error(`Storage: lock evidence not saved (${error.code??error.name})`);}
}
export async function storedHash(file){const hash=createHash('sha256');for await(const chunk of await openRead(file))hash.update(chunk);return hash.digest('hex');}
export async function publishVerified(file,published,sha256){
 const temporary=isLeftover(published+'.partial')?published+'.'+randomUUID().slice(0,8)+'.partial':published+'.partial';
 let created=false;
 try{
  const output=await openWrite(temporary);output.once('open',()=>{created=true;});
  await pipeline(createReadStream(file),output);await syncFile(temporary);
  if(await storedHash(temporary)!==sha256)throw new Error('Uploaded file checksum mismatch');
  await renameFile(temporary,published);
 }catch(error){if(created)await removeFile(temporary).catch(()=>{});throw error;}
 if(await storedHash(published)!==sha256)throw new Error('Published file checksum mismatch');
}
const mainOnly=' AND id NOT IN (SELECT backup_id FROM backup_main_removed)';
export const copyBytesOn=targetId=>db.prepare("SELECT COALESCE(SUM(b.size),0) AS bytes FROM backup_copies c JOIN backups b ON b.id=c.backup_id WHERE c.target_id=? AND c.status='verified'").get(targetId).bytes;
export function managedBytes(options){
 if(options.mode==='local')return db.prepare("SELECT COALESCE(SUM(size),0) AS bytes FROM backups WHERE "+schemes.map(()=>'path NOT LIKE ?').join(' AND ')+mainOnly).get(...schemes.map(scheme=>scheme+':%')).bytes;
 let bytes=db.prepare('SELECT COALESCE(SUM(size),0) AS bytes FROM backups WHERE path LIKE ?'+mainOnly).get(targetPrefix(options)+'%').bytes+copyBytesOn(options.id);
 bytes+=db.prepare("SELECT COALESCE(SUM(size),0) AS bytes FROM manager_backups WHERE status='completed' AND target_id=?").get(options.id).bytes;
 if(options.id==='env')bytes+=db.prepare('SELECT COALESCE(SUM(size),0) AS bytes FROM backups WHERE path LIKE ?'+mainOnly).get(options.mode+':/%').bytes;
 return bytes;
}
export async function managedRootReachable(options){
 if(options.mode==='local')return local.readiness();
 const adapter=remoteOf(options);
 if(options.mode==='s3')return adapter.readiness(options);
 return adapter.statFolder(options,backupRoot(options.root));
}
export async function storageCapacity({maxAgeMs=0,options=activeStorage()}={}){
 if(options.mode==='unconfigured')return {used:null,total:0,available:null,managedBytes:0,backend:'unconfigured',capacitySource:'none',name:'Connect a storage destination'};
 if(options.mode==='local')return {...await local.capacity(),managedBytes:managedBytes(options)};
 const bytes=managedBytes(options);
 return {...await remoteOf(options).capacity(options,{maxAgeMs,managedBytes:bytes}),managedBytes:bytes};
}
export const capacityViewLimits={timeoutMs:8000};
const problemOf=error=>error?.code==='FOLDER_UNMOUNTED'?'unmounted':error?.code==='FOLDER_OTHER_DISK'?'other_disk':['FOLDER_MISSING','ENOENT','ENOTDIR'].includes(error?.code)?'missing':['FOLDER_NOT_RESPONDING','STORAGE_NOT_RESPONDING'].includes(error?.code)?'not_responding':'unreachable';
function unavailableCapacity(options,problem){
 let bytes=null;try{bytes=managedBytes(options);}catch{}
 return {used:null,total:null,available:null,managedBytes:bytes,backend:options.mode,targetId:options.id,...(options.name?{name:options.name}:{}),capacitySource:'unavailable',estimated:false,unavailable:true,problem};
}
export async function storageCapacityView({maxAgeMs=0}={}){
 let options;
 try{options=activeStorage();}
 catch{
  const row=db.prepare("SELECT t.id,t.name,t.auth_type FROM settings s JOIN storage_targets t ON t.id=s.value WHERE s.key='backup_storage_target'").get();
  return row?unavailableCapacity({id:row.id,mode:targetMode(row),name:row.name},'settings'):{used:null,total:null,available:null,managedBytes:null,backend:'unknown',capacitySource:'unavailable',estimated:false,unavailable:true,problem:'removed',name:'Removed destination'};
 }
 let timer;
 try{
  const capacity=await Promise.race([storageCapacity({maxAgeMs,options}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(new Error('Storage did not respond'),{code:'STORAGE_NOT_RESPONDING'})),capacityViewLimits.timeoutMs);timer.unref?.();})]);
  return capacity.capacitySource==='unavailable'?{...capacity,unavailable:true,problem:'unreachable'}:capacity;
 }catch(error){return unavailableCapacity(options,problemOf(error));}
 finally{clearTimeout(timer);}
}
