import test from 'node:test';
import assert from 'node:assert/strict';
import {ago,testState,usedByText,usedByShort} from '../web/connections/client.js';

const now=Date.parse('2026-12-06T10:00:00Z');

test('ago turns a time into a short relative label',()=>{
 assert.equal(ago('not a date',now),'');
 assert.equal(ago('2026-12-06T11:00:00Z',now),'just now');
 assert.equal(ago('2026-12-06T09:59:30Z',now),'just now');
 assert.equal(ago('2026-12-06T09:48:00Z',now),'12 min ago');
 assert.equal(ago('2026-12-06T09:00:00Z',now),'1 hour ago');
 assert.equal(ago('2026-12-06T07:00:00Z',now),'3 hours ago');
 assert.equal(ago('2026-12-05T04:00:00Z',now),'yesterday');
 assert.equal(ago('2026-12-02T10:00:00Z',now),'4 days ago');
});

test('testState picks the state in priority order',()=>{
 const recent=new Date().toISOString();
 assert.deepEqual(testState({secretReadable:false,lastTest:'ok',lastTestAt:recent}),{state:'needs-review',text:'Enter the login again'});
 assert.deepEqual(testState({provider:'telegram',values:{}}),{state:'needs-review',text:'Add the chat ID'});
 assert.deepEqual(testState({provider:'email',values:{to:[]}}),{state:'needs-review',text:'Add recipients'});
 assert.deepEqual(testState({provider:'telegram',values:{chatId:'x'},lastTest:'ok',lastTestAt:recent}),{state:'success',text:'Delivered · just now'});
 assert.deepEqual(testState({provider:'telegram',values:{chatId:'x'},lastTest:'ok',lastTestAt:recent},{testNote:true}),{state:'success',text:'Accepted · just now'});
 assert.deepEqual(testState({provider:'telegram',values:{chatId:'x'},lastTest:'failed',lastTestAt:recent}),{state:'failed',text:'Failed · just now'});
 assert.deepEqual(testState({provider:'telegram',values:{chatId:'x'}}),{state:'queued',text:'Not tested'});
});

test('usedByText and usedByShort list the apps that use a connection',()=>{
 assert.equal(usedByText({}),'Not used');
 assert.equal(usedByText({usedBy:[]}),'Not used');
 assert.equal(usedByText({usedBy:[{name:'Shop'}]}),'Shop');
 assert.equal(usedByText({usedBy:[{name:'Shop'},{name:'Blog'}]}),'Shop, Blog');
 assert.equal(usedByShort({}),'Not used');
 assert.equal(usedByShort({usedBy:[{name:'Shop'}]}),'Shop');
 assert.equal(usedByShort({usedBy:[{name:'Shop'},{name:'Blog'},{name:'Wiki'}]}),'Shop and 2 more');
});
