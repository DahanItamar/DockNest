import test from 'node:test';
import assert from 'node:assert/strict';
import {createMovesClient,oldCopyBusy,why,blocked,warningText,ackNotes,duration,friendly,installChecks,jobSteps,jobState} from '../web/map/moves-client.js';

test('duration turns seconds into a short offline estimate',()=>{
 assert.equal(duration(null),null);
 assert.equal(duration(-10),'0 s');
 assert.equal(duration(59),'59 s');
 assert.equal(duration(60),'1 minute');
 assert.equal(duration(89),'1 minute');
 assert.equal(duration(90),'2 minutes');
 assert.equal(duration(600),'10 minutes');
});

test('friendly maps each move error code to a plain sentence',()=>{
 assert.equal(friendly({code:'MOVE_ANYWAY_REQUIRED'}),'This move needs your OK first because your app will be offline for a long time. Tick the box to continue.');
 assert.equal(friendly({code:'OWNERSHIP_CHECK_REQUIRED'}),'Check the owner and file permission notes, then tick "I checked these" to continue.');
 assert.equal(friendly({code:'SITE_MOVING'}),'This app is already being moved. Wait for that move to finish.');
 assert.equal(friendly({code:'OTHER',message:'boom'}),'boom');
 assert.equal(friendly(undefined),'Something went wrong.');
});

test('why prefers blockers, then the sentence, then the default text',()=>{
 assert.equal(why({blockers:['First blocker','Second blocker']}),'First blocker');
 assert.equal(why({blockers:[],sentence:'No space on the server'}),'No space on the server');
 assert.equal(why({}),'This move is not possible right now.');
 assert.equal(why(undefined),'This move is not possible right now.');
});

test('blocked reads ok and the verdict',()=>{
 assert.equal(blocked({ok:false}),true);
 assert.equal(blocked({ok:true,verdict:'blocked'}),true);
 assert.equal(blocked({ok:true,verdict:'ok'}),false);
});

test('warningText takes a string or the text field',()=>{
 assert.equal(warningText('plain warning'),'plain warning');
 assert.equal(warningText({text:'wrapped'}),'wrapped');
 assert.equal(warningText({}),'');
 assert.equal(warningText(undefined),'');
});

test('ackNotes keeps only the warnings that need acknowledgement',()=>{
 assert.equal(ackNotes({warnings:[{id:'a',text:'A',requiresAcknowledgement:true},{id:'b',text:'B'},{id:'c',text:'C',requiresAcknowledgement:true}]}),'[["a","A"],["c","C"]]');
 assert.equal(ackNotes({warnings:[{id:'x',text:'X'}]}),'[]');
 assert.equal(ackNotes(undefined),'[]');
});

test('installChecks merges advanced and regular checks and drops unknown packages',()=>{
 const p={advanced:{checks:[{install:{package:'nginx'}},{install:{package:'kubernetes'}}]},checks:[{install:{package:'docker'}},{name:'no install'}]};
 assert.deepEqual(installChecks(p).map(c=>c.install.package),['nginx','docker']);
 assert.deepEqual(installChecks({}),[]);
 assert.deepEqual(installChecks(undefined),[]);
});

test('jobSteps reads steps from details, as an object or a JSON string',()=>{
 assert.deepEqual(jobSteps({details:{steps:[{name:'a'}]}}),[{name:'a'}]);
 assert.deepEqual(jobSteps({details:'{"steps":[{"name":"b"}]}'}),[{name:'b'}]);
 assert.deepEqual(jobSteps({details:'{broken'}),[]);
 assert.deepEqual(jobSteps({details:{steps:'nope'}}),[]);
 assert.deepEqual(jobSteps({}),[]);
});

test('jobState maps status and state to a single value',()=>{
 assert.equal(jobState({status:'completed'}),'completed');
 assert.equal(jobState({state:'succeeded'}),'completed');
 assert.equal(jobState({status:'failed'}),'failed');
 assert.equal(jobState({status:'running'}),'running');
 assert.equal(jobState({status:'weird'}),'queued');
 assert.equal(jobState({}),'queued');
});

test('createMovesClient builds the requests and URL-encodes ids',()=>{
 const calls=[];
 const client=createMovesClient((...args)=>{calls.push(args);return Promise.resolve({});});
 client.start('my move/42',{preflightHash:'h1'});
 assert.deepEqual(calls.at(-1),['/moves/my%20move%2F42/start',{preflightHash:'h1'}]);
 calls.length=0;
 client.start('m1',{preflightHash:'h',moveAnyway:true,ownershipChecked:true});
 assert.deepEqual(calls.at(-1),['/moves/m1/start',{preflightHash:'h',moveAnyway:true,ownershipChecked:true}]);
 calls.length=0;
 client.start('m1',{preflightHash:'h',moveAnyway:true});
 assert.deepEqual(calls.at(-1),['/moves/m1/start',{preflightHash:'h',moveAnyway:true}]);
 calls.length=0;
 client.start('m1',{preflightHash:'h',ownershipChecked:true});
 assert.deepEqual(calls.at(-1),['/moves/m1/start',{preflightHash:'h',ownershipChecked:true}]);
 calls.length=0;
 client.preview('s1','srv1');
 assert.deepEqual(calls.at(-1),['/moves',{siteId:'s1',targetServerId:'srv1'}]);
 calls.length=0;
 client.preview('s1','srv1',{plan:'x'});
 assert.deepEqual(calls.at(-1),['/moves',{siteId:'s1',targetServerId:'srv1',options:{plan:'x'}}]);
});

test('resolve sends the typed app name only when there is one',async()=>{
 const sent=[],client=createMovesClient(async(url,body)=>{sent.push([url,body])});
 await client.forgetOldCopy('m','shop');assert.deepEqual(sent.pop(),['/moves/m/forget-old-copy',{confirmation:'shop'}]);
 await client.switchBack('m');assert.deepEqual(sent.pop(),['/moves/m/switch-back',{}]);await client.switchBack('m','shop');assert.deepEqual(sent.pop(),['/moves/m/switch-back',{confirmation:'shop'}]);
 await client.disableOldCopy('m');assert.deepEqual(sent.pop(),['/moves/m/disable-old-copy',{}]);
 await client.resolve('m','retry');await client.resolve('m','undo','shop');
 assert.deepEqual(sent,[['/moves/m/resolve',{action:'retry'}],['/moves/m/resolve',{action:'undo',confirmation:'shop'}]]);
});

test('a finished move is followed on while its old copy is being disabled or removed',()=>{
 for(const step of ['retire_old','remove_old'])for(const [state,busy] of [['pending',true],['running',true],['done',false],['failed',false]])assert.equal(oldCopyBusy({state:'done',steps:[{step:'finalize',state:'done'},{step,state}]}),busy);
 assert.equal(oldCopyBusy({state:'done',steps:[{step:'finalize',state:'running'}]}),false);
 assert.equal(oldCopyBusy(null),false);
});
