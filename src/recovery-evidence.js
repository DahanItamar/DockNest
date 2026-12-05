import { db,transaction } from './db.js';

const kinds=new Set(['integrity','consistency','isolatedRestore','application']);
const statuses=new Set(['passed','declared','partial','failed','not-tested']);
export function recordVerification(backupId,kind,evidence,jobId=null){
 if(!kinds.has(kind)||!statuses.has(evidence?.status))throw new Error('Invalid recovery verification');
 const write=()=>{const values=[backupId,kind,evidence.status,JSON.stringify(evidence),jobId,new Date().toISOString()];db.prepare('INSERT INTO backup_verifications(backup_id,kind,status,evidence,job_id,checked_at) VALUES(?,?,?,?,?,?) ON CONFLICT(backup_id,kind) DO UPDATE SET status=excluded.status,evidence=excluded.evidence,job_id=excluded.job_id,checked_at=excluded.checked_at').run(...values);db.prepare('INSERT INTO backup_verification_history(backup_id,kind,status,evidence,job_id,checked_at) VALUES(?,?,?,?,?,?)').run(...values);};
 if(db.isTransaction)write();else transaction(write);
}
export const TEST_METHOD='automatic restore test';
export function recordTestVerification(backupId,kind,evidence,jobId=null){
 if(!kinds.has(kind)||!statuses.has(evidence?.status))throw new Error('Invalid recovery verification');
 const write=()=>{const values=[backupId,kind,evidence.status,JSON.stringify({...evidence,method:TEST_METHOD}),jobId,new Date().toISOString()];
  db.prepare("INSERT INTO backup_verifications(backup_id,kind,status,evidence,job_id,checked_at) VALUES(?,?,?,?,?,?) ON CONFLICT(backup_id,kind) DO UPDATE SET status=excluded.status,evidence=excluded.evidence,job_id=excluded.job_id,checked_at=excluded.checked_at WHERE backup_verifications.status='not-tested' OR json_extract(backup_verifications.evidence,'$.method')=?").run(...values,TEST_METHOD);
  db.prepare('INSERT INTO backup_verification_history(backup_id,kind,status,evidence,job_id,checked_at) VALUES(?,?,?,?,?,?)').run(...values);};
 if(db.isTransaction)write();else transaction(write);
}
const empty=()=>Object.fromEntries([...kinds].map(kind=>[kind,{status:'not-tested'}]));
const evidence=row=>({...JSON.parse(row.evidence),status:row.status,checkedAt:row.checked_at,jobId:row.job_id});
export function backupVerification(backupId){
 const result=empty();
 for(const row of db.prepare('SELECT * FROM backup_verifications WHERE backup_id=?').all(backupId))result[row.kind]=evidence(row);
 return withLegacyIntegrity(result,db.prepare('SELECT verified FROM backups WHERE id=?').get(backupId)?.verified);
}
export function backupVerifications(backupIds){
 const ids=[...new Set(backupIds)],result=new Map(ids.map(backupId=>[backupId,empty()]));
 if(!ids.length)return result;
 const list=JSON.stringify(ids);
 for(const row of db.prepare('SELECT * FROM backup_verifications WHERE backup_id IN (SELECT value FROM json_each(?))').all(list))result.get(row.backup_id)[row.kind]=evidence(row);
 for(const row of db.prepare('SELECT id,verified FROM backups WHERE id IN (SELECT value FROM json_each(?))').all(list))result.set(row.id,withLegacyIntegrity(result.get(row.id),row.verified));
 return result;
}
export function withLegacyIntegrity(evidence,verified){return verified&&evidence?.integrity?.status==='not-tested'?{...evidence,integrity:{status:'passed',source:'legacy'}}:evidence;}
