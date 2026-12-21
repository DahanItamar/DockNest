export function createRestoreTestsClient(api){
 const id=x=>encodeURIComponent(x);
 return {
  summary:()=>api('/restore-tests/summary'),
  card:(siteId,cursor)=>api('/sites/'+id(siteId)+'/restore-tests'+(cursor?'?cursor='+id(cursor):'')),
  saveSettings:(siteId,settings)=>api('/sites/'+id(siteId)+'/restore-tests/settings',settings,'PUT').catch(e=>{if(e?.code==='REVERIFY_REQUIRED')e.code='REAUTH_REQUIRED';throw e}),
  reauth:(password,code)=>api('/auth/reauth',{password,code}),
  run:(siteId,backupId)=>api('/sites/'+id(siteId)+'/restore-tests',backupId?{backupId}:{}),
  detail:testId=>api('/restore-tests/'+id(testId)),
  cancel:testId=>api('/restore-tests/'+id(testId)+'/cancel',{}),
  cleanup:testId=>api('/restore-tests/'+id(testId)+'/cleanup',{}),
  acknowledge:(jobId,siteName)=>api('/jobs/'+id(jobId)+'/recovery',{confirmation:siteName,reviewedRemoteRecovery:true})
 };
}

export const RESULTS=['passed','failed','couldnt_run','cancelled'];
export const ACTIVE_STATES=new Set(['queued','running','cleaning']);
export const JOB_TYPE='restore-test';
export const STEP_KEYS=['check_space','copy_backup','restore_copy','start_containers','check_health','clean_up'];
export const STEP_LABELS={check_space:'Check space',copy_backup:'Copy backup',restore_copy:'Restore copy',start_containers:'Start containers',check_health:'Check health',clean_up:'Clean up'};
export const MANUAL_TESTS_PER_DAY=6;
export const ACTIVE_POLL_MS=5000,IDLE_POLL_MS=30000;
export const pollDelay=sites=>Object.values(sites||{}).some(card=>card?.active)?ACTIVE_POLL_MS:IDLE_POLL_MS;

export function testIdOf(job){
 let d=job?.details;if(typeof d==='string'){try{d=JSON.parse(d)}catch{d=null}}
 return d&&typeof d==='object'?d.testId||null:null;
}
export const isTestJob=job=>job?.type===JOB_TYPE;

const SETTINGS_ERRORS={
 TEST_SERVER_REQUIRED:'Choose a test server first.',
 LIVE_SERVER_NOT_ALLOWED:'Allow live server to use that server.',
 REAUTH_REQUIRED:'Confirm it is you first, then save again.',
 PROBE_STATIC:'A static site has no container to check.',
 CPUS_ABOVE_SERVER:'The test server has fewer cores than that.'
};
const RUN_ERRORS={
 TEST_ACTIVE:'A test is already running for this app.',
 NO_VERIFIED_BACKUP:'This app has no verified backup yet.',
 SITE_BUSY:'This app is busy right now. Try again soon.',
 NO_TEST_SERVER:'Choose a test server first.',
 EXTERNAL_STORAGE:'This app needs external storage that a restore test cannot attach.'
};
export const settingsError=e=>SETTINGS_ERRORS[e?.code]||e?.message||'Could not save. Try again.';
export const runError=e=>e?.code==='TOO_MANY_TESTS'?(e.message||'You have reached the limit of '+MANUAL_TESTS_PER_DAY+' tests for this app today.'):RUN_ERRORS[e?.code]||e?.message||'Could not start the test. Try again.';
