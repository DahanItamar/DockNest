import { Router } from 'express';
import { z } from 'zod';
import { db, id, audit, transaction } from './db.js';
import { seal } from './crypto.js';
import { requireAdmin, requireRecentAuth, rateLimit } from './auth.js';
import { testStorageTarget, probeTargetCapacity, targetOptions, targetMode, targetPrefix, managedBytes, parseRemote, statFile } from './storage.js';
import { planLimit, limitView, markLimitsDirty, MIN_LIMIT_BYTES } from './storage-limit.js';
import { protectionOf, recordBucketLock, recordObjectLock, newestStored, settleProtection } from './storage/protection.js';
import { writeMode, recordWriteMode, markUnverified, releaseKept, keptSummary, holdsFiles, leftovers, recordLeftovers, forgetLeftovers } from './storage/write-mode.js';
import { destinationUsage, destinationInUse, requestDestinationCopyDeletion } from './backup-copies.js';
import { lastTestFailedAt, startTest, recordTest, clearTestFailed } from './storage/test-result.js';
import { isLoopback } from './storage/s3-client.js';
import { backupRoot } from './backup-layout.js';
import { fetchRootFolderId } from './storage/drive-root.js';
import { fetchAccount } from './storage/account-info.js';
import { loadSecrets, saveSettings, settingsOf } from './storage/rclone-state.js';
import { rcloneRoutes, rcloneView, folderView } from './storage-rclone-routes.js';
import { folderState, confirmFolder } from './storage/folder.js';
import { forgetLostFiles } from './artifact-journal.js';
import { defaultTargetId } from './site-storage.js';
import { trimTrailing } from '../shared/trim.js';

export const storageTargets=Router();
storageTargets.use(requireAdmin);
storageTargets.use(rcloneRoutes);
const connection=z.object({
 name:z.string().trim().min(1).max(100),host:z.string().regex(/^[a-zA-Z0-9_.:-]{1,253}$/),port:z.number().int().min(1).max(65535).default(23),username:z.string().regex(/^[a-zA-Z0-9_.-]{1,100}$/),
 hostKey:z.string().regex(/^(?:[a-fA-F0-9]{64}|SHA256:[A-Za-z0-9+/]{43}=?)$/),
 authType:z.enum(['password','ssh-key']),password:z.string().min(1).max(4096).optional(),privateKey:z.string().min(50).max(30000).optional(),
 root:z.string().regex(/^\/[a-zA-Z0-9_./-]+$/).refine(value=>value!=='/'&&!value.split('/').includes('..'),'Use a dedicated absolute storage directory.'),
}),needsCredential=(value,ctx)=>{if(value.authType==='password'&&!value.password)ctx.addIssue({code:'custom',message:'Enter the storage password.',path:['password']});if(value.authType==='ssh-key'&&!value.privateKey)ctx.addIssue({code:'custom',message:'Enter the SSH private key.',path:['privateKey']});};
const DEFAULT_CAPACITY=1000000000000;
const schema=connection.extend({capacityBytes:z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional()}).superRefine(needsCredential),probeSchema=connection.omit({name:true}).superRefine(needsCredential);
const endpoint=z.string().trim().max(512).transform((value,ctx)=>{
 let url;try{url=new URL(value);}catch{ctx.addIssue({code:'custom',message:'Enter the S3 endpoint as a URL, for example https://s3.eu-central-1.amazonaws.com.'});return z.NEVER;}
 if(!(url.protocol==='https:'||(url.protocol==='http:'&&isLoopback(url.hostname)))||url.username||url.password||url.search||url.hash){ctx.addIssue({code:'custom',message:'Use an HTTPS endpoint without credentials, query or fragment.'});return z.NEVER;}
 return url.origin+url.pathname.replace(/\/+$/,'');
});
const s3Schema=z.object({
 name:z.string().trim().min(1).max(100),endpoint,region:z.string().trim().regex(/^[a-z0-9-]{1,40}$/,'Enter the bucket region, for example us-east-1 (auto for Cloudflare R2).'),
 bucket:z.string().trim().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/,'Enter a valid bucket name.'),
 prefix:z.string().trim().max(200).default('').transform(value=>value.replace(/^\/+|\/+$/g,'')).refine(value=>/^[a-zA-Z0-9_.\/-]*$/.test(value)&&!value.split('/').some(part=>part==='..'||part==='.'||(value&&!part)),'Use a simple folder prefix such as docknest or team/docknest.'),
 pathStyle:z.boolean().default(false),
 accessKeyId:z.string().trim().regex(/^[A-Za-z0-9+/=_.-]{1,128}$/,'Enter the access key ID.'),secretAccessKey:z.string().min(1).max(256),
 objectLock:z.object({mode:z.enum(['GOVERNANCE','COMPLIANCE']),days:z.number().int().min(1).max(36500)}).nullable().default(null),
});
function safe(row){return {...view(row),lastTestFailedAt:lastTestFailedAt(row.id),limit:limitView(row.id)};}
function view(row){
 const {credential,...rest}=row,mode=targetMode(row);
 const used=managedBytes({mode,id:row.id}),protection=protectionOf(row);
 if(mode==='rclone')return {...rcloneView(row,used),protection};
 if(mode==='folder')return {...folderView(row,used),protection};
 if(mode==='s3'){
  const settings=JSON.parse(db.prepare('SELECT settings FROM storage_target_settings WHERE target_id=?').get(row.id)?.settings||'{}');
  return {id:row.id,name:row.name,kind:'s3',status:row.status,created_at:row.created_at,last_tested_at:row.last_tested_at,endpoint:settings.endpoint,region:settings.region,bucket:settings.bucket,pathStyle:Boolean(settings.pathStyle),objectLock:settings.objectLock||null,root:row.root,hasCredential:Boolean(credential),trackedBytes:used,protection};
 }
 const write=writeMode(row.id);
 return {...rest,kind:'sftp',hasCredential:Boolean(credential),trackedBytes:used,writeMode:write.writeMode,writeModeCheckedAt:write.checkedAt,deletesRefusedAt:write.deletesRefusedAt,writeModeUnverifiedAt:write.unverifiedAt,unprotectedBefore:write.unprotectedBefore,keptByStorage:keptSummary(row.id,targetPrefix({mode,id:row.id})),protection};
}
const probeRefs=(targetId,files=[])=>files.map(file=>targetPrefix({mode:'sftp',id:targetId})+file);
const cleaning=new Set();
async function settleWriteMode(targetId,result,actor){
 if(targetMode(db.prepare('SELECT auth_type FROM storage_targets WHERE id=?').get(targetId)??{})!=='sftp'||!result?.writeMode)return;
 recordLeftovers(targetId,probeRefs(targetId,result.probeLeftovers));
 const prefix=targetPrefix({mode:'sftp',id:targetId}),previous=recordWriteMode(targetId,result.writeMode,actor,undefined,{holdsFiles:holdsFiles(targetId,prefix)});
 if(result.writeMode==='append-only'&&previous.writeMode!=='append-only'&&writeMode(targetId).unprotectedBefore)result.olderFilesWritable=true;
 if(result.writeMode!=='normal')return;
 const released=previous.keepsFiles?releaseKept(targetId,prefix):{};
 if(released.backups||released.copies)audit(actor,'storage.kept_released',targetId,released);
 if(cleaning.has(targetId))return;
 cleaning.add(targetId);
 const gone=[];
 try{
  for(const item of leftovers(targetId)){try{const {adapter,options,value}=parseRemote(item.path);await adapter.removeFile(options,value,'answerMs');gone.push(item.path);}catch(error){if(error?.code===2)gone.push(item.path);else if(error?.code==='ECONNRESET'||error?.errorClass)break;}}
  if(gone.length)forgetLeftovers(gone);
 }finally{cleaning.delete(targetId);}
}
function recordFailedProbe(targetId,error,actor,test){
 if(!db.prepare('SELECT 1 FROM storage_targets WHERE id=?').get(targetId))return;
 recordTest(targetId,test,true);
 if(error?.probeLeftovers?.length)recordLeftovers(targetId,probeRefs(targetId,error.probeLeftovers));
 if(error?.writeMode==='broken')markUnverified(targetId,actor);
}
async function settleLock(targetId,result){
 if(targetMode(db.prepare('SELECT auth_type FROM storage_targets WHERE id=?').get(targetId)??{})!=='s3')return;
 recordBucketLock(targetId,result?.bucketLock);
 const newest=newestStored(targetId,targetPrefix({mode:'s3',id:targetId}));
 if(newest)recordObjectLock(targetId,await statFile(newest).catch(()=>null));
}
export async function testSaved(targetId,actor){
 const test=startTest();
 try{const result=await testStorageTarget(targetOptions(targetId));await settleWriteMode(targetId,result,actor);await settleLock(targetId,result);settleProtection(targetId);recordTest(targetId,test,false);return result;}
 catch(error){recordFailedProbe(targetId,error,actor,test);if(error?.bucketLock)recordBucketLock(targetId,error.bucketLock);settleProtection(targetId);throw error;}
}
const testView=result=>{const {probeLeftovers,bucketLock,...rest}=result;return {...rest,...(probeLeftovers?.length?{probeLeftovers:probeLeftovers.length}:{})};};
storageTargets.get('/',async(_req,res)=>{
 const targets=db.prepare('SELECT * FROM storage_targets ORDER BY created_at').all().map(safe);
 await Promise.all(targets.filter(target=>target.kind==='local').map(async target=>{target.folderState=await folderState({id:target.id,folder:target.path,root:target.root});}));
 res.json({targets,activeTargetId:defaultTargetId()});
});
storageTargets.get('/:id/tree',(req,res)=>{
 const target=db.prepare('SELECT id,root,auth_type FROM storage_targets WHERE id=?').get(req.params.id);
 if(!target)return res.status(404).json({error:'Storage destination not found.'});
 const prefix=targetPrefix({mode:targetMode(target),id:target.id});
 const rows=db.prepare(`SELECT b.id,b.captured_at,b.size,b.pinned,b.verified,b.path,s.id AS site_id,s.name AS site_name,v.id AS server_id,v.name AS server_name,l.backup_kind,l.chain_position
 FROM backups b JOIN sites s ON s.id=b.site_id JOIN servers v ON v.id=s.server_id LEFT JOIN backup_chain_links l ON l.backup_id=b.id
 WHERE b.path LIKE ? AND b.id NOT IN (SELECT backup_id FROM backup_main_removed) ORDER BY b.captured_at DESC LIMIT 1001`).all(prefix+'%');
 const limited=rows.length>1000;if(limited)rows.pop();
 const servers=new Map();
 for(const row of rows){
  if(!servers.has(row.server_id))servers.set(row.server_id,{id:row.server_id,name:row.server_name,sites:new Map()});
  const server=servers.get(row.server_id);
  if(!server.sites.has(row.site_id))server.sites.set(row.site_id,{id:row.site_id,name:row.site_name,days:new Map()});
  const site=server.sites.get(row.site_id),day=row.captured_at.slice(0,10);
  if(!site.days.has(day))site.days.set(day,{date:day,backups:[]});
  const root=prefix+target.root+'/';
  site.days.get(day).backups.push({id:row.id,capturedAt:row.captured_at,size:row.size,pinned:Boolean(row.pinned),verified:Boolean(row.verified),backupKind:row.backup_kind||'full',chainPosition:row.chain_position??null,filename:row.path.slice(row.path.lastIndexOf('/')+1),relativePath:row.path.startsWith(root)?row.path.slice(root.length):null});
 }
 const latest=db.prepare("SELECT id FROM manager_backups WHERE status='completed' ORDER BY rowid DESC LIMIT 1").get();
 const kits=db.prepare("SELECT id,created_at,size,path FROM manager_backups WHERE status='completed' AND target_id=? AND path IS NOT NULL ORDER BY rowid DESC LIMIT 1001").all(target.id);
 const recoveryLimited=kits.length>1000;if(recoveryLimited)kits.pop();
 const root=prefix+target.root+'/';
 const recovery={folder:'docknest-recovery',limited:recoveryLimited,files:kits.map(row=>({id:row.id,createdAt:row.created_at,size:row.size,filename:row.path.slice(row.path.lastIndexOf('/')+1),relativePath:row.path.startsWith(root)?row.path.slice(root.length):null,downloadable:row.id===latest?.id}))};
 res.json({root:target.root,managedRoot:backupRoot(target.root),limited,recovery,servers:[...servers.values()].map(server=>({...server,sites:[...server.sites.values()].map(site=>({...site,days:[...site.days.values()]}))}))});
});
storageTargets.post('/capacity',rateLimit('storage-probe',30),async(req,res)=>{
 const data=probeSchema.parse(req.body),hostKey=data.hostKey.startsWith('SHA256:')?Buffer.from(data.hostKey.slice(7),'base64').toString('hex'):data.hostKey.toLowerCase();
 const total=await probeTargetCapacity({host:data.host,port:data.port,username:data.username,hostKey,root:trimTrailing(data.root,'/'),...(data.authType==='password'?{password:data.password}:{privateKey:data.privateKey})});
 res.json({capacityBytes:Number.isSafeInteger(total)&&total>0?total:null});
});
storageTargets.post('/connect',rateLimit('storage-connect',10),async(req,res)=>{
 const data=schema.parse(req.body),targetId=id(),hostKey=data.hostKey.startsWith('SHA256:')?Buffer.from(data.hostKey.slice(7),'base64').toString('hex'):data.hostKey.toLowerCase();
 const root=trimTrailing(data.root,'/');
 const options={host:data.host,port:data.port,username:data.username,hostKey,root,...(data.authType==='password'?{password:data.password}:{privateKey:data.privateKey})};
 let result;
 try{result=await testStorageTarget(options);}
 catch(error){
  if(error?.probeLeftovers?.length){audit(req.user.id,'storage.probe_kept',null,{count:error.probeLeftovers.length});error.message+=` DockNest could not delete its ${error.probeLeftovers.length===1?'test file':'test files'} in ${root}/.docknest-probe; remove ${error.probeLeftovers.length===1?'it':'them'} on the server.`;}
  throw error;
 }
 const capacityBytes=data.capacityBytes??await probeTargetCapacity(options)??DEFAULT_CAPACITY;
 const credential=seal(data.authType==='password'?data.password:data.privateKey),now=new Date().toISOString();
 transaction(()=>{
  db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId,data.name,data.host,data.port,data.username,hostKey,data.authType,credential,root,capacityBytes,'connected',now,now);
  db.prepare("INSERT OR IGNORE INTO settings VALUES('backup_storage_target',?)").run(targetId);
  recordWriteMode(targetId,result.writeMode,req.user.id,now);
  recordLeftovers(targetId,probeRefs(targetId,result.probeLeftovers));
  settleProtection(targetId);
  audit(req.user.id,'storage.connected',targetId,{authType:data.authType,writeMode:result.writeMode});
 });
 res.status(201).json(safe(db.prepare('SELECT * FROM storage_targets WHERE id=?').get(targetId)));
});
storageTargets.post('/s3/connect',rateLimit('storage-connect',10),async(req,res)=>{
 const data=s3Schema.parse(req.body),targetId=id(),url=new URL(data.endpoint),root='/'+data.prefix;
 const settings={endpoint:data.endpoint,region:data.region,bucket:data.bucket,pathStyle:data.pathStyle,objectLock:data.objectLock};
 const tested=await testStorageTarget({mode:'s3',id:targetId,name:data.name,...settings,root,accessKeyId:data.accessKeyId,secretAccessKey:data.secretAccessKey});
 const credential=seal(JSON.stringify({accessKeyId:data.accessKeyId,secretAccessKey:data.secretAccessKey})),now=new Date().toISOString();
 transaction(()=>{
  db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId,data.name,url.hostname,Number(url.port)||(url.protocol==='https:'?443:80),data.bucket,'','s3-access-key',credential,root,0,'connected',now,now);
  db.prepare("INSERT INTO storage_target_settings VALUES(?,'s3',?)").run(targetId,JSON.stringify(settings));
  recordBucketLock(targetId,tested.bucketLock,now);
  settleProtection(targetId);
  db.prepare("INSERT OR IGNORE INTO settings VALUES('backup_storage_target',?)").run(targetId);
  audit(req.user.id,'storage.connected',targetId,{authType:'s3-access-key',objectLock:data.objectLock?.mode||null});
 });
 res.status(201).json(safe(db.prepare('SELECT * FROM storage_targets WHERE id=?').get(targetId)));
});
function knownTarget(req){const target=db.prepare('SELECT id,name FROM storage_targets WHERE id=?').get(req.params.id);if(!target)throw Object.assign(new Error('Storage destination not found.'),{status:404});return target;}
storageTargets.get('/:id/usage',(req,res)=>{const target=knownTarget(req);res.json(destinationUsage(target.id));});
const waitingAdvice=other=>`reconnect "${other.name}", or if it is gone for good ${other.folder?`select Remove the records only on "${other.name}"`:'delete those copy files on this storage yourself'}`;
storageTargets.delete('/:id',requireRecentAuth,(req,res)=>{
 const target=knownTarget(req);
 const removed=transaction(()=>{
  const usage=destinationUsage(target.id);
  if(destinationInUse(usage)){
   const unavailable=usage.copiesDestinationUnavailable||0,waiting=usage.copiesWaitingForOther||0,failed=usage.copiesNotDeleted-unavailable-waiting;
   const reasons=[waiting?`DockNest keeps ${waiting} backup ${waiting===1?'copy':'copies'} here until it can reach ${usage.waitingFor.map(other=>`"${other.name}"`).join(', ')}, which may hold the main backups in the same place (${usage.waitingFor.map(waitingAdvice).join('; ')})`:null,unavailable?`DockNest cannot delete ${unavailable} backup ${unavailable===1?'copy':'copies'} here because its connection settings are missing (edit the destination and connect it again, then delete the copies again)`:null,failed>0?`DockNest could not delete ${failed} backup ${failed===1?'copy':'copies'} here (select Test to check that DockNest can still reach it and delete files on it, or delete those files on the storage yourself; DockNest tries again every 15 minutes)`:null,usage.copiesNotDeleted?null:usage.copies&&usage.copiesDeleting===usage.copies?`${usage.copies} backup ${usage.copies===1?'copy is':'copies are'} still being deleted (remove it again when that finishes)`:usage.copies?`it holds ${usage.copies} backup ${usage.copies===1?'copy':'copies'} (delete these copies first)`:null,usage.mainForSites.length?`it is the main destination of ${usage.mainForSites.length} ${usage.mainForSites.length===1?'app':'apps'}`:null,usage.copyForSites.length?`${usage.copyForSites.length} ${usage.copyForSites.length===1?'app copies':'apps copy'} to it`:null,usage.mainBackups?`it holds ${usage.mainBackups} main ${usage.mainBackups===1?'backup':'backups'}`:null,usage.recoveryKits?'it holds DockNest recovery kits':null,usage.isDefault?'it is the default destination':null].filter(Boolean);
   return {usage,refused:`${target.name} cannot be removed: ${reasons.join('; ')}.`};
  }
  db.prepare('DELETE FROM storage_targets WHERE id=?').run(target.id);
  clearTestFailed(target.id);
  audit(req.user.id,'storage.removed',target.id,{name:target.name});
  return {removed:true};
 });
 if(removed.refused)return res.status(409).json({error:removed.refused,code:'destination_in_use',...removed.usage});
 res.json({id:target.id,removed:true});
});
const keepsFiles=targetId=>{try{return Boolean(targetOptions(targetId).keepsFiles);}catch{return false;}};
const limitBytes=z.number().int().min(MIN_LIMIT_BYTES,'Choose a limit of at least 1.1 GB.').max(Number.MAX_SAFE_INTEGER);
const limitInput=z.object({limitBytes:limitBytes.nullable(),confirmDeletes:z.object({backups:z.number().int().min(0),bytes:z.number().int().min(0),token:z.string().regex(/^[a-f0-9]{32}$/)}).strict().nullable().default(null)}).strict();
const preview=(plan,targetId)=>({usageBytes:plan.usageBytes,limitBytes:plan.limitBytes,protectedBytes:plan.protectedBytes,canBeMet:plan.canBeMet,wouldDelete:plan.wouldDelete,keptByStorage:keepsFiles(targetId),limit:limitView(targetId)});
storageTargets.get('/:id/limit',rateLimit('storage-limit-preview',60,60_000),(req,res)=>{
 const target=knownTarget(req),bytes=req.query.bytes===undefined?undefined:z.string().regex(/^\d{1,16}$/,'Enter the limit as a whole number of bytes.').transform(Number).pipe(limitBytes).parse(req.query.bytes);
 res.json(preview(planLimit(target.id,bytes),target.id));
});
storageTargets.put('/:id/limit',requireRecentAuth,rateLimit('storage-limit',20),(req,res)=>{
 const target=knownTarget(req),data=limitInput.parse(req.body??{});
 if(data.limitBytes===null){
  const removed=db.prepare('DELETE FROM storage_target_limits WHERE target_id=?').run(target.id).changes;
  if(removed)audit(req.user.id,'storage.limit_removed',target.id,{});
  return res.json({limit:null});
 }
 if(keepsFiles(target.id))return res.status(409).json({error:'This destination is append-only, so DockNest cannot delete backups to stay under a limit. Expire old backups on the storage server instead.',code:'kept_by_storage'});
 const plan=planLimit(target.id,data.limitBytes),wanted=plan.wouldDelete;
 if(wanted.backups&&(data.confirmDeletes?.backups!==wanted.backups||data.confirmDeletes?.bytes!==wanted.bytes||data.confirmDeletes?.token!==wanted.token))return res.status(409).json({error:`This limit removes the ${wanted.backups===1?'oldest backup':wanted.backups+' oldest backups'} from ${target.name}. Review and confirm again.`,code:'confirm_deletes',...preview(plan,target.id)});
 transaction(()=>{
  db.prepare("INSERT INTO storage_target_limits(target_id,limit_bytes,state,reason,protected_bytes,checked_at,updated_at) VALUES(?,?,'ok',NULL,?,NULL,?) ON CONFLICT(target_id) DO UPDATE SET limit_bytes=excluded.limit_bytes,state='ok',reason=NULL,protected_bytes=excluded.protected_bytes,checked_at=NULL,updated_at=excluded.updated_at").run(target.id,data.limitBytes,plan.protectedBytes,new Date().toISOString());
  markLimitsDirty();
  audit(req.user.id,'storage.limit_set',target.id,{limitBytes:data.limitBytes,wouldDelete:wanted.backups,wouldDeleteBytes:wanted.bytes});
 });
 res.json({limit:limitView(target.id)});
});
storageTargets.post('/:id/lost-files/forget',requireRecentAuth,rateLimit('storage-forget',10,10*60_000),async(req,res)=>{
 const target=knownTarget(req);
 z.object({confirm:z.literal(true)}).strict().parse(req.body??{});
 const row=db.prepare('SELECT id,root,auth_type FROM storage_targets WHERE id=?').get(target.id);
 if(targetMode(row)!=='folder')return res.status(409).json({error:'Only a local folder destination can remove the records of files it cannot reach.',code:'not_a_folder'});
 const state=await folderState({id:row.id,folder:settingsOf(row.id)?.path,root:row.root});
 if(!['missing','unmounted','other_disk'].includes(state))return res.status(409).json({error:'DockNest can reach this folder, so it removes files the normal way. Use Delete copies, or let retention remove old backups.',code:'folder_reachable',folderState:state});
 res.json(forgetLostFiles(row.id,targetPrefix({mode:'folder',id:row.id}),req.user.id));
});
storageTargets.post('/:id/folder/confirm',requireRecentAuth,rateLimit('storage-folder-confirm',10,10*60_000),async(req,res)=>{
 const target=knownTarget(req);
 z.object({confirm:z.literal(true)}).strict().parse(req.body??{});
 const row=db.prepare('SELECT id,root,auth_type FROM storage_targets WHERE id=?').get(target.id);
 if(targetMode(row)!=='folder')return res.status(409).json({error:'Only a local folder destination can be confirmed.',code:'not_a_folder'});
 const options={id:row.id,folder:settingsOf(row.id)?.path,root:row.root},state=await folderState(options);
 if(!['unmounted','other_disk'].includes(state))return res.status(409).json({error:'This folder does not need to be confirmed. Select Test to check it.',code:'folder_not_held',folderState:state});
 await confirmFolder(options);
 audit(req.user.id,'storage.folder_confirmed',row.id,{previousState:state});
 res.json({folderState:await folderState(options)});
});
storageTargets.post('/:id/copies/delete',requireRecentAuth,(req,res)=>{
 const target=knownTarget(req),data=z.object({includePinned:z.boolean().default(false),includeLastPackages:z.boolean().default(false)}).parse(req.body??{});
 try{res.status(202).json(requestDestinationCopyDeletion(target.id,data,req.user.id));}
 catch(error){if(error.code==='pinned_copies')return res.status(409).json({error:error.message,code:error.code,pinned:error.pinned});if(error.code==='last_packages')return res.status(409).json({error:error.message,code:error.code,lastPackages:error.lastPackages,unrestorableBackups:error.unrestorableBackups});throw error;}
});
const probes=new Map();
const probeWaitMs=()=>process.env.NODE_ENV==='test'&&/^\d{1,6}$/.test(process.env.DOCKNEST_TEST_PROBE_WAIT_MS??'')?Number(process.env.DOCKNEST_TEST_PROBE_WAIT_MS):25_000;
function finishTest(targetId,actor,result){
 db.prepare("UPDATE storage_targets SET status='connected',last_tested_at=? WHERE id=?").run(new Date().toISOString(),targetId);
 audit(actor,'storage.test',targetId);
 return testView(result);
}
function startProbe(targetId,actor){
 const probe={state:'checking',startedAt:new Date().toISOString()};
 probe.done=testSaved(targetId,actor).then(async result=>{
  probe.result=finishTest(targetId,actor,result);probe.state='done';
  await rememberRoot(targetId);
 },error=>{probe.state='failed';probe.error={message:error?.expose&&error.message?error.message:'The storage test failed. Check the destination and try again.',code:error?.publicCode??null,status:error?.status>=400&&error.status<600?error.status:502};});
 probe.done.catch(()=>{}).finally(()=>{probe.endedAt=Date.now();const timer=setTimeout(()=>{if(probes.get(targetId)===probe)probes.delete(targetId);},600_000);timer.unref?.();});
 probes.set(targetId,probe);
 return probe;
}
async function rememberRoot(targetId){
 try{
  const settings=settingsOf(targetId);if(!settings)return;
  const secrets=loadSecrets(targetId),found=await fetchAccount(settings.backend,secrets?.token?.access_token);
  if(found&&found!==settings.account)saveSettings(targetId,{account:found});
  if(settings.backend!=='drive'||settings.rootFolderId)return;
  const id=await fetchRootFolderId(secrets?.token?.access_token);
  if(id)saveSettings(targetId,{rootFolderId:id});
 }catch{ }
}
storageTargets.post('/:id/test',rateLimit('storage-test',10),async(req,res)=>{
 const row=db.prepare('SELECT auth_type FROM storage_targets WHERE id=?').get(req.params.id);
 if(!row||targetMode(row)!=='rclone'){
  const result=await testSaved(req.params.id,req.user.id);
  return res.json(finishTest(req.params.id,req.user.id,result));
 }
 const probe=probes.get(req.params.id)?.state==='checking'?probes.get(req.params.id):startProbe(req.params.id,req.user.id);
 await Promise.race([probe.done.catch(()=>{}),new Promise(resolveWait=>{const timer=setTimeout(resolveWait,probeWaitMs());timer.unref?.();})]);
 if(probe.state==='checking')return res.status(202).json({checking:true,startedAt:probe.startedAt});
 probes.delete(req.params.id);
 if(probe.state==='failed')return res.status(probe.error.status).json({error:probe.error.message,code:probe.error.code});
 res.json(probe.result);
});
storageTargets.get('/:id/test',(req,res)=>{
 knownTarget(req);
 const probe=probes.get(req.params.id);
 if(!probe)return res.json({state:'none'});
 if(probe.state==='checking')return res.json({state:'checking',startedAt:probe.startedAt});
 probes.delete(req.params.id);
 if(probe.state==='failed')return res.json({state:'failed',error:probe.error.message,code:probe.error.code});
 res.json({state:'done',result:probe.result});
});
storageTargets.post('/:id/use',async(req,res)=>{
 await testSaved(req.params.id,req.user.id);
 transaction(()=>{
  db.prepare("INSERT INTO settings VALUES('backup_storage_target',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(req.params.id);
  audit(req.user.id,'storage.selected',req.params.id);
 });
 res.json({activeTargetId:req.params.id});
});
