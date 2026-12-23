import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
const temporary=await mkdtemp(join(tmpdir(),'dbm-loop-'));
process.env.DATA_DIR=join(temporary,'data');
process.env.NODE_ENV='test';
const {db}=await import('../src/db.js');
const {acquireLease,renewLease,releaseLease,readLease,LEASE_TTL_MS}=await import('../src/worker-lease.js');
const {runWorkerLoop}=await import('../src/worker-loop.js');
const other=new DatabaseSync(join(process.env.DATA_DIR,'state.sqlite'));other.exec('PRAGMA busy_timeout=5000');
const loopSteps=(active,maintain)=>{const calls=[];return {calls,steps:{active,maintain:async()=>{calls.push('maintain');await maintain();},tick:()=>calls.push('tick'),claimSelfBackup:()=>{calls.push('claimSelf');return null;},executeSelfBackup:async()=>calls.push('runSelf'),claimJob:()=>{calls.push('claim');return null;},executeJob:async()=>calls.push('run'),idle:async()=>calls.push('idle')}};};
test('a drain signal during slow maintenance claims no further work',async()=>{
 let stopping=false;const {calls,steps}=loopSteps(()=>!stopping,async()=>{await new Promise(r=>setTimeout(r,20));stopping=true;});
 await runWorkerLoop(steps);assert.deepEqual(calls,['maintain']);
});
test('losing the lease during slow maintenance claims no further work',async()=>{
 acquireLease(db,'worker-loop');
 const {calls,steps}=loopSteps(()=>renewLease(db,'worker-loop'),async()=>{await new Promise(r=>setTimeout(r,20));other.prepare("UPDATE worker_lease SET holder='worker-new',expires_at=? WHERE name='worker'").run(Date.now()+LEASE_TTL_MS);});
 await runWorkerLoop(steps);assert.deepEqual(calls,['maintain']);assert.equal(readLease(db).holder,'worker-new');releaseLease(db,'worker-new');
});
test('a drain signal during a self-backup claims no site job',async()=>{
 let stopping=false;const {calls,steps}=loopSteps(()=>!stopping,async()=>{});steps.claimSelfBackup=()=>{calls.push('claimSelf');return {id:'kit'};};steps.executeSelfBackup=async()=>{calls.push('runSelf');stopping=true;};
 await runWorkerLoop(steps);assert.deepEqual(calls,['maintain','tick','claimSelf','runSelf']);
});
test('an active loop maintains, ticks and claims before idling',async()=>{
 let rounds=0;const {calls,steps}=loopSteps(()=>rounds<2,async()=>{});steps.idle=async()=>{rounds++;calls.push('idle');};
 await runWorkerLoop(steps);assert.deepEqual(calls,['maintain','tick','claimSelf','claim','idle','maintain','tick','claimSelf','claim','idle']);
});
test('backup copies run only when no site job waits, and never after a drain signal',async()=>{
 let rounds=0,stopping=false;const {calls,steps}=loopSteps(()=>!stopping&&rounds<3,async()=>{});
 const jobs=[{id:'backup'}],due=[{id:'copy-1'},{id:'copy-2'}];
 steps.claimJob=()=>{calls.push('claim');return jobs.shift()??null;};steps.executeJob=async()=>calls.push('run');
 steps.claimCopy=()=>{calls.push('claimCopy');return due.shift()??null;};steps.executeCopy=async copy=>{calls.push('copy:'+copy.id);if(copy.id==='copy-2')stopping=true;};
 steps.idle=async()=>{rounds++;calls.push('idle');};
 await runWorkerLoop(steps);
 assert.deepEqual(calls,['maintain','tick','claimSelf','claim','run','maintain','tick','claimSelf','claim','claimCopy','copy:copy-1','maintain','tick','claimSelf','claim','claimCopy','copy:copy-2']);
 assert.equal(due.length,0);
});
test('a kit check runs right after the Self Backup that queued it, before any site job',async()=>{
 let rounds=0;const {calls,steps}=loopSteps(()=>rounds<1,async()=>{});const runs=[{id:'kit'}],checks=[];
 steps.claimSelfBackup=()=>{calls.push('claimSelf');return runs.shift()??null;};steps.executeSelfBackup=async()=>{calls.push('runSelf');checks.push({id:'check'});};
 steps.claimKitCheck=()=>{calls.push('claimCheck');return checks.shift()??null;};steps.executeKitCheck=async()=>calls.push('runCheck');
 steps.idle=async()=>{rounds++;calls.push('idle');};
 await runWorkerLoop(steps);
 assert.deepEqual(calls,['maintain','tick','claimSelf','runSelf','maintain','tick','claimSelf','claimCheck','runCheck','maintain','tick','claimSelf','claimCheck','claim','idle']);
});
test('storage check items run last, only when no site job or copy waits, and never after a drain signal',async()=>{
 let rounds=0,stopping=false;const {calls,steps}=loopSteps(()=>!stopping&&rounds<3,async()=>{});
 const jobs=[{id:'backup'}],copies=[{id:'copy'}],items=[{id:'item-1'},{id:'item-2'}];
 steps.claimJob=()=>{calls.push('claim');return jobs.shift()??null;};steps.executeJob=async()=>calls.push('run');
 steps.claimCopy=()=>{calls.push('claimCopy');return copies.shift()??null;};steps.executeCopy=async copy=>calls.push('copy:'+copy.id);
 steps.claimStorageCheck=()=>{calls.push('claimCheck');return items.shift()??null;};steps.executeStorageCheck=async item=>{calls.push('check:'+item.id);if(item.id==='item-2')stopping=true;};
 steps.idle=async()=>{rounds++;calls.push('idle');};
 await runWorkerLoop(steps);
 assert.deepEqual(calls,['maintain','tick','claimSelf','claim','run','maintain','tick','claimSelf','claim','claimCopy','copy:copy','maintain','tick','claimSelf','claim','claimCopy','claimCheck','check:item-1','maintain','tick','claimSelf','claim','claimCopy','claimCheck','check:item-2']);
 assert.equal(items.length,0);
});
const deferred=()=>{let resolve,reject;const promise=new Promise((done,fail)=>{resolve=done;reject=fail;});return {promise,resolve,reject};};
const until=async check=>{for(let round=0;round<500&&!check();round++)await new Promise(r=>setTimeout(r,2));assert.ok(check(),'condition reached');};
const laneSteps=({max=2,jobs,active})=>{
 const {calls,steps}=loopSteps(active,async()=>{});const gates={};const state={running:0,peak:0};
 steps.maxJobs=typeof max==='function'?max:()=>max;steps.maintenanceOverdue=()=>false;
 steps.claimJob=()=>{const job=jobs.shift()??null;if(job)calls.push('claim:'+job.id);return job;};
 steps.executeJob=async job=>{state.running++;state.peak=Math.max(state.peak,state.running);gates[job.id]=deferred();try{await gates[job.id].promise;}finally{state.running--;calls.push('done:'+job.id);}};
 steps.idle=()=>new Promise(r=>setTimeout(r,2));
 return {calls,steps,gates,state};
};
test('with two lanes two jobs run at the same time and a third waits for a free lane',async()=>{
 let stopping=false;const {calls,steps,gates,state}=laneSteps({jobs:[{id:'a'},{id:'b'},{id:'c'}],active:()=>!stopping});
 const loop=runWorkerLoop(steps);
 await until(()=>gates.a&&gates.b);await new Promise(r=>setTimeout(r,10));
 assert.equal(gates.c,undefined,'the third job waits while both lanes are busy');
 gates.a.resolve();await until(()=>gates.c);
 assert.ok(calls.indexOf('claim:c')>calls.indexOf('done:a'));
 stopping=true;gates.b.resolve();gates.c.resolve();await loop;
 assert.equal(state.peak,2);
});
test('lowering the limit while lanes run starts nothing new until the lanes drop below it',async()=>{
 let stopping=false,max=2;const {steps,gates}=laneSteps({max:()=>max,jobs:[{id:'a'},{id:'b'},{id:'c'}],active:()=>!stopping});
 const loop=runWorkerLoop(steps);
 await until(()=>gates.a&&gates.b);max=1;
 gates.a.resolve();await new Promise(r=>setTimeout(r,20));
 assert.equal(gates.c,undefined,'one lane still runs, which is the new limit');
 gates.b.resolve();await until(()=>gates.c);
 stopping=true;gates.c.resolve();await loop;
});
test('maintenance waits for every lane to finish and nothing new is claimed meanwhile',async()=>{
 let stopping=false,due=false;const {calls,steps,gates}=laneSteps({jobs:[{id:'a'},{id:'b'}],active:()=>!stopping});
 steps.maintenanceOverdue=()=>due;steps.maintain=async()=>{calls.push('maintain');due=false;};
 const executeJob=steps.executeJob;steps.executeJob=async job=>{if(job.id==='a')due=true;await executeJob(job);};
 const loop=runWorkerLoop(steps);
 await until(()=>gates.a);await new Promise(r=>setTimeout(r,10));
 assert.equal(gates.b,undefined,'no job is claimed while maintenance waits');
 gates.a.resolve();await until(()=>gates.b);
 const done=calls.indexOf('done:a');
 assert.equal(calls[done+1],'maintain','maintenance runs once the lanes are empty');
 assert.ok(calls.indexOf('claim:b')>done+1);
 stopping=true;gates.b.resolve();await loop;
});
test('a due Self Backup waits for the lanes, then runs before any new job',async()=>{
 let stopping=false,due=false;const {calls,steps,gates}=laneSteps({jobs:[{id:'a'},{id:'b'}],active:()=>!stopping});
 const runs=[];steps.selfBackupDue=()=>due;
 steps.claimSelfBackup=()=>{calls.push('claimSelf');return runs.shift()??null;};steps.executeSelfBackup=async()=>{calls.push('runSelf');due=false;};
 const executeJob=steps.executeJob;steps.executeJob=async job=>{if(job.id==='a'){due=true;runs.push({id:'kit'});}await executeJob(job);};
 const loop=runWorkerLoop(steps);
 await until(()=>gates.a);await new Promise(r=>setTimeout(r,10));
 assert.equal(gates.b,undefined);
 gates.a.resolve();await until(()=>gates.b);
 assert.ok(calls.indexOf('runSelf')>calls.indexOf('done:a'));assert.ok(calls.indexOf('claim:b')>calls.indexOf('runSelf'));
 stopping=true;gates.b.resolve();await loop;
});
test('Self Backup, kit checks, copies and storage check items never start while a lane is busy',async()=>{
 let stopping=false,rounds=0;const {calls,steps,gates,state}=laneSteps({jobs:[{id:'a'}],active:()=>!stopping});
 const guard=name=>()=>{if(state.running)calls.push('violation:'+name);return null;};
 steps.claimSelfBackup=guard('self');steps.claimKitCheck=guard('kit');steps.claimCopy=guard('copy');steps.claimStorageCheck=guard('check');
 steps.idle=()=>{rounds++;return new Promise(r=>setTimeout(r,2));};
 const loop=runWorkerLoop(steps);
 await until(()=>gates.a);await until(()=>rounds>5);
 gates.a.resolve();stopping=true;await loop;
 assert.deepEqual(calls.filter(call=>call.startsWith('violation')),[]);
});
test('a drain signal waits for every running lane and claims nothing more',async()=>{
 let stopping=false,settled=false;const jobs=[{id:'a'},{id:'b'}];const {calls,steps,gates}=laneSteps({max:3,jobs,active:()=>!stopping});
 const loop=runWorkerLoop(steps).then(()=>{settled=true;});
 await until(()=>gates.a&&gates.b);stopping=true;jobs.push({id:'c'});
 gates.a.resolve();await new Promise(r=>setTimeout(r,20));
 assert.equal(settled,false,'the loop waits for the lane still running');
 gates.b.resolve();await loop;
 assert.equal(settled,true);
 assert.equal(calls.filter(call=>call.startsWith('claim:')).length,2);
});
test('a lane that fails stops claiming, waits for the other lanes, then reports the error',async()=>{
 let settled=false;const {calls,steps,gates}=laneSteps({jobs:[{id:'a'},{id:'b'},{id:'c'}],active:()=>true});
 const loop=runWorkerLoop(steps).then(()=>assert.fail('the loop must reject'),error=>{settled=true;return error;});
 await until(()=>gates.a&&gates.b);
 gates.a.reject(new Error('lane failed'));await new Promise(r=>setTimeout(r,20));
 assert.equal(settled,false,'the other lane finishes first');
 assert.equal(gates.c,undefined,'nothing new is claimed after a failure');
 gates.b.resolve();
 assert.equal((await loop).message,'lane failed');
 assert.ok(!calls.includes('claim:c'));
});
test('a finished lane does not pause the others: with maintenance not overdue a free lane claims right away',async()=>{
 let stopping=false;const {calls,steps,gates}=laneSteps({jobs:[{id:'a'},{id:'b'},{id:'c'}],active:()=>!stopping});
 const loop=runWorkerLoop(steps);
 await until(()=>gates.a&&gates.b);const before=calls.filter(call=>call==='maintain').length;
 gates.b.resolve();await until(()=>gates.c);
 assert.equal(calls.filter(call=>call==='maintain').length,before,'maintenance waits until the lanes are empty on their own');
 stopping=true;gates.a.resolve();gates.c.resolve();await loop;
});
test('a space limit flagged by a finished backup is enforced before the next claim',async()=>{
 let stopping=false,pending=false;const {calls,steps,gates}=laneSteps({jobs:[{id:'a'},{id:'b'},{id:'c'}],active:()=>!stopping});
 steps.maintenanceOverdue=()=>pending;steps.maintain=async()=>{calls.push('maintain');if(pending){calls.push('enforce');pending=false;}};
 const executeJob=steps.executeJob;steps.executeJob=async job=>{await executeJob(job);if(job.id==='b')pending=true;};
 const loop=runWorkerLoop(steps);
 await until(()=>gates.a&&gates.b);gates.b.resolve();await new Promise(r=>setTimeout(r,20));
 assert.equal(gates.c,undefined,'nothing new starts while the limit waits');
 gates.a.resolve();await until(()=>gates.c);
 assert.ok(calls.indexOf('enforce')>calls.indexOf('done:a'));assert.ok(calls.indexOf('claim:c')>calls.indexOf('enforce'));
 stopping=true;gates.c.resolve();await loop;
});
test('repair of cleared verifications runs last, after storage check items, and never after a drain signal',async()=>{
 let rounds=0,stopping=false;const {calls,steps}=loopSteps(()=>!stopping&&rounds<3,async()=>{});
 const jobs=[{id:'backup'}],items=[{id:'item'}],cleared=[{id:'one'},{id:'two'}];
 steps.claimJob=()=>jobs.shift()??null;steps.executeJob=async()=>calls.push('run');
 steps.claimStorageCheck=()=>items.shift()??null;steps.executeStorageCheck=async()=>calls.push('check');
 steps.claimRepair=()=>cleared.shift()??null;steps.executeRepair=async backup=>{calls.push('repair:'+backup.id);if(backup.id==='two')stopping=true;};
 steps.idle=async()=>{rounds++;calls.push('idle');};
 await runWorkerLoop(steps);
 assert.deepEqual(calls.filter(call=>!['maintain','tick','claimSelf'].includes(call)),['run','check','repair:one','repair:two']);
});
test('the schedule keeps ticking while a copy, a storage check item or a repair runs',async()=>{
 for(const kind of ['Copy','StorageCheck','Repair']){
  let stopping=false,release,ran=false;const until=new Promise(done=>{release=done;});const {calls,steps}=loopSteps(()=>!stopping,async()=>{});
  let ticks=0;steps.tick=()=>{if(ran&&++ticks===2)release();};
  steps['claim'+kind]=()=>ran?null:(ran=true,{id:'long'});
  steps['execute'+kind]=async()=>{const due=await Promise.race([until.then(()=>true),new Promise(done=>setTimeout(()=>done(false),500))]);calls.push(kind+':'+due);stopping=true;};
  steps.tickMs=5;
  await runWorkerLoop(steps);assert.ok(calls.includes(kind+':true'),kind);
 }
});
test('an error in a copy still ends the loop, and a drain signal stops the ticks but not the running copy',async()=>{
 const {steps}=loopSteps(()=>true,async()=>{});steps.claimCopy=()=>({id:'bad'});steps.executeCopy=async()=>{throw new Error('copy failed');};
 await assert.rejects(runWorkerLoop(steps),/copy failed/);
 let stopping=false,late=0,finished=false;const slow=loopSteps(()=>!stopping,async()=>{}).steps;
 slow.tick=()=>{if(stopping)late++;};slow.claimCopy=()=>({id:'slow'});slow.tickMs=5;
 slow.executeCopy=async()=>{stopping=true;await new Promise(done=>setTimeout(done,40));finished=true;};
 await runWorkerLoop(slow);assert.deepEqual([finished,late],[true,0]);
});
test('one failed tick during a copy is tried again; an error that repeats ends the loop after the copy',async()=>{
 const run=async(failing,enough)=>{
  let stopping=false,copying=false,ticks=0,finished=false;const {steps}=loopSteps(()=>!stopping,async()=>{});steps.tickMs=5;
  steps.tick=()=>{if(copying&&failing(++ticks))throw new Error('database is locked');};
  steps.claimCopy=()=>({id:'slow'});steps.executeCopy=async()=>{copying=true;await until(()=>ticks>=enough);await new Promise(done=>setTimeout(done,20));copying=false;finished=true;stopping=true;};
  const error=await runWorkerLoop(steps).then(()=>null,caught=>caught.message);
  return {error,ticks,finished};
 };
 const once=await run(tick=>tick===1,4);assert.deepEqual([once.error,once.finished],[null,true]);
 const apart=await run(tick=>tick%2===1,6);assert.equal(apart.error,null,'failures with good ticks in between do not add up');
 const always=await run(()=>true,3);assert.deepEqual([always.error,always.ticks,always.finished],['database is locked',3,true]);
});
test('with a free lane one failed tick is tried again; three in a row end the loop after the running job',async()=>{
 const run=async failing=>{
  let stopping=false,ticks=0,finished=false;const {steps,gates}=laneSteps({jobs:[{id:'a'}],active:()=>!stopping});steps.tickMs=5;
  steps.tick=()=>{if(gates.a&&!finished&&failing(++ticks))throw new Error('database is locked');};
  const executeJob=steps.executeJob;steps.executeJob=async job=>{await executeJob(job);finished=true;stopping=true;};
  const loop=runWorkerLoop(steps).then(()=>null,error=>error.message);
  await until(()=>ticks>=3);await new Promise(r=>setTimeout(r,20));gates.a.resolve();
  return {error:await loop,ticks,finished};
 };
 const once=await run(tick=>tick===1);assert.deepEqual([once.error,once.finished],[null,true]);
 const apart=await run(tick=>tick%2===1);assert.equal(apart.error,null,'good ticks in between start the count again');
 const always=await run(()=>true);assert.deepEqual([always.error,always.ticks,always.finished],['database is locked',3,true]);
});
test('a lease renewal that fails once, at any point of the loop, claims nothing until the lease is renewed again',async()=>{
 for(let failing=1;failing<=30;failing++){
  let rounds=0,renewals=0,sure=true,early=[];const work={Job:['job'],SelfBackup:['kit'],KitCheck:['check'],Copy:['copy'],StorageCheck:['item'],Repair:['repair'],Install:['install'],Launch:['launch']};
  const {steps}=loopSteps(()=>{if(++renewals===failing){sure=false;throw new Error('database is locked');}sure=true;return rounds<3;},async()=>{if(!sure)early.push('maintain');});steps.tickMs=2;
  steps.tick=()=>{if(!sure)early.push('tick');};
  for(const kind of Object.keys(work)){steps['claim'+kind]=()=>{if(!sure)early.push(kind);return work[kind].shift()??null;};steps['execute'+kind]=async()=>{};}
  steps.idle=async()=>{rounds++;};
  await runWorkerLoop(steps);
  assert.deepEqual([early,Object.values(work).flat()],[[],[]],'failed renewal '+failing);
 }
});
test('three failed lease renewals in a row end the loop, a tick interval apart, and the running job finishes first',async()=>{
 const at=[];const {calls,steps}=loopSteps(()=>{at.push(performance.now());throw new Error('database is locked');},async()=>{});steps.tickMs=40;
 await assert.rejects(runWorkerLoop(steps),/database is locked/);
 assert.deepEqual([at.length,calls],[3,[]]);assert.ok(at[1]-at[0]>30&&at[2]-at[1]>30,'the tries are spread out');
 let locked=false,tries=0,finished=false;const lane=laneSteps({jobs:[{id:'a'},{id:'b'}],active:()=>{if(locked){tries++;throw new Error('database is locked');}return true;}});lane.steps.tickMs=5;
 const executeJob=lane.steps.executeJob;lane.steps.executeJob=async job=>{locked=true;await executeJob(job);finished=true;};
 const loop=runWorkerLoop(lane.steps).then(()=>null,error=>error.message);
 await until(()=>tries>=3);await new Promise(r=>setTimeout(r,30));lane.gates.a.resolve();
 assert.deepEqual([await loop,tries,finished,lane.gates.b],['database is locked',3,true,undefined]);
});
test('a lost lease still ends the loop at once and without an error',async()=>{
 let renewals=0;const {calls,steps}=loopSteps(()=>{if(++renewals===1)throw new Error('database is locked');return false;},async()=>{});steps.tickMs=2;
 await runWorkerLoop(steps);assert.deepEqual([renewals,calls],[2,[]]);
});
test('without running work a failed tick is tried again too, a tick interval later, and three in a row end the loop',async()=>{
 let rounds=0,ticks=0;const {steps}=loopSteps(()=>rounds<5,async()=>{}),at=[];steps.idle=async()=>{rounds++;};steps.tickMs=40;
 steps.tick=()=>{if(++ticks===1)throw new Error('database is locked');};
 await runWorkerLoop(steps);assert.equal(ticks,6);
 rounds=0;steps.tick=()=>{at.push(performance.now());throw new Error('database is locked');};
 await assert.rejects(runWorkerLoop(steps),/database is locked/);assert.equal(at.length,3);assert.ok(at[1]-at[0]>30&&at[2]-at[1]>30,'the tries are spread out');
});
test('the schedule keeps ticking while a job, a Self Backup or a kit check runs, also with one job at a time',async()=>{
 for(const kind of ['Job','SelfBackup','KitCheck']){
  let stopping=false,ran=false,ticks=0;const {steps}=loopSteps(()=>!stopping,async()=>{});steps.tickMs=5;steps.tick=()=>{if(ran)ticks++;};
  steps['claim'+kind]=()=>ran?null:(ran=true,{id:'long'});
  steps['execute'+kind]=async()=>{await new Promise(done=>setTimeout(done,60));stopping=true;};
  await runWorkerLoop(steps);assert.ok(ticks>=2,kind);
 }
});
