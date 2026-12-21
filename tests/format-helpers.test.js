import test from 'node:test';
import assert from 'node:assert/strict';

import {formatDate} from '../web/date-format.js';
import {count,plural} from '../web/plural.js';
import {timeZoneOptions} from '../web/time-zones.js';

test('formatDate returns an em dash for missing and invalid values',()=>{
 assert.equal(formatDate(null),'—');
 assert.equal(formatDate('garbage'),'—');
});

test('formatDate can format a date-only value in UTC',()=>{
 assert.equal(formatDate('2024-03-04T23:59:00Z',{dateOnly:true,utc:true}),'04/03/2024');
});

test('plural and count support singular, regular and custom plural forms',()=>{
 assert.equal(plural(1,'file'),'file');
 assert.equal(count(2,'file'),'2 files');
 assert.equal(count(2,'person','people'),'2 people');
});

test('timeZoneOptions includes the requested zone without duplicates',()=>{
 const options=timeZoneOptions('America/Phoenix');
 const zones=options.map(([zone])=>zone);
 assert.ok(zones.includes('America/Phoenix'));
 assert.equal(zones.length,new Set(zones).size);
});

test('shortText cuts long text at a word and marks the cut with an ellipsis',async()=>{
 const {shortText}=await import('../shared/plain-text.js');
 assert.equal(shortText('Target is full',160),'Target is full');
 assert.equal(shortText('one two three four',9),'one two…');
 assert.equal(shortText('one two, three',8),'one two…');
 assert.equal(shortText('abcdefghijklmnop',5),'abcde…');
 assert.equal(shortText('line one\nline two',160),'line one line two');
});
