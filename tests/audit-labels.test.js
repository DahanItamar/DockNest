import test from 'node:test';
import assert from 'node:assert/strict';
import {auditActionLabel,auditActorLabel} from '../web/audit-labels.js';

test('known action codes return their audit page label',()=>{
 assert.equal(auditActionLabel('auth.login'),'Signed in');
 assert.equal(auditActionLabel('backup.failed'),'Backup failed');
 assert.equal(auditActionLabel('site.storage_update'),'App storage changed');
 assert.equal(auditActionLabel('retention.failed'),'Retention failed');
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
