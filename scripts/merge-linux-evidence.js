// Joins the evidence of every linux-integration-shard CI job into the one data/qa/linux-integration.json a full run
// writes (scripts/ci-shards.js mergeLinuxShardEvidence). Usage: node scripts/merge-linux-evidence.js <shards folder> <out>
// with one sub-folder per downloaded shard artifact. Fails closed; prints only shard numbers and scenario names.
import {readFile,readdir,writeFile,mkdir} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {mergeLinuxShardEvidence} from './ci-shards.js';
try{
 const [root,out]=process.argv.slice(2);
 if(!root||!out)throw new Error('Usage: merge-linux-evidence.js <shards folder> <output file>');
 const runs=[];
 for(const entry of await readdir(root,{withFileTypes:true})){
  if(!entry.isDirectory())continue;
  runs.push(JSON.parse(await readFile(join(root,entry.name,'linux-integration.json'),'utf8')));
 }
 const merged=mergeLinuxShardEvidence(runs,{release:process.env.GITHUB_SHA});
 await mkdir(dirname(out),{recursive:true});
 await writeFile(out,JSON.stringify(merged,null,2)+'\n');
 console.log(`Merged ${merged.shards.length} shards: ${merged.scenarios.length} scenarios, ${merged.checks.length} checks, status ${merged.status}`);
 for(const item of merged.shards)console.log(`  shard ${item.shard}: ${item.scenarios.join(', ')}`);
}catch(error){console.error('Linux evidence merge failed: '+error.message);process.exitCode=1;}
