import test from 'node:test';
import assert from 'node:assert/strict';
import {appFacts,appProblems,attentionList} from '../web/map/attention.js';
import {backupLine} from '../web/map/layers.js';

const at=new Date(Date.now()-2*3600000).toISOString();
const good={lastBackup:{id:'b1',capturedAt:at,integrity:'passed'},locked:false,failedBackupJob:null};
const none={lastBackup:null,locked:false,failedBackupJob:null};
const failedJob={id:'j1',status:'failed',createdAt:at};
const facts=(state,site={},connected=true)=>appFacts({id:'a',...site},{connected,state,key:'amber'});
const problems=(...args)=>appProblems(facts(...args));

test('an app without a backup is a problem, also while its first backup waits or just after it was added',()=>{
 assert.deepEqual(problems(none),['Not backed up yet']);
 assert.deepEqual(problems(undefined),['Not backed up yet']);
});

test('a healthy app and an app whose restore test never ran have no problem',()=>{
 assert.deepEqual(problems(good),[]);
 assert.deepEqual(problems(good,{restoreTestFailed:false}),[]);
});

test('a failed restore test and a newest backup that failed its check are problems',()=>{
 assert.deepEqual(problems(good,{restoreTestFailed:true}),['Restore test failed']);
 assert.deepEqual(problems({...good,lastBackup:{...good.lastBackup,integrity:'failed'}}),['Backup check failed']);
 assert.deepEqual(problems({...good,lastBackup:{...good.lastBackup,integrity:'not-tested'}}),[]);
});

test('several problems are listed strongest first and none is dropped',()=>{
 assert.deepEqual(problems({...none,failedBackupJob:failedJob},{restoreTestFailed:true}),['Last backup failed','Not backed up yet','Restore test failed']);
 assert.deepEqual(problems({...none,locked:true,failedBackupJob:failedJob},{},false),['Not connected','Needs recovery','Not backed up yet']);
 assert.deepEqual(problems(none,{reviewDue:true}),['Not backed up yet','Needs review']);
});

test('every layer says the strongest problem, and only the Backups layer says when the app was backed up',()=>{
 for(const layer of ['apps','backups','domains','alerts']){
  assert.deepEqual(backupLine(layer,facts(none)),{text:'Not backed up yet',warn:true});
  assert.deepEqual(backupLine(layer,{...facts(good,{restoreTestFailed:true}),capturedAt:at}),{text:'Restore test failed',warn:true});
  assert.deepEqual(backupLine(layer,{...facts({...good,failedBackupJob:failedJob},{restoreTestFailed:true}),capturedAt:at}),{text:'Last backup failed',warn:true});
 }
 assert.equal(backupLine('apps',{...facts(good),capturedAt:at}),null);
 assert.deepEqual(backupLine('backups',{...facts(good),capturedAt:at}),{text:'Backed up 2 hours ago',warn:false});
});

test('the apps that need attention include the unprotected ones',()=>{
 const sites=[{id:'ok',name:'ok'},{id:'never',name:'never'},{id:'tested',name:'tested',restoreTestFailed:true}];
 const list=attentionList({groups:[{server:null,sites}],domainStatus:()=>'',appFacts:site=>appFacts(site,{connected:true,state:site.id==='never'?none:good,key:'amber'})});
 assert.deepEqual(list.map(item=>[item.id,item.reasons]),[['never',['Not backed up yet']],['tested',['Restore test failed']]]);
});

const keyed=(state,key,codes,site={})=>appProblems(appFacts({id:'a',...site,keys:{keys:codes.map(reasonCode=>({status:'missing',reasonCode}))}},{connected:true,state,key}));
const damaged={...good,lastBackup:{...good.lastBackup,integrity:'failed'}};

test('a missing key ranks above every backup problem, and a review reminder comes last',()=>{
 assert.deepEqual(keyed({...damaged,failedBackupJob:failedJob},'red',['not-included'],{restoreTestFailed:true,reviewDue:true}),['A key is missing from the last backup','Last backup failed','Backup check failed','Restore test failed','Needs review']);
 assert.deepEqual(keyed({...good,locked:true},'red',['older']),['Needs recovery','A key is missing from the last backup']);
 assert.deepEqual(keyed(good,'amber',[]),[]);
});

test('an app with no usable backup is not also told that a key is missing from it',()=>{
 assert.deepEqual(keyed(none,'red',['no-backup']),['Not backed up yet']);
 assert.deepEqual(keyed(damaged,'red',['no-backup']),['Backup check failed']);
 assert.deepEqual(keyed(good,'red',['no-backup']),['A key is missing from the last backup']);
});

test('every reason that lists an app under Need attention also marks it, in words',()=>{
 const flags=['locked','failed','checkFailed','never','testFailed','reviewDue'];
 for(let mask=0;mask<2**(flags.length+2);mask++){
  const set=Object.fromEntries(flags.map((name,bit)=>[name,!!(mask>>bit&1)]));
  const facts={...set,connected:!(mask>>flags.length&1),key:mask>>(flags.length+1)&1?'red':'green'};
  const listed=attentionList({groups:[{server:null,sites:[{id:'a',name:'a'}]}],domainStatus:()=>'',appFacts:()=>facts});
  assert.equal(listed.length>0,appProblems(facts).length>0);
  if(!listed.length)continue;
  const words=backupLine('apps',{...facts,capturedAt:facts.never?undefined:at});
  assert.ok(!facts.connected||words?.warn||facts.reviewDue,JSON.stringify(facts));
 }
});

test('a backup whose time cannot be read is still a backup',()=>{
 const state={...good,lastBackup:{...good.lastBackup,capturedAt:'unreadable'}};
 assert.deepEqual(backupLine('backups',{...facts(state),capturedAt:'unreadable'}),{text:'Backup time not known',warn:false});
});
