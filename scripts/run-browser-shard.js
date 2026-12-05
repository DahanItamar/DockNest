import {spawnSync} from 'node:child_process';
import {BROWSER_SHARDS,shardOf} from './ci-shards.js';
let suites;
try{suites=shardOf(BROWSER_SHARDS,process.argv[2]);}catch(error){console.error(error.message);process.exit(1);}
for(const suite of suites){
 const started=Date.now();
 console.log(`::group::test:${suite}`);
 const result=spawnSync('npm',['run',`test:${suite}`],{stdio:'inherit',shell:process.platform==='win32'});
 console.log('::endgroup::');
 const seconds=Math.round((Date.now()-started)/1000);
 if(result.status!==0){console.error(`test:${suite} failed after ${seconds} s`);process.exit(result.status||1);}
 console.log(`test:${suite} passed in ${seconds} s`);
}
