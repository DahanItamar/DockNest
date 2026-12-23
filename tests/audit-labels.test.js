import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {auditActionLabel,hasAuditLabel,auditActorLabel} from '../web/audit-labels.js';

test('known action codes return their audit page label',()=>{
 assert.equal(auditActionLabel('auth.login'),'Signed in');
 assert.equal(auditActionLabel('backup.failed'),'Backup failed');
 assert.equal(auditActionLabel('site.storage_update'),'App storage changed');
 assert.equal(auditActionLabel('retention.failed'),'Retention failed');
 assert.equal(auditActionLabel('server.cleanup'),'Server cleanup');
});

test('unknown action codes fall back to a capitalised phrase',()=>{
 assert.equal(auditActionLabel('foo.bar_baz'),'Foo bar baz');
 assert.equal(auditActionLabel('foo-bar_baz.qux'),'Foo bar baz qux');
});

test('empty or non-string action codes return Unknown action',()=>{
 assert.equal(auditActionLabel(''),'Unknown action');
 assert.equal(auditActionLabel('...'),'Unknown action');
 assert.equal(auditActionLabel(42),'Unknown action');
 assert.equal(auditActionLabel(null),'Unknown action');
 assert.equal(auditActionLabel(undefined),'Unknown action');
});

test('auditActorLabel returns System for an empty actor',()=>{
 assert.equal(auditActorLabel(''),'System');
 assert.equal(auditActorLabel(null),'System');
 assert.equal(auditActorLabel(undefined),'System');
});

test('auditActorLabel returns the mapped name for a known actor id',()=>{
 assert.equal(auditActorLabel('user-1',{'user-1':'Alice'}),'Alice');
 assert.equal(auditActorLabel('user-9',{'user-1':'Alice'}),'user-9');
});

test('auditActorLabel maps known system actors, case-insensitively',()=>{
 assert.equal(auditActorLabel('worker'),'Worker');
 assert.equal(auditActorLabel('WORKER'),'Worker');
 assert.equal(auditActorLabel('system'),'System');
 assert.equal(auditActorLabel('scheduler'),'Scheduler');
 assert.equal(auditActorLabel('anonymous'),'Not signed in');
});

test('auditActorLabel hides UUIDs and very long ids',()=>{
 assert.equal(auditActorLabel('123e4567-e89b-12d3-a456-426614174000'),'Unknown user');
 assert.equal(auditActorLabel('a'.repeat(41)),'Unknown user');
 assert.equal(auditActorLabel('a'.repeat(40)),'a'.repeat(40));
});

test('auditActorLabel returns an unknown short actor unchanged',()=>{
 assert.equal(auditActorLabel('some-user'),'some-user');
});

const sourceFiles=dir=>readdirSync(dir,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?sourceFiles(join(dir,entry.name)):entry.name.endsWith('.js')?[join(dir,entry.name)]:[]);
test('every audit action the backend writes has its own plain label',()=>{
 const codes=new Set(),families=new Set();
 for(const file of sourceFiles(fileURLToPath(new URL('../src',import.meta.url)))){
  for(const line of readFileSync(file,'utf8').split('\n')){
   if(/function audit|const audit/.test(line))continue;
   const at=line.search(/\baudit\(/);
   if(at>=0){
    const call=line.slice(at);
    for(const match of call.matchAll(/'([a-z_]+(?:[.-][a-z_]+)+)'(\s*\+|\s*[,)?:])/g))codes.add(match[1]);
    for(const match of call.matchAll(/'([a-z_]+(?:[.-][a-z_]+)*\.)'\s*\+/g))families.add(match[1]);
    for(const match of call.matchAll(/`([a-z_]+(?:\.[a-z_]+)*\.)\$\{/g))families.add(match[1]);
   }
   for(const match of line.matchAll(/'(self_heal\.[a-z_]+)'/g))codes.add(match[1]);
  }
 }
 for(const family of families)codes.delete(family.slice(0,-1));
 assert.ok(codes.size>150,'the source scan finds the audit actions');
 const missing=[...codes].filter(code=>!hasAuditLabel(code)).sort();
 assert.deepEqual(missing,[],'actions without a plain label');
 const unlabelledFamilies=[...families].filter(prefix=>!hasAuditLabel(prefix+'x')).sort();
 assert.deepEqual(unlabelledFamilies,[],'action families without a plain label');
});
test('actions with a changing ending keep a plain start',()=>{
 assert.equal(auditActionLabel('launch.waiting_dns'),'App launch (waiting dns)');
 assert.equal(auditActionLabel('move.step.copy_files.failed'),'App move step (copy files, failed)');
 assert.equal(auditActionLabel('storage_check.completed'),'Storage check completed');
});
