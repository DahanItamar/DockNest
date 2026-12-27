import test from 'node:test';
import assert from 'node:assert/strict';
import {appFacts,appProblems,appReasons,attentionList} from '../web/map/attention.js';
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
 assert.deepEqual(appReasons(facts(none,{reviewDue:true})),['Not backed up yet','Needs review']);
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
