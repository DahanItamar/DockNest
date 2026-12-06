import test from 'node:test';
import assert from 'node:assert/strict';
import {createRestoreTestsClient,testIdOf,isTestJob,settingsError,runError,MANUAL_TESTS_PER_DAY} from '../web/restore-tests/restore-tests-client.js';

test('saveSettings renames REVERIFY_REQUIRED to REAUTH_REQUIRED and leaves other errors alone',async()=>{
 const calls=[];
 const failing=(code)=>createRestoreTestsClient((...args)=>{calls.push(args);return Promise.reject({code,message:'denied'});});
 await assert.rejects(failing('REVERIFY_REQUIRED').saveSettings('s1',{serverId:'t'}),e=>e.code==='REAUTH_REQUIRED');
 assert.equal(calls[0][0],'/sites/s1/restore-tests/settings');
 assert.equal(calls[0][2],'PUT');
 calls.length=0;
 await assert.rejects(failing('OTHER_ERROR').saveSettings('s1',{serverId:'t'}),e=>e.code==='OTHER_ERROR');
});

test('testIdOf reads the test id from details, as an object or a JSON string',()=>{
 assert.equal(testIdOf({details:{testId:'t1'}}),'t1');
 assert.equal(testIdOf({details:'{"testId":"t2"}'}),'t2');
 assert.equal(testIdOf({details:'{broken'}),null);
 assert.equal(testIdOf({details:null}),null);
 assert.equal(testIdOf({}),null);
});

test('isTestJob matches only restore-test jobs',()=>{
 assert.equal(isTestJob({type:'restore-test'}),true);
 assert.equal(isTestJob({type:'backup'}),false);
 assert.equal(isTestJob({}),false);
});

test('settingsError maps known codes, falls back to the message, then the default',()=>{
 assert.equal(settingsError({code:'TEST_SERVER_REQUIRED'}),'Choose a test server first.');
 assert.equal(settingsError({code:'WAT',message:'custom failure'}),'custom failure');
 assert.equal(settingsError(undefined),'Could not save. Try again.');
 assert.equal(settingsError({}),'Could not save. Try again.');
});

test('runError maps TOO_MANY_TESTS with and without a message, known codes and the default',()=>{
 assert.equal(runError({code:'TOO_MANY_TESTS',message:'custom cap'}),'custom cap');
 assert.equal(runError({code:'TOO_MANY_TESTS'}),`You have reached the limit of ${MANUAL_TESTS_PER_DAY} tests for this app today.`);
 assert.equal(runError({code:'NO_VERIFIED_BACKUP'}),'This app has no verified backup yet.');
 assert.equal(runError({code:'SITE_BUSY'}),'This app is busy right now. Try again soon.');
 assert.equal(runError(undefined),'Could not start the test. Try again.');
});
